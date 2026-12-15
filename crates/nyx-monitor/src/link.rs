//! Optional link used by nyx-manager, authenticated with a bearer token: read-only, for
//! the manager's overview panels.

use crate::{api, integrations, state::App};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use nyx_proto::sha256_hex;
use nyx_srv::{auth::Person, random_hex, ApiError, ApiResult};
use serde_json::{json, Value};
use std::sync::Arc;

async fn authorize(app: &App, headers: &HeaderMap) -> ApiResult<()> {
    authorize_with(app, headers, "link_token_hash").await
}

/// The bearer token must hash to the one kept in `setting`.
pub async fn authorize_with(app: &App, headers: &HeaderMap, setting: &str) -> ApiResult<()> {
    let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid token");
    let given = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(denied)?;
    let stored = app.core.pb.setting(setting).await?.ok_or_else(denied)?;
    if stored.as_str() == Some(sha256_hex(given.as_bytes()).as_str()) { Ok(()) } else { Err(denied()) }
}

/// Fleet health for the manager's dashboard.
async fn overview(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let mut v = api::overview_json(&app, false);
    v["storage"] = Value::Null; // the manager shows counts, not every mount point
    Ok(Json(v))
}

async fn tempo(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    integrations::tempo_now(&app).await.map(Json).map_err(|e| ApiError::bad_request(format!("{e:#}")))
}

async fn pipelines(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    Ok(Json(json!(crate::pipelines::snapshot(&app))))
}

/// What the agents know of each machine, in the inventory's terms, for the manager to fill
/// its records from: nothing is copied unless someone there asks for it.
async fn hosts(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let st = app.lock();
    let mut out: Vec<Value> = st
        .hosts
        .values()
        .filter(|h| h.last_seen > 0)
        .map(|h| {
            let live = h.live.as_ref();
            json!({
                "name": h.name, "kind": h.kind, "hostname": h.hostname, "ip": h.ip, "os": h.os, "kernel": h.kernel, "arch": h.arch,
                "parent": st.hosts.get(&h.parent).map(|p| p.name.clone()), "vmid": h.vmid, "pve_node": h.pve_node, "tags": h.tags,
                "mem_total": live.map(|l| l.report.mem_total), "disk_total": live.map(|l| l.report.disks.iter().map(|d| d.total).sum::<u64>()),
                "disks": live.map_or(vec![], |l| l.smart.iter().map(|d| json!({"device": d.device, "model": d.model, "serial": d.serial, "kind": d.kind, "capacity": d.capacity})).collect()),
                "containers": live.map_or(vec![], |l| l.containers.iter().map(|c| json!({"name": c.name, "image": c.image, "state": c.state, "status": c.status})).collect()),
            })
        })
        .collect();
    out.sort_by_key(|h| h["name"].as_str().unwrap_or_default().to_lowercase());
    Ok(Json(json!(out)))
}

/// When each job with a heartbeat last said it was done, for the manager's backups.
async fn heartbeats(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let st = app.lock();
    Ok(Json(json!(st.probes.values().filter(|p| p.def.kind == "push").map(|p| json!({"name": p.def.name, "last_push": p.last_push})).collect::<Vec<_>>())))
}

/// What each Meross plug draws now, in watts.
async fn power(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let (st, now) = (app.lock(), crate::power::now());
    Ok(Json(json!(st.power.iter().filter(|(_, p)| p.live(now)).map(|(name, p)| p.json(name)).collect::<Vec<_>>())))
}

/// What each host and agent-less Proxmox guest sends and receives now, in bytes per second,
/// with its state: the live layer of the manager's network map. Kept small, as it is polled.
async fn traffic(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let (st, now) = (app.lock(), chrono::Utc::now().timestamp());
    let mut out: Vec<Value> = vec![];
    let mut seen = std::collections::HashSet::new();
    for h in st.hosts.values().filter(|h| h.last_seen > 0) {
        let r = h.live.as_ref().filter(|_| h.online(now)).map(|l| &l.report);
        seen.insert(h.name.to_lowercase());
        out.push(json!({"name": h.name, "hostname": h.hostname, "ip": h.ip, "kind": h.kind, "parent": st.hosts.get(&h.parent).map(|p| &p.name),
            "state": crate::state::host_status(h, now, &st.thresholds), "rx": r.map_or(0, |r| r.net_rx_bps), "tx": r.map_or(0, |r| r.net_tx_bps)}));
    }
    // Guests the Proxmox host reports, for those without an agent of their own.
    for (h, l) in st.hosts.values().filter(|h| h.online(now)).filter_map(|h| Some((h, h.live.as_ref()?))) {
        for g in l.guests.iter().filter(|g| seen.insert(g.name.to_lowercase())) {
            let up = g.status == "running";
            out.push(json!({"name": g.name, "hostname": "", "ip": g.ip, "kind": if g.kind == "qemu" { "vm" } else { "lxc" }, "parent": h.name, "state": if up { "ok" } else { "off" },
                "rx": if up { g.rx_bps } else { 0 }, "tx": if up { g.tx_bps } else { 0 }}));
        }
    }
    Ok(Json(json!(out)))
}

/// The plugs' kWh per Tempo day, peak and off-peak, for the manager's cost history.
async fn power_days(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    integrations::power_days(&app).await.map(Json).map_err(|e| ApiError::bad_request(format!("{e:#}")))
}

/// The plugs' kWh per hour over the last 32 days, for the manager's live costs.
async fn power_hours(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    integrations::power_hours(&app).await.map(Json).map_err(|e| ApiError::bad_request(format!("{e:#}")))
}

/// The plugs' draw over a range, in watts, for the manager's chart.
async fn power_series(State(app): State<Arc<App>>, headers: HeaderMap, Path(range): Path<String>) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let hours = api::range_hours(&range)?;
    integrations::power_series(&app, hours).await.map(Json).map_err(|e| ApiError::bad_request(format!("{e:#}")))
}

/// Shown once; only the hash is kept.
async fn new_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = random_hex(32);
    app.core.pb.set_setting("link_token_hash", &sha256_hex(token.as_bytes()).into()).await?;
    Ok(Json(json!({"token": token})))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/link/overview", get(overview))
        .route("/api/link/tempo", get(tempo))
        .route("/api/link/pipelines", get(pipelines))
        .route("/api/link/hosts", get(hosts))
        .route("/api/link/heartbeats", get(heartbeats))
        .route("/api/link/power", get(power))
        .route("/api/link/power_days", get(power_days))
        .route("/api/link/power_hours", get(power_hours))
        .route("/api/link/power_series/{range}", get(power_series))
        .route("/api/link/traffic", get(traffic))
        .route("/api/link/token", post(new_token))
        .with_state(app)
}
