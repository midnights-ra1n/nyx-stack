//! Prometheus families that the monitor's `/metrics` and the agent's own endpoint both serve,
//! written once: load, interfaces, disk I/O, pool space, ZFS and TrueNAS.

use crate::{Health, Pool, Report, TrueNas, Zfs};

/// Writes one sample: name, help, labels, value.
pub type Gauge<'g> = dyn FnMut(&'static str, &'static str, &[(&str, &str)], f64) + 'g;

fn with<'a>(base: &[(&'a str, &'a str)], extra: &[(&'a str, &'a str)]) -> Vec<(&'a str, &'a str)> {
    base.iter().chain(extra).copied().collect()
}

/// Health on the shared scale: 0 ok, 1 warning, 2 critical.
pub fn health(h: Health) -> f64 {
    match h { Health::Ok => 0.0, Health::Warn => 1.0, Health::Crit => 2.0 }
}

/// TrueNAS task states on the shared scale: -1 not run, 0 ok, 1 running, 2 failed.
pub fn task_code(state: &str) -> f64 {
    match state {
        "SUCCESS" | "FINISHED" => 0.0,
        "RUNNING" | "PENDING" | "WAITING" => 1.0,
        "ERROR" | "FAILED" | "ABORTED" => 2.0,
        _ => -1.0,
    }
}

pub fn host_extras(g: &mut Gauge, base: &[(&str, &str)], r: &Report, pools: &[Pool], zfs: Option<&Zfs>, truenas: Option<&TrueNas>) {
    if r.cpus > 0 {
        g("nyx_host_cpus", "CPUs the host may use.", base, f64::from(r.cpus));
        g("nyx_host_load1", "Load average over 1 minute.", base, f64::from(r.load[0]));
        g("nyx_host_load5", "Load average over 5 minutes.", base, f64::from(r.load[1]));
        g("nyx_host_load15", "Load average over 15 minutes.", base, f64::from(r.load[2]));
    }
    if r.mem_total > 0 {
        g("nyx_host_memory_usage_percent", "Memory in use, as a share of the total.", base, r.mem_used as f64 * 100.0 / r.mem_total as f64);
    }
    for n in &r.nics {
        let l = with(base, &[("iface", &n.name)]);
        g("nyx_network_receive_bytes_per_second", "Inbound traffic of one interface.", &l, n.rx_bps as f64);
        g("nyx_network_transmit_bytes_per_second", "Outbound traffic of one interface.", &l, n.tx_bps as f64);
    }
    for d in &r.disks {
        if d.total > 0 {
            g("nyx_disk_usage_percent", "Filesystem space in use, as df counts it.", &with(base, &[("mount", &d.mount), ("fs", &d.fs), ("device", &d.device)]), d.used as f64 * 100.0 / d.total as f64);
        }
    }
    for d in &r.disk_io {
        let l = with(base, &[("device", &d.device)]);
        g("nyx_disk_read_bytes_per_second", "Bytes read per second by a whole disk.", &l, d.read_bps as f64);
        g("nyx_disk_write_bytes_per_second", "Bytes written per second by a whole disk.", &l, d.write_bps as f64);
        g("nyx_disk_busy_percent", "Share of the time the disk was busy.", &l, f64::from(d.busy_pct));
    }
    for p in pools {
        let l = with(base, &[("pool", &p.name), ("type", &p.kind)]);
        g("nyx_pool_errors", "Most read, write and checksum errors of one of its disks.", &l, p.errors as f64);
        if p.size > 0 {
            g("nyx_pool_size_bytes", "Pool size.", &l, p.size as f64);
            g("nyx_pool_allocated_bytes", "Pool space in use.", &l, p.allocated as f64);
            g("nyx_pool_usage_percent", "Pool space in use, as a share of its size.", &l, p.allocated as f64 * 100.0 / p.size as f64);
        }
        if let Some(f) = p.frag_pct {
            g("nyx_pool_fragmentation_percent", "ZFS free space fragmentation.", &l, f64::from(f));
        }
    }
    if let Some(z) = zfs {
        g("nyx_zfs_arc_size_bytes", "Bytes the ZFS ARC holds.", base, z.arc_size as f64);
        g("nyx_zfs_arc_max_bytes", "Most the ZFS ARC may hold.", base, z.arc_max as f64);
        g("nyx_zfs_arc_hits_total", "Reads the ARC answered since boot.", base, z.arc_hits as f64);
        g("nyx_zfs_arc_misses_total", "Reads the ARC sent to the disks since boot.", base, z.arc_misses as f64);
        if z.arc_hits + z.arc_misses > 0 {
            g("nyx_zfs_arc_hit_ratio", "Share of reads the ARC answered since boot.", base, z.arc_hits as f64 / (z.arc_hits + z.arc_misses) as f64);
        }
        for d in &z.datasets {
            let l = with(base, &[("dataset", &d.name), ("type", &d.kind), ("mount", &d.mount)]);
            g("nyx_dataset_used_bytes", "ZFS dataset space, children and snapshots included.", &l, d.used as f64);
            g("nyx_dataset_available_bytes", "ZFS dataset space left.", &l, d.avail as f64);
            g("nyx_dataset_referenced_bytes", "ZFS dataset data alone.", &l, d.refer as f64);
            g("nyx_dataset_compression_ratio", "ZFS compression ratio.", &l, f64::from(d.compress_ratio));
            if d.quota > 0 {
                g("nyx_dataset_quota_bytes", "ZFS dataset quota.", &l, d.quota as f64);
            }
        }
    }
    if let Some(t) = truenas {
        g("nyx_truenas_info", "TrueNAS version, always 1.", &with(base, &[("version", &t.version)]), 1.0);
        for level in ["INFO", "NOTICE", "WARNING", "ERROR", "CRITICAL"] {
            let n = t.alerts.iter().filter(|a| a.level == level || (level == "CRITICAL" && matches!(a.level.as_str(), "ALERT" | "EMERGENCY"))).count();
            g("nyx_truenas_alerts", "Alerts TrueNAS shows, by level.", &with(base, &[("level", &level.to_lowercase())]), n as f64);
        }
        for k in &t.tasks {
            let l = with(base, &[("task", &k.name), ("type", &k.kind)]);
            g("nyx_truenas_task_status", "Last run of a TrueNAS task: -1 not run, 0 ok, 1 running, 2 failed.", &l, task_code(&k.state));
            g("nyx_truenas_task_enabled", "1 when the TrueNAS task is enabled.", &l, if k.enabled { 1.0 } else { 0.0 });
            if k.last_run > 0 {
                g("nyx_truenas_task_last_run_timestamp_seconds", "Unix time of the last run of a TrueNAS task.", &l, k.last_run as f64);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DiskIo, Nic, NasTask};

    #[test]
    fn extras_cover_load_interfaces_io_pools_zfs_and_truenas() {
        let r = Report { cpus: 4, load: [1.0, 0.5, 0.25], mem_used: 1, mem_total: 4, nics: vec![Nic { name: "eth0".into(), rx_bps: 10, tx_bps: 20 }], disk_io: vec![DiskIo { device: "sda".into(), read_bps: 1, write_bps: 2, busy_pct: 3.0 }], ..Report::default() };
        let pools = [Pool { name: "tank".into(), kind: "zfs".into(), size: 200, allocated: 50, frag_pct: Some(7), ..Pool::default() }];
        let zfs = Zfs { arc_hits: 3, arc_misses: 1, ..Zfs::default() };
        let nas = TrueNas { version: "25.04".into(), alerts: vec![], tasks: vec![NasTask { kind: "replication".into(), name: "r".into(), enabled: true, state: "ERROR".into(), ..NasTask::default() }] };
        let mut got = vec![];
        host_extras(&mut |n, _, l, v| got.push((n, l.last().map(|x| x.1.to_string()).unwrap_or_default(), v)), &[("host", "h")], &r, &pools, Some(&zfs), Some(&nas));
        let has = |n: &str, v: f64| got.iter().any(|g| g.0 == n && g.2 == v);
        assert!(has("nyx_host_load1", 1.0) && has("nyx_host_memory_usage_percent", 25.0) && has("nyx_network_transmit_bytes_per_second", 20.0));
        assert!(has("nyx_disk_busy_percent", 3.0) && has("nyx_pool_usage_percent", 25.0) && has("nyx_pool_fragmentation_percent", 7.0));
        assert!(has("nyx_zfs_arc_hit_ratio", 0.75) && has("nyx_truenas_task_status", 2.0) && has("nyx_truenas_info", 1.0));
    }
}
