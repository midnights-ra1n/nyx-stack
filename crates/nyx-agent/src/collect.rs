//! Gathers host metrics. Slow-changing data is read on its own schedule and sent
//! only when it changed, which keeps both CPU use and reports small.

use crate::{config::Config, hardware, packages, proxmox, smart};
use nyx_proto::*;
use std::{
    collections::HashMap,
    io::{Read, Write},
    os::unix::net::UnixStream,
    process::Command,
    time::{Duration, Instant},
};
use sysinfo::{Components, Disks, NetworkData, Networks, System};

const SLOW: Duration = Duration::from_secs(60);
const RARE: Duration = Duration::from_secs(300);
/// Each reading starts `pvesh`, which is heavy, so it only runs this often for those who
/// watch containers. Short enough for a missed report not to show a container as down.
const WATCHED_GUESTS: Duration = Duration::from_secs(30);
const SMART: Duration = Duration::from_secs(1800);
const MAX_LOG_BACKLOG: usize = 200;
const MAX_LOG_LINE: usize = 500;
const JOURNAL_CURSOR: &str = "/run/nyx-agent/journal.cursor";
const LIVE_CURSOR: &str = "/run/nyx-agent/live.cursor";

/// Runs at most once per period; `reset` makes it due on the next check.
struct Every(Duration, Option<Instant>);

impl Every {
    fn due(&mut self) -> bool {
        let due = self.1.is_none_or(|t| t.elapsed() >= self.0);
        if due {
            self.1 = Some(Instant::now());
        }
        due
    }
    fn reset(&mut self) {
        self.1 = None;
    }
}

pub struct Collector {
    sys: System,
    nets: Networks,
    disks: Disks,
    temps: Components,
    last_net: Instant,
    pub pending_results: Vec<CommandResult>,
    pub progress: Option<Progress>,
    pending_logs: Vec<String>,
    slow: Every,
    smart_every: Every,
    guests_every: Every,
    firewall_every: Every,
    repos_every: Every,
    last_guests: Instant,
    detected: Option<HostKind>,
    /// Inside a container: its cgroup's CPU time at the last report, and when.
    cgroup_cpu: Option<(u64, Instant)>,
    /// Busy and idle jiffies of `/proc/stat` at the last report.
    host_cpu: Option<(u64, u64)>,
    /// `/proc/diskstats` of each whole disk at the last report, and when.
    disk_io: (HashMap<String, [u64; 3]>, Instant),
    zfs: Option<nyx_proto::Zfs>,
    /// The TrueNAS version, read once; `None` elsewhere.
    truenas_version: Option<String>,
    truenas: Option<nyx_proto::TrueNas>,
    containers: Option<Vec<Container>>,
    /// CPU counters of each container at the last report: its own, then the whole system's.
    container_cpu: HashMap<String, (u64, u64)>,
    /// What each image in use was pulled as, by image ID, then by repository.
    digests: Digests,
    services: Option<Vec<nyx_proto::Service>>,
    service_cpu: crate::services::CpuSeen,
    services_every: Every,
    /// Slow data sent only when it changed; `None` means "must be re-sent".
    updates: Option<Vec<PackageUpdate>>,
    updates_dirty: bool,
    guests: Option<Vec<Guest>>,
    smart: Option<Vec<SmartDisk>>,
    firewall: Option<nyx_proto::Firewall>,
    repos: Option<Vec<nyx_proto::RepoFile>>,
    pools_every: Every,
    pools: Option<Vec<Pool>>,
    ups: Option<Vec<Ups>>,
    gpus: Option<Vec<Gpu>>,
}

impl Collector {
    pub fn new() -> anyhow::Result<Self> {
        Ok(Self {
            sys: System::new()?,
            nets: Networks::new_with_refreshed_list()?,
            disks: Disks::new_with_refreshed_list()?,
            temps: Components::new_with_refreshed_list()?,
            last_net: Instant::now(),
            pending_results: vec![],
            progress: None,
            pending_logs: vec![],
            slow: Every(SLOW, None),
            smart_every: Every(SMART, None),
            guests_every: Every(RARE, None),
            firewall_every: Every(RARE, None),
            repos_every: Every(RARE, None),
            last_guests: Instant::now(),
            detected: detected_kind(),
            cgroup_cpu: None,
            host_cpu: None,
            disk_io: (HashMap::new(), Instant::now()),
            zfs: None,
            truenas_version: crate::truenas::version(),
            truenas: None,
            containers: None,
            container_cpu: HashMap::new(),
            digests: Digests::new(),
            services: None,
            service_cpu: Default::default(),
            services_every: Every(RARE, None),
            updates: None,
            updates_dirty: false,
            guests: None,
            smart: None,
            firewall: None,
            repos: None,
            pools_every: Every(RARE, None),
            pools: None,
            ups: None,
            gpus: None,
        })
    }

    pub fn set_updates(&mut self, updates: Vec<PackageUpdate>) {
        self.updates = Some(updates);
        self.updates_dirty = true;
    }

    pub fn firewall_changed(&mut self) {
        self.firewall_every.reset();
    }

    /// Prometheus text for the optional local endpoint: this report plus the slow
    /// readings it may not carry, as last measured.
    pub fn metrics(&self, r: &Report) -> String {
        let r = &Report { pools: self.pools.clone(), ups: self.ups.clone(), gpus: self.gpus.clone(), zfs: self.zfs.clone(), truenas: self.truenas.clone(), ..r.clone() };
        crate::metrics::render(r, self.containers.as_deref().unwrap_or_default(), self.smart.as_deref().unwrap_or_default())
    }

    pub fn repos_changed(&mut self) {
        self.repos_every.reset();
    }

    /// Forget what the monitor has seen: everything goes out on the next report.
    pub fn resync(&mut self) {
        self.containers = None;
        self.services = None;
        self.services_every.reset();
        self.guests = None;
        self.smart = None;
        self.firewall = None;
        self.firewall_every.reset();
        self.repos = None;
        self.repos_every.reset();
        (self.pools, self.ups, self.gpus, self.zfs, self.truenas) = (None, None, None, None, None);
        self.pools_every.reset();
        self.updates_dirty = self.updates.is_some();
        self.slow.reset();
        self.smart_every.reset();
        self.guests_every.reset();
    }

    /// The report never reached the monitor: keep logs and results, resend the rest.
    pub fn restore(&mut self, failed: Report) {
        let mut logs = failed.logs;
        logs.append(&mut self.pending_logs);
        let excess = logs.len().saturating_sub(MAX_LOG_BACKLOG);
        logs.drain(..excess);
        self.pending_logs = logs;
        self.pending_results.splice(0..0, failed.results);
        if failed.containers.is_some() || failed.services.is_some() || failed.guests.is_some() || failed.smart.is_some() || failed.updates.is_some() || failed.firewall.is_some() || failed.repos.is_some() || failed.pools.is_some() || failed.ups.is_some() || failed.gpus.is_some() || failed.zfs.is_some() || failed.truenas.is_some() {
            self.resync();
        }
    }

    pub fn report(&mut self, cfg: &Config) -> Report {
        self.sys.refresh_memory();
        self.nets.refresh(true);
        self.disks.refresh(true);
        self.temps.refresh(true);

        let secs = self.last_net.elapsed().as_secs_f64().max(1.0);
        self.last_net = Instant::now();
        let real = || self.nets.iter().filter(|(n, d)| is_lan_nic(&n.to_string_lossy(), d));
        let rx: u64 = real().map(|(_, d)| d.received()).sum();
        let tx: u64 = real().map(|(_, d)| d.transmitted()).sum();
        let mut nics: Vec<Nic> = real().map(|(n, d)| Nic { name: n.to_string_lossy().into(), rx_bps: (d.received() as f64 / secs) as u64, tx_bps: (d.transmitted() as f64 / secs) as u64 }).collect();
        nics.sort_by(|a, b| a.name.cmp(&b.name));
        let load = System::load_average();

        let kind = effective_kind(cfg.kind, self.detected);
        let in_ct = self.detected == Some(HostKind::Lxc);
        let cpu_pct = if in_ct { self.cgroup_cpu_pct() } else { None }.or_else(|| self.host_cpu_pct()).unwrap_or(0.0);
        let (mem_used, mem_total) = if in_ct { cgroup_memory(self.sys.total_memory()) } else { None }
            .unwrap_or_else(|| (self.sys.used_memory().saturating_sub(arc_shrinkable()), self.sys.total_memory()));
        let mut r = Report {
            agent_version: env!("CARGO_PKG_VERSION").into(),
            hostname: System::host_name().unwrap_or_default(),
            // TrueNAS keeps Debian's os-release: its own name tells more.
            os: self.truenas_version.as_ref().map_or_else(|| System::long_os_version().unwrap_or_default(), |v| format!("TrueNAS {v}")),
            kernel: System::kernel_version().unwrap_or_default(),
            arch: std::env::consts::ARCH.into(),
            ip: primary_ip(&self.nets),
            kind,
            ct_autoinstall: cfg.ct_autoinstall,
            dns: cfg.dns.iter().map(ToString::to_string).collect(),
            uptime_s: System::uptime().unwrap_or(0),
            cpu_pct,
            mem_used,
            mem_total,
            swap_used: self.sys.used_swap(),
            swap_total: self.sys.total_swap(),
            net_rx_bps: (rx as f64 / secs) as u64,
            net_tx_bps: (tx as f64 / secs) as u64,
            disks: real_disks(&self.disks),
            // A container sees the sensors of its host, which reports them itself.
            temp_c: if in_ct { None } else { self.temps.iter().filter_map(|c| c.temperature()).filter(|t| t.is_finite() && *t > 0.0).reduce(f32::max) },
            vpn: vpn_links(&self.nets, secs),
            logs: std::mem::take(&mut self.pending_logs),
            results: std::mem::take(&mut self.pending_results),
            progress: self.progress.clone(),
            load: load.map_or([0.0; 3], |l| [l.one as f32, l.five as f32, l.fifteen as f32]),
            cpus: std::thread::available_parallelism().map_or(1, |n| n.get() as u32),
            nics,
            // A container sees its host's disks, which reports them itself.
            disk_io: if in_ct { vec![] } else { self.disk_io() },
            ..Report::default()
        };
        (r.reboot_required, r.reboot_for) = packages::reboot_required(&r.kernel);

        if self.slow.due() {
            r.containers = changed(&mut self.containers, docker_containers(&mut self.container_cpu, &mut self.digests));
            if let Some(list) = crate::services::scan(&mut self.service_cpu, System::boot_time().unwrap_or(0)) {
                // A state change goes out at once; CPU and memory alone every 5 minutes.
                let moved = self.services.as_ref().is_none_or(|old| !crate::services::same_states(old, &list));
                if self.services_every.due() || moved {
                    self.services = Some(list.clone());
                    r.services = Some(list);
                }
            }
            r.ups = changed(&mut self.ups, Some(hardware::ups()));
            // A container sees the cards and the arrays of its host, which reports them itself.
            if !in_ct {
                r.gpus = changed(&mut self.gpus, Some(hardware::gpus()));
            }
            r.logs.extend(journal("warning", "100", JOURNAL_CURSOR));
        }
        self.guests_every.0 = if cfg.ct_autoinstall { WATCHED_GUESTS } else { RARE };
        if self.guests_every.due() {
            // An empty list tells the monitor when this host stopped being a Proxmox server.
            let mut list = if kind == HostKind::Proxmox { proxmox::guests(&r.hostname) } else { Some(vec![]) };
            if let Some(list) = &mut list {
                proxmox::rates(list, self.guests.as_deref().unwrap_or_default(), self.last_guests.elapsed().as_secs_f64().max(1.0));
            }
            self.last_guests = Instant::now();
            r.guests = changed(&mut self.guests, list);
        }
        if kind.has_physical_disks() && self.smart_every.due() {
            r.smart = changed(&mut self.smart, smart::scan());
        }
        if !in_ct && self.pools_every.due() {
            r.pools = changed(&mut self.pools, Some(hardware::pools()));
            r.zfs = changed(&mut self.zfs, hardware::zfs_stats());
            if let Some(v) = &self.truenas_version {
                r.truenas = changed(&mut self.truenas, crate::truenas::scan(v));
            }
        }
        if self.firewall_every.due() {
            r.firewall = changed(&mut self.firewall, crate::firewall::scan());
        }
        if self.repos_every.due() {
            r.repos = changed(&mut self.repos, crate::repos::scan());
        }
        if self.updates_dirty {
            self.updates_dirty = false;
            r.updates = self.updates.clone();
        }
        r
    }

    /// Bytes read and written per second by each whole disk since the last report, and how busy it was.
    fn disk_io(&mut self) -> Vec<DiskIo> {
        let Ok(text) = std::fs::read_to_string("/proc/diskstats") else { return vec![] };
        let now = diskstats(&text);
        let secs = self.disk_io.1.elapsed().as_secs_f64();
        let out = disk_rates(&self.disk_io.0, &now, secs);
        self.disk_io = (now, Instant::now());
        out
    }

    /// Busy share of the time the CPUs were given since the last report. sysinfo counts the
    /// hypervisor's steal as use, which kept idle VMs at a few percent.
    fn host_cpu_pct(&mut self) -> Option<f32> {
        let now = cpu_times(std::fs::read_to_string("/proc/stat").ok()?.lines().next()?)?;
        let pct = self.host_cpu.map_or(0.0, |(busy, idle)| {
            let (b, i) = (now.0.saturating_sub(busy), now.1.saturating_sub(idle));
            if b + i == 0 { 0.0 } else { (b as f64 * 100.0 / (b + i) as f64) as f32 }
        });
        self.host_cpu = Some(now);
        Some(pct)
    }

    /// `/proc/stat` in a container is the host's: its own cgroup says what it used, as a
    /// share of the cores it may use, like Proxmox shows it. `None` without cgroup v2.
    fn cgroup_cpu_pct(&mut self) -> Option<f32> {
        let used: u64 = std::fs::read_to_string("/sys/fs/cgroup/cpu.stat").ok()?.lines().find_map(|l| l.strip_prefix("usage_usec "))?.trim().parse().ok()?;
        let now = Instant::now();
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
        let cores = std::fs::read_to_string("/sys/fs/cgroup/cpu.max").ok().and_then(|m| quota_cores(&m)).map_or(cores, |q| q.min(cores));
        let pct = self.cgroup_cpu.map_or(0.0, |(before, t)| cgroup_share(used.saturating_sub(before), (now - t).as_secs_f64(), cores));
        self.cgroup_cpu = Some((used, now));
        Some(pct)
    }
}

/// Whole disks only: partitions, device-mapper, loop devices and ZFS volumes would count twice.
fn whole_disk(name: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let plain = ["sd", "vd", "xvd", "hd"].iter().any(|p| name.strip_prefix(p).is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_lowercase())));
    let nvme = name.strip_prefix("nvme").and_then(|r| r.split_once('n')).is_some_and(|(c, n)| digits(c) && digits(n));
    plain || nvme || name.strip_prefix("mmcblk").is_some_and(digits)
}

/// `name → [sectors read, sectors written, ms busy]` of each whole disk.
fn diskstats(text: &str) -> HashMap<String, [u64; 3]> {
    text.lines().filter_map(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        let n = |i: usize| f.get(i)?.parse::<u64>().ok();
        Some((f.get(2).filter(|d| whole_disk(d))?.to_string(), [n(5)?, n(9)?, n(12)?]))
    }).collect()
}

fn disk_rates(before: &HashMap<String, [u64; 3]>, now: &HashMap<String, [u64; 3]>, secs: f64) -> Vec<DiskIo> {
    let mut out: Vec<DiskIo> = now.iter().filter_map(|(name, n)| {
        let b = before.get(name).filter(|_| secs > 0.0)?;
        let per_s = |i: usize| (n[i].saturating_sub(b[i]) as f64 / secs) as u64;
        Some(DiskIo { device: name.clone(), read_bps: per_s(0) * 512, write_bps: per_s(1) * 512, busy_pct: (n[2].saturating_sub(b[2]) as f64 / (secs * 10.0)).min(100.0) as f32 })
    }).collect();
    out.sort_by(|a, b| a.device.cmp(&b.device));
    out
}

/// `(busy, idle)` jiffies from the `cpu` line of `/proc/stat`: user (guests included), nice,
/// system, irq and softirq are busy; idle and iowait are idle; steal is neither.
fn cpu_times(line: &str) -> Option<(u64, u64)> {
    let f: Vec<u64> = line.strip_prefix("cpu ")?.split_whitespace().map(|v| v.parse().unwrap_or(0)).collect();
    let at = |i: usize| f.get(i).copied().unwrap_or(0);
    Some((at(0) + at(1) + at(2) + at(5) + at(6), at(3) + at(4)))
}

/// `200000 100000` is two cores; `max` is no limit.
fn quota_cores(cpu_max: &str) -> Option<f64> {
    let (quota, period) = cpu_max.trim().split_once(' ')?;
    Some(quota.parse::<f64>().ok()? / period.parse::<f64>().ok()?).filter(|c| *c > 0.0)
}

fn cgroup_share(used_usec: u64, secs: f64, cores: f64) -> f32 {
    if secs <= 0.0 { 0.0 } else { (used_usec as f64 / 1e6 / secs / cores * 100.0).min(100.0) as f32 }
}

/// What the machine is, according to systemd. `None` where it cannot say, as in the
/// Docker image, which has no systemd and watches the host it runs on.
/// A Proxmox node is told by its tools, so that adding a host needs no type picked.
fn detected_kind() -> Option<HostKind> {
    let out = Command::new("systemd-detect-virt").output().ok()?;
    let kind = kind_of_virt(String::from_utf8_lossy(&out.stdout).trim())?;
    let pve = kind != HostKind::Lxc && std::path::Path::new("/usr/bin/pveversion").exists();
    Some(if pve { HostKind::Proxmox } else { kind })
}

fn kind_of_virt(virt: &str) -> Option<HostKind> {
    match virt {
        "" | "docker" | "podman" | "rkt" | "wsl" | "proot" | "pouch" | "openvz" | "systemd-nspawn" => None,
        "none" => Some(HostKind::Physical),
        "lxc" | "lxc-libvirt" => Some(HostKind::Lxc),
        _ => Some(HostKind::Vm), // kvm, qemu, vmware, microsoft, xen and the like
    }
}

/// A container, a VM and a physical machine can be told apart by looking, which beats
/// what was picked at install. Proxmox is a role and a VPS a rental, usually a VM but
/// sometimes a container: nothing on the machine says so, and the pick stands.
fn effective_kind(picked: HostKind, detected: Option<HostKind>) -> HostKind {
    match picked {
        HostKind::Proxmox | HostKind::Vps => picked,
        _ => detected.unwrap_or(picked),
    }
}

/// `Some(new)` when it differs from the last value sent.
fn changed<T: Clone + PartialEq>(last: &mut Option<T>, new: Option<T>) -> Option<T> {
    match new {
        Some(v) if last.as_ref() != Some(&v) => {
            *last = Some(v.clone());
            Some(v)
        }
        _ => None,
    }
}

fn is_physical_nic(name: &str) -> bool {
    !["lo", "docker", "veth", "br-", "virbr", "tap", "fwbr", "fwpr", "fwln", "utun", "awdl", "llw", "bridge", "anpi", "gif", "stf"]
        .iter()
        .any(|p| name.starts_with(p))
}

/// Tunnels, told apart by their usual interface names.
fn vpn_kind(name: &str) -> Option<&'static str> {
    // Digits matter here: `wlan0` starts like nothing below, `tunl0` is the kernel's idle IPIP device.
    let numbered = |p: &str| name.strip_prefix(p).is_some_and(|n| n.starts_with(|c: char| c.is_ascii_digit()));
    match () {
        _ if name.starts_with("tailscale") => Some("Tailscale"),
        _ if numbered("wt") => Some("NetBird"),
        _ if name.starts_with("wg") => Some("WireGuard"),
        _ if numbered("tun") => Some("OpenVPN"),
        _ if name.starts_with("zt") => Some("ZeroTier"),
        _ if numbered("ipsec") || numbered("vti") || name.starts_with("xfrm") => Some("IPsec"),
        _ => None,
    }
}

/// A renamed interface still gives itself away by its address.
fn tunnel(name: &str, data: &NetworkData) -> Option<&'static str> {
    vpn_kind(name).or(data.ip_networks().iter().any(|n| is_vpn_ip(&n.addr.to_string())).then_some("Mesh VPN"))
}

/// Tunnels ride on the LAN: counting them would count their traffic twice.
fn is_lan_nic(name: &str, data: &NetworkData) -> bool {
    is_physical_nic(name) && tunnel(name, data).is_none()
}

fn primary_ip(nets: &Networks) -> String {
    nets.iter()
        .filter(|(n, d)| is_lan_nic(&n.to_string_lossy(), d))
        .flat_map(|(_, d)| d.ip_networks())
        .map(|ip| ip.addr)
        .find(|ip| ip.is_ipv4() && !ip.is_loopback() && !ip.is_unspecified() && !is_vpn_ip(&ip.to_string()))
        .map_or(String::new(), |ip| ip.to_string())
}

fn vpn_links(nets: &Networks, secs: f64) -> Vec<VpnLink> {
    let mut links: Vec<VpnLink> = nets
        .iter()
        .filter_map(|(name, d)| {
            let name = name.to_string_lossy();
            let ip = d.ip_networks().iter().map(|n| n.addr).filter(|a| !a.is_loopback()).min_by_key(|a| a.is_ipv6()).map_or(String::new(), |a| a.to_string());
            Some(VpnLink {
                kind: tunnel(&name, d)?.into(),
                iface: name.into(),
                up: !ip.is_empty(),
                ip,
                rx_bps: (d.received() as f64 / secs) as u64,
                tx_bps: (d.transmitted() as f64 / secs) as u64,
                seen: 0,
            })
        })
        .collect();
    links.sort_by(|a, b| a.iface.cmp(&b.iface));
    links
}

fn real_disks(disks: &Disks) -> Vec<Disk> {
    let mut seen = std::collections::HashSet::new();
    disks
        .iter()
        .filter(|d| {
            let fs = d.file_system().to_string_lossy();
            d.total_space() > 0
                && !["tmpfs", "overlay", "squashfs", "devtmpfs", "ramfs", "nsfs"].contains(&fs.as_ref())
                && seen.insert(d.name().to_owned()) // bind mounts repeat a device
        })
        .map(|d| {
            let (used, total) = df(d.mount_point()).unwrap_or((d.total_space() - d.available_space(), d.total_space()));
            Disk {
            mount: d.mount_point().to_string_lossy().into(),
            used,
            total,
            fs: d.file_system().to_string_lossy().into(),
            device: d.name().to_string_lossy().into(),
        }})
        .collect()
}

/// `(used, size)` as `df` counts them: the blocks reserved for root are neither used nor
/// usable, so an empty disk reads 0 % and a full one 100 %, as `df` shows.
fn df(mount: &std::path::Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(mount.as_os_str().as_bytes()).ok()?;
    let mut st = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: a valid C string and a buffer statvfs fills on success.
    if unsafe { libc::statvfs(path.as_ptr(), st.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: filled, statvfs returned 0.
    let st = unsafe { st.assume_init() };
    Some(df_space(u64::from(st.f_blocks), u64::from(st.f_bfree), u64::from(st.f_bavail), u64::from(st.f_frsize)))
}

fn df_space(blocks: u64, free: u64, avail: u64, frsize: u64) -> (u64, u64) {
    let used = blocks.saturating_sub(free) * frsize;
    (used, used + avail * frsize)
}

/// What the ZFS ARC would give back under pressure: the kernel counts it as used, though it
/// is a cache like the page cache. Proxmox hosts on ZFS read far fuller than they are without it.
fn arc_shrinkable() -> u64 {
    std::fs::read_to_string("/proc/spl/kstat/zfs/arcstats").map_or(0, |s| arc_from(&s))
}

fn arc_from(arcstats: &str) -> u64 {
    let get = |name: &str| arcstats.lines().find_map(|l| { let f: Vec<&str> = l.split_whitespace().collect(); (f.first() == Some(&name)).then(|| f.get(2)?.parse::<u64>().ok()).flatten() }).unwrap_or(0);
    get("size").saturating_sub(get("c_min"))
}

/// In a container, its cgroup's memory without the file cache it can drop, as Proxmox and
/// `docker stats` count it, out of its limit. `None` without cgroup v2.
fn cgroup_memory(host_total: u64) -> Option<(u64, u64)> {
    let current: u64 = std::fs::read_to_string("/sys/fs/cgroup/memory.current").ok()?.trim().parse().ok()?;
    let stat = std::fs::read_to_string("/sys/fs/cgroup/memory.stat").unwrap_or_default();
    let limit = std::fs::read_to_string("/sys/fs/cgroup/memory.max").ok().and_then(|m| m.trim().parse::<u64>().ok());
    Some(cgroup_used(current, &stat, limit.map_or(host_total, |l| l.min(host_total))))
}

fn cgroup_used(current: u64, stat: &str, total: u64) -> (u64, u64) {
    let inactive = stat.lines().find_map(|l| l.strip_prefix("inactive_file ")).and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(0);
    (current.saturating_sub(inactive).min(total), total)
}

/// More than this many running containers are listed without figures: each costs one request.
const MAX_STATS: usize = 60;

/// Containers with what the running ones use. CPU needs two readings, so the first is 0.
fn docker_containers(before: &mut HashMap<String, (u64, u64)>, digests: &mut Digests) -> Option<Vec<Container>> {
    let body = docker_get("/containers/json?all=1")?;
    let mut list = parse_containers(&body)?;
    let used = image_ids(&body);
    // The images are only listed when one was pulled or built since the last time.
    if used.iter().any(|(_, id)| !digests.contains_key(id)) {
        let mut known = docker_get("/images/json").map(|b| parse_digests(&b)).unwrap_or_default();
        *digests = used.iter().map(|(_, id)| (id.clone(), known.remove(id).unwrap_or_default())).collect();
    }
    for c in &mut list {
        c.digest = used.iter().find(|(id, _)| *id == c.id).and_then(|(_, image)| digest_of(&c.image, digests.get(image)?)).unwrap_or_default();
    }
    let mut now = HashMap::new();
    for c in list.iter_mut().filter(|c| c.state == "running").take(MAX_STATS) {
        let Some(s) = docker_get(&format!("/containers/{}/stats?stream=false&one-shot=true", c.id)).and_then(|b| parse_stats(&b)) else { continue };
        (c.mem_used, c.mem_limit) = (s.mem_used, s.mem_limit);
        if let Some(&(total, system)) = before.get(&c.id) {
            c.cpu_pct = cpu_share(s.cpu_total.saturating_sub(total), s.system.saturating_sub(system), s.cpus);
        }
        now.insert(c.id.clone(), (s.cpu_total, s.system));
    }
    *before = now;
    Some(list)
}

/// `repository@sha256:…` of each image, by image ID.
type Digests = HashMap<String, Vec<String>>;

/// `(container, image)` IDs.
fn image_ids(containers: &str) -> Vec<(String, String)> {
    let json: Vec<serde_json::Value> = serde_json::from_str(containers).unwrap_or_default();
    json.iter().filter_map(|c| Some((c["Id"].as_str()?.chars().take(12).collect(), c["ImageID"].as_str()?.to_string()))).collect()
}

fn parse_digests(images: &str) -> Digests {
    let json: Vec<serde_json::Value> = serde_json::from_str(images).unwrap_or_default();
    json.iter().filter_map(|i| Some((i["Id"].as_str()?.to_string(), i["RepoDigests"].as_array()?.iter().filter_map(|d| d.as_str().map(String::from)).collect()))).collect()
}

/// One image can come from several repositories: the digest is the one of `image`'s own.
fn digest_of(image: &str, digests: &[String]) -> Option<String> {
    let repo = image.rsplit_once(':').filter(|(_, tag)| !tag.contains('/')).map_or(image, |(r, _)| r);
    digests.iter().find_map(|d| d.split_once('@').filter(|(r, _)| *r == repo).map(|(_, digest)| digest.to_string()))
}

struct Stats {
    cpu_total: u64,
    system: u64,
    cpus: u64,
    mem_used: u64,
    mem_limit: u64,
}

fn parse_stats(body: &str) -> Option<Stats> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let n = |x: &serde_json::Value| x.as_u64().unwrap_or(0);
    let m = &v["memory_stats"];
    // The page cache is not memory the container needs: `docker stats` leaves it out too.
    let cache = n(&m["stats"]["inactive_file"]).max(n(&m["stats"]["cache"]));
    Some(Stats {
        cpu_total: n(&v["cpu_stats"]["cpu_usage"]["total_usage"]),
        system: n(&v["cpu_stats"]["system_cpu_usage"]),
        cpus: n(&v["cpu_stats"]["online_cpus"]).max(1),
        mem_used: n(&m["usage"]).saturating_sub(cache),
        mem_limit: n(&m["limit"]),
    })
}

fn cpu_share(used: u64, system: u64, cpus: u64) -> f32 {
    if system == 0 { 0.0 } else { (used as f64 / system as f64 * cpus as f64 * 100.0) as f32 }
}

/// Body of a GET on the Docker API, `None` without Docker.
pub(crate) fn docker_get(path: &str) -> Option<String> {
    Some(String::from_utf8_lossy(&docker_call("GET", path)?.1).into_owned())
}

/// `(status, body)` of a call on the Docker socket, `None` without Docker.
pub(crate) fn docker_call(method: &str, path: &str) -> Option<(u16, Vec<u8>)> {
    let mut s = UnixStream::connect("/var/run/docker.sock").ok()?;
    s.set_read_timeout(Some(Duration::from_secs(30))).ok()?;
    // HTTP/1.0 so the daemon closes the connection and never answers chunked.
    s.write_all(format!("{method} {path} HTTP/1.0\r\nContent-Length: 0\r\n\r\n").as_bytes()).ok()?;
    let mut buf = vec![];
    s.read_to_end(&mut buf).ok()?;
    let at = buf.windows(4).position(|w| w == b"\r\n\r\n")?;
    let status = String::from_utf8_lossy(&buf[..at]).lines().next()?.split(' ').nth(1)?.parse().ok()?;
    Some((status, buf[at + 4..].to_vec()))
}

/// Logs of a container without a terminal come as frames: stream, 3 zero bytes, length, text.
pub(crate) fn unframe(raw: &[u8]) -> String {
    let (mut out, mut i) = (vec![], 0);
    while i + 8 <= raw.len() && raw[i] <= 2 && raw[i + 1..i + 4] == [0, 0, 0] {
        let end = (i + 8 + u32::from_be_bytes([raw[i + 4], raw[i + 5], raw[i + 6], raw[i + 7]]) as usize).min(raw.len());
        out.extend_from_slice(&raw[i + 8..end]);
        i = end;
    }
    String::from_utf8_lossy(if i == 0 { raw } else { &out }).into_owned()
}

fn parse_containers(body: &str) -> Option<Vec<Container>> {
    let json: serde_json::Value = serde_json::from_str(body).ok()?;
    let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_string();
    let mut out: Vec<Container> = json
        .as_array()?
        .iter()
        .map(|c| Container {
            name: c["Names"][0].as_str().unwrap_or_default().trim_start_matches('/').to_string(),
            image: text(&c["Image"]),
            state: text(&c["State"]),
            status: text(&c["Status"]),
            id: text(&c["Id"]).chars().take(12).collect(),
            ..Container::default()
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Some(out)
}

/// Everything from info up since the last call, for someone watching this host.
pub fn live_lines() -> Vec<String> {
    journal("info", "200", LIVE_CURSOR)
}

/// The next live view starts from the latest lines, not from where this one stopped.
pub fn forget_live_logs() {
    let _ = std::fs::remove_file(LIVE_CURSOR);
}

/// New journal entries since the last call. The cursor sits in tmpfs, so the agent
/// adds no disk writes of its own.
// shortcut: journald only, add a syslog file tailer if non-systemd hosts matter.
fn journal(priority: &str, limit: &str, cursor: &str) -> Vec<String> {
    let cursor = format!("--cursor-file={cursor}");
    let fields = "--output-fields=PRIORITY,MESSAGE,SYSLOG_IDENTIFIER,_SYSTEMD_UNIT";
    let args = ["-p", priority, "-o", "json", fields, "-q", "--no-pager", "-n", limit, cursor.as_str()];
    let Ok(out) = Command::new("journalctl").args(args).output() else { return vec![] };
    out.stdout.split(|&b| b == b'\n').filter_map(log_line).collect()
}

/// One journal entry as `<epoch seconds> <<priority>> <service>: <message>`, on one line.
fn log_line(entry: &[u8]) -> Option<String> {
    let e: serde_json::Value = serde_json::from_slice(entry).ok()?;
    let secs = e["__REALTIME_TIMESTAMP"].as_str()?.parse::<u64>().ok()? / 1_000_000;
    let message = match &e["MESSAGE"] {
        serde_json::Value::String(s) => s.clone(),
        // journald stores a message that is not valid UTF-8 as an array of bytes.
        serde_json::Value::Array(bytes) => String::from_utf8_lossy(&bytes.iter().filter_map(|b| b.as_u64()).map(|b| b as u8).collect::<Vec<_>>()).into_owned(),
        _ => return None,
    };
    let service = e["SYSLOG_IDENTIFIER"].as_str().or(e["_SYSTEMD_UNIT"].as_str().map(|u| u.trim_end_matches(".service"))).unwrap_or("system");
    let priority = e["PRIORITY"].as_str().unwrap_or("4");
    let line = format!("{secs} <{priority}> {service}: {}", message.split_whitespace().collect::<Vec<_>>().join(" "));
    Some(line.chars().take(MAX_LOG_LINE).collect())
}

#[cfg(test)]
mod tests {
    #[test]
    fn space_ram_and_arc_are_counted_like_df_and_free() {
        // 100 blocks, 30 free of which 25 usable by anyone: 70 used out of 95 usable.
        assert_eq!(super::df_space(100, 30, 25, 4096), (70 * 4096, 95 * 4096));
        let arc = "name type data\nc_min 4 1000\nsize 4 5000\nc 4 8000\n";
        assert_eq!(super::arc_from(arc), 4000);
        assert_eq!(super::arc_from("size 4 500\nc_min 4 1000\n"), 0);
        assert_eq!(super::cgroup_used(900, "anon 300\ninactive_file 400\nactive_file 200\n", 1000), (500, 1000));
    }

    #[test]
    fn disk_rates_come_from_whole_disks() {
        for (d, whole) in [("sda", true), ("sda1", false), ("nvme0n1", true), ("nvme0n1p2", false), ("dm-0", false), ("loop3", false), ("zd16", false), ("mmcblk0", true), ("mmcblk0p1", false), ("vdb", true)] {
            assert_eq!(super::whole_disk(d), whole, "{d}");
        }
        let before = super::diskstats("   8       0 sda 10 0 100 0 20 0 200 0 0 1000 0\n   8       1 sda1 1 0 1 0 1 0 1 0 0 1 0\n");
        let now = super::diskstats("   8       0 sda 10 0 300 0 20 0 1200 0 0 1500 0\n");
        let r = super::disk_rates(&before, &now, 10.0);
        assert_eq!(r.len(), 1);
        assert_eq!((r[0].read_bps, r[0].write_bps, r[0].busy_pct), (20 * 512, 100 * 512, 5.0));
    }

    #[test]
    fn steal_is_not_counted_as_cpu_use() {
        // user nice system idle iowait irq softirq steal guest guest_nice
        assert_eq!(super::cpu_times("cpu  100 5 50 1000 20 3 2 400 30 0"), Some((160, 1020)));
        assert_eq!(super::cpu_times("cpu0 1 2 3"), None);
    }

    use super::*;

    #[test]
    fn journal_entries_become_one_short_line() {
        let entry = br#"{"__REALTIME_TIMESTAMP":"1793000000123456","PRIORITY":"3","SYSLOG_IDENTIFIER":"sshd","MESSAGE":"bad  key\n  from 10.0.0.2"}"#;
        assert_eq!(log_line(entry).unwrap(), "1793000000 <3> sshd: bad key from 10.0.0.2");
        let bytes = br#"{"__REALTIME_TIMESTAMP":"1793000000000000","_SYSTEMD_UNIT":"nginx.service","MESSAGE":[104,105,255]}"#;
        assert_eq!(log_line(bytes).unwrap(), "1793000000 <4> nginx: hi\u{fffd}");
        let long = format!(r#"{{"__REALTIME_TIMESTAMP":"1000000","MESSAGE":"{}"}}"#, "x".repeat(900));
        assert_eq!(log_line(long.as_bytes()).unwrap().chars().count(), MAX_LOG_LINE);
        assert!(log_line(b"").is_none());
        assert!(log_line(br#"{"__REALTIME_TIMESTAMP":"1000000","MESSAGE":null}"#).is_none());
    }

    #[test]
    fn a_container_cpu_is_a_share_of_the_cores_it_may_use() {
        assert_eq!((quota_cores("200000 100000\n"), quota_cores("max 100000\n"), quota_cores("")), (Some(2.0), None, None));
        assert_eq!(cgroup_share(3_000_000, 30.0, 1.0), 10.0);
        assert_eq!(cgroup_share(3_000_000, 30.0, 2.0), 5.0);
        assert_eq!((cgroup_share(90_000_000, 30.0, 1.0), cgroup_share(5, 0.0, 1.0)), (100.0, 0.0));
    }

    #[test]
    fn container_figures_leave_the_page_cache_out_and_cpu_is_a_share_of_a_core() {
        let body = r#"{"cpu_stats":{"cpu_usage":{"total_usage":500},"system_cpu_usage":4000,"online_cpus":4},
            "memory_stats":{"usage":1000,"limit":8000,"stats":{"inactive_file":300}}}"#;
        let s = parse_stats(body).unwrap();
        assert_eq!((s.mem_used, s.mem_limit, s.cpus), (700, 8000, 4));
        // Half of the system time on 4 cores is two cores.
        assert_eq!(cpu_share(2000, 4000, 4), 200.0);
        assert_eq!(cpu_share(10, 0, 4), 0.0);
        assert!(parse_stats("nope").is_none());
    }

    #[test]
    fn log_frames_lose_their_headers() {
        let framed = [&[1u8, 0, 0, 0, 0, 0, 0, 3][..], b"a\nb", &[2, 0, 0, 0, 0, 0, 0, 2], b"c\n"].concat();
        assert_eq!(unframe(&framed), "a\nbc\n");
        assert_eq!(unframe(b"plain tty output"), "plain tty output");
    }

    #[test]
    fn containers_parse_sorted_and_trimmed() {
        let body = r#"[{"Names":["/web"],"Image":"nginx","State":"running","Status":"Up 2 hours"},
                       {"Names":["/db"],"Image":"pg","State":"exited","Status":"Exited (0)"}]"#;
        let c = parse_containers(body).unwrap();
        assert_eq!((c[0].name.as_str(), c[0].state.as_str()), ("db", "exited"));
        assert_eq!(c[1].image, "nginx");
        assert!(parse_containers("nope").is_none());
    }

    #[test]
    fn a_container_gets_the_digest_its_image_was_pulled_by() {
        let d = parse_digests(r#"[{"Id":"sha256:1","RepoDigests":["nginx@sha256:a","ghcr.io/x/nginx@sha256:b"]},{"Id":"sha256:2","RepoDigests":null}]"#);
        assert_eq!(digest_of("nginx:1.27", &d["sha256:1"]).as_deref(), Some("sha256:a"));
        assert_eq!(digest_of("ghcr.io/x/nginx", &d["sha256:1"]).as_deref(), Some("sha256:b"));
        assert_eq!(digest_of("localhost:5000/nginx", &d["sha256:1"]), None);
        assert!(!d.contains_key("sha256:2"), "built here");
        assert_eq!(image_ids(r#"[{"Id":"0123456789abcdef","ImageID":"sha256:1"}]"#), [("0123456789ab".to_string(), "sha256:1".to_string())]);
    }

    #[test]
    fn change_detection_only_reports_differences() {
        let mut last = None;
        assert_eq!(changed(&mut last, Some(1)), Some(1));
        assert_eq!(changed(&mut last, Some(1)), None);
        assert_eq!(changed(&mut last, None), None);
        assert_eq!(changed(&mut last, Some(2)), Some(2));
    }

    #[test]
    fn nic_filter_skips_virtual_interfaces() {
        assert!(is_physical_nic("eth0") && is_physical_nic("enp3s0") && is_physical_nic("vmbr0"));
        assert!(!is_physical_nic("veth12ab") && !is_physical_nic("docker0") && !is_physical_nic("lo"));
    }

    #[test]
    fn tunnels_are_named_and_lookalikes_are_not() {
        let kind = |n: &str| vpn_kind(n);
        assert_eq!((kind("tailscale0"), kind("wt0"), kind("wg0"), kind("wg-home"), kind("tun1")), (Some("Tailscale"), Some("NetBird"), Some("WireGuard"), Some("WireGuard"), Some("OpenVPN")));
        assert_eq!((kind("ztabcd12"), kind("ipsec0"), kind("xfrm1")), (Some("ZeroTier"), Some("IPsec"), Some("IPsec")));
        for lan in ["eth0", "enp3s0", "wlan0", "wlp2s0", "vmbr0", "tunl0", "wtf0"] {
            assert_eq!(kind(lan), None, "{lan}");
        }
    }

    #[test]
    fn the_machine_decides_between_container_vm_and_physical() {
        use HostKind::*;
        assert_eq!(["lxc", "lxc-libvirt", "kvm", "vmware", "none", "docker", ""].map(kind_of_virt), [Some(Lxc), Some(Lxc), Some(Vm), Some(Vm), Some(Physical), None, None]);
        assert_eq!(effective_kind(Vm, Some(Lxc)), Lxc, "the installer used to say vm inside containers");
        assert_eq!(effective_kind(Physical, Some(Vm)), Vm);
        assert_eq!(effective_kind(Vm, Some(Physical)), Physical);
        assert_eq!(effective_kind(Physical, None), Physical);
    }

    #[test]
    fn a_role_or_a_rental_cannot_be_detected_and_stays_as_picked() {
        use HostKind::*;
        assert_eq!(effective_kind(Vps, Some(Vm)), Vps);
        assert_eq!(effective_kind(Vps, Some(Lxc)), Vps);
        assert_eq!(effective_kind(Vps, Some(Physical)), Vps, "a provider can hide its hypervisor");
        assert_eq!(effective_kind(Proxmox, Some(Vm)), Proxmox, "nested Proxmox");
        assert_eq!(effective_kind(Vm, Some(Proxmox)), Proxmox, "added without a type, found by its tools");
    }

    #[test]
    fn failed_report_keeps_logs_within_the_cap() {
        let mut c = Collector::new().unwrap();
        c.pending_logs = vec!["new".into()];
        c.restore(Report { logs: vec!["old".into(); MAX_LOG_BACKLOG], ..Report::default() });
        assert_eq!(c.pending_logs.len(), MAX_LOG_BACKLOG);
        assert_eq!(c.pending_logs.last().unwrap(), "new");
    }
}
