//! Pings of whole subnets, by hand or on a schedule, and the devices they find that nothing here
//! knows: a phone that joined the Wi-Fi, a camera nobody remembers, a machine never recorded.

use crate::{api::ipam_data, ipam::{self, s}, App};
use axum::{extract::{Path, State}, routing::{get, post}, Json, Router};
use jiff::{SignedDuration, Timestamp};
use nyx_srv::{auth::Session, notify, pb_date, ApiError, ApiResult};
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, net::IpAddr, sync::Arc};

pub const EVERY_S: u64 = 300;
/// A year between two scans, whatever was saved.
const MAX_HOURS: i64 = 8760;
const ZERO_MAC: &str = "00:00:00:00:00:00";

/// Every address recorded somewhere, and every MAC address of the IPAM.
struct Known {
    ips: HashSet<IpAddr>,
    macs: HashSet<String>,
}

impl Known {
    async fn load(app: &App, addresses: &[Value]) -> anyhow::Result<Self> {
        let mut ips: HashSet<IpAddr> = addresses.iter().filter_map(|r| s(r, "address").parse().ok()).collect();
        for (coll, field) in [("virtual_assets", "ip"), ("map_nodes", "ip"), ("hardware", "mgmt_ip")] {
            ips.extend(app.core.pb.list(coll, &format!("{field} != ''"), "").await?.iter().filter_map(|r| s(r, field).trim().parse::<IpAddr>().ok()));
        }
        ips.extend(ipam_data(app).await?.0.iter().filter_map(|r| s(r, "gateway").parse::<IpAddr>().ok()));
        Ok(Self { ips, macs: addresses.iter().map(|r| s(r, "mac").trim().to_lowercase()).filter(|m| !m.is_empty()).collect() })
    }

    /// By its MAC address too: a laptop that got another address is no stranger.
    fn has(&self, address: &str, mac: &str) -> bool {
        address.parse().is_ok_and(|ip: IpAddr| self.ips.contains(&ip)) || self.macs.contains(mac)
    }
}

/// The MAC addresses this machine learnt while pinging, from `/proc/net/arp`: those of its own
/// network only, and none from inside a container with a network of its own.
fn arp(table: &str) -> HashMap<IpAddr, String> {
    table.lines().skip(1).filter_map(|l| {
        let mut w = l.split_whitespace();
        let (ip, mac) = (w.next()?.parse().ok()?, w.nth(2)?.to_lowercase());
        (mac.len() == 17 && mac != ZERO_MAC).then_some((ip, mac))
    }).collect()
}

async fn ping(targets: Vec<IpAddr>) -> ApiResult<Vec<IpAddr>> {
    let client = surge_ping::Client::new(&surge_ping::Config::default())
        .map_err(|e| ApiError::bad_request(format!("ICMP socket unavailable ({e}), see the deployment docs")))?;
    let mut set = tokio::task::JoinSet::new();
    for (i, ip) in targets.into_iter().enumerate() {
        let client = client.clone();
        set.spawn(async move {
            let mut pinger = client.pinger(ip, surge_ping::PingIdentifier(i as u16)).await;
            pinger.timeout(std::time::Duration::from_millis(1500));
            pinger.ping(surge_ping::PingSequence(0), &[0; 16]).await.ok().map(|_| ip)
        });
    }
    let mut alive: Vec<IpAddr> = set.join_all().await.into_iter().flatten().collect();
    alive.sort();
    Ok(alive)
}

/// What to write for the devices found, `(address, MAC address or nothing)`, that nothing here
/// knows, and those found for the first time. One may answer at several addresses, and the key of
/// a find is unique: a second write under the same one would undo the whole scan.
fn record(strangers: Vec<(String, String)>, finds: &[&Value], subnet: &Value, now: &str) -> (Vec<Value>, Vec<(String, String)>) {
    let (mut writes, mut new, mut seen) = (vec![], vec![], HashSet::new());
    for (address, mac) in strangers {
        let key = if mac.is_empty() { address.clone() } else { mac.clone() };
        if !seen.insert(key.clone()) {
            continue;
        }
        let of = |k: &str| finds.iter().find(|f| s(f, "key") == k);
        // Found before its MAC address could be read, it is the same device.
        let (same, before) = (of(&key), of(&address).filter(|_| key != address));
        if let (Some(_), Some(b)) = (same, before) {
            writes.push(gone(b));
        }
        match same.or(before) {
            Some(f) => writes.push(patch("ip_finds", f, json!({"key": key, "address": address, "mac": mac, "last_seen": now}))),
            None => {
                writes.push(json!({"method": "POST", "url": "/api/collections/ip_finds/records", "body": {"key": key, "address": address, "mac": mac, "subnet": subnet["id"], "last_seen": now}}));
                new.push((address, mac));
            }
        }
    }
    (writes, new)
}

/// Pings every address of a small IPv4 subnet once. Answers stamp `last_seen` on the addresses
/// recorded; the others are kept as finds, told of when `tell`.
async fn scan(app: &App, subnet: &Value, tell: bool) -> ApiResult<Value> {
    let alive = ping(ipam::scan_targets(subnet).map_err(ApiError::bad_request)?).await?;
    let macs = arp(&std::fs::read_to_string("/proc/net/arp").unwrap_or_default());
    let pb = &app.core.pb;
    let now = pb_date(Timestamp::now());
    let addresses = pb.list("ip_addresses", "", "").await?;
    let known = Known::load(app, &addresses).await?;
    let mut writes: Vec<Value> = addresses.iter().filter(|r| s(r, "address").parse().is_ok_and(|ip: IpAddr| alive.contains(&ip)))
        .map(|r| patch("ip_addresses", r, json!({"last_seen": now}))).collect();

    let finds = pb.list("ip_finds", "", "").await?;
    // Recorded since they were found.
    let (recorded, finds): (Vec<&Value>, Vec<&Value>) = finds.iter().partition(|f| known.has(s(f, "address"), s(f, "mac")));
    writes.extend(recorded.into_iter().map(gone));
    let strangers = alive.iter().map(|ip| (ip.to_string(), macs.get(ip).cloned().unwrap_or_default())).filter(|(address, mac)| !known.has(address, mac)).collect();
    let (found, new) = record(strangers, &finds, subnet, &now);
    writes.extend(found);
    writes.push(patch("subnets", subnet, json!({"scanned_at": now})));
    pb.batch(writes).await?;
    for (address, mac) in new.iter().filter(|_| tell) {
        let detail = if mac.is_empty() { "The IPAM does not know it.".to_string() } else { format!("The IPAM does not know it. Its MAC address: {mac}") };
        notify::emit(&app.core, "state", "warn", &format!("New device on {}: {address}", s(subnet, "name")), &detail, "").await;
    }
    Ok(json!({"alive": alive, "at": now}))
}

fn patch(coll: &str, r: &Value, body: Value) -> Value {
    json!({"method": "PATCH", "url": format!("/api/collections/{coll}/records/{}", s(r, "id")), "body": body})
}

fn gone(find: &Value) -> Value {
    json!({"method": "DELETE", "url": format!("/api/collections/ip_finds/records/{}", s(find, "id"))})
}

fn due(subnet: &Value, now: Timestamp) -> bool {
    let hours = subnet["scan_every"].as_i64().unwrap_or(0).min(MAX_HOURS);
    // A little early, or a scan every hour would drift by the pace of this task.
    hours > 0 && s(subnet, "scanned_at") <= pb_date(now - SignedDuration::from_hours(hours) + SignedDuration::from_secs(EVERY_S as i64 / 2)).as_str()
}

/// One that fails does not keep the others from being scanned.
pub async fn tick(app: &App) -> anyhow::Result<()> {
    let mut failed = vec![];
    for subnet in app.core.pb.list("subnets", "scan_every > 0", "").await? {
        if due(&subnet, Timestamp::now()) {
            // The first one finds all that was never recorded: a list to go through, not news.
            if let Err(e) = scan(app, &subnet, !s(&subnet, "scanned_at").is_empty()).await {
                failed.push(format!("{}: {}", s(&subnet, "name"), e.1));
            }
        }
    }
    anyhow::ensure!(failed.is_empty(), "{}", failed.join("; "));
    Ok(())
}

async fn by_hand(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let subnet = app.core.pb.get("subnets", &id).await.map_err(|_| ApiError::not_found())?;
    scan(&app, &subnet, false).await.map(Json)
}

/// The devices found that are still unknown, those set aside left out.
async fn finds(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let (subnets, addresses, _) = ipam_data(&app).await?;
    let known = Known::load(&app, &addresses).await?;
    let mut rows = app.core.pb.list("ip_finds", "dismissed = false", "-created").await?;
    rows.retain(|f| !known.has(s(f, "address"), s(f, "mac")));
    for r in &mut rows {
        r["subnet_name"] = subnets.iter().find(|n| n["id"] == r["subnet"]).map_or(Value::Null, |n| n["name"].clone());
    }
    Ok(Json(json!(rows)))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/ipam/scan/{id}", post(by_hand)).route("/api/ipam/finds", get(finds)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_addresses_come_from_the_arp_table() {
        let t = "IP address       HW type     Flags       HW address            Mask     Device\n\
                 192.168.1.1      0x1         0x2         AA:bb:cc:dd:ee:01     *        eth0\n\
                 192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        assert_eq!(arp(t), HashMap::from([("192.168.1.1".parse().unwrap(), "aa:bb:cc:dd:ee:01".to_string())]));
        assert!(arp("").is_empty());
    }

    #[test]
    fn a_device_is_known_by_its_address_or_its_mac() {
        let k = Known { ips: HashSet::from(["10.0.0.5".parse().unwrap()]), macs: HashSet::from(["aa:bb:cc:dd:ee:01".to_string()]) };
        assert!(k.has("10.0.0.5", "") && k.has("10.0.0.77", "aa:bb:cc:dd:ee:01"));
        assert!(!k.has("10.0.0.77", "") && !k.has("10.0.0.77", "aa:bb:cc:dd:ee:02"));
    }

    #[test]
    fn a_scan_comes_back_at_its_pace() {
        let now = "2027-01-01T12:00:00Z".parse::<Timestamp>().unwrap();
        let at = |every: i64, last: &str| due(&json!({"scan_every": every, "scanned_at": last}), now);
        assert!(at(6, "") && at(6, "2027-01-01 05:59:00.000Z") && !at(6, "2027-01-01 07:00:00.000Z"));
        assert!(!at(0, ""), "only by hand");
        assert!(at(i64::MAX, "") && !at(i64::MAX, "2027-01-01 05:59:00.000Z"), "a pace out of reach");
    }

    #[test]
    fn a_device_at_two_addresses_is_one_find() {
        let at = |a: &str, m: &str| (a.to_string(), m.to_string());
        let subnet = json!({"id": "lan"});
        let (w, new) = record(vec![at("10.0.0.1", "aa"), at("10.0.0.2", "aa"), at("10.0.0.3", "")], &[], &subnet, "now");
        assert_eq!(w.iter().map(|w| w["body"]["key"].as_str().unwrap()).collect::<Vec<_>>(), ["aa", "10.0.0.3"]);
        assert_eq!(new, [at("10.0.0.1", "aa"), at("10.0.0.3", "")]);
        // Known by its address alone, then by its MAC address too: one record is left.
        let (by_ip, by_mac) = (json!({"id": "i", "key": "10.0.0.2", "address": "10.0.0.2"}), json!({"id": "m", "key": "aa", "address": "10.0.0.1"}));
        let (w, new) = record(vec![at("10.0.0.2", "aa")], &[&by_ip, &by_mac], &subnet, "now");
        assert_eq!((w[0]["method"].as_str(), w[0]["url"].as_str()), (Some("DELETE"), Some("/api/collections/ip_finds/records/i")));
        assert_eq!((w[1]["method"].as_str(), w[1]["url"].as_str(), w.len(), new.len()), (Some("PATCH"), Some("/api/collections/ip_finds/records/m"), 2, 0));
        let (w, _) = record(vec![at("10.0.0.2", "aa")], &[&by_ip], &subnet, "now");
        assert_eq!((w.len(), w[0]["body"]["key"].as_str()), (1, Some("aa")));
    }
}
