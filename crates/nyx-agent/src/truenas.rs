//! TrueNAS SCALE: what only its middleware knows, asked through `midclt` every few minutes.
//! Pools, datasets, SMART and apps come from the same tools as on any Linux host (`zpool`,
//! `zfs`, `smartctl`, Docker), which cost far less than a call to the middleware.

use nyx_proto::{NasAlert, NasTask, TrueNas};
use serde_json::Value;
use std::{path::Path, process::Command};

/// `25.04.2` on TrueNAS SCALE, `None` elsewhere.
pub fn version() -> Option<String> {
    if !Path::new("/usr/bin/midclt").exists() {
        return None;
    }
    let v = std::fs::read_to_string("/etc/version").ok()?;
    Some(v.trim().to_string()).filter(|v| !v.is_empty())
}

/// One middleware call. `timeout` keeps a stuck middleware from holding the report back.
fn call(method: &str) -> Option<Value> {
    let out = Command::new("timeout").args(["30", "midclt", "call", method]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    serde_json::from_slice(&out.stdout).ok()
}

/// `None` when the middleware does not answer, so the monitor keeps what it last knew.
pub fn scan(version: &str) -> Option<TrueNas> {
    let alerts = alerts(&call("alert.list")?);
    let mut tasks = replication(&call("replication.query").unwrap_or_default());
    tasks.extend(snapshots(&call("pool.snapshottask.query").unwrap_or_default()));
    tasks.extend(cloudsync(&call("cloudsync.query").unwrap_or_default()));
    Some(TrueNas { version: version.into(), alerts, tasks })
}

/// A TrueNAS release on offer, as the one "package" of the appliance: its packages come with it.
pub fn update() -> Vec<nyx_proto::PackageUpdate> {
    call("update.check_available").as_ref().and_then(available).into_iter().collect()
}

fn available(v: &Value) -> Option<nyx_proto::PackageUpdate> {
    (v["status"] == "AVAILABLE").then(|| nyx_proto::PackageUpdate { name: "TrueNAS".into(), version: s(&v["version"]), ..Default::default() })
}

/// Why the agent leaves the system alone: apt is turned off, and TrueNAS updates as a whole.
pub const HANDS_OFF: &str = "TrueNAS updates itself as a whole, from its web interface under System, Update: Nyx does not change its packages.";

fn s(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// `{"$date": ms}`, as the middleware sends dates, in epoch seconds.
fn date(v: &Value) -> i64 {
    v["$date"].as_i64().or_else(|| v.as_i64()).map_or(0, |ms| ms / 1000)
}

fn alerts(list: &Value) -> Vec<NasAlert> {
    let mut out: Vec<NasAlert> = list.as_array().into_iter().flatten()
        .filter(|a| !a["dismissed"].as_bool().unwrap_or(false))
        .map(|a| NasAlert { level: s(&a["level"]), klass: s(&a["klass"]), text: a["formatted"].as_str().or(a["text"].as_str()).unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ") })
        .collect();
    out.sort_by(|a, b| (&a.klass, &a.text).cmp(&(&b.klass, &b.text)));
    out
}

/// A task whose `state` is `{state, datetime, error}`, as replication and snapshot tasks have it.
fn with_state(kind: &str, name: String, t: &Value, state: &Value) -> NasTask {
    NasTask { kind: kind.into(), name, enabled: t["enabled"].as_bool().unwrap_or(true), state: s(&state["state"]), last_run: date(&state["datetime"]), error: s(&state["error"]) }
}

fn replication(list: &Value) -> Vec<NasTask> {
    list.as_array().into_iter().flatten().map(|t| with_state("replication", s(&t["name"]), t, &t["state"])).collect()
}

fn snapshots(list: &Value) -> Vec<NasTask> {
    list.as_array().into_iter().flatten().map(|t| {
        let name = format!("{} ({})", s(&t["dataset"]), s(&t["naming_schema"]));
        with_state("snapshot", name, t, &t["state"])
    }).collect()
}

fn cloudsync(list: &Value) -> Vec<NasTask> {
    list.as_array().into_iter().flatten().map(|t| {
        let job = &t["job"];
        NasTask { kind: "cloudsync".into(), name: s(&t["description"]), enabled: t["enabled"].as_bool().unwrap_or(true), state: s(&job["state"]), last_run: date(&job["time_finished"]), error: s(&job["error"]) }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn alerts_and_tasks_are_read_from_the_middleware() {
        let a = alerts(&json!([
            {"level": "WARNING", "klass": "ZpoolCapacityWarning", "formatted": "Space usage for pool \"tank\" is 85%.\n", "dismissed": false},
            {"level": "INFO", "klass": "Old", "formatted": "gone", "dismissed": true},
        ]));
        assert_eq!(a, vec![NasAlert { level: "WARNING".into(), klass: "ZpoolCapacityWarning".into(), text: "Space usage for pool \"tank\" is 85%.".into() }]);
        let r = replication(&json!([{"name": "tank to backup", "enabled": true, "state": {"state": "ERROR", "datetime": {"$date": 1765000000000_i64}, "error": "no route"}}]));
        assert_eq!((r[0].state.as_str(), r[0].last_run, r[0].error.as_str()), ("ERROR", 1765000000, "no route"));
        let sn = snapshots(&json!([{"dataset": "tank/data", "naming_schema": "auto-%Y", "enabled": false, "state": {"state": "PENDING"}}]));
        assert_eq!((sn[0].name.as_str(), sn[0].enabled, sn[0].last_run), ("tank/data (auto-%Y)", false, 0));
        assert_eq!(available(&json!({"status": "AVAILABLE", "version": "25.04.2"})).map(|u| u.version), Some("25.04.2".into()));
        assert!(available(&json!({"status": "UNAVAILABLE"})).is_none());
        let c = cloudsync(&json!([{"description": "B2", "enabled": true, "job": null}]));
        assert_eq!((c[0].name.as_str(), c[0].state.as_str()), ("B2", ""));
    }
}
