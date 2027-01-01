//! Around the inventory: files attached to records, QR codes for labels, read-only shares,
//! DNS checks, repeating interventions and the reminders of licences, backups and decisions.

use crate::{map, App};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use nyx_srv::in_days;
use jiff::{civil::Date, tz::TimeZone, Span, Timestamp};
use nyx_proto::sha256_hex;
use nyx_srv::{auth::Session, notify, pb_date, pb_quote, random_hex, ApiError, ApiResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, net::IpAddr, sync::Arc};

/// Records files can be attached to.
const ATTACHABLE: [&str; 10] = ["hardware", "virtual_assets", "components", "racks", "interventions", "deployments", "decisions", "subscriptions", "backups", "runbooks"];
const MAX_FILE: usize = 50 * 1024 * 1024;
/// Shown in the page as they are; anything else is downloaded, so an uploaded page or SVG never runs here.
const INLINE: [&str; 5] = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"];

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// A file name safe to store and to send back in a header.
fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '"' | ';')).take(120).collect();
    if name.trim().is_empty() { "file".into() } else { name.trim().to_string() }
}

/// Percent-decoding of the file name the browser sends in a header.
fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn upload(_: Session, State(app): State<Arc<App>>, Path((coll, id)): Path<(String, String)>, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    if !ATTACHABLE.contains(&coll.as_str()) || !is_id(&id) {
        return Err(ApiError::not_found());
    }
    if body.is_empty() || body.len() > MAX_FILE {
        return Err(ApiError::bad_request("a file must hold between 1 byte and 50 MB"));
    }
    app.core.pb.get(&coll, &id).await.map_err(|_| ApiError::not_found())?;
    let name = clean_name(&decode(headers.get("x-file-name").and_then(|v| v.to_str().ok()).unwrap_or("file")));
    let mime = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).filter(|m| m.len() < 100 && m.contains('/')).unwrap_or("application/octet-stream").to_string();
    let size = body.len().to_string();
    let rec = app
        .core
        .pb
        .upload("attachments", &[("coll", coll), ("record", id), ("name", name.clone()), ("size", size), ("mime", mime.clone())], "file", &name, &mime, body.to_vec())
        .await
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    Ok(Json(rec))
}

#[derive(Deserialize)]
struct Download {
    #[serde(default)]
    download: bool,
}

async fn download(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Query(q): Query<Download>) -> ApiResult<Response> {
    if !is_id(&id) {
        return Err(ApiError::not_found());
    }
    let rec = app.core.pb.get("attachments", &id).await.map_err(|_| ApiError::not_found())?;
    let stored = rec["file"].as_str().unwrap_or_default();
    let bytes = app.core.pb.file("attachments", &id, stored).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let mime = rec["mime"].as_str().unwrap_or_default();
    let inline = !q.download && INLINE.contains(&mime);
    let name = clean_name(rec["name"].as_str().unwrap_or("file"));
    let ascii: String = name.chars().map(|c| if c.is_ascii() { c } else { '_' }).collect();
    Ok((
        [
            (header::CONTENT_TYPE, if inline { mime.to_string() } else { "application/octet-stream".into() }),
            (header::CONTENT_DISPOSITION, format!("{}; filename=\"{ascii}\"", if inline { "inline" } else { "attachment" })),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (header::CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'".into()),
        ],
        bytes,
    )
        .into_response())
}

/// Files whose record is gone. Run hourly, so deleting a record needs no extra step.
pub async fn tidy_attachments(app: &App) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    let mut known: HashMap<(String, String), bool> = HashMap::new();
    for a in pb.list("attachments", "", "").await? {
        let key = (a["coll"].as_str().unwrap_or_default().to_string(), a["record"].as_str().unwrap_or_default().to_string());
        if !known.contains_key(&key) {
            // A failure must not read as "gone": the files would be deleted.
            let exists = ATTACHABLE.contains(&key.0.as_str()) && is_id(&key.1) && pb.first(&key.0, &format!("id = {}", pb_quote(&key.1))).await?.is_some();
            known.insert(key.clone(), exists);
        }
        if !known[&key] {
            pb.delete("attachments", a["id"].as_str().unwrap_or_default()).await?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct QrQuery {
    text: String,
}

/// A QR code as SVG, for the labels printed from the inventory.
async fn qr(_: Session, Query(q): Query<QrQuery>) -> ApiResult<Response> {
    if q.text.is_empty() || q.text.len() > 512 {
        return Err(ApiError::bad_request("a QR code holds 1 to 512 characters"));
    }
    let code = qrcode::QrCode::with_error_correction_level(q.text.as_bytes(), qrcode::EcLevel::M).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let svg = code.render::<qrcode::render::svg::Color>().min_dimensions(160, 160).quiet_zone(true).build();
    Ok(([(header::CONTENT_TYPE, "image/svg+xml"), (header::CACHE_CONTROL, "max-age=86400")], svg).into_response())
}

/// What a share may show.
const SHAREABLE: [&str; 3] = ["hardware", "virtual_assets", "map"];
/// All a share says of a record, as `PUBLIC_FIELDS` on its page: a field added later stays private.
const PUBLIC: [&str; 20] = ["name", "tags", "category", "type", "manufacturer", "model", "serial", "status", "location", "cpu", "ram", "storage", "ports", "firmware", "parent", "hostname", "vcpu", "ram_mb", "disk_gb", "warranty_until"];

#[derive(Deserialize)]
struct NewShare {
    coll: String,
    #[serde(default)]
    record: String,
    #[serde(default)]
    label: String,
    /// 0 for a link that does not expire.
    #[serde(default)]
    days: i64,
}

/// A read-only link; the token is shown once, only its hash is kept.
async fn create_share(_: Session, State(app): State<Arc<App>>, Json(b): Json<NewShare>) -> ApiResult<Json<Value>> {
    if !SHAREABLE.contains(&b.coll.as_str()) || (b.coll != "map" && !is_id(&b.record)) || !(0..=3650).contains(&b.days) {
        return Err(ApiError::bad_request("cannot share this"));
    }
    if b.coll != "map" {
        app.core.pb.get(&b.coll, &b.record).await.map_err(|_| ApiError::not_found())?;
    }
    let token = random_hex(24);
    let expires = if b.days > 0 { pb_date(Timestamp::now() + in_days(b.days)) } else { String::new() };
    let label: String = b.label.chars().take(120).collect();
    let rec = app.core.pb.create("shares", &json!({"token_hash": sha256_hex(token.as_bytes()), "coll": b.coll, "record": b.record, "label": label, "expires_at": expires})).await?;
    Ok(Json(json!({"id": rec["id"], "token": token})))
}

fn public_part(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.retain(|k, _| PUBLIC.contains(&k.as_str()));
    }
    v
}

fn parse_date(s: &str) -> Option<Timestamp> {
    s.parse::<Timestamp>().ok()
}

/// The shared record, for anyone holding the link: no session needed, nothing writable.
async fn public(State(app): State<Arc<App>>, Path(token): Path<String>) -> ApiResult<Response> {
    let gone = || ApiError::new(StatusCode::NOT_FOUND, "this link does not exist or has expired");
    if token.len() != 48 || !token.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(gone());
    }
    let pb = &app.core.pb;
    let share = pb.first("shares", &format!("token_hash = {}", pb_quote(&sha256_hex(token.as_bytes())))).await?.ok_or_else(gone)?;
    if share["expires_at"].as_str().and_then(parse_date).is_some_and(|e| e < Timestamp::now()) {
        return Err(gone());
    }
    let (coll, id) = (share["coll"].as_str().unwrap_or_default(), share["record"].as_str().unwrap_or_default());
    let body = match coll {
        "map" => {
            let nodes = pb.list("map_nodes", "", "").await?;
            let links = map::with_vpn(&nodes, &pb.list("map_links", "", "").await?, &pb.list("vpn_links", "", "").await?);
            let links = map::with_cables(&nodes, links, &pb.list("ports", "", "").await?, &pb.list("hardware", "", "").await?);
            let svg = map::export("svg", &nodes, &links, &pb.list("map_zones", "", "").await?).map(|e| e.0).unwrap_or_default();
            json!({"kind": "map", "label": share["label"], "svg": svg})
        }
        "hardware" | "virtual_assets" => {
            let rec = pb.get(coll, id).await.map_err(|_| gone())?;
            let mut out = json!({"kind": coll, "label": share["label"], "record": public_part(rec.clone())});
            if coll == "hardware" {
                let of = format!("device = {}", pb_quote(id));
                out["components"] = json!(pb.list("components", &of, "type,name").await?.into_iter().map(|c| json!({"name": c["name"], "type": c["type"], "model": c["model"], "capacity": c["capacity"], "slot": c["slot"], "status": c["status"]})).collect::<Vec<_>>());
                out["ports"] = json!(pb.list("ports", &of, "name").await?.into_iter().map(|p| json!({"name": p["name"], "speed": p["speed"], "vlan": p["vlan"]})).collect::<Vec<_>>());
            }
            let name = rec["name"].as_str().unwrap_or_default();
            out["guests"] = json!(pb.list("virtual_assets", &format!("parent = {}", pb_quote(name)), "name").await?.into_iter().map(|g| json!({"name": g["name"], "type": g["type"], "status": g["status"]})).collect::<Vec<_>>());
            out
        }
        _ => return Err(gone()),
    };
    Ok(([(header::CACHE_CONTROL, "no-store"), (header::HeaderName::from_static("x-robots-tag"), "noindex")], Json(body)).into_response())
}

/// What a DNS record says against what resolving it gives, and against the IPAM.
fn dns_verdict(record: &Value, resolved: &[IpAddr], addresses: &[Value]) -> Value {
    let (name, kind, value) = (record["name"].as_str().unwrap_or_default(), record["type"].as_str().unwrap_or("A"), record["value"].as_str().unwrap_or_default().trim());
    let mut problems: Vec<String> = vec![];
    if matches!(kind, "A" | "AAAA") {
        match value.parse::<IpAddr>() {
            Err(_) => problems.push(format!("{value} is not an address")),
            Ok(ip) => {
                if !resolved.is_empty() && !resolved.contains(&ip) {
                    let got: Vec<String> = resolved.iter().map(ToString::to_string).collect();
                    problems.push(format!("resolves to {}, not {ip}", got.join(", ")));
                }
                let short = name.split('.').next().unwrap_or(name).to_lowercase();
                match addresses.iter().find(|a| a["address"].as_str() == Some(value)) {
                    None => problems.push(format!("{ip} is not in the IPAM")),
                    Some(a) => {
                        let names: Vec<String> = ["hostname", "device"].iter().filter_map(|k| a[*k].as_str()).filter(|n| !n.is_empty()).map(|n| n.split('.').next().unwrap_or(n).to_lowercase()).collect();
                        if !names.is_empty() && !names.contains(&short) {
                            problems.push(format!("the IPAM gives {ip} to {}", names.join(", ")));
                        }
                    }
                }
            }
        }
    }
    if resolved.is_empty() && matches!(kind, "A" | "AAAA" | "CNAME") {
        problems.push("does not resolve from the manager".into());
    }
    json!({"id": record["id"], "resolved": resolved.iter().map(ToString::to_string).collect::<Vec<_>>(), "problems": problems})
}

/// Resolves every A, AAAA and CNAME record with the manager's own resolver.
async fn dns_check(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let records = app.core.pb.list("dns_records", "", "name").await?;
    let addresses = app.core.pb.list("ip_addresses", "", "").await?;
    let mut set = tokio::task::JoinSet::new();
    for (i, r) in records.iter().enumerate() {
        let name = r["name"].as_str().unwrap_or_default().trim_end_matches('.').to_string();
        set.spawn(async move {
            let found = tokio::time::timeout(std::time::Duration::from_secs(3), tokio::net::lookup_host((name.as_str(), 0))).await;
            let mut ips: Vec<IpAddr> = found.ok().and_then(Result::ok).map(|it| it.map(|a| a.ip()).collect()).unwrap_or_default();
            ips.sort();
            ips.dedup();
            (i, ips)
        });
    }
    let mut resolved = vec![vec![]; records.len()];
    for (i, ips) in set.join_all().await {
        resolved[i] = ips;
    }
    Ok(Json(json!(records.iter().zip(&resolved).map(|(r, ips)| dns_verdict(r, ips, &addresses)).collect::<Vec<_>>())))
}

/// The day a repeating intervention comes back, from the day it was done.
pub fn next_date(done: Date, every: u32, unit: &str) -> Option<Date> {
    if every == 0 {
        return None;
    }
    match unit {
        "days" => Span::new().try_days(every),
        "weeks" => Span::new().try_weeks(every),
        "months" => Span::new().try_months(every),
        "years" => Span::new().try_years(every),
        _ => return None,
    }
    .and_then(|s| done.checked_add(s))
    .ok()
}

/// Every step back to undone, for the next round of a repeating intervention.
fn untick(checklist: &str) -> String {
    checklist.lines().map(|l| l.replacen("- [x]", "- [ ]", 1).replacen("- [X]", "- [ ]", 1)).collect::<Vec<_>>().join("\n")
}

/// Each repeating intervention done gets its next one, planned and unticked, once.
pub async fn repeat_interventions(app: &App) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    for i in pb.list("interventions", "status = 'done' && every > 0 && next_made = false", "").await? {
        let done = i["done_at"].as_str().and_then(parse_date).unwrap_or_else(Timestamp::now).to_zoned_datetime(TimeZone::UTC).date();
        let every = i["every"].as_f64().unwrap_or(0.0).max(0.0) as u32;
        if let Some(next) = next_date(done, every, i["every_unit"].as_str().unwrap_or_default()) {
            pb.create("interventions", &json!({
                "title": i["title"], "type": i["type"], "asset": i["asset"], "owner": i["owner"], "category": i["category"], "tags": i["tags"], "status": "todo",
                "scheduled_at": format!("{next} 00:00:00.000Z"), "every": i["every"], "every_unit": i["every_unit"], "checklist": untick(i["checklist"].as_str().unwrap_or_default()),
            }))
            .await?;
        }
        pb.update("interventions", i["id"].as_str().unwrap_or_default(), &json!({"next_made": true})).await?;
    }
    Ok(())
}

async fn setting_days(app: &App, key: &str, default: i64) -> anyhow::Result<i64> {
    Ok(app.core.pb.setting("reminders").await?.and_then(|s| s[key].as_i64()).filter(|d| *d > 0).unwrap_or(default))
}

/// Whether a reminder is due again: never sent, or sent before `since`.
fn not_reminded_since(rec: &Value, since: Timestamp) -> bool {
    rec["reminded_at"].as_str().and_then(parse_date).is_none_or(|r| r < since)
}

/// Decisions to take, licences and subscriptions ending, and backups never or long ago restored.
pub async fn reminders(app: &App) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    let now = Timestamp::now();
    let stamp = json!({"reminded_at": pb_date(now)});
    let soon = pb_quote(&pb_date(now + in_days(setting_days(app, "task_days", 1).await?)));
    for d in pb.list("decisions", &format!("status = 'proposed' && scheduled_at != '' && scheduled_at <= {soon} && reminded_at = ''"), "").await? {
        notify::emit(&app.core, "task", "info", &format!("Decision to take: {}", d["title"].as_str().unwrap_or_default()), &crate::api::on_day("To decide by", &d["scheduled_at"]), d["scope"].as_str().unwrap_or_default()).await;
        pb.update("decisions", d["id"].as_str().unwrap_or_default(), &stamp).await?;
    }
    let lead = setting_days(app, "license_days", 30).await?;
    for s in pb.list("subscriptions", &format!("expires_at != '' && expires_at <= {}", pb_quote(&pb_date(now + in_days(lead)))), "").await? {
        let Some(ends) = s["expires_at"].as_str().and_then(parse_date) else { continue };
        // Renewed since the last reminder: its new end date gets one too.
        if not_reminded_since(&s, ends - in_days(lead)) {
            let verb = if ends < now { "Expired" } else { "Expires soon" };
            notify::emit(&app.core, "task", "warn", &format!("{verb}: {}", s["name"].as_str().unwrap_or_default()), &crate::api::on_day(if ends < now { "Ended on" } else { "Ends on" }, &s["expires_at"]), s["asset"].as_str().unwrap_or_default()).await;
            pb.update("subscriptions", s["id"].as_str().unwrap_or_default(), &stamp).await?;
        }
    }
    let months = setting_days(app, "restore_months", 6).await?;
    let stale = Span::new().try_months(months).and_then(|m| now.to_zoned_datetime(TimeZone::UTC).checked_sub(m)).map_or(now, |t| t.timestamp());
    for b in pb.list("backups", "", "").await? {
        let tested = b["last_test_at"].as_str().and_then(parse_date);
        if tested.is_none_or(|t| t < stale) && not_reminded_since(&b, now - in_days(30)) {
            let what = b["asset"].as_str().unwrap_or_default();
            let msg = tested.map_or("Never tested".to_string(), |t| format!("Last tested on {}", t.strftime("%F")));
            notify::emit(&app.core, "task", "warn", &format!("Restore test due: {what}"), &msg, what).await;
            pb.update("backups", b["id"].as_str().unwrap_or_default(), &stamp).await?;
        }
    }
    Ok(())
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/attachments/{coll}/{id}", post(upload).layer(DefaultBodyLimit::max(MAX_FILE + 1024)))
        .route("/api/attachments/{id}", get(download))
        .route("/api/qr", get(qr))
        .route("/api/shares", post(create_share))
        .route("/api/public/{token}", get(public))
        .route("/api/dns/check", post(dns_check))
        .route("/api/dns/sync", get(crate::dns_sync::last).post(crate::dns_sync::sync_now))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> Date {
        s.parse().unwrap()
    }

    #[test]
    fn repeating_interventions_come_back_after_their_interval() {
        assert_eq!(next_date(day("2026-01-31"), 1, "months"), Some(day("2026-02-28")));
        assert_eq!(next_date(day("2026-03-01"), 2, "weeks"), Some(day("2026-03-15")));
        assert_eq!(next_date(day("2026-03-01"), 3, "years"), Some(day("2029-03-01")));
        assert_eq!(next_date(day("2026-03-01"), 10, "days"), Some(day("2026-03-11")));
        assert_eq!(next_date(day("2026-03-01"), 0, "days"), None);
        assert_eq!(next_date(day("2026-03-01"), 1, "fortnights"), None);
        assert!(["days", "weeks", "months", "years"].iter().all(|u| next_date(day("2026-03-01"), u32::MAX, u).is_none()), "past the calendar");
    }

    #[test]
    fn the_next_round_starts_unticked() {
        assert_eq!(untick("- [x] Dust\n- [ ] Test\n- [X] Log"), "- [ ] Dust\n- [ ] Test\n- [ ] Log");
    }

    #[test]
    fn file_names_cannot_escape_or_break_a_header() {
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\docs\\invoice \"2026\".pdf"), "invoice 2026.pdf");
        assert_eq!(clean_name("  "), "file");
        assert_eq!(decode("facture%20n%C2%B01.pdf"), "facture n°1.pdf");
        assert_eq!(decode("100%"), "100%");
        assert!(!is_id("../x") && is_id("abc123"));
    }

    #[test]
    fn dns_records_are_checked_against_resolution_and_the_ipam() {
        let ipam = [json!({"address": "10.0.0.5", "hostname": "nas"}), json!({"address": "10.0.0.6", "device": "pve-01"})];
        let rec = |name: &str, value: &str| json!({"id": "x", "name": name, "type": "A", "value": value});
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(dns_verdict(&rec("nas.home.lan", "10.0.0.5"), &[ip("10.0.0.5")], &ipam)["problems"], json!([]));
        assert_eq!(dns_verdict(&rec("nas.home.lan", "10.0.0.5"), &[ip("10.0.0.9")], &ipam)["problems"], json!(["resolves to 10.0.0.9, not 10.0.0.5"]));
        assert_eq!(dns_verdict(&rec("web.home.lan", "10.0.0.6"), &[ip("10.0.0.6")], &ipam)["problems"], json!(["the IPAM gives 10.0.0.6 to pve-01"]));
        assert_eq!(dns_verdict(&rec("x.lan", "10.0.0.7"), &[], &ipam)["problems"], json!(["10.0.0.7 is not in the IPAM", "does not resolve from the manager"]));
    }

    #[test]
    fn shares_show_only_what_their_page_does() {
        let v = public_part(json!({"name": "nas", "price": 900, "notes": "root pw", "mgmt_ip": "10.0.0.2", "ip": "10.0.0.3", "sip_server": "pbx", "id": "x", "added_later": 1, "model": "DS920+"}));
        assert_eq!(v, json!({"name": "nas", "model": "DS920+"}));
    }
}
