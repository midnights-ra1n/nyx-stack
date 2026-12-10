//! Pools of disks, UPSes and graphics cards. Read from `/proc`, `/sys` and the local UPS
//! daemons wherever possible: a program only starts where the kernel says there is one to ask.

use nyx_proto::{Gpu, Health, Pool, Ups};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    process::Command,
};

const DEGRADED: &str = "degraded, a disk failed or went missing";
const UNUSABLE: &str = "stopped, its data cannot be reached";

fn read(path: impl AsRef<Path>) -> Option<String> {
    Some(fs::read_to_string(path).ok()?.trim().to_string())
}

fn number<T: std::str::FromStr>(path: impl AsRef<Path>) -> Option<T> {
    read(path)?.parse().ok()
}

fn entries(dir: impl AsRef<Path>) -> impl Iterator<Item = std::path::PathBuf> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
}

pub fn pools() -> Vec<Pool> {
    let mut out = vec![];
    if Path::new("/proc/spl/kstat/zfs").exists() {
        if let Ok(o) = Command::new("zpool").arg("status").env("LC_ALL", "C").output() {
            out.extend(zfs(&String::from_utf8_lossy(&o.stdout)));
        }
    }
    out.extend(mdstat(&fs::read_to_string("/proc/mdstat").unwrap_or_default()));
    out.extend(btrfs());
    out
}

fn zfs(status: &str) -> Vec<Pool> {
    let mut out: Vec<Pool> = vec![];
    for line in status.lines() {
        // The table of disks below holds colons too, but never one of these words before it.
        let Some((key, value)) = line.trim().split_once(": ") else { continue };
        if key == "pool" {
            out.push(Pool { name: value.trim().into(), kind: "zfs".into(), ..Pool::default() });
            continue;
        }
        let Some(p) = out.last_mut() else { continue };
        let healthy = p.health == Health::Ok;
        let mut bad = |health, reason: &str| (p.health, p.reason) = (health, reason.into());
        match key {
            "state" => {
                match value {
                    "ONLINE" => {}
                    "DEGRADED" => bad(Health::Crit, DEGRADED),
                    _ => bad(Health::Crit, UNUSABLE),
                }
                p.state = value.into();
            }
            "scan" => p.activity = value.into(),
            "errors" if value != "No known data errors" && healthy => bad(Health::Crit, "some of its data is damaged"),
            // Only printed when something needs attention. An upgrade on offer is no trouble.
            "status" if healthy && value.contains("experienced an") => bad(Health::Warn, "a disk made errors"),
            _ => {}
        }
    }
    out
}

fn mdstat(text: &str) -> Vec<Pool> {
    let mut out: Vec<Pool> = vec![];
    for line in text.lines() {
        if let Some((name, rest)) = line.split_once(" : ").filter(|(n, _)| n.starts_with("md")) {
            let active = rest.starts_with("active");
            let level = rest.split(' ').find(|w| w.starts_with("raid") || *w == "linear").unwrap_or_default();
            let mut p = Pool { name: name.into(), kind: "raid".into(), state: if active { level.into() } else { "inactive".into() }, ..Pool::default() };
            if !active {
                (p.health, p.reason) = (Health::Crit, UNUSABLE.into());
            } else if rest.contains("(F)") {
                (p.health, p.reason) = (Health::Warn, "a disk failed, a spare took over".into());
            }
            out.push(p);
            continue;
        }
        let Some(p) = out.last_mut().filter(|_| line.starts_with(' ')) else { continue };
        // `[2/1]`: disks wanted, disks working.
        let counts = line.split(' ').find_map(|w| w.strip_prefix('[')?.strip_suffix(']')?.split_once('/').and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.parse::<u32>().ok()?))));
        if let Some((want, have)) = counts {
            p.state += &format!(" [{want}/{have}]");
            if have < want {
                (p.health, p.reason) = (Health::Crit, DEGRADED.into());
            }
        }
        if let Some(at) = ["recovery", "resync", "reshape", "check"].iter().find_map(|w| line.find(&format!("{w} ="))) {
            p.activity = line[at..].split_whitespace().take(3).collect::<Vec<_>>().join(" ");
            if p.health == Health::Crit && p.activity.starts_with("recovery") {
                (p.health, p.reason) = (Health::Warn, "rebuilding after a disk was lost".into());
            }
        }
    }
    out
}

/// From sysfs, which tells what `btrfs device stats` does, without the tool. The error
/// counters need Linux 5.14.
fn btrfs() -> Vec<Pool> {
    let mounts = fs::read_to_string("/proc/mounts").unwrap_or_default();
    let mut out = vec![];
    for fs_dir in entries("/sys/fs/btrfs").filter(|p| p.join("devinfo").is_dir()) {
        let devices: HashSet<String> = entries(fs_dir.join("devices")).filter_map(|d| Some(d.file_name()?.to_string_lossy().into_owned())).collect();
        let Some(mount) = btrfs_mount(&mounts, |dev| {
            // A volume is mounted as `/dev/mapper/name`, a link to the `dm-0` sysfs knows.
            let real = fs::canonicalize(dev).unwrap_or_else(|_| dev.into());
            real.file_name().is_some_and(|n| devices.contains(n.to_string_lossy().as_ref()))
        }) else { continue };
        let info: Vec<_> = entries(fs_dir.join("devinfo")).collect();
        let missing = info.iter().any(|d| read(d.join("missing")).as_deref() == Some("1"));
        let errors = info.iter().filter_map(|d| read(d.join("error_stats"))).map(|s| btrfs_errors(&s)).sum();
        out.push(btrfs_pool(mount, info.len(), missing, errors));
    }
    out
}

fn btrfs_mount(mounts: &str, is_member: impl Fn(&str) -> bool) -> Option<String> {
    mounts.lines().filter_map(|l| { let mut f = l.split(' '); Some((f.next()?, f.next()?, f.next()?)) }).find(|(dev, _, fs)| *fs == "btrfs" && is_member(dev)).map(|(_, mount, _)| mount.replace("\\040", " "))
}

fn btrfs_errors(stats: &str) -> u64 {
    stats.lines().filter_map(|l| l.split_whitespace().nth(1)?.parse::<u64>().ok()).sum()
}

fn btrfs_pool(name: String, devices: usize, missing: bool, errors: u64) -> Pool {
    let (health, reason) = match () {
        _ if missing => (Health::Crit, DEGRADED),
        _ if errors > 0 => (Health::Warn, "a disk made errors"),
        _ => (Health::Ok, ""),
    };
    Pool { name, kind: "btrfs".into(), state: format!("{devices} disks"), health, reason: reason.into(), activity: String::new() }
}

/// UPSes of the NUT server and of the apcupsd daemon of this host: no program to start, and
/// nothing to wait for where there is none.
pub fn ups() -> Vec<Ups> {
    let mut out = nyx_proto::ups::nut("127.0.0.1").unwrap_or_default();
    out.extend(nyx_proto::ups::apcupsd("127.0.0.1"));
    out
}

// shortcut: NVIDIA and AMD only, Intel needs intel_gpu_top as root: add it if asked for.
pub fn gpus() -> Vec<Gpu> {
    let mut out = vec![];
    if Path::new("/proc/driver/nvidia/gpus").exists() {
        let args = ["--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw", "--format=csv,noheader,nounits"];
        if let Ok(o) = Command::new("nvidia-smi").args(args).output() {
            out.extend(String::from_utf8_lossy(&o.stdout).lines().filter_map(nvidia));
        }
    }
    let mut cards: Vec<_> = entries("/sys/class/drm").map(|c| c.join("device")).filter(|d| d.join("gpu_busy_percent").exists()).collect();
    // `card0` and its `renderD128` are two names of one device.
    cards.iter_mut().for_each(|d| if let Ok(real) = fs::canonicalize(&*d) { *d = real });
    cards.sort();
    cards.dedup();
    out.extend(cards.iter().map(|d| amd(d)));
    out
}

/// `NVIDIA GeForce RTX 3060, 12, 1024, 12288, 45, 30.15`, with `[N/A]` for what a card lacks.
fn nvidia(line: &str) -> Option<Gpu> {
    const MIB: u64 = 1 << 20;
    let f: Vec<&str> = line.split(',').map(str::trim).collect();
    let [name, load, used, total, temp, power] = f[..] else { return None };
    let mib = |v: &str| v.parse::<u64>().map_or(0, |m| m * MIB);
    Some(Gpu { name: name.into(), load_pct: load.parse().ok(), mem_used: mib(used), mem_total: mib(total), temp_c: temp.parse().ok(), power_w: power.parse().ok() })
}

fn amd(dir: &Path) -> Gpu {
    let name = read(dir.join("product_name")).filter(|n| !n.is_empty()).unwrap_or_else(|| "AMD GPU".into());
    // Reading the figures of a sleeping card would wake it.
    if read(dir.join("power/runtime_status")).as_deref() == Some("suspended") {
        return Gpu { name, ..Gpu::default() };
    }
    let sensor = entries(dir.join("hwmon")).next().unwrap_or_default();
    Gpu {
        name,
        load_pct: number(dir.join("gpu_busy_percent")),
        mem_used: number(dir.join("mem_info_vram_used")).unwrap_or(0),
        mem_total: number(dir.join("mem_info_vram_total")).unwrap_or(0),
        temp_c: number::<f32>(sensor.join("temp1_input")).map(|t| t / 1000.0),
        power_w: number::<f32>(sensor.join("power1_average")).map(|p| p / 1e6),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zfs_pools_and_what_is_wrong_with_them() {
        let text = "  pool: rpool\n state: ONLINE\nstatus: Some supported and requested features are not enabled on the pool.\n  scan: scrub repaired 0B in 00:12:01 with 0 errors on Sun Nov  8 00:36:02 2026\nconfig:\n\n\tNAME        STATE     READ WRITE CKSUM\n\trpool       ONLINE       0     0     0\n\nerrors: No known data errors\n\n\
                    pool: tank\n state: DEGRADED\nstatus: One or more devices could not be used.\n  scan: resilver in progress since Sun Nov  8 00:36:02 2026\nerrors: No known data errors\n\n  pool: old\n state: ONLINE\nstatus: One or more devices has experienced an unrecoverable error.  An\n\tattempt was made\nerrors: No known data errors\n\
                    \n  pool: lost\n state: ONLINE\nerrors: 3 data errors, use '-v' for a list\n";
        let p = zfs(text);
        let got: Vec<_> = p.iter().map(|p| (p.name.as_str(), p.state.as_str(), p.health)).collect();
        assert_eq!(got, [("rpool", "ONLINE", Health::Ok), ("tank", "DEGRADED", Health::Crit), ("old", "ONLINE", Health::Warn), ("lost", "ONLINE", Health::Crit)]);
        assert!(p[0].reason.is_empty() && p[1].activity.starts_with("resilver in progress"));
        assert!(zfs("no pools available\n").is_empty());
    }

    #[test]
    fn software_raid_arrays() {
        let text = "Personalities : [raid1] [raid5]\nmd0 : active raid1 sdb1[1] sda1[0]\n      976630464 blocks super 1.2 [2/2] [UU]\n      bitmap: 0/8 pages [0KB], 65536KB chunk\n\n\
                    md1 : active raid5 sdc1[0] sdd1[1]\n      1953260928 blocks level 5, 64k chunk [3/2] [UU_]\n\nmd2 : active raid1 sde1[2] sdf1[0]\n      976630464 blocks [2/1] [U_]\n      [=>...................]  recovery = 12.6% (37043392/292945152) finish=127.5min speed=33440K/sec\n\n\
                    md3 : inactive sdg1[0](S)\n      976630464 blocks super 1.2\n\nmd4 : active raid0 sdh1[0] sdi1[1]\n      100 blocks 512k chunks\n\nunused devices: <none>\n";
        let got: Vec<_> = mdstat(text).into_iter().map(|p| (p.name, p.state, p.health, p.activity)).collect();
        let s = String::from;
        assert_eq!(got, [
            (s("md0"), s("raid1 [2/2]"), Health::Ok, s("")),
            (s("md1"), s("raid5 [3/2]"), Health::Crit, s("")),
            (s("md2"), s("raid1 [2/1]"), Health::Warn, s("recovery = 12.6%")),
            (s("md3"), s("inactive"), Health::Crit, s("")),
            (s("md4"), s("raid0"), Health::Ok, s("")),
        ]);
    }

    #[test]
    fn btrfs_members_errors_and_mount() {
        assert_eq!(btrfs_errors("write_errs 0\nread_errs 2\nflush_errs 0\ncorruption_errs 1\ngeneration_errs 0\n"), 3);
        let mounts = "/dev/sda1 / ext4 rw 0 0\n/dev/sdb /srv/my\\040data btrfs rw 0 0\n";
        assert_eq!(btrfs_mount(mounts, |d| d == "/dev/sdb").as_deref(), Some("/srv/my data"));
        assert_eq!(btrfs_mount(mounts, |d| d == "/dev/sda1"), None);
        assert_eq!((btrfs_pool("/".into(), 2, false, 0).health, btrfs_pool("/".into(), 2, false, 3).health, btrfs_pool("/".into(), 2, true, 3).health), (Health::Ok, Health::Warn, Health::Crit));
    }

    #[test]
    fn an_nvidia_line_with_and_without_every_figure() {
        let g = nvidia("NVIDIA GeForce RTX 3060, 12, 1024, 12288, 45, 30.15").unwrap();
        assert_eq!((g.name.as_str(), g.load_pct, g.mem_used, g.temp_c, g.power_w), ("NVIDIA GeForce RTX 3060", Some(12.0), 1 << 30, Some(45.0), Some(30.15)));
        assert_eq!(nvidia("Quadro, [N/A], 10, 20, 40, [N/A]").unwrap().power_w, None);
        assert!(nvidia("NVIDIA-SMI has failed").is_none());
    }
}
