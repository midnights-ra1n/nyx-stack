//! Optional link used by nyx-manager, authenticated with a bearer token: read-only, for
//! the manager's overview panels.

use crate::{api, integrations, state::App};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use nyx_proto::sha256_hex;
use nyx_srv::{auth::Session, random_hex, ApiError, ApiResult};
use serde_json::{json, Value};
use std::sync::Arc;

async fn authorize(app: &App, headers: &HeaderMap) -> ApiResult<()> {
    let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid link token");
    let given = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(denied)?;
    let stored = app.core.pb.setting("link_token_hash").await?.ok_or_else(denied)?;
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

/// What each Meross plug draws now, in watts.
async fn power(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    authorize(&app, &headers).await?;
    let st = app.lock();
    Ok(Json(json!(st.power.iter().map(|(name, watts)| json!({"name": name, "watts": watts})).collect::<Vec<_>>())))
}

/// Shown once; only the hash is kept.
async fn new_token(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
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
        .route("/api/link/power", get(power))
        .route("/api/link/token", post(new_token))
        .with_state(app)
}
