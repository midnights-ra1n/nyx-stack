//! The leases of the DHCP server, kept in the IPAM: OPNsense (Kea, Dnsmasq or ISC), Pi-hole 6 or
//! Kea itself. Read every five minutes, and never written to.
//!
//! Only rows made here are followed: [`NOTE`] marks them. An address typed by hand keeps what it
//! says, and only takes the name or the MAC address it lacks. Changing the note of a row, or its
//! state, makes it yours.

use crate::{api::ipam_data, ipam::s, App};
use anyhow::{bail, ensure, Context};
use axum::{extract::State, routing::get, Json, Router};
use nyx_srv::in_days;
use jiff::{SignedDuration, Timestamp};
use nyx_srv::{auth::{Person, Session}, notify, pb_date, vault, web, ApiError, ApiResult};
use reqwest::Client;
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashSet}, net::IpAddr, sync::{Arc, Mutex}};

pub const SETTING: &str = "dhcp";
pub const NOTE: &str = "From DHCP";
const SECRETS: &[&str] = &["password"];
const KINDS: [&str; 3] = ["opnsense", "pihole", "kea"];
/// A device away for this long leaves the IPAM.
const FORGET_DAYS: i64 = 14;
/// A date this recent is not written again: most leases last for hours.
const FRESH_H: i64 = 6;
/// Far more than the leases of a house.
const MAX_ANSWER: usize = 16 << 20;

/// How the last read of each server went, by name. In memory: it is read again at start.
#[derive(Default)]
pub struct Reads(Mutex<BTreeMap<String, (i64, usize, String)>>);

#[derive(Debug, PartialEq, Clone)]
pub struct Lease {
    ip: IpAddr,
    mac: String,
    name: String,
}

fn mac_of(v: &str) -> String {
    v.trim().to_lowercase().replace('-', ":")
}

/// A lease from its address, MAC address and host name, under whatever keys a server uses.
fn lease(r: &Value, ip: &str, macs: &[&str], name: &str) -> Option<Lease> {
    let mac = macs.iter().map(|k| mac_of(s(r, k))).find(|m| !m.is_empty()).unwrap_or_default();
    // `*` is what dnsmasq writes for a device that gives no name.
    let name = s(r, name).trim().trim_end_matches('.');
    Some(Lease { ip: s(r, ip).trim().parse().ok()?, mac, name: if name == "*" { String::new() } else { name.into() } })
}

fn opnsense(v: &Value) -> Vec<Lease> {
    let rows = v["rows"].as_array().into_iter().flatten();
    // ISC lists leases that ended too.
    rows.filter(|r| !matches!(s(r, "state"), "expired" | "free" | "backup" | "abandoned")).filter_map(|r| lease(r, "address", &["hwaddr", "mac"], "hostname")).collect()
}

fn pihole(v: &Value) -> Vec<Lease> {
    v["leases"].as_array().into_iter().flatten().filter_map(|r| lease(r, "ip", &["hwaddr"], "name")).collect()
}

fn kea(v: &Value) -> anyhow::Result<Vec<Lease>> {
    let a = &v[0];
    match a["result"].as_i64() {
        Some(0) => {}
        Some(3) => return Ok(vec![]), // none yet
        _ => bail!("Kea answered: {}", a["text"].as_str().unwrap_or("an error it does not explain")),
    }
    // State 0 is a lease in use; 1 was declined, 2 ended.
    Ok(a["arguments"]["leases"].as_array().into_iter().flatten().filter(|r| r["state"].as_i64().unwrap_or(0) == 0).filter_map(|r| lease(r, "ip-address", &["hw-address"], "hostname")).collect())
}

async fn json_of(rb: reqwest::RequestBuilder) -> anyhow::Result<Value> {
    let res = rb.send().await.context("no answer")?;
    match res.status().as_u16() {
        200..=299 => serde_json::from_slice(&web::body_up_to(res, MAX_ANSWER).await?).context("it did not answer with JSON"),
        401 | 403 => bail!("it refused the credentials"),
        n => bail!("it answered with status {n}"),
    }
}

async fn read(cfg: &Value) -> anyhow::Result<Vec<Lease>> {
    let http = Client::builder().timeout(std::time::Duration::from_secs(20)).tls_danger_accept_invalid_certs(cfg["insecure"] == true).build()?;
    let (url, user, password) = (s(cfg, "url").trim_end_matches('/'), s(cfg, "user"), vault::open(s(cfg, "password")));
    match s(cfg, "kind") {
        "opnsense" => {
            // Which of its three DHCP servers runs is not said: those without leases answer empty.
            let (mut out, mut failed, mut any) = (vec![], None, false);
            for path in ["kea/leases4/search", "dnsmasq/leases/search", "dhcpv4/leases/searchLease"] {
                match json_of(http.get(format!("{url}/api/{path}")).basic_auth(user, Some(&password))).await {
                    Ok(v) => { any = true; out.extend(opnsense(&v)); }
                    Err(e) => { failed.get_or_insert(e); }
                }
            }
            match failed {
                Some(e) if !any => Err(e),
                _ => Ok(out),
            }
        }
        "pihole" => {
            let sid = if password.is_empty() { String::new() } else {
                let v = json_of(http.post(format!("{url}/api/auth")).json(&json!({"password": password}))).await?;
                v["session"]["sid"].as_str().context("Pi-hole refused the password")?.to_string()
            };
            let got = json_of(http.get(format!("{url}/api/dhcp/leases")).header("X-FTL-SID", &sid)).await;
            if !sid.is_empty() {
                // It keeps a few sessions only.
                let _ = http.delete(format!("{url}/api/auth")).header("X-FTL-SID", &sid).send().await;
            }
            Ok(pihole(&got?))
        }
        "kea" => {
            let ask = http.post(format!("{url}/")).json(&json!({"command": "lease4-get-all", "service": ["dhcp4"]}));
            kea(&json_of(if user.is_empty() { ask } else { ask.basic_auth(user, Some(&password)) }).await?)
        }
        k => bail!("unknown kind {k}"),
    }
}

/// What to write for the IPAM to follow `leases`, and the addresses that are new to it. Nothing
/// leaves when they are not `all` there: a server that does not answer says nothing of its devices.
fn plan(leases: &[Lease], all: bool, rows: &[Value], now: Timestamp) -> (Vec<Value>, Vec<Lease>) {
    let record = |r: &Value| format!("/api/collections/ip_addresses/records/{}", s(r, "id"));
    let ours = |r: &Value| s(r, "note") == NOTE && s(r, "state") == "DHCP";
    let (stamp, stale) = (pb_date(now), pb_date(now - SignedDuration::from_hours(FRESH_H)));
    let (mut writes, mut new, mut kept) = (vec![], vec![], HashSet::new());
    for l in leases {
        let held = rows.iter().find(|r| s(r, "address").parse() == Ok(l.ip));
        // The same device under another address: its row moves with it.
        let moved = rows.iter().find(|r| held.is_none() && !l.mac.is_empty() && ours(r) && mac_of(s(r, "mac")) == l.mac && !kept.contains(s(r, "id")) && !leases.iter().any(|o| s(r, "address").parse() == Ok(o.ip)));
        let device = if l.name.is_empty() { &l.mac } else { &l.name };
        let Some(r) = held.or(moved) else {
            writes.push(json!({"method": "POST", "url": "/api/collections/ip_addresses/records", "body": {"address": l.ip, "device": device, "hostname": l.name, "mac": l.mac, "state": "DHCP", "note": NOTE, "last_seen": stamp}}));
            new.push(l.clone());
            continue;
        };
        kept.insert(s(r, "id"));
        let mut body = serde_json::Map::new();
        let mut set = |k: &str, v: &str, always: bool| {
            if !v.is_empty() && s(r, k) != v && (always || s(r, k).is_empty()) {
                body.insert(k.into(), v.into());
            }
        };
        let mine = ours(r);
        set("address", &l.ip.to_string(), moved.is_some());
        set("device", device, mine);
        set("hostname", &l.name, mine);
        set("mac", &l.mac, mine);
        if s(r, "last_seen") < stale.as_str() {
            body.insert("last_seen".into(), stamp.clone().into());
        }
        if !body.is_empty() {
            writes.push(json!({"method": "PATCH", "url": record(r), "body": body}));
        }
    }
    let gone = pb_date(now - in_days(FORGET_DAYS));
    writes.extend(rows.iter().filter(|r| all && ours(r) && !kept.contains(s(r, "id")) && s(r, "last_seen") < gone.as_str()).map(|r| json!({"method": "DELETE", "url": record(r)})));
    (writes, new)
}

async fn servers(app: &App) -> anyhow::Result<Vec<Value>> {
    Ok(app.core.pb.setting(SETTING).await?.and_then(|v| v["list"].as_array().cloned()).unwrap_or_default())
}

pub async fn run(app: &App) -> anyhow::Result<()> {
    let list = servers(app).await?;
    if list.is_empty() {
        app.dhcp.0.lock().unwrap().clear();
        return Ok(());
    }
    let (mut leases, mut seen, mut reads) = (vec![], HashSet::new(), BTreeMap::new());
    for cfg in &list {
        let got = read(cfg).await;
        let (n, error) = got.as_ref().map_or_else(|e| (0, format!("{e:#}")), |l| (l.len(), String::new()));
        reads.insert(s(cfg, "name").to_string(), (Timestamp::now().as_second(), n, error));
        leases.extend(got.unwrap_or_default().into_iter().filter(|l| seen.insert(l.ip)));
    }
    let all = reads.values().all(|(.., error)| error.is_empty());
    *app.dhcp.0.lock().unwrap() = reads;
    let (subnets, rows, _) = ipam_data(app).await?;
    // Only for networks the IPAM holds: another one would make each lease a conflict.
    let nets: Vec<(ipnet::IpNet, &str)> = subnets.iter().filter_map(|n| Some((s(n, "cidr").parse().ok()?, s(n, "name")))).collect();
    let net_of = |ip: &IpAddr| nets.iter().filter(|(n, _)| n.contains(ip)).max_by_key(|(n, _)| n.prefix_len()).map(|(_, name)| *name);
    leases.retain(|l| net_of(&l.ip).is_some());
    // The first import brings every device of the house: a list to go through, not news.
    let first = !rows.iter().any(|r| s(r, "note") == NOTE);
    let (writes, new) = plan(&leases, all, &rows, Timestamp::now());
    app.core.pb.batch(writes).await?;
    // A device the IPAM knew under another address is no news either.
    let known: HashSet<String> = rows.iter().map(|r| mac_of(s(r, "mac"))).filter(|m| !m.is_empty()).collect();
    for l in new.iter().filter(|l| !first && !known.contains(&l.mac)) {
        let who = [l.name.as_str(), l.mac.as_str()].into_iter().filter(|v| !v.is_empty()).collect::<Vec<_>>().join(", ");
        notify::emit(&app.core, "state", "info", &format!("New device on {}: {}", net_of(&l.ip).unwrap_or_default(), l.ip), &format!("It got a DHCP lease: {who}"), "").await;
    }
    Ok(())
}

// --- Settings ---

fn check(v: &Value) -> anyhow::Result<()> {
    let mut names = HashSet::new();
    for c in v["list"].as_array().context("a list is expected")? {
        let (name, url) = (s(c, "name").trim(), reqwest::Url::parse(s(c, "url")));
        ensure!(!name.is_empty(), "each DHCP server needs a name");
        ensure!(names.insert(name), "two DHCP servers are named {name}");
        ensure!(KINDS.contains(&s(c, "kind")), "unknown DHCP server");
        ensure!(url.is_ok_and(|u| ["http", "https"].contains(&u.scheme()) && u.host().is_some()), "enter a full address, such as https://192.168.1.1");
    }
    Ok(())
}

/// A masked password keeps the one saved under the same name.
pub fn seal(v: &mut Value, old: &[Value]) {
    for c in v["list"].as_array_mut().into_iter().flatten() {
        let before = old.iter().find(|o| o["name"] == c["name"]).cloned().unwrap_or_default();
        vault::seal_fields(c, &before, SECRETS);
    }
}

async fn show(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let mut list = servers(&app).await?;
    let reads = app.dhcp.0.lock().unwrap();
    for c in &mut list {
        vault::mask_fields(c, SECRETS);
        if let Some((at, leases, error)) = reads.get(s(c, "name")) {
            c["state"] = json!({"at": at, "leases": leases, "error": error});
        }
    }
    Ok(Json(json!({"list": list})))
}

/// Saves, then reads at once so that the page shows whether each one works.
async fn save(_: Person, State(app): State<Arc<App>>, Json(mut v): Json<Value>) -> ApiResult<Json<Value>> {
    check(&v).map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    seal(&mut v, &servers(&app).await?);
    for c in v["list"].as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
        c.remove("state");
    }
    app.core.pb.set_setting(SETTING, &json!({"list": v["list"]})).await?;
    run(&app).await?;
    Ok(Json(Value::Null))
}

async fn now(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    run(&app).await?;
    Ok(Json(Value::Null))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/dhcp", get(show).put(save).post(now)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn l(ip: &str, mac: &str, name: &str) -> Lease {
        Lease { ip: ip.parse().unwrap(), mac: mac.into(), name: name.into() }
    }

    #[test]
    fn each_server_says_it_its_own_way() {
        let o = json!({"rows": [{"address": "10.0.0.5", "hwaddr": "AA:BB:CC:00:00:01", "hostname": "tv."}, {"address": "10.0.0.6", "mac": "aa:bb:cc:00:00:02", "hostname": "", "state": "active"}, {"address": "10.0.0.7", "mac": "x", "state": "expired"}]});
        assert_eq!(opnsense(&o), [l("10.0.0.5", "aa:bb:cc:00:00:01", "tv"), l("10.0.0.6", "aa:bb:cc:00:00:02", "")]);
        let p = json!({"leases": [{"ip": "10.0.0.5", "hwaddr": "aa:bb:cc:00:00:01", "name": "*", "expires": 1}]});
        assert_eq!(pihole(&p), [l("10.0.0.5", "aa:bb:cc:00:00:01", "")]);
        let k = json!([{"result": 0, "arguments": {"leases": [{"ip-address": "10.0.0.5", "hw-address": "aa:bb:cc:00:00:01", "hostname": "tv", "state": 0}, {"ip-address": "10.0.0.8", "hw-address": "b", "state": 2}]}}]);
        assert_eq!(kea(&k).unwrap(), [l("10.0.0.5", "aa:bb:cc:00:00:01", "tv")]);
        assert!(kea(&json!([{"result": 3}])).unwrap().is_empty() && kea(&json!([{"result": 2, "text": "no lease_cmds hook"}])).is_err());
    }

    #[test]
    fn leases_follow_their_device_and_leave_what_was_typed() {
        let now = "2027-01-20T12:00:00Z".parse::<Timestamp>().unwrap();
        let recent = "2027-01-20 11:00:00.000Z";
        let rows = [
            json!({"id": "nas", "address": "10.0.0.2", "device": "NAS", "state": "Active", "last_seen": recent}),
            json!({"id": "tv", "address": "10.0.0.5", "device": "tv", "hostname": "tv", "mac": "aa", "state": "DHCP", "note": NOTE, "last_seen": recent}),
            json!({"id": "old", "address": "10.0.0.9", "device": "x", "mac": "zz", "state": "DHCP", "note": NOTE, "last_seen": "2027-01-01 00:00:00.000Z"}),
        ];
        let (w, new) = plan(&[l("10.0.0.2", "bb", "synology"), l("10.0.0.7", "aa", "tv"), l("10.0.0.8", "cc", "")], true, &rows, now);
        assert_eq!(w[0]["body"], json!({"hostname": "synology", "mac": "bb"}), "its name stays");
        assert_eq!((w[1]["url"].as_str(), &w[1]["body"]), (Some("/api/collections/ip_addresses/records/tv"), &json!({"address": "10.0.0.7"})));
        assert_eq!((w[2]["method"].as_str(), w[2]["body"]["device"].as_str()), (Some("POST"), Some("cc")));
        assert_eq!((w[3]["method"].as_str(), w[3]["url"].as_str()), (Some("DELETE"), Some("/api/collections/ip_addresses/records/old")));
        assert_eq!((w.len(), new), (4, vec![l("10.0.0.8", "cc", "")]));
        assert!(plan(&[l("10.0.0.5", "aa", "tv")], true, &rows[1..2], now).0.is_empty(), "nothing to write");
        assert!(plan(&[], false, &rows, now).0.is_empty(), "a server that does not answer makes no device leave");
    }

    #[test]
    fn a_server_needs_a_name_and_an_address() {
        let one = |c: Value| check(&json!({"list": [c]})).is_ok();
        assert!(one(json!({"name": "a", "kind": "kea", "url": "http://10.0.0.1:8000"})));
        assert!(!one(json!({"name": "", "kind": "kea", "url": "http://10.0.0.1"})) && !one(json!({"name": "a", "kind": "other", "url": "http://10.0.0.1"})) && !one(json!({"name": "a", "kind": "kea", "url": "10.0.0.1"})));
    }
}
