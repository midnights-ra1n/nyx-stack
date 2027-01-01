//! A read-only copy of another manager, kept up to date on its own: if that one is lost, the
//! inventory, the addresses and the work can still be read, and the copy can take its place by
//! hand. Nothing switches over by itself, and it is no part of the monitor's cluster: two
//! managers written to at once could not be told apart.
//!
//! The copy asks, so nothing needs to reach it. It gets every secret of the source, which an
//! administrator allows there by making a token.

use crate::App;
use anyhow::bail;
use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use jiff::Timestamp;
use nyx_proto::sha256_hex;
use nyx_srv::{
    auth::{Person, Session},
    copy::{authorize, bare, changes, id, remove},
    random_hex, vault, ApiError, ApiResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

pub const EVERY_S: u64 = 900;
const SOURCE: &str = "mirror";
const TOKEN: &str = "mirror_token_hash";
const SETTINGS: [&str; 9] = ["dhcp", "link", "nextcloud", "proxmox", "nextdns", "reminders", "dashboard", "costs", "interface_manager"];
/// What makes a manager more than a fresh install.
const MAIN: [&str; 6] = ["hardware", "virtual_assets", "subnets", "ip_addresses", "deployments", "interventions"];
/// Messages already sent are of no use elsewhere; files go apart, one by one.
const LEFT_OUT: [&str; 2] = ["notif_events", "attachments"];
const BLANK: &str = "the other manager is empty now: nothing was deleted here. Restore it, or stop copying to work with this copy";

#[derive(Default)]
pub struct Mirror {
    state: Mutex<Live>,
    /// Held while a copy runs: stopping waits for it, or it could still write.
    running: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct Live {
    on: bool,
    copied: i64,
    error: String,
    /// Of each collection as last copied: one that did not change is not sent again.
    hashes: HashMap<String, String>,
}

impl Mirror {
    /// This manager copies another one: it changes nothing by itself.
    pub fn on(&self) -> bool {
        self.state.lock().unwrap().on
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Source {
    url: String,
    token: String,
    /// Agreed to lose what this manager holds.
    #[serde(skip_serializing)]
    replace: bool,
}

async fn source(app: &App) -> anyhow::Result<Option<Source>> {
    let saved = app.core.pb.setting(SOURCE).await?.and_then(|v| serde_json::from_value::<Source>(v).ok());
    Ok(saved.filter(|s| !s.url.is_empty()))
}

/// At start, before anything that writes.
pub async fn init(app: &App) -> anyhow::Result<()> {
    let on = source(app).await?.is_some();
    app.mirror.state.lock().unwrap().on = on;
    Ok(())
}

fn collections(app: &App) -> impl Iterator<Item = &'static str> {
    let specs = app.core.crud;
    specs.iter().map(|s| s.name).filter(|n| !LEFT_OUT.contains(n))
}

// --- The manager that is copied ---

#[derive(Deserialize)]
struct Ask {
    coll: String,
    /// Of what the copy has already.
    #[serde(default)]
    hash: String,
}

async fn rows(State(app): State<Arc<App>>, headers: HeaderMap, Json(q): Json<Ask>) -> ApiResult<Json<Value>> {
    let pb = &app.core.pb;
    authorize(pb, &headers, TOKEN).await?;
    let rows: Vec<Value> = match q.coll.as_str() {
        "settings" => pb.list("settings", "", "key").await?.iter().filter(|r| r["key"].as_str().is_some_and(|k| SETTINGS.contains(&k))).map(|r| {
            // Sealed with a key of this manager, which the copy has not.
            let mut value = r["value"].clone();
            vault::open_all(&mut value);
            json!({"key": r["key"], "value": value})
        }).collect(),
        c if c == "attachments" || collections(&app).any(|n| n == c) => pb.list(c, "", "id").await?.iter().map(bare).collect(),
        _ => return Err(ApiError::not_found()),
    };
    let hash = sha256_hex(&serde_json::to_vec(&rows)?);
    Ok(Json(if hash == q.hash { json!({"hash": hash}) } else { json!({"hash": hash, "rows": rows}) }))
}

#[derive(Deserialize)]
struct AskFile {
    id: String,
}

async fn file(State(app): State<Arc<App>>, headers: HeaderMap, Json(q): Json<AskFile>) -> ApiResult<Response> {
    let pb = &app.core.pb;
    authorize(pb, &headers, TOKEN).await?;
    let rec = pb.get("attachments", &q.id).await.map_err(|_| ApiError::not_found())?;
    let bytes = pb.file("attachments", id(&rec), rec["file"].as_str().unwrap_or_default()).await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}

/// Shown once; only the hash is kept. A new one shuts out the copy that uses the old one.
async fn new_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = random_hex(32);
    app.core.pb.set_setting(TOKEN, &sha256_hex(token.as_bytes()).into()).await?;
    Ok(Json(json!({"token": token})))
}

async fn drop_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    app.core.pb.set_setting(TOKEN, &Value::Null).await?;
    Ok(Json(Value::Null))
}

// --- The copy ---

async fn call(app: &App, s: &Source, path: &str, body: &Value) -> anyhow::Result<reqwest::Response> {
    let res = app.http.post(format!("{}/api/mirror/{path}", s.url)).bearer_auth(&s.token).json(body).timeout(std::time::Duration::from_secs(300)).send().await?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let why = serde_json::from_str::<Value>(&text).ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or(text);
        bail!("{status}: {}", why.chars().take(200).collect::<String>());
    }
    Ok(res)
}

/// The copy's turn, every [`EVERY_S`].
pub async fn run(app: &Arc<App>) -> anyhow::Result<()> {
    let _running = app.mirror.running.lock().await;
    let Some(s) = source(app).await?.filter(|_| app.mirror.on()) else { return Ok(()) };
    let done = copy(app, &s).await;
    let mut live = app.mirror.state.lock().unwrap();
    match &done {
        Ok(()) => (live.copied, live.error) = (Timestamp::now().as_second(), String::new()),
        Err(e) => live.error = format!("{e:#}"),
    }
    done
}

/// The source lost everything while this copy still has it: a fresh install, not a wish to
/// delete it all.
fn emptied(got: &[(String, Vec<Value>, String)], mine: bool) -> bool {
    mine && MAIN.iter().all(|m| got.iter().any(|(c, rows, _)| c == m && rows.is_empty()))
}

async fn copy(app: &App, s: &Source) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    // All of it first: a source that fails half way leaves the copy as it was.
    let mut got = vec![];
    for coll in collections(app).chain(["attachments", "settings"]) {
        let hash = app.mirror.state.lock().unwrap().hashes.get(coll).cloned().unwrap_or_default();
        let mut v: Value = call(app, s, "rows", &json!({"coll": coll, "hash": hash})).await?.json().await?;
        if let (Value::Array(rows), Some(hash)) = (v["rows"].take(), v["hash"].as_str()) {
            got.push((coll.to_string(), rows, hash.to_string()));
        }
    }
    if emptied(&got, holds(app).await?) {
        bail!(BLANK);
    }
    for (coll, rows, hash) in got {
        if !app.mirror.on() {
            return Ok(()); // stopped meanwhile
        }
        match coll.as_str() {
            "settings" => settings(app, &rows).await?,
            "attachments" => attachments(app, s, rows).await?,
            _ => pb.batch(changes(&coll, &pb.list(&coll, "", "").await?, &rows)).await?,
        }
        app.mirror.state.lock().unwrap().hashes.insert(coll, hash);
    }
    Ok(())
}

async fn settings(app: &App, rows: &[Value]) -> anyhow::Result<()> {
    for r in rows {
        let Some(key) = r["key"].as_str().filter(|k| SETTINGS.contains(k)) else { continue };
        if app.core.pb.setting(key).await?.as_ref() != Some(&r["value"]) {
            app.core.pb.set_setting(key, &r["value"]).await?;
        }
    }
    Ok(())
}

/// Files keep their record's id. Their stored name differs: PocketBase gives each its own.
async fn attachments(app: &App, s: &Source, mut theirs: Vec<Value>) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    theirs.iter_mut().filter_map(Value::as_object_mut).for_each(|o| drop(o.remove("file")));
    let mine = pb.list("attachments", "", "").await?;
    let (new, known): (Vec<Value>, Vec<Value>) = theirs.into_iter().partition(|r| !mine.iter().any(|m| id(m) == id(r)));
    // Read for what is gone, so the new ones count as there.
    let there: Vec<Value> = known.iter().chain(&new).cloned().collect();
    let mut writes = changes("attachments", &mine, &there);
    writes.retain(|w| !new.iter().any(|n| id(n) == id(&w["body"]) && w["method"] == "PUT"));
    pb.batch(writes).await?;
    for r in &new {
        let bytes = call(app, s, "file", &json!({"id": r["id"]})).await?.bytes().await?.to_vec();
        let text = |k: &str| r[k].as_str().map_or_else(|| r[k].to_string(), String::from);
        let fields = ["id", "coll", "record", "name", "size", "mime"].map(|k| (k, text(k)));
        pb.upload("attachments", &fields, "file", &text("name"), &text("mime"), bytes).await?;
    }
    Ok(())
}

async fn holds(app: &App) -> anyhow::Result<bool> {
    for coll in MAIN {
        if app.core.pb.first(coll, "").await?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn status(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = app.core.pb.setting(TOKEN).await?.is_some_and(|v| v.is_string());
    let from = source(&app).await?;
    let live = app.mirror.state.lock().unwrap();
    Ok(Json(json!({"token": token, "copy": from.map(|s| json!({"url": s.url, "copied": live.copied, "error": live.error}))})))
}

async fn start(_: Person, State(app): State<Arc<App>>, Json(mut s): Json<Source>) -> ApiResult<Json<Value>> {
    if app.core.shared {
        return Err(ApiError::bad_request("this manager shares its database with a monitor, which a copy would change too: use one with a database of its own"));
    }
    s.url = nyx_srv::database::check_url(&s.url).await?;
    s.token = s.token.trim().to_string();
    call(&app, &s, "rows", &json!({"coll": "work_categories"})).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    if !s.replace && holds(&app).await? {
        return Err(ApiError::new(StatusCode::CONFLICT, "this manager has records of its own, which the copy would replace"));
    }
    app.core.pb.set_setting(SOURCE, &json!(s)).await?;
    *app.mirror.state.lock().unwrap() = Live { on: true, ..Live::default() };
    tokio::spawn(async move {
        if let Err(e) = run(&app).await {
            eprintln!("copy of the other manager: {e:#}");
        }
    });
    Ok(Json(Value::Null))
}

/// The copy becomes a manager like any other, with all it holds.
async fn stop(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    // First refused to the copy, then waited for: what it writes is whole.
    app.core.pb.set_setting(SOURCE, &Value::Null).await?;
    app.mirror.state.lock().unwrap().on = false;
    let _running = app.mirror.running.lock().await;
    *app.mirror.state.lock().unwrap() = Live::default();
    Ok(Json(Value::Null))
}

/// What a copy still takes: what is its own, and questions that are sent as a POST.
const OPEN: [&str; 16] = [
    "/api/backup/auto",
    "/api/auth/", "/api/accounts", "/api/tokens", "/api/mirror", "/api/system/", "/api/settings/updates", "/api/ipam/simulate",
    "/api/notify/preview", "/api/notify/translate", "/api/dns/check", "/api/proxmox/", "/mcp", "/api/monitor/", "/api/map/export", "/api/qr",
];

fn refused(method: &Method, path: &str) -> bool {
    !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) && !OPEN.iter().any(|p| path.starts_with(p))
}

/// Refuses on a copy what the next one would undo.
pub async fn guard(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    if app.mirror.on() && refused(req.method(), req.uri().path()) {
        return ApiError::new(StatusCode::CONFLICT, "this manager is a read-only copy: make this change on the other one, or stop copying in Settings, Backup").into_response();
    }
    next.run(req).await
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/mirror", get(status).put(start).delete(stop))
        .route("/api/mirror/token", post(new_token).delete(drop_token))
        .route("/api/mirror/rows", post(rows))
        .route("/api/mirror/file", post(file))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_can_be_read_and_keeps_its_own_accounts() {
        assert!(refused(&Method::POST, "/api/c/hardware") && refused(&Method::DELETE, "/api/tasks/x") && refused(&Method::PUT, "/api/settings/link") && refused(&Method::POST, "/api/ipam/scan/x"));
        assert!(refused(&Method::PUT, "/api/interface"), "copied too");
        assert!(!refused(&Method::GET, "/api/c/hardware") && !refused(&Method::POST, "/api/auth/login") && !refused(&Method::DELETE, "/api/mirror") && !refused(&Method::POST, "/api/ipam/simulate"));
    }

    #[test]
    fn a_source_installed_again_deletes_nothing() {
        let all = |rows: Vec<Value>| MAIN.iter().map(|c| (c.to_string(), rows.clone(), String::new())).collect::<Vec<_>>();
        assert!(emptied(&all(vec![]), true) && !emptied(&all(vec![]), false), "a first copy of an empty one is fine");
        assert!(!emptied(&all(vec![json!({"id": "a"})]), true));
        assert!(!emptied(&all(vec![])[1..], true), "the one that did not change still has records");
    }
}
