//! Monitoring cluster (beta): other monitors, at other sites, run the probes of this one and
//! say what they see. With a monitor on a VPS and a node at home, a cut of the home internet
//! is told apart from services that fail: the node goes silent, one alert says so, and the
//! probes it last saw up, and the hosts tagged with its name, wait for it instead of alerting.
//!
//! The node calls the primary every [`SYNC_S`] seconds with its results, and the answer brings
//! the probes to run: nothing listens on the node, which can sit behind NAT.

use crate::{
    probes::{self, ProbeLive},
    state::{App, Wanted},
};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use nyx_proto::sha256_hex;
use nyx_srv::{auth::{Person, Session}, random_hex, ApiError, ApiResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::Duration,
};

pub const SYNC_S: u64 = 30;
/// Missing three calls in a row: its site is taken as cut off.
const SILENT_S: i64 = 3 * SYNC_S as i64;
/// Probes of the primary run on a node under these ids, apart from its own.
pub const PREFIX: &str = "cluster:";

/// What a node last said of one probe.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Seen {
    pub up: bool,
    #[serde(default)]
    pub latency_ms: f64,
    #[serde(default)]
    pub message: String,
}

#[derive(Default)]
pub struct Node {
    pub last_seen: i64,
    pub version: String,
    pub results: HashMap<String, Seen>,
}

#[derive(Default)]
pub struct Cluster {
    /// Primary side: the nodes that called since this monitor started, by name.
    pub nodes: BTreeMap<String, Node>,
    /// Node side: when the primary last answered, and the last error.
    pub synced: i64,
    pub error: String,
}

impl Cluster {
    fn silent(n: &Node, now: i64) -> bool {
        now - n.last_seen > SILENT_S
    }

    /// A node still calling that sees the probe up: what fails is the way from here.
    pub fn up_elsewhere(&self, probe: &str, now: i64) -> Option<&str> {
        self.nodes.iter().find(|(_, n)| !Self::silent(n, now) && n.results.get(probe).is_some_and(|s| s.up)).map(|(name, _)| name.as_str())
    }

    /// A silent node last saw the probe up: the cut of its site may be all that fails.
    pub fn waits_for(&self, probe: &str, now: i64) -> Option<&str> {
        self.nodes.iter().find(|(_, n)| Self::silent(n, now) && n.results.get(probe).is_some_and(|s| s.up)).map(|(name, _)| name.as_str())
    }

    /// A host tagged with the name of a silent node: its site is cut off, not the host down.
    pub fn explains(&self, tags: &[String], now: i64) -> bool {
        self.nodes.iter().any(|(name, n)| Self::silent(n, now) && tags.iter().any(|t| t.eq_ignore_ascii_case(name)))
    }
}

fn name_ok(name: &str) -> bool {
    (1..=40).contains(&name.len()) && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
}

#[derive(Deserialize)]
struct Call {
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    results: HashMap<String, Seen>,
}

/// Primary side: a node's results in, the probes it is to run out. Heartbeats stay here,
/// as jobs call this monitor.
async fn report(State(app): State<Arc<App>>, headers: HeaderMap, Json(c): Json<Call>) -> ApiResult<Json<Value>> {
    crate::link::authorize_with(&app, &headers, "cluster_token_hash").await?;
    if !name_ok(&c.name) {
        return Err(ApiError::bad_request("a node name is letters, digits, - and _"));
    }
    let mut rows = app.core.pb.list("probes", "enabled = true && type != 'push'", "").await?;
    for r in &mut rows {
        if let Some(o) = r.as_object_mut() {
            o.retain(|k, _| !["push_token", "last_push", "collectionId", "collectionName"].contains(&k.as_str()));
            // A node has its own key: it gets the passwords plain, over this authenticated call, and keeps them in RAM.
            if let Some(snmp) = o.get_mut("snmp") {
                nyx_srv::vault::open_fields(snmp, nyx_srv::vault::SNMP);
            }
        }
    }
    let back = {
        let mut st = app.lock();
        let now = Utc::now().timestamp();
        let n = st.cluster.nodes.entry(c.name.clone()).or_default();
        let back = Cluster::silent(n, now) && n.last_seen > 0;
        (n.last_seen, n.version, n.results) = (now, c.version, c.results);
        back
    };
    if back {
        tick(&app).await.ok(); // its alert closes now, not at the next round
    }
    Ok(Json(json!({"probes": rows})))
}

#[derive(Deserialize, Serialize, Default)]
struct Join {
    #[serde(default)]
    primary: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    name: String,
}

async fn joined(app: &App) -> Option<Join> {
    let v = app.core.pb.setting("cluster_join").await.ok()??;
    serde_json::from_value::<Join>(v).ok().filter(|j| !j.primary.is_empty())
}

/// Both sides, every [`SYNC_S`]: a node calls its primary; a primary alerts on silent nodes.
pub async fn tick(app: &Arc<App>) -> anyhow::Result<()> {
    let now = Utc::now().timestamp();
    let wanted: Vec<Wanted> = app.lock().cluster.nodes.iter().filter(|(_, n)| Cluster::silent(n, now)).map(|(name, n)| Wanted {
        key: format!("cluster:{name}"),
        kind: "state",
        severity: "crit",
        message: format!("Cluster node {name} is not calling"),
        detail: format!("Silent since {}. Its site may have lost its internet connection: the probes it last saw up, and the hosts tagged {name}, wait for it instead of alerting.", crate::state::local_time(n.last_seen)),
        host: name.clone(),
    }).collect();
    app.reconcile("cluster:", wanted).await?;

    let Some(j) = joined(app).await else {
        app.lock().probes.retain(|id, _| !id.starts_with(PREFIX));
        return Ok(());
    };
    let results: HashMap<String, Seen> = app.lock().probes.iter().filter_map(|(id, p)| {
        Some((id.strip_prefix(PREFIX)?.to_string(), Seen { up: p.up?, latency_ms: p.latency_ms, message: p.message.clone() }))
    }).collect();
    let body = json!({"name": j.name, "version": env!("CARGO_PKG_VERSION"), "results": results});
    let url = format!("{}/api/cluster/report", j.primary.trim_end_matches('/'));
    let answer = async {
        let res = app.http.post(&url).bearer_auth(&j.token).json(&body).timeout(Duration::from_secs(15)).send().await?;
        let status = res.status();
        if !status.is_success() {
            anyhow::bail!("{status}: {}", res.text().await.unwrap_or_default().chars().take(200).collect::<String>());
        }
        Ok::<Value, anyhow::Error>(res.json().await?)
    }.await;
    let mut st = app.lock();
    match answer {
        Ok(v) => {
            let defs: Vec<_> = v["probes"].as_array().into_iter().flatten().map(|r| {
                let mut r = r.clone();
                r["id"] = json!(format!("{PREFIX}{}", r["id"].as_str().unwrap_or_default()));
                probes::parse_def(&r)
            }).collect();
            st.probes.retain(|id, _| !id.starts_with(PREFIX) || defs.iter().any(|d| d.id == *id));
            for d in defs {
                match st.probes.get_mut(&d.id) {
                    Some(p) => p.def = d,
                    None => { st.probes.insert(d.id.clone(), ProbeLive::new(d)); }
                }
            }
            (st.cluster.synced, st.cluster.error) = (now, String::new());
        }
        // The probes keep running: their results go with the next call that gets through.
        Err(e) => st.cluster.error = format!("{e:#}"),
    }
    Ok(())
}

async fn status(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let join = joined(&app).await;
    let token = app.core.pb.setting("cluster_token_hash").await.ok().flatten().is_some();
    let st = app.lock();
    let now = Utc::now().timestamp();
    let nodes: Vec<Value> = st.cluster.nodes.iter().map(|(name, n)| json!({
        "name": name, "last_seen": n.last_seen, "online": !Cluster::silent(n, now), "version": n.version,
        "up": n.results.values().filter(|s| s.up).count(), "down": n.results.values().filter(|s| !s.up).count(),
    })).collect();
    let probes = st.probes.keys().filter(|id| id.starts_with(PREFIX)).count();
    Json(json!({
        "token": token, "nodes": nodes,
        "join": join.map(|j| json!({"primary": j.primary, "name": j.name, "synced": st.cluster.synced, "error": st.cluster.error, "probes": probes})),
    }))
}

/// Shown once; only the hash is kept. A new one shuts out the nodes that use the old one.
async fn new_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = random_hex(32);
    app.core.pb.set_setting("cluster_token_hash", &sha256_hex(token.as_bytes()).into()).await?;
    Ok(Json(json!({"token": token})))
}

/// Makes this monitor a node of another, or, with no primary, leaves its cluster.
async fn join(_: Person, State(app): State<Arc<App>>, Json(mut j): Json<Join>) -> ApiResult<Json<Value>> {
    j.primary = j.primary.trim().trim_end_matches('/').to_string();
    if !j.primary.is_empty() {
        if !(j.primary.starts_with("https://") || j.primary.starts_with("http://")) {
            return Err(ApiError::bad_request("the primary's address starts with https://"));
        }
        if !name_ok(&j.name) {
            return Err(ApiError::bad_request("a node name is letters, digits, - and _"));
        }
        if j.token.trim().is_empty() {
            return Err(ApiError::bad_request("the token is required"));
        }
    }
    app.core.pb.set_setting("cluster_join", &json!(j)).await?;
    app.lock().cluster.error.clear();
    Ok(Json(Value::Null))
}

/// A node taken out of the cluster: its alert closes without a notice.
async fn forget(_: Person, State(app): State<Arc<App>>, Path(name): Path<String>) -> ApiResult<Json<Value>> {
    app.lock().cluster.nodes.remove(&name);
    let key = format!("cluster:{name}");
    app.close_quietly(|k| k == key).await?;
    Ok(Json(Value::Null))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/cluster", get(status).put(join))
        .route("/api/cluster/report", post(report))
        .route("/api/cluster/token", post(new_token))
        .route("/api/cluster/nodes/{name}", delete(forget))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(last_seen: i64, up: bool) -> Node {
        Node { last_seen, version: String::new(), results: HashMap::from([("p1".into(), Seen { up, ..Seen::default() })]) }
    }

    #[test]
    fn a_silent_node_holds_back_what_it_last_saw_up() {
        let now = 10_000;
        let mut c = Cluster::default();
        c.nodes.insert("home".into(), node(now - 10, true));
        assert_eq!(c.up_elsewhere("p1", now), Some("home"));
        assert_eq!(c.waits_for("p1", now), None);
        assert!(!c.explains(&["Home".into()], now));
        c.nodes.insert("home".into(), node(now - SILENT_S - 1, true));
        assert_eq!(c.up_elsewhere("p1", now), None);
        assert_eq!(c.waits_for("p1", now), Some("home"));
        assert!(c.explains(&["Home".into()], now) && !c.explains(&["vps".into()], now));
        c.nodes.insert("home".into(), node(now - SILENT_S - 1, false));
        assert_eq!(c.waits_for("p1", now), None, "it saw it down too: a real failure");
    }

    #[test]
    fn node_names_stay_simple() {
        assert!(name_ok("home-lab_2") && !name_ok("") && !name_ok("a b") && !name_ok(&"x".repeat(41)));
    }
}
