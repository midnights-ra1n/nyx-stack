//! Proxmox application containers made from OCI images: a new version of the image, without
//! losing anything. Proxmox has no command for it, so the container is made again under its
//! own VMID from the new image, and its settings and mount points carry over untouched. Its
//! old system disk stays attached as an unused volume until the next update, to go back by
//! hand; a container that does not start on the new image gets its old disk back.

use crate::exec::{cmd, sh};
use anyhow::{bail, Context};
use std::{fs, path::Path, time::{SystemTime, UNIX_EPOCH}};

/// In the container's notes: the system disk the last update left behind.
const MARK: &str = "#nyx-previous-rootfs: ";

pub fn update(node: &str, vmid: u32, image: &str) -> anyhow::Result<String> {
    if !nyx_proto::oci_image_ok(image) {
        bail!("invalid image reference");
    }
    let id = vmid.to_string();
    let path = format!("/etc/pve/lxc/{vmid}.conf");
    let old = fs::read_to_string(&path).with_context(|| format!("no container {vmid} on this node"))?;
    check(&old)?;
    let (volume, gib) = rootfs(&old).context("no system disk in its settings")?;
    let storage = volume.split(':').next().unwrap_or_default().to_string();

    let template = pull(node, image)?;
    let running = sh(cmd("pct", ["status", &id]))?.contains("running");
    if running && sh(cmd("pct", ["shutdown", &id, "--timeout", "60"])).is_err() {
        sh(cmd("pct", ["stop", &id]))?;
    }
    // Also on disk, should the agent stop halfway: Proxmox would have forgotten the container.
    let backup = Path::new("/var/lib/nyx-agent").join(format!("ct{vmid}.conf"));
    fs::create_dir_all(backup.parent().unwrap_or(Path::new("/")))?;
    fs::write(&backup, &old)?;
    fs::remove_file(&path)?;
    let unprivileged = if setting(&old, "unprivileged") == Some("1") { "1" } else { "0" };
    let made = sh(cmd("pct", ["create", &id, &template, "--rootfs", &format!("{storage}:{gib}"), "--unprivileged", unprivileged]));
    let new = match made.and_then(|_| fs::read_to_string(&path).context("the new container has no settings")) {
        Ok(new) => new,
        Err(e) => {
            fs::write(&path, &old)?;
            let _ = fs::remove_file(&backup);
            if running { let _ = sh(cmd("pct", ["start", &id])); }
            return Err(e.context("the container was left as it was"));
        }
    };
    let new_disk = setting(&new, "rootfs").and_then(|r| r.split(',').next()).unwrap_or_default().to_string();
    fs::write(&path, merge(&old, &new, &volume))?;
    if running {
        if let Err(e) = sh(cmd("pct", ["start", &id])) {
            fs::write(&path, &old)?;
            let _ = sh(cmd("pvesm", ["free", &new_disk]));
            let _ = sh(cmd("pct", ["start", &id]));
            let _ = fs::remove_file(&backup);
            return Err(e.context("it did not start on the new image: it runs on its old disk again"));
        }
    }
    let _ = fs::remove_file(&backup);
    // The disk left by the update before this one: its container started since on a newer one.
    if let Some(prev) = previous(&old) {
        let conf = fs::read_to_string(&path)?;
        if let Some(key) = unused_key(&conf, &prev) {
            sh(cmd("pct", ["set", &id, "--delete", &key]))?;
        }
    }
    Ok(format!("Made again from {image}. Settings and mount points kept; the old system disk stays as an unused volume until the next update."))
}

/// What the update cannot carry over safely.
fn check(conf: &str) -> anyhow::Result<()> {
    if conf.lines().any(|l| l.starts_with('[')) {
        bail!("it has snapshots, which would point at a disk it no longer uses: remove them first");
    }
    if setting(conf, "lock").is_some() {
        bail!("it is locked by another task");
    }
    if conf.lines().any(|l| l.starts_with("lxc.idmap")) {
        bail!("it maps its own user IDs, which a new disk would not follow");
    }
    if setting(conf, "entrypoint").is_none() {
        bail!("it was not made from an application image");
    }
    Ok(())
}

fn setting<'a>(conf: &'a str, key: &str) -> Option<&'a str> {
    conf.lines().take_while(|l| !l.starts_with('[')).find_map(|l| l.strip_prefix(key)?.strip_prefix(':')).map(str::trim)
}

/// The volume and its size in GiB, rounded up.
fn rootfs(conf: &str) -> Option<(String, u64)> {
    let line = setting(conf, "rootfs")?;
    let volume = line.split(',').next()?.to_string();
    let size = line.split(',').find_map(|p| p.strip_prefix("size="))?;
    let (n, unit) = size.split_at(size.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(size.len()));
    let n: f64 = n.parse().ok()?;
    let gib = match unit { "T" => n * 1024.0, "G" | "" => n, "M" => n / 1024.0, "K" => n / 1048576.0, _ => return None };
    Some((volume, (gib.ceil() as u64).max(1)))
}

fn previous(conf: &str) -> Option<String> {
    conf.lines().find_map(|l| l.strip_prefix(MARK)).map(|v| v.trim().to_string())
}

fn unused_key(conf: &str, volume: &str) -> Option<String> {
    conf.lines().take_while(|l| !l.starts_with('[')).find_map(|l| {
        let (k, v) = l.split_once(':')?;
        (k.starts_with("unused") && v.trim() == volume).then(|| k.to_string())
    })
}

/// The old settings, with what comes from the image taken from the new ones: its disk, what it
/// runs and its system. The environment stays the old one, where people put their own values.
fn merge(old: &str, new: &str, old_disk: &str) -> String {
    let from_image = |l: &str| ["rootfs:", "entrypoint:", "ostype:", "arch:", "lxc.init."].iter().any(|k| l.starts_with(k));
    let used = old.lines().filter_map(|l| l.split_once(':')).filter(|(k, _)| k.starts_with("unused")).filter_map(|(k, _)| k[6..].parse::<u32>().ok()).max();
    let slot = used.map_or(0, |n| n + 1);
    let mut out: Vec<String> = old.lines().filter(|l| !l.starts_with(MARK)).filter(|l| !from_image(l)).map(String::from).collect();
    let notes = out.iter().take_while(|l| l.starts_with('#')).count();
    out.insert(notes, format!("{MARK}{old_disk}"));
    out.extend(new.lines().filter(|l| from_image(l)).map(String::from));
    if setting(old, "env").is_none() {
        out.extend(new.lines().filter(|l| l.starts_with("env:")).map(String::from));
    }
    out.push(format!("unused{slot}: {old_disk}"));
    out.join("\n") + "\n"
}

/// Pulls the image into the first storage that holds container templates, and names the
/// template it became: the one Proxmox wrote last.
fn pull(node: &str, image: &str) -> anyhow::Result<String> {
    let stores: serde_json::Value = serde_json::from_str(&sh(cmd("pvesh", ["get", &format!("/nodes/{node}/storage"), "--content", "vztmpl", "--enabled", "1", "--output-format", "json"]))?)?;
    let names: Vec<&str> = stores.as_array().into_iter().flatten().filter_map(|s| s["storage"].as_str()).collect();
    let store = names.iter().find(|s| **s == "local").or(names.first()).context("no storage holds container templates")?;
    let started = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() as i64;
    sh(cmd("pvesh", ["create", &format!("/nodes/{node}/storage/{store}/oci-registry-pull"), "--reference", image]))?;
    let list: serde_json::Value = serde_json::from_str(&sh(cmd("pvesh", ["get", &format!("/nodes/{node}/storage/{store}/content"), "--content", "vztmpl", "--output-format", "json"]))?)?;
    newest(&list, started - 5).context("the pull left no new template")
}

fn newest(list: &serde_json::Value, since: i64) -> Option<String> {
    list.as_array()?.iter().filter(|v| v["ctime"].as_i64().unwrap_or(0) >= since).max_by_key(|v| v["ctime"].as_i64())?["volid"].as_str().map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "#My app\narch: amd64\nentrypoint: /docker-entrypoint.sh nginx\nenv: TOKEN=secret\nhostname: web\nmemory: 512\nmp0: local-lvm:vm-101-disk-1,mp=/data,size=4G\nnet0: name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:01,ip=dhcp\nostype: debian\nrootfs: local-lvm:vm-101-disk-0,size=2G\nunprivileged: 1\nunused0: local-lvm:vm-101-disk-5\n";
    const NEW: &str = "arch: amd64\nentrypoint: /docker-entrypoint.sh nginx -g 'daemon off;'\nenv: PATH=/usr/bin\nhostname: CT101\nostype: alpine\nrootfs: local-lvm:vm-101-disk-2,size=2G\nlxc.init.cwd: /app\n";

    #[test]
    fn settings_and_mount_points_stay_and_the_image_brings_its_own() {
        let m = merge(OLD, NEW, "local-lvm:vm-101-disk-0");
        for kept in ["hostname: web", "memory: 512", "mp0: local-lvm:vm-101-disk-1,mp=/data,size=4G", "hwaddr=BC:24:11:00:00:01", "env: TOKEN=secret", "unused0: local-lvm:vm-101-disk-5"] {
            assert!(m.contains(kept), "{kept} in\n{m}");
        }
        for new in ["rootfs: local-lvm:vm-101-disk-2", "ostype: alpine", "lxc.init.cwd: /app", "daemon off", "unused1: local-lvm:vm-101-disk-0"] {
            assert!(m.contains(new), "{new} in\n{m}");
        }
        assert!(!m.contains("vm-101-disk-0,size") && !m.contains("PATH=") && !m.contains("CT101"));
        assert!(m.starts_with("#My app\n#nyx-previous-rootfs: local-lvm:vm-101-disk-0\n"), "notes first, then the mark:\n{m}");
        assert_eq!(previous(&m).as_deref(), Some("local-lvm:vm-101-disk-0"));
        assert_eq!(unused_key(&m, "local-lvm:vm-101-disk-0").as_deref(), Some("unused1"));
        // A second update replaces the mark rather than adding one.
        assert_eq!(merge(&m, NEW, "local-lvm:vm-101-disk-2").matches(MARK).count(), 1);
    }

    #[test]
    fn the_size_of_the_disk_is_read_in_gib() {
        assert_eq!(rootfs(OLD), Some(("local-lvm:vm-101-disk-0".into(), 2)));
        assert_eq!(rootfs("rootfs: zfs:subvol-1-disk-0,size=512M\n").map(|r| r.1), Some(1));
        assert_eq!(rootfs("rootfs: zfs:subvol-1-disk-0,size=1.5T\n").map(|r| r.1), Some(1536));
    }

    #[test]
    fn what_cannot_carry_over_is_refused() {
        assert!(check(OLD).is_ok());
        assert!(check(&format!("{OLD}[before]\nrootfs: x\n")).is_err());
        assert!(check(&format!("{OLD}lock: backup\n")).is_err());
        assert!(check(&format!("{OLD}lxc.idmap: u 0 100000 65536\n")).is_err());
        assert!(check("rootfs: local:1\n").is_err());
    }

    #[test]
    fn the_template_is_the_one_written_last() {
        let list = serde_json::json!([{"volid": "local:vztmpl/old.tar", "ctime": 100}, {"volid": "local:vztmpl/nginx_latest.tar", "ctime": 500}]);
        assert_eq!(newest(&list, 400).as_deref(), Some("local:vztmpl/nginx_latest.tar"));
        assert_eq!(newest(&list, 600), None);
    }
}
