//! Wire protocol between `nyx-agent` and `nyx-monitor`.
//!
//! The agent pushes a [`Report`] over HTTP(S) and receives a [`Reply`] carrying
//! any queued [`Command`]s. The agent never opens a listening port. Optional
//! fields are `None` when the agent has nothing new, which keeps reports small.

pub mod prom;
pub mod relay;
pub mod totp;
pub mod ups;

use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// How the agent is deployed. Can be changed live with [`Action::SetKind`].
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum HostKind {
    #[default]
    Vm,
    Physical,
    Proxmox,
    Vps,
    Lxc,
}

impl HostKind {
    /// SMART is mandatory on bare metal and meaningless inside a VM or a container.
    pub fn has_physical_disks(self) -> bool {
        matches!(self, Self::Physical | Self::Proxmox)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Vm => "vm",
            Self::Physical => "physical",
            Self::Proxmox => "proxmox",
            Self::Vps => "vps",
            Self::Lxc => "lxc",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "vm" => Self::Vm,
            "physical" => Self::Physical,
            "proxmox" => Self::Proxmox,
            "vps" => Self::Vps,
            "lxc" => Self::Lxc,
            _ => return None,
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Report {
    pub agent_version: String,
    pub hostname: String,
    pub os: String,
    pub kernel: String,
    pub arch: String,
    pub ip: String,
    pub kind: HostKind,
    pub ct_autoinstall: bool,
    /// Servers the agent resolves the monitor with; empty means the system's.
    #[serde(default)]
    pub dns: Vec<String>,
    pub uptime_s: u64,
    pub cpu_pct: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
    pub net_rx_bps: u64,
    pub net_tx_bps: u64,
    pub disks: Vec<Disk>,
    pub temp_c: Option<f32>,
    pub containers: Option<Vec<Container>>,
    pub smart: Option<Vec<SmartDisk>>,
    pub updates: Option<Vec<PackageUpdate>>,
    pub guests: Option<Vec<Guest>>,
    pub logs: Vec<String>,
    pub results: Vec<CommandResult>,
    /// The system update running now. Absent from older agents.
    pub progress: Option<Progress>,
    /// A restart is needed to run what is installed. False from older agents.
    #[serde(default)]
    pub reboot_required: bool,
    /// What waits for the restart: package names, and `kernel` for a newer kernel installed
    /// than the one running. Empty when unknown or from older agents.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reboot_for: Vec<String>,
    /// Tunnels of this host. Empty from older agents.
    #[serde(default)]
    pub vpn: Vec<VpnLink>,
    /// Sent when it changed. Absent from older agents.
    #[serde(default)]
    pub firewall: Option<Firewall>,
    /// Package sources, sent when they changed. Absent from older agents.
    #[serde(default)]
    pub repos: Option<Vec<RepoFile>>,
    /// Loaded systemd services, sent when they changed. Absent from older agents and
    /// from hosts without systemd.
    #[serde(default)]
    pub services: Option<Vec<Service>>,
    /// ZFS pools, Linux software RAID and Btrfs file systems, sent when they changed. The three
    /// below are absent from older agents.
    #[serde(default)]
    pub pools: Option<Vec<Pool>>,
    /// UPSes of the NUT server on this host.
    #[serde(default)]
    pub ups: Option<Vec<Ups>>,
    #[serde(default)]
    pub gpus: Option<Vec<Gpu>>,
    /// Load average over 1, 5 and 15 minutes, and the CPUs it compares to. The fields to the
    /// end are absent from older agents.
    #[serde(default)]
    pub load: [f32; 3],
    #[serde(default)]
    pub cpus: u32,
    /// CPU time spent waiting for disks, and taken by the hypervisor for other machines.
    #[serde(default)]
    pub iowait_pct: f32,
    #[serde(default)]
    pub steal_pct: f32,
    /// What is left in the machine's own battery. Absent without one.
    #[serde(default)]
    pub battery_pct: Option<f32>,
    #[serde(default)]
    pub cpu_model: String,
    /// Each temperature with its chip and label, single cores left out.
    #[serde(default)]
    pub sensors: Vec<Sensor>,
    /// TCP connections in use, then those closing.
    #[serde(default)]
    pub tcp: [u32; 2],
    /// Traffic of each network interface the totals count.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nics: Vec<Nic>,
    /// What each whole disk reads and writes, from `/proc/diskstats`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub disk_io: Vec<DiskIo>,
    /// The ZFS cache and file systems, sent when they changed.
    #[serde(default)]
    pub zfs: Option<Zfs>,
    /// What the TrueNAS middleware alone knows, sent when it changed.
    #[serde(default)]
    pub truenas: Option<TrueNas>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fans: Vec<Fan>,
    /// What this host asks a sudo password for, sent when it changed. Absent from agents that
    /// run as root, and where there is no systemd.
    #[serde(default)]
    pub sudo: Option<Sudo>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Fan {
    pub name: String,
    /// 0 for one that stands still.
    pub rpm: u32,
}

/// How a browser gets an important action past the root part of an agent: it seals a name, a
/// password and the action for `key`, and the monitor carries the box without being able to open it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Sudo {
    /// Public P-256 key of the host, an uncompressed point in hex.
    pub key: String,
    /// The types of [`Action`] that take a password.
    pub asks: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Nic {
    pub name: String,
    pub rx_bps: u64,
    pub tx_bps: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Sensor {
    pub name: String,
    pub temp_c: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct DiskIo {
    /// `sda`, `nvme0n1`…
    pub device: String,
    pub read_bps: u64,
    pub write_bps: u64,
    /// Share of the time the disk was busy, as `iostat` counts `%util`.
    pub busy_pct: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Zfs {
    /// Bytes the ARC holds now, and the most it may hold.
    pub arc_size: u64,
    pub arc_max: u64,
    /// Reads the ARC answered, and those it sent to the disks, since boot.
    pub arc_hits: u64,
    pub arc_misses: u64,
    pub datasets: Vec<Dataset>,
}

/// A ZFS file system or volume, as `zfs list` gives it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Dataset {
    pub name: String,
    /// `filesystem` or `volume`.
    pub kind: String,
    pub used: u64,
    pub avail: u64,
    /// What this dataset holds alone, without its children and snapshots.
    pub refer: u64,
    pub compress_ratio: f32,
    /// 0 without a quota.
    pub quota: u64,
    pub mount: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TrueNas {
    /// Such as `25.04.2`.
    pub version: String,
    /// Alerts TrueNAS shows, not dismissed.
    pub alerts: Vec<NasAlert>,
    /// Replication, snapshot and cloud sync tasks, with their last state.
    pub tasks: Vec<NasTask>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct NasAlert {
    /// TrueNAS's level: `INFO`, `NOTICE`, `WARNING`, `ERROR`, `CRITICAL`, `ALERT` or `EMERGENCY`.
    pub level: String,
    /// The alert's class, such as `ZpoolCapacityWarning`.
    pub klass: String,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct NasTask {
    /// `replication`, `snapshot` or `cloudsync`.
    pub kind: String,
    pub name: String,
    pub enabled: bool,
    /// `SUCCESS`, `FINISHED`, `RUNNING`, `PENDING`, `ERROR`, `FAILED`…; empty before its first run.
    pub state: String,
    /// Epoch seconds of the last run, 0 if unknown.
    pub last_run: i64,
    pub error: String,
}

/// Disks working as one, which can lose a member while each survivor still passes SMART.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Pool {
    /// `tank`, `md0`, or the mount point of a Btrfs file system.
    pub name: String,
    /// `zfs`, `raid` or `btrfs`.
    pub kind: String,
    /// In the words of its tool: `ONLINE`, `DEGRADED`, `raid1 [2/1]`…
    pub state: String,
    pub health: Health,
    /// Why it is not healthy.
    pub reason: String,
    /// A scrub, resilver or rebuild running or last done, as its tool says it.
    pub activity: String,
    /// Size and space in use, in bytes; 0 where the tool does not say. The fields to the end
    /// are absent from older agents.
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub allocated: u64,
    /// ZFS free space fragmentation.
    #[serde(default)]
    pub frag_pct: Option<u8>,
    /// Read, write and checksum errors of its disks since the last clear.
    #[serde(default)]
    pub errors: u64,
}

/// A UPS, as `upsc` describes it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Ups {
    pub name: String,
    pub model: String,
    /// NUT's flags: `OL` on mains, `OB` on battery, `LB` low battery, `RB` replace battery…
    pub status: String,
    pub charge_pct: Option<f32>,
    pub runtime_s: Option<u64>,
    pub load_pct: Option<f32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Gpu {
    pub name: String,
    pub load_pct: Option<f32>,
    pub mem_used: u64,
    pub mem_total: u64,
    pub temp_c: Option<f32>,
    pub power_w: Option<f32>,
}

/// A systemd service, as `systemctl show` describes it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Service {
    /// Without `.service`.
    pub name: String,
    pub description: String,
    /// `active`, `inactive`, `failed`, `activating`, `deactivating` or `reloading`.
    pub active: String,
    /// What it does inside that state: `running`, `exited`, `dead`, `auto-restart`…
    pub sub: String,
    /// Whether it starts at boot: `enabled`, `disabled`, `static`, `masked`, `generated`…
    pub enabled: String,
    /// Epoch seconds it entered its current state; for a running one, when it started. 0 if unknown.
    pub since: i64,
    pub pid: u32,
    /// Bytes, 0 without memory accounting.
    pub mem: u64,
    /// Share of one core since the previous reading.
    pub cpu_pct: f32,
    /// Restarts by systemd since it was loaded.
    pub restarts: u32,
    /// `simple`, `oneshot`, `forking`, `notify`…
    pub kind: String,
    /// How its last run ended: `success`, `exit-code`, `signal`, `timeout`…
    pub result: String,
    /// The unit file.
    pub path: String,
}

/// Names systemd gives units: escaped ones keep their backslashes, and none starts with
/// a dash, which `systemctl` would read as an option.
pub fn unit_name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 256 && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.@:\\".contains(c))
}

/// A package source file: `/etc/apt/sources.list`, one in `/etc/apt/sources.list.d`
/// (`.list` or `.sources`), a mirror list those point to in `/etc/apt/mirrors`, as in
/// Debian's cloud images, or a dnf `.repo` in `/etc/yum.repos.d`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RepoFile {
    pub path: String,
    /// Empty in [`Action::Repos`]: delete the file.
    pub content: String,
}

impl RepoFile {
    /// Only these paths, so a command cannot write anywhere else as root.
    pub fn check(&self) -> Result<(), &'static str> {
        let ok_name = |name: &str, exts: &[&str]| {
            !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) && exts.iter().any(|e| name.len() > e.len() && name.ends_with(e))
        };
        let path_ok = self.path == "/etc/apt/sources.list"
            || self.path.strip_prefix("/etc/apt/sources.list.d/").is_some_and(|n| ok_name(n, &[".list", ".sources"]))
            || self.path.strip_prefix("/etc/apt/mirrors/").is_some_and(|n| ok_name(n, &[".list"]))
            || self.path.strip_prefix("/etc/yum.repos.d/").is_some_and(|n| ok_name(n, &[".repo"]));
        if !path_ok {
            return Err("a source file is /etc/apt/sources.list, a .list or .sources file in /etc/apt/sources.list.d, a .list file in /etc/apt/mirrors, or a .repo file in /etc/yum.repos.d");
        }
        if self.content.len() > 64 * 1024 || self.content.contains('\0') {
            return Err("a source file holds at most 64 KiB of text");
        }
        Ok(())
    }
}

/// The firewall of a host, as its own tool sees it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Firewall {
    /// `ufw`, `firewalld`, `nftables` or `iptables`. Empty: none found.
    pub backend: String,
    /// Filtering incoming traffic. ufw and firewalld can be installed and off.
    pub active: bool,
    /// Fate of incoming traffic no rule matches: `accept`, `drop` or `reject`.
    pub default_in: String,
    /// Incoming rules, in the order they apply.
    pub rules: Vec<FwRule>,
    /// Ports open to the network, to compare with the rules. Loopback is left out.
    pub listening: Vec<Listener>,
    /// The ruleset as `nft` prints it, as Nyx does not edit nftables.
    #[serde(default)]
    pub raw: String,
    /// Docker's `DOCKER-USER` chain exists: published ports bypass the host rules.
    #[serde(default)]
    pub docker: bool,
    /// What reloads the rules at boot: `ufw`, `firewalld`, `netfilter-persistent` or
    /// `iptables-services`. Empty: only the chains Nyx keeps come back.
    #[serde(default)]
    pub saved_by: String,
    /// The live iptables rules differ from the file loaded at boot.
    #[serde(default)]
    pub unsaved: bool,
    /// Package that would save iptables rules, when none does yet.
    #[serde(default)]
    pub installable: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct FwRule {
    /// `allow`, `deny`, `reject`, `limit`, or the target of anything else.
    /// Absent for `save` and `persist`, which carry no rule.
    #[serde(default)]
    pub action: String,
    /// `tcp`, `udp`, or empty for any.
    #[serde(default)]
    pub proto: String,
    /// `22`, `80,443`, `8000:8100`, a firewalld service name, or empty for any.
    #[serde(default)]
    pub port: String,
    /// Address or network, empty for anywhere.
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub iface: String,
    /// `4` or `6` when the rule only covers one of them.
    #[serde(default)]
    pub family: String,
    #[serde(default)]
    pub comment: String,
    /// iptables chain holding it. `DOCKER-USER` filters ports published by Docker.
    #[serde(default)]
    pub chain: String,
    /// The rule as its tool prints it, which is how it is found again to remove it.
    #[serde(default)]
    pub raw: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Listener {
    pub proto: String,
    pub port: u16,
    /// Addresses it listens on, `*` for all.
    pub addr: String,
    /// Program, or the container publishing the port.
    pub process: String,
    /// Published by Docker: only `DOCKER-USER` rules apply to it.
    #[serde(default)]
    pub docker: bool,
}

/// Add or remove one incoming rule.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FirewallChange {
    /// `add` or `delete` a rule, `save` the iptables rules for the next boot, or `persist`:
    /// install what saves them, then save.
    pub op: String,
    pub rule: FwRule,
}

impl FirewallChange {
    /// Trims what was typed, and reads the words that mean "everyone" as no source at
    /// all: `anywhere`, `any`, `all`, `partout`, `tout` and `*`.
    pub fn normalize(&mut self) {
        let r = &mut self.rule;
        r.port = r.port.trim().to_string();
        r.source = r.source.trim().to_string();
        if matches!(r.source.to_ascii_lowercase().as_str(), "anywhere" | "any" | "all" | "partout" | "tout" | "*") {
            r.source.clear();
        }
    }

    /// What an added rule may hold. Everything ends up as arguments of a root command.
    pub fn check(&self) -> Result<(), &'static str> {
        let r = &self.rule;
        match self.op.as_str() {
            "delete" => return if r.raw.is_empty() || r.raw.contains(['\n', '\0']) { Err("rule not found") } else { Ok(()) },
            "save" | "persist" => return Ok(()),
            "add" => {}
            _ => return Err("unknown operation"),
        }
        if !r.iface.is_empty() || !r.raw.is_empty() || !matches!(r.chain.as_str(), "" | "DOCKER-USER") {
            return Err("a new rule takes an action, a protocol, a port and a source, for the host or for Docker");
        }
        if !matches!(r.action.as_str(), "allow" | "deny" | "reject") {
            return Err("action must be allow, deny or reject");
        }
        if !matches!(r.proto.as_str(), "" | "tcp" | "udp") {
            return Err("protocol must be tcp or udp");
        }
        if !r.port.is_empty() && !port_ok(&r.port) {
            return Err("port must be a number from 1 to 65535, or a range such as 8000:8100");
        }
        if r.port.contains(':') && r.proto.is_empty() {
            return Err("a port range needs a protocol");
        }
        if r.port.is_empty() && r.source.is_empty() {
            return Err("give a port, a source or both");
        }
        if !r.source.is_empty() && !net_ok(&r.source) {
            return Err("source must be an IP address, a network such as 192.168.1.0/24, or anywhere");
        }
        if !r.comment.chars().all(|c| c.is_ascii_alphanumeric() || " -_.".contains(c)) || r.comment.len() > 64 {
            return Err("comment: letters, digits, spaces, - _ and . only");
        }
        Ok(())
    }
}

fn port_ok(p: &str) -> bool {
    let n = |s: &str| s.parse::<u16>().is_ok_and(|n| n > 0) && !s.starts_with('0');
    match p.split_once(':') {
        Some((a, b)) => n(a) && n(b) && a.parse::<u16>().ok() < b.parse::<u16>().ok(),
        None => n(p),
    }
}

fn net_ok(s: &str) -> bool {
    let (ip, prefix) = s.split_once('/').unwrap_or((s, ""));
    match ip.parse::<std::net::IpAddr>() {
        Ok(a) => prefix.is_empty() || prefix.parse::<u8>().is_ok_and(|p| p <= if a.is_ipv4() { 32 } else { 128 }),
        Err(_) => false,
    }
}

/// A VPN interface. Its address stays out of `ip`: it only means something inside the VPN.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct VpnLink {
    pub iface: String,
    /// `Tailscale`, `NetBird`, `WireGuard`, `OpenVPN`, `ZeroTier`, `IPsec` or `Mesh VPN`.
    pub kind: String,
    pub ip: String,
    /// The interface exists and holds an address.
    pub up: bool,
    pub rx_bps: u64,
    pub tx_bps: u64,
    /// Set by the monitor: when the tunnel was last up.
    #[serde(default)]
    pub seen: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Progress {
    pub pct: u8,
    pub step: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Disk {
    pub mount: String,
    pub used: u64,
    pub total: u64,
    /// File system type, such as ext4. Empty from older agents.
    #[serde(default)]
    pub fs: String,
    /// Backing device, such as /dev/sda1. Empty from older agents.
    #[serde(default)]
    pub device: String,
    /// 0 from older agents and file systems that count none, such as Btrfs.
    #[serde(default)]
    pub inodes_used: u64,
    #[serde(default)]
    pub inodes_total: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Container {
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    /// Short ID. The figures below are absent from older agents, and for stopped containers.
    #[serde(default)]
    pub id: String,
    /// Share of one core, so that 200 means two cores. Average since the previous report.
    #[serde(default)]
    pub cpu_pct: f32,
    #[serde(default)]
    pub mem_used: u64,
    /// Memory limit of the container, or the host's memory when it has none.
    #[serde(default)]
    pub mem_limit: u64,
    /// Digest the image was pulled by, `sha256:…`, to tell a newer one. Empty when built here.
    #[serde(default)]
    pub digest: String,
}

/// Names Docker accepts for a container.
pub fn container_name_ok(name: &str) -> bool {
    name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
}

/// An image reference as registries take it, `registry/repo:tag` or `repo@sha256:…`: never an
/// option or anything a shell would read.
pub fn oci_image_ok(image: &str) -> bool {
    image.len() <= 255 && image.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && image.chars().all(|c| c.is_ascii_alphanumeric() || "._-/:@".contains(c))
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Health {
    #[default]
    Ok,
    Warn,
    Crit,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SmartDisk {
    pub device: String,
    pub model: String,
    pub health: Health,
    /// Remaining endurance in percent, when the drive exposes it.
    pub life_left_pct: Option<u8>,
    pub temp_c: Option<i32>,
    pub power_on_hours: Option<u64>,
    pub reason: String,
    /// `NVMe`, `SSD` or `HDD`. This field and the ones below are absent from older agents.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub capacity: Option<u64>,
    #[serde(default)]
    pub bad_sectors: u64,
    #[serde(default)]
    pub power_cycles: Option<u64>,
    /// Lifetime writes, when the drive counts them.
    #[serde(default)]
    pub written_bytes: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PackageUpdate {
    pub name: String,
    pub version: String,
    pub security: bool,
    /// The CVEs the update fixes, as the distribution lists them: dnf's advisories, or the
    /// Debian or Ubuntu changelog entries newer than the installed version. Empty from older
    /// agents and for updates that name none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cves: Vec<String>,
    /// `critical`, `high`, `medium` or `low`: the advisory's severity with dnf, the upload's
    /// urgency in a Debian or Ubuntu changelog. Empty when unknown.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub severity: String,
}

/// A Proxmox guest seen by an agent of kind `proxmox`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Guest {
    pub vmid: u32,
    pub name: String,
    /// `lxc` or `qemu`.
    pub kind: String,
    pub status: String,
    pub node: String,
    /// Container started from an OCI image without an init: no agent can run in it.
    #[serde(default)]
    pub oci: bool,
    /// Figures Proxmox keeps for the guest, so that none of this needs an agent inside.
    /// Absent from older agents.
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub uptime_s: u64,
    #[serde(default)]
    pub cpu_pct: f32,
    #[serde(default)]
    pub mem_used: u64,
    #[serde(default)]
    pub mem_total: u64,
    #[serde(default)]
    pub disk_used: u64,
    #[serde(default)]
    pub disk_total: u64,
    #[serde(default)]
    pub rx_bps: u64,
    #[serde(default)]
    pub tx_bps: u64,
    /// Bytes since the guest started, which the two rates above come from.
    #[serde(skip)]
    pub net_in: u64,
    #[serde(skip)]
    pub net_out: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Reply {
    /// Seconds until the next report.
    pub interval_s: u64,
    /// The monitor lost its state (restart): resend all change-only data.
    pub resync: bool,
    /// A command this agent cannot read becomes [`Action::Unsupported`], so the rest of the
    /// reply, and the reports, go on when the monitor is newer than the agent.
    #[serde(deserialize_with = "lenient_commands")]
    pub commands: Vec<Command>,
    /// Someone is watching this host: send logs to `/agent/v1/logs` until told to stop.
    #[serde(default)]
    pub live_logs: bool,
    /// Addresses of the monitors that stand in for this one, which the agent keeps for when it
    /// is out of reach. Absent from the answers of a stand-in, which says nothing of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backups: Option<Vec<String>>,
}

/// Body of `/agent/v1/logs`. Same line format as [`Report::logs`].
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct LiveLogs {
    pub lines: Vec<String>,
}

/// Answer of `/agent/v1/logs`: `false` once nobody is watching any more.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct LiveReply {
    pub live: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Command {
    pub id: String,
    pub action: Action,
    /// A box sealed for the host, see [`Sudo`]. In memory until the next report, never stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sudo: Option<String>,
}

impl Command {
    pub fn new(id: String, action: Action) -> Self {
        Self { id, action, sudo: None }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    /// Change the deployment type without reinstalling.
    SetKind { kind: HostKind, ct_autoinstall: bool },
    /// Resolve the monitor through these servers, or the system's when empty.
    SetDns { servers: Vec<std::net::IpAddr> },
    /// Refresh the package index and report available updates.
    CheckUpdates,
    UpdateSystem,
    /// Remove packages nothing needs any more, old kernels included, and the download cache.
    CleanSystem,
    /// Replace the agent binary with the one served by the monitor.
    UpdateAgent,
    /// Undone by the agent when it cannot reach the monitor afterwards.
    Firewall(FirewallChange),
    /// Write these package source files, then refresh the index. Undone when it fails.
    Repos { files: Vec<RepoFile> },
    /// Proxmox host only: install the agent inside one of its containers with `pct`, so that
    /// the container reports for itself. The container reaches the monitor at the host's address.
    InstallInCt { vmid: u32, token: String, key: String },
    /// Proxmox host only: make one of its OCI application containers again from a newer
    /// pull of `image`, keeping its settings and mount points.
    UpdateOci { vmid: u32, image: String },
    /// `start`, `stop`, `restart` or `logs` of a Docker container.
    Container { op: String, name: String },
    /// `start`, `stop`, `restart`, `logs`, `status` or `cat` (its unit file) of a systemd service.
    Service { op: String, name: String },
    /// Stop the machine, its UPS being nearly empty.
    PowerOff,
    /// What an agent older than its monitor reads in place of a command it does not know.
    Unsupported,
}

fn lenient_commands<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Command>, D::Error> {
    let raw = Vec::<serde_json::Value>::deserialize(d)?;
    Ok(raw
        .into_iter()
        .map(|v| {
            serde_json::from_value(v.clone()).unwrap_or_else(|_| Command::new(v["id"].as_str().unwrap_or_default().into(), Action::Unsupported))
        })
        .collect())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CommandResult {
    pub id: String,
    pub ok: bool,
    /// Tail of the command output.
    pub output: String,
}

type HmacSha256 = Hmac<Sha256>;

fn mac(key: &str, ts: u64, payload: &[u8]) -> HmacSha256 {
    let mut m = HmacSha256::new_from_slice(key.as_bytes()).expect("HMAC accepts any key length");
    m.update(ts.to_string().as_bytes());
    m.update(b"\n");
    m.update(payload);
    m
}

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut m = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    m.update(data);
    m.finalize().into_bytes().to_vec()
}

/// Lowercase hex HMAC-SHA256 of `"{ts}\n{payload}"`. The key itself never travels.
pub fn sign(key: &str, ts: u64, payload: &[u8]) -> String {
    hex(&mac(key, ts, payload).finalize().into_bytes())
}

/// What the monitor signs of an answer, at the time of the request: the request's own
/// signature ties the answer to it.
pub fn reply_payload(request_sig: &str, body: &[u8]) -> Vec<u8> {
    [request_sig.as_bytes(), b"\n", body].concat()
}

/// Constant-time verification of a [`sign`] signature.
pub fn verify(key: &str, ts: u64, payload: &[u8], sig: &str) -> bool {
    match unhex(sig) {
        Some(bytes) => mac(key, ts, payload).verify_slice(&bytes).is_ok(),
        None => false,
    }
}

/// True for 100.64.0.0/10 (RFC 6598), where Tailscale and NetBird take their addresses.
/// Nothing outside the mesh can reach them, so they never describe where a host is.
pub fn is_vpn_ip(ip: &str) -> bool {
    ip.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64)
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_from_a_newer_monitor_still_reads() {
        let body = r#"{"interval_s":15,"resync":false,"future":1,"commands":[
            {"id":"a","action":{"type":"check_updates"}},
            {"id":"b","action":{"type":"reboot_into_the_future"}},
            {"id":"c","action":{"type":"set_kind","kind":"windows","ct_autoinstall":false}}]}"#;
        let r: Reply = serde_json::from_str(body).unwrap();
        assert_eq!(r.interval_s, 15);
        assert!(matches!(r.commands[0].action, Action::CheckUpdates));
        assert!(matches!((&r.commands[1].id[..], &r.commands[1].action), ("b", Action::Unsupported)));
        assert!(matches!((&r.commands[2].id[..], &r.commands[2].action), ("c", Action::Unsupported)));
    }

    #[test]
    fn a_change_of_repositories_survives_the_wire() {
        let files = vec![RepoFile { path: "/etc/apt/sources.list".into(), content: "deb http://x y main\n".into() }];
        let sent = serde_json::to_string(&Command::new("1".into(), Action::Repos { files: files.clone() })).unwrap();
        assert!(!sent.contains("sudo"), "older agents see no change");
        assert!(matches!(serde_json::from_str::<Command>(&sent).unwrap().action, Action::Repos { files: f } if f == files));
    }

    #[test]
    fn repo_files_stay_in_the_source_folders() {
        let f = |path: &str| RepoFile { path: path.into(), content: "deb http://x y main".into() }.check();
        for ok in ["/etc/apt/sources.list", "/etc/apt/sources.list.d/debian.sources", "/etc/apt/sources.list.d/docker.list", "/etc/apt/mirrors/debian.list", "/etc/yum.repos.d/epel.repo"] {
            assert!(f(ok).is_ok(), "{ok}");
        }
        for bad in ["/etc/passwd", "/etc/apt/sources.list.d/../../shadow.list", "/etc/apt/sources.list.d/.list", "/etc/apt/sources.list.d/x.repo", "/etc/apt/mirrors/../../shadow.list", "/etc/apt/mirrors/x.sources", "/etc/yum.repos.d/a/b.repo", "/etc/apt/sources.list.d/a b.list"] {
            assert!(f(bad).is_err(), "{bad}");
        }
        assert!(RepoFile { path: "/etc/apt/sources.list".into(), content: "a\0".into() }.check().is_err());
    }

    #[test]
    fn firewall_changes_only_take_plain_values() {
        let add = |action: &str, proto: &str, port: &str, source: &str| FirewallChange {
            op: "add".into(),
            rule: FwRule { action: action.into(), proto: proto.into(), port: port.into(), source: source.into(), ..FwRule::default() },
        }.check();
        assert!(add("allow", "tcp", "22", "").is_ok() && add("deny", "", "", "10.0.0.0/8").is_ok() && add("reject", "udp", "8000:8100", "fd00::1").is_ok());
        assert!(add("accept", "tcp", "22", "").is_err() && add("allow", "icmp", "22", "").is_err());
        assert!(add("allow", "tcp", "0", "").is_err() && add("allow", "tcp", "65536", "").is_err() && add("allow", "tcp", "9:8", "").is_err());
        assert!(add("allow", "", "8000:8100", "").is_err(), "ranges need a protocol");
        assert!(add("allow", "", "", "").is_err() && add("allow", "tcp", "22", "1.2.3.4/33").is_err() && add("allow", "tcp", "22", "-j ACCEPT").is_err());
        let del = |raw: &str| FirewallChange { op: "delete".into(), rule: FwRule { raw: raw.into(), ..FwRule::default() } }.check();
        assert!(del("-A INPUT -j ACCEPT").is_ok() && del("").is_err() && del("a\nb").is_err());
        let docker = |chain: &str| FirewallChange { op: "add".into(), rule: FwRule { action: "deny".into(), port: "8080".into(), chain: chain.into(), ..FwRule::default() } }.check();
        assert!(docker("DOCKER-USER").is_ok() && docker("FORWARD").is_err());
    }

    #[test]
    fn anywhere_is_no_source_at_all() {
        let mut c = |port: &str, source: &str| FirewallChange {
            op: "add".into(),
            rule: FwRule { action: "allow".into(), proto: "tcp".into(), port: port.into(), source: source.into(), ..FwRule::default() },
        };
        for word in ["anywhere", "ANYWHERE", " Anywhere ", "any", "all", "partout", "tout", "*"] {
            let mut change = c("443", word);
            change.normalize();
            assert_eq!(change.rule.source, "", "{word}");
            assert!(change.check().is_ok(), "{word}");
        }
        let mut space = c(" 22 ", " 192.168.1.0/24 ");
        space.normalize();
        assert_eq!((space.rule.port.as_str(), space.rule.source.as_str()), ("22", "192.168.1.0/24"));
        assert!(space.check().is_ok());
        let mut none = c("", "anywhere");
        none.normalize();
        assert!(none.check().is_err(), "a rule for anyone still needs a port");
    }

    /// The value comes from another implementation: agents and monitors of different versions
    /// have to agree on it.
    #[test]
    fn a_signature_is_the_same_in_every_version() {
        assert_eq!(sign("key", 1_700_000_000, br#"{"a":1}"#), "7dc68f1fe9aa8c63d99279b53d79e882f2f55678c9409f6ab90045362e15848d");
    }

    /// Both files are written by the Go agent's tests (`agent/agent_test.go`): one report with
    /// every field, one with none, where a `null` list would make the monitor refuse it.
    #[test]
    fn the_report_of_the_go_agent_reads_back() {
        let full = include_str!("../../../agent/testdata/report.json");
        let r: Report = serde_json::from_str(full).unwrap();
        let sent: serde_json::Value = serde_json::from_str(full).unwrap();
        let read = serde_json::to_value(&r).unwrap();
        for (k, v) in sent.as_object().unwrap() {
            assert!(!v.is_null() && read.get(k).is_some_and(|r| !r.is_null()), "{k} did not reach the monitor");
        }
        assert_eq!((r.kind, r.smart.unwrap()[0].health, r.pools.unwrap()[0].health), (HostKind::Proxmox, Health::Warn, Health::Crit));
        assert_eq!(r.services.unwrap()[0].cpu_pct, 0.5);
        assert_eq!((r.sudo.unwrap().asks, r.fans[0].rpm), (vec!["update_system".to_string()], 900));
        let empty: Report = serde_json::from_str(include_str!("../../../agent/testdata/report-empty.json")).unwrap();
        assert_eq!((empty.containers.map(|c| c.len()), empty.services.is_none()), (Some(0), true));
    }

    /// The agent's tests hold the same value.
    #[test]
    fn an_answer_is_signed_the_same_on_both_sides() {
        assert_eq!(sign("key", 5, &reply_payload("sig", b"{}")), "e11aeec74524777abb9bfa5f173a898cf1a11530cec2042159f947895e26ec75");
    }

    #[test]
    fn signature_round_trip_rejects_tampering() {
        let sig = sign("k", 42, b"body");
        assert!(verify("k", 42, b"body", &sig));
        assert!(!verify("k", 43, b"body", &sig));
        assert!(!verify("k", 42, b"bodz", &sig));
        assert!(!verify("other", 42, b"body", &sig));
        assert!(!verify("k", 42, b"body", "zz"));
        assert!(!verify("k", 42, b"body", "é"));
    }

    #[test]
    fn mesh_addresses_are_the_whole_shared_range() {
        assert!(is_vpn_ip("100.64.0.1") && is_vpn_ip("100.101.102.103") && is_vpn_ip("100.127.255.254"));
        assert!(!is_vpn_ip("100.63.0.1") && !is_vpn_ip("100.128.0.1") && !is_vpn_ip("192.168.1.1") && !is_vpn_ip("") && !is_vpn_ip("fd7a::1"));
    }

    #[test]
    fn a_1_0_report_with_node_apps_still_reads() {
        let mut v = serde_json::to_value(Report { hostname: "web".into(), ..Default::default() }).unwrap();
        v["node"] = serde_json::json!({"version": "v22.21.0", "apps": [{"name": "blog", "path": "/srv/blog", "pid": 42}]});
        let r: Report = serde_json::from_value(v).expect("an agent 1.0 must still be read");
        assert_eq!(r.hostname, "web");
    }

    #[test]
    fn kind_round_trips() {
        for k in [HostKind::Vm, HostKind::Physical, HostKind::Proxmox, HostKind::Vps, HostKind::Lxc] {
            assert_eq!(HostKind::parse(k.as_str()), Some(k));
        }
        assert!(HostKind::Proxmox.has_physical_disks() && !HostKind::Vps.has_physical_disks() && !HostKind::Lxc.has_physical_disks());
    }
}
