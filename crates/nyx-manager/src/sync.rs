//! Keeps the inventory in step with the linked monitor. The hosts its agents report become
//! hardware or virtual assets, and only their empty fields are filled: nothing typed in the
//! inventory is overwritten. Runs when the link is saved and then on a timer.

use jiff::Timestamp;
use crate::{link, App};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const GB: f64 = 1_073_741_824.0;
const TB: f64 = 1_000_000_000_000.0;

/// "2 × 4 TB HDD, 500 GB NVMe", from the disks the agents report.
fn storage(disks: &[Value]) -> String {
    let mut groups: BTreeMap<String, usize> = BTreeMap::new();
    for d in disks {
        let Some(capacity) = d["capacity"].as_f64().filter(|c| *c > 0.0) else { continue };
        let size = if capacity >= TB { format!("{} TB", trim(capacity / TB)) } else { format!("{} GB", trim(capacity / GB)) };
        let kind = d["kind"].as_str().unwrap_or_default().trim();
        let label = if kind.is_empty() { size } else { format!("{size} {kind}") };
        *groups.entry(label).or_default() += 1;
    }
    groups.into_iter().map(|(label, n)| if n == 1 { label } else { format!("{n} × {label}") }).collect::<Vec<_>>().join(", ")
}

fn trim(v: f64) -> String {
    format!("{v:.1}").trim_end_matches(".0").to_string()
}

/// The collection and record a monitored host becomes, or `None` when it has no name yet.
fn body_of(host: &Value) -> Option<(&'static str, Value)> {
    let name = host["name"].as_str().filter(|n| !n.is_empty())?;
    let kind = host["kind"].as_str().unwrap_or("physical");
    let mut body = Map::new();
    body.insert("name".into(), json!(name));
    if kind == "physical" || kind == "proxmox" {
        body.insert("category".into(), json!("Server"));
        if let Some(os) = host["os"].as_str().filter(|s| !s.is_empty()) {
            body.insert("firmware".into(), json!(os));
        }
        if let Some(mem) = host["mem_total"].as_f64().filter(|m| *m > 0.0) {
            body.insert("ram".into(), json!(format!("{} GB", (mem / GB).round())));
        }
        let summary = storage(host["disks"].as_array().map(Vec::as_slice).unwrap_or_default());
        if !summary.is_empty() {
            body.insert("storage".into(), json!(summary));
        }
        if let Some(ip) = host["ip"].as_str().filter(|s| !s.is_empty()) {
            body.insert("mgmt_ip".into(), json!(ip));
        }
        body.insert("status".into(), json!("In service"));
        Some(("hardware", Value::Object(body)))
    } else {
        body.insert("type".into(), json!(if kind == "lxc" { "container" } else { "vm" }));
        for (from, to) in [("hostname", "hostname"), ("ip", "ip"), ("parent", "parent"), ("pve_node", "pve_node")] {
            if let Some(v) = host[from].as_str().filter(|s| !s.is_empty()) {
                body.insert(to.into(), json!(v));
            }
        }
        if let Some(mem) = host["mem_total"].as_f64().filter(|m| *m > 0.0) {
            body.insert("ram_mb".into(), json!((mem / 1_048_576.0).round() as u64));
        }
        if let Some(disk) = host["disk_total"].as_f64().filter(|d| *d > 0.0) {
            body.insert("disk_gb".into(), json!((disk / GB).round() as u64));
        }
        if let Some(vmid) = host["vmid"].as_u64().filter(|v| *v > 0) {
            body.insert("vmid".into(), json!(vmid));
        }
        body.insert("status".into(), json!("running"));
        Some(("virtual_assets", Value::Object(body)))
    }
}

fn empty(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() == Some(0.0),
        Some(Value::Array(a)) => a.is_empty(),
        _ => false,
    }
}

/// The fields of `body` the record does not have yet.
fn fill_patch(record: &Value, body: &Value) -> Value {
    let mut out = Map::new();
    let (Some(record), Some(body)) = (record.as_object(), body.as_object()) else { return Value::Object(out) };
    for (key, value) in body {
        if key == "name" || empty(Some(value)) || !empty(record.get(key)) {
            continue;
        }
        out.insert(key.clone(), value.clone());
    }
    Value::Object(out)
}

fn same(record: &Value, body: &Value) -> bool {
    let name = body["name"].as_str().unwrap_or_default();
    if record["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
        return true;
    }
    body["hostname"].as_str().filter(|h| !h.is_empty()).is_some_and(|hostname| {
        record["hostname"].as_str().is_some_and(|h| h.eq_ignore_ascii_case(hostname))
    })
}

/// How many hosts were created and completed, for logs and tests.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub created: usize,
    pub completed: usize,
}

pub async fn sync(app: &App) -> anyhow::Result<()> {
    let Some(hosts) = link::get::<Vec<Value>>(app, "hosts").await? else { return Ok(()) };
    let changes = apply(app, &hosts).await?;
    if changes != Changes::default() {
        println!("monitor sync: {} created, {} completed", changes.created, changes.completed);
    }
    Ok(())
}

/// Gives the monitor the title and link of each runbook that names a machine: its alerts about
/// that machine then say what to do.
pub async fn runbooks(app: &App) -> anyhow::Result<()> {
    if link::config(app).await?.is_none() {
        return Ok(());
    }
    let pb = &app.core.pb;
    let guests = pb.list("virtual_assets", "hostname != ''", "").await?;
    let rows = pb.list("runbooks", "assets != ''", "title").await?;
    link::put(app, "runbooks", &rows.iter().map(|r| runbook(r, &guests, &app.core.env.public_url)).collect::<Vec<_>>()).await
}

fn runbook(r: &Value, guests: &[Value], base: &str) -> Value {
    let text = |v: &Value| v.as_str().unwrap_or_default().trim().to_string();
    let mut assets: Vec<String> = text(&r["assets"]).split(',').map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect();
    // The monitor may know a guest by its host name only.
    let others: Vec<String> = guests.iter().filter(|g| assets.iter().any(|a| a.eq_ignore_ascii_case(&text(&g["name"])))).map(|g| text(&g["hostname"])).collect();
    assets.extend(others);
    json!({"title": r["title"], "url": format!("{base}/runbooks/{}", text(&r["id"])), "assets": assets})
}

/// Backups tied to a heartbeat of the monitor take their date from its last call.
pub async fn backups(app: &App) -> anyhow::Result<()> {
    let rows = app.core.pb.list("backups", "heartbeat != ''", "").await?;
    if rows.is_empty() {
        return Ok(());
    }
    let Some(beats) = link::get::<Vec<Value>>(app, "heartbeats").await? else { return Ok(()) };
    for row in rows {
        if let Some(at) = newer_backup(&row, &beats) {
            app.core.pb.update("backups", row["id"].as_str().unwrap_or_default(), &json!({"last_backup_at": at})).await?;
        }
    }
    Ok(())
}

/// The day of the last call, when it is past the one recorded: a job that runs every hour
/// then writes once a day.
fn newer_backup(row: &Value, beats: &[Value]) -> Option<String> {
    let name = row["heartbeat"].as_str()?.trim();
    let beat = beats.iter().find(|b| b["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)))?;
    let at = Timestamp::from_second(beat["last_push"].as_i64().filter(|t| *t > 0)?).ok()?;
    let known = row["last_backup_at"].as_str().and_then(|d| d.get(..10)).unwrap_or_default();
    (at.strftime("%Y-%m-%d").to_string().as_str() > known).then(|| nyx_srv::pb_date(at))
}

async fn apply(app: &App, hosts: &[Value]) -> anyhow::Result<Changes> {
    let pb = &app.core.pb;
    let mut hardware = pb.list("hardware", "", "name").await?;
    let mut guests = pb.list("virtual_assets", "", "name").await?;
    let mut changes = Changes::default();
    for host in hosts {
        let Some((collection, body)) = body_of(host) else { continue };
        let records = if collection == "hardware" { &hardware } else { &guests };
        let at = records.iter().position(|r| same(r, &body));
        match at {
            None => {
                let created = pb.create(collection, &body).await?;
                if collection == "hardware" { hardware.push(created) } else { guests.push(created) }
                changes.created += 1;
            }
            Some(i) => {
                let patch = fill_patch(&records[i], &body);
                if patch.as_object().is_some_and(|m| !m.is_empty()) {
                    pb.update(collection, records[i]["id"].as_str().unwrap_or_default(), &patch).await?;
                    changes.completed += 1;
                }
            }
        }
    }
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_backup_takes_the_day_of_its_heartbeat_once() {
        let beats = [json!({"name": "Nightly backup", "last_push": 1_796_896_880}), json!({"name": "never", "last_push": 0})];
        let row = |beat: &str, last: &str| json!({"heartbeat": beat, "last_backup_at": last});
        assert!(newer_backup(&row("nightly backup", ""), &beats).unwrap().starts_with("2026-12-10"));
        assert_eq!(newer_backup(&row("nightly backup", "2026-12-10 00:00:00.000Z"), &beats), None, "known already");
        assert_eq!(newer_backup(&row("nightly backup", "2026-12-11 00:00:00.000Z"), &beats), None, "typed by hand, later");
        assert_eq!((newer_backup(&row("never", ""), &beats), newer_backup(&row("gone", ""), &beats)), (None, None));
    }

    #[test]
    fn a_runbook_goes_with_every_name_of_its_machines() {
        let guests = [json!({"name": "Web", "hostname": "web.lan"}), json!({"name": "db", "hostname": "db.lan"})];
        let r = json!({"id": "abc", "title": "Restart", "assets": "web, NAS"});
        assert_eq!(runbook(&r, &guests, "https://m.lan"), json!({"title": "Restart", "url": "https://m.lan/runbooks/abc", "assets": ["web", "NAS", "web.lan"]}));
    }

    #[test]
    fn fills_only_what_is_missing() {
        let record = json!({ "name": "pve", "ram": "64 GB", "mgmt_ip": "" });
        let body = json!({ "name": "pve", "ram": "32 GB", "mgmt_ip": "10.0.0.2", "status": "In service" });
        assert_eq!(fill_patch(&record, &body), json!({ "mgmt_ip": "10.0.0.2", "status": "In service" }));
    }

    #[test]
    fn summarizes_disks_by_size_and_kind() {
        let disks = vec![
            json!({ "capacity": 4e12, "kind": "HDD" }),
            json!({ "capacity": 4e12, "kind": "HDD" }),
            json!({ "capacity": 536_870_912_000u64, "kind": "NVMe" }),
        ];
        assert_eq!(storage(&disks), "2 × 4 TB HDD, 500 GB NVMe");
    }

    #[test]
    fn a_node_is_hardware_and_a_guest_is_virtual() {
        let node = json!({ "name": "pve", "kind": "proxmox", "os": "Debian 13", "mem_total": 34359738368u64, "ip": "10.0.0.2", "disks": [{ "capacity": 1e12, "kind": "SSD" }] });
        let (collection, body) = body_of(&node).unwrap();
        assert_eq!((collection, body["ram"].as_str()), ("hardware", Some("32 GB")));

        let guest = json!({ "name": "web", "kind": "lxc", "hostname": "web.lan", "mem_total": 2147483648u64, "disk_total": 8589934592u64, "parent": "pve", "vmid": 101 });
        let (collection, body) = body_of(&guest).unwrap();
        assert_eq!((collection, body["type"].as_str(), body["ram_mb"].as_u64()), ("virtual_assets", Some("container"), Some(2048)));
    }
}
