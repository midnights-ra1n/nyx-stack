//! Monitoring cluster (beta): other monitors, at other sites, run the probes of this one and
//! say what they see. With a monitor on a VPS and a node at home, a cut of the home internet
//! is told apart from services that fail: the node goes silent, one alert says so, and the
//! probes it last saw up, and the hosts tagged with its name, wait for it instead of alerting.
//!
//! The node calls the primary every [`SYNC_S`] seconds with its results, and the answer brings
//! the probes to run: nothing listens on the node, which can sit behind NAT.
//!
//! A node can also stand in for the primary while that one is out of reach: see [`standin`]. It
//! has a token of its own, as it gets every key, which no other node may.

use crate::{
    probes::{self, Outcome, ProbeLive},
    snmp::Reading,
    standin::{self, Heard, StandIn},
    state::{App, Wanted},
};
use axum::{
    extract::{Path, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use jiff::Timestamp;
use nyx_proto::sha256_hex;
use nyx_srv::{auth::{Person, Session}, copy, random_hex, ApiError, ApiResult};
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
/// The agents of a site that comes back need this long to find their way here again.
const BACK_S: i64 = 180;
/// The nodes this monitor knows, kept across restarts: `{name: address}`.
const NODES: &str = "cluster_nodes";
/// The hash of the token of the nodes that only run probes.
const TOKEN: &str = "cluster_token_hash";
/// Their results, for every probe.
const MAX_REPORT: usize = 2 << 20;
/// Probes of the primary run on a node under these ids, apart from its own.
pub const PREFIX: &str = "cluster:";
/// The primary among the places a probe runs from, next to the names of nodes.
pub const HERE: &str = "primary";

/// What a node last said of one probe.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Seen {
    pub up: bool,
    pub latency_ms: f64,
    pub message: String,
    pub cert_days: Option<i64>,
    pub readings: Vec<Value>,
    /// When the node checked it, by its own clock: only compared with itself.
    pub at: i64,
}

impl Seen {
    fn of(p: &ProbeLive) -> Option<Self> {
        Some(Self { up: p.up?, latency_ms: p.latency_ms, message: p.message.clone(), cert_days: p.cert_days, readings: p.readings.iter().map(|r| json!(r)).collect(), at: p.checked_at })
    }

    /// As if the check had been made here.
    pub fn outcome(&self) -> anyhow::Result<Outcome> {
        if !self.up {
            anyhow::bail!("{}", self.message);
        }
        let text = |r: &Value, k: &str| r[k].as_str().unwrap_or_default().to_string();
        let readings = self.readings.iter().map(|r| Reading {
            label: text(r, "label"), unit: text(r, "unit"), value: r["value"].as_f64(), text: text(r, "text"),
            level: match r["level"].as_str() { Some("crit") => "crit", Some("warn") => "warn", _ => "ok" },
        }).collect::<Vec<_>>();
        Ok(Outcome { latency_ms: self.latency_ms, message: self.message.clone(), cert_days: self.cert_days, readings: Some(readings).filter(|r| !r.is_empty()), ..Outcome::default() })
    }
}

/// The `run_from` of a probe: where it runs, in order.
pub fn places(v: &Value) -> Vec<String> {
    v.as_str().unwrap_or_default().split(',').map(str::trim).filter(|p| !p.is_empty()).map(String::from).collect()
}

/// Whether a node runs a probe: those with places of their own run there and nowhere else.
fn runs(r: &Value, node: &str) -> bool {
    let places = places(&r["run_from"]);
    places.is_empty() || places.iter().any(|p| p == node)
}

#[derive(Default)]
pub struct Node {
    pub last_seen: i64,
    pub version: String,
    pub results: HashMap<String, Seen>,
    /// Where agents reach it when it stands in for this monitor, empty when it does not.
    pub address: String,
    /// When it called again after a silence.
    pub back_at: i64,
}

#[derive(Default)]
pub struct Cluster {
    /// Primary side: the nodes that called since this monitor started, by name.
    pub nodes: BTreeMap<String, Node>,
    /// Primary side: nodes may stand in for this monitor, and agents are told of them.
    pub allowed: bool,
    /// Node side: when the primary last answered, and the last error.
    pub synced: i64,
    pub error: String,
    /// Node side: set when this monitor stands in for its primary.
    pub standin: Option<StandIn>,
}

impl Cluster {
    /// Stands in for a primary that answers: nothing to do but follow it.
    pub fn passive(&self) -> bool {
        self.standin.as_ref().is_some_and(|s| s.active_since.is_none())
    }

    /// Since when this monitor works in place of its primary.
    pub fn standing_in(&self) -> Option<i64> {
        self.standin.as_ref()?.active_since
    }

    /// This monitor among the places of a probe.
    pub fn me(&self) -> &str {
        self.standin.as_ref().map_or(HERE, |s| &s.me)
    }

    /// Whether what last worked at `at` can be alerted on. A stand-in may be cut off from what
    /// it never saw working: that is no proof that it is down.
    pub fn vouches(&self, at: i64) -> bool {
        self.standing_in().is_none_or(|since| at >= since)
    }

    /// What agents are told of the monitors that stand in for this one. Nothing from one of
    /// those: its list would take the place of the primary's.
    pub fn backups(&self) -> Option<Vec<String>> {
        self.standin.is_none().then(|| self.nodes.values().filter(|n| self.allowed && !n.address.is_empty()).map(|n| n.address.clone()).collect())
    }
    fn silent(n: &Node, now: i64) -> bool {
        now - n.last_seen > SILENT_S
    }

    /// What a node that still calls last said of a probe.
    pub fn sees(&self, node: &str, probe: &str, now: i64) -> Option<&Seen> {
        self.nodes.get(node).filter(|n| !Self::silent(n, now))?.results.get(probe)
    }

    /// A node still calling that sees the probe up: what fails is the way from here.
    pub fn up_elsewhere(&self, probe: &str, now: i64) -> Option<&str> {
        self.nodes.iter().find(|(_, n)| !Self::silent(n, now) && n.results.get(probe).is_some_and(|s| s.up)).map(|(name, _)| name.as_str())
    }

    /// A silent node last saw the probe up: the cut of its site may be all that fails.
    pub fn waits_for(&self, probe: &str, now: i64) -> Option<&str> {
        self.nodes.iter().find(|(_, n)| Self::silent(n, now) && n.results.get(probe).is_some_and(|s| s.up)).map(|(name, _)| name.as_str())
    }

    /// A host tagged with the name of a silent node, or of one just back: its site is or was cut
    /// off, not the host down.
    pub fn explains(&self, tags: &[String], now: i64) -> bool {
        self.nodes.iter().any(|(name, n)| (Self::silent(n, now) || now - n.back_at < BACK_S) && tags.iter().any(|t| t.eq_ignore_ascii_case(name)))
    }
}

fn name_ok(name: &str) -> bool {
    (1..=40).contains(&name.len()) && name != HERE && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
}

#[derive(Deserialize)]
struct Call {
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    results: HashMap<String, Seen>,
    /// Set by a node that stands in for this monitor.
    #[serde(default)]
    address: String,
}

/// At start: the nodes known so far, which have until [`SILENT_S`] to call, and the role of this
/// monitor. Without them, agents would be told that nobody stands in.
pub async fn init(app: &App) -> anyhow::Result<()> {
    let now = Timestamp::now().as_second();
    let known = app.core.pb.setting(NODES).await?.unwrap_or_default();
    standin::refresh(app).await?;
    {
        let mut st = app.lock();
        for (name, address) in known.as_object().into_iter().flatten() {
            st.cluster.nodes.insert(name.clone(), Node { last_seen: now, address: address.as_str().unwrap_or_default().into(), ..Node::default() });
        }
    }
    standin::init(app).await
}

pub(crate) async fn remember(app: &App) -> anyhow::Result<()> {
    let nodes: BTreeMap<String, String> = app.lock().cluster.nodes.iter().map(|(name, n)| (name.clone(), n.address.clone())).collect();
    app.core.pb.set_setting(NODES, &json!(nodes)).await
}

/// Primary side: a node's results in, the probes it is to run out. Heartbeats stay here,
/// as jobs call this monitor.
async fn report(State(app): State<Arc<App>>, req: Request) -> ApiResult<Response> {
    let pb = &app.core.pb;
    // Only a stand-in seals its calls, with the token that makes it one.
    let call = if copy::is_sealed(req.headers()) {
        copy::receive::<Call>(pb, standin::TOKEN, req, MAX_REPORT).await.map(|(c, reply)| (c, Some(reply)))
    } else {
        copy::authorized::<Call>(pb, TOKEN, req).await.map(|c| (c, None))
    };
    let (mut c, reply) = match call {
        Ok(c) => c,
        Err(e) if e.0 == StatusCode::UNAUTHORIZED => {
            // Said apart, as a stand-in then knows that its data is gone from here.
            let never = pb.setting(TOKEN).await?.is_none() && pb.setting(standin::TOKEN).await?.is_none();
            return Err(if never { ApiError::new(StatusCode::UNAUTHORIZED, standin::NO_TOKEN) } else { e });
        }
        Err(e) => return Err(e),
    };
    if !name_ok(&c.name) {
        return Err(ApiError::bad_request("a node name is letters, digits, - and _"));
    }
    if reply.is_some() {
        c.address = standin::address(&c.address)?; // agents will be told it
    } else {
        c.address.clear();
        // It would take the place of the stand-in, and agents would forget that one.
        if app.lock().cluster.nodes.get(&c.name).is_some_and(|n| !n.address.is_empty()) {
            return Err(ApiError::new(StatusCode::CONFLICT, "a stand-in has this name: choose another, or forget that one on the primary first"));
        }
    }
    let allowed = standin::refresh(&app).await?;
    let mut rows = app.core.pb.list("probes", "enabled = true && type != 'push'", "").await?;
    rows.retain(|r| runs(r, &c.name));
    for r in &mut rows {
        if let Some(o) = r.as_object_mut() {
            o.retain(|k, _| !["push_token", "last_push", "collectionId", "collectionName"].contains(&k.as_str()));
            // A node has its own key: it gets the passwords plain, over this authenticated call, and keeps them in RAM.
            if let Some(snmp) = o.get_mut("snmp") {
                nyx_srv::vault::open_fields(snmp, nyx_srv::vault::SNMP);
            }
        }
    }
    let (back, new) = {
        let mut guard = app.lock();
        let st = &mut *guard;
        let now = Timestamp::now().as_second();
        // A node of 1.5 does not say when it checked: each of its calls is news.
        c.results.values_mut().filter(|s| s.at == 0).for_each(|s| s.at = now);
        // The probes it runs for this monitor are judged now, not at their next round.
        for p in st.probes.values_mut().filter(|p| p.def.run_from.first() == Some(&c.name)) {
            if c.results.get(&p.def.id).is_some_and(|s| s.at != p.heard_at) {
                p.next = std::time::Instant::now();
            }
        }
        let new = st.cluster.nodes.get(&c.name).is_none_or(|n| n.address != c.address);
        let n = st.cluster.nodes.entry(c.name.clone()).or_default();
        let back = Cluster::silent(n, now) && n.last_seen > 0;
        if back {
            n.back_at = now;
        }
        (n.last_seen, n.version, n.results, n.address) = (now, c.version, c.results, c.address);
        (back, new)
    };
    if new {
        remember(&app).await?;
    }
    if back {
        tick(&app).await.ok(); // its alert closes now, not at the next round
    }
    let blank = !app.lock().has_own();
    let answer = json!({"probes": rows, "standins": allowed, "blank": blank});
    match reply {
        Some(r) => r.json(&answer),
        None => Ok(Json(answer).into_response()),
    }
}

#[derive(Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct Join {
    pub primary: String,
    pub token: String,
    pub name: String,
    /// Stands in for the primary when it is out of reach, at the address agents reach it at.
    pub takeover: bool,
    pub address: String,
    /// When leaving: whether a stand-in keeps what it copied.
    #[serde(skip_serializing)]
    pub keep: Option<bool>,
}

pub async fn joined(app: &App) -> Option<Join> {
    let v = app.core.pb.setting("cluster_join").await.ok()??;
    serde_json::from_value::<Join>(v).ok().filter(|j| !j.primary.is_empty())
}

/// Both sides, every [`SYNC_S`]: a node calls its primary; a primary alerts on silent nodes.
pub async fn tick(app: &Arc<App>) -> anyhow::Result<()> {
    let now = Timestamp::now().as_second();
    let wanted: Vec<Wanted> = {
        let st = app.lock();
        let silent = st.cluster.nodes.iter().filter(|(_, n)| Cluster::silent(n, now)).map(|(name, n)| Wanted {
            key: format!("cluster:{name}"),
            kind: "state",
            severity: "crit",
            message: format!("Cluster node {name} is not calling"),
            detail: format!("Silent since {}. Its site may have lost its internet connection: the probes it last saw up, and the hosts tagged {name}, wait for it instead of alerting.", crate::state::local_time(n.last_seen)),
            host: name.clone(),
        });
        let instead = st.cluster.standing_in().map(|since| Wanted {
            key: format!("{PREFIX}{HERE}"),
            kind: "state",
            severity: "crit",
            message: format!("The primary monitor is out of reach: {} stands in for it", st.cluster.me()),
            detail: format!("Since {}. Agents that cannot reach the primary report here, and what is recorded goes back to it once it answers.", crate::state::local_time(since)),
            host: st.cluster.me().to_string(),
        });
        silent.chain(instead).collect()
    };
    app.reconcile("cluster:", wanted).await?;

    let Some(j) = joined(app).await else {
        app.lock().probes.retain(|id, _| !id.starts_with(PREFIX));
        return Ok(());
    };
    // A stand-in has the probes of the primary as its own; any other node has them under a prefix.
    let results: HashMap<String, Seen> = app.lock().probes.iter().filter_map(|(id, p)| {
        let id = if j.takeover { Some(id.as_str()).filter(|i| !i.starts_with(PREFIX) && p.def.kind != "push") } else { id.strip_prefix(PREFIX) };
        Some((id?.to_string(), Seen::of(p)?))
    }).collect();
    let body = json!({"name": j.name, "version": env!("CARGO_PKG_VERSION"), "results": results, "address": if j.takeover { j.address.as_str() } else { "" }});
    const PATH: &str = "/api/cluster/report";
    let wait = Duration::from_secs(15);
    if j.takeover {
        let mut heard = Heard::Lost;
        let answer = match copy::ask(&app.http, &j.primary, PATH, &j.token, &body, wait).await {
            Ok(v) if serde_json::from_slice::<Value>(&v).unwrap_or_default()["blank"] == true && app.lock().has_own() => Err(anyhow::anyhow!(standin::BLANK)),
            Ok(_) => {
                heard = Heard::Known;
                Ok(())
            }
            Err(e) => {
                if let Some(r) = e.downcast_ref::<copy::Refused>() {
                    heard = Heard::error(r.status.as_u16(), &r.body);
                }
                Err(e)
            }
        };
        {
            let mut st = app.lock();
            st.probes.retain(|id, _| !id.starts_with(PREFIX));
            match &answer {
                Ok(_) => (st.cluster.synced, st.cluster.error) = (now, String::new()),
                Err(e) => st.cluster.error = format!("{e:#}"),
            }
        }
        return standin::after_call(app, &j, heard).await;
    }
    let answer = async {
        let res = app.http.post(format!("{}{PATH}", j.primary.trim_end_matches('/'))).bearer_auth(&j.token).json(&body).timeout(wait).send().await?;
        let status = res.status();
        if !status.is_success() {
            return Err(copy::Refused { status, body: res.text().await.unwrap_or_default() }.into());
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
    let token = app.core.pb.setting(TOKEN).await.ok().flatten().is_some();
    let st = app.lock();
    let now = Timestamp::now().as_second();
    let nodes: Vec<Value> = st.cluster.nodes.iter().map(|(name, n)| json!({
        "name": name, "last_seen": n.last_seen, "online": !Cluster::silent(n, now), "version": n.version, "address": n.address,
        "up": n.results.values().filter(|s| s.up).count(), "down": n.results.values().filter(|s| !s.up).count(),
    })).collect();
    let probes = st.probes.values().filter(|p| st.cluster.standin.as_ref().map_or(p.def.id.starts_with(PREFIX), |s| p.def.run_from.is_empty() || p.def.run_from.contains(&s.me))).count();
    Json(json!({
        "token": token, "nodes": nodes, "standins": st.cluster.allowed,
        "join": join.map(|j| json!({"primary": j.primary, "name": j.name, "synced": st.cluster.synced, "error": st.cluster.error, "probes": probes, "takeover": j.takeover, "address": j.address, "standin": st.cluster.standin.as_ref().map(StandIn::status)})),
    }))
}

/// Shown once; only the hash is kept. A new one shuts out the nodes that use the old one.
async fn new_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = random_hex(32);
    app.core.pb.set_setting(TOKEN, &sha256_hex(token.as_bytes()).into()).await?;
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
    if app.lock().cluster.standin.is_some() {
        if !j.primary.is_empty() {
            return Err(ApiError::bad_request("leave the cluster first"));
        }
        let keep = standin::keeps(&app, j.keep)?;
        // First, so that the next call finds no primary to copy again.
        app.core.pb.set_setting("cluster_join", &json!(j)).await?;
        standin::leave(&app, keep).await?;
    }
    if j.takeover && !j.primary.is_empty() {
        standin::prepare(&app, &mut j).await?;
    }
    app.core.pb.set_setting("cluster_join", &json!(j)).await?;
    app.lock().cluster.error.clear();
    Ok(Json(Value::Null))
}

/// A node taken out of the cluster: its alert closes without a notice.
async fn forget(_: Person, State(app): State<Arc<App>>, Path(name): Path<String>) -> ApiResult<Json<Value>> {
    app.lock().cluster.nodes.remove(&name);
    remember(&app).await?;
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
        Node { last_seen, results: HashMap::from([("p1".into(), Seen { up, ..Seen::default() })]), ..Node::default() }
    }

    #[test]
    fn hosts_of_a_site_that_comes_back_get_time_to_report() {
        let mut c = Cluster::default();
        c.nodes.insert("home".into(), Node { back_at: 10_000, ..node(10_000 + BACK_S, true) });
        assert!(c.explains(&["home".into()], 10_000 + BACK_S - 1) && !c.explains(&["home".into()], 10_000 + BACK_S));
    }

    #[test]
    fn a_stand_in_alerts_on_what_it_saw_working_and_any_other_monitor_on_all() {
        let mut c = Cluster::default();
        assert!(c.vouches(0) && !c.passive() && c.me() == HERE);
        c.standin = Some(StandIn { me: "home".into(), ..StandIn::default() });
        assert!(c.passive() && c.me() == "home" && c.standing_in().is_none());
        c.standin = Some(StandIn { me: "home".into(), active_since: Some(1000), ..StandIn::default() });
        assert!(!c.passive() && !c.vouches(999) && c.vouches(1000));
    }

    #[test]
    fn agents_hear_of_stand_ins_from_the_primary_alone_once_allowed() {
        let mut c = Cluster::default();
        c.nodes.insert("home".into(), Node { address: "http://192.168.1.10:8081".into(), ..Node::default() });
        c.nodes.insert("office".into(), Node::default());
        assert_eq!(c.backups(), Some(vec![]), "not allowed: agents forget those they had");
        c.allowed = true;
        assert_eq!(c.backups(), Some(vec!["http://192.168.1.10:8081".to_string()]));
        c.standin = Some(StandIn::default());
        assert_eq!(c.backups(), None);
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
        assert!(!name_ok(HERE), "a place of its own");
    }

    #[test]
    fn a_probe_with_places_runs_there_only() {
        let at = |v: &str| json!({"run_from": v});
        assert!(runs(&json!({}), "home") && runs(&at(""), "home"), "every node confirms by default");
        assert!(runs(&at("primary, home"), "home") && !runs(&at("primary"), "home") && !runs(&at("office,primary"), "home"));
    }

    #[test]
    fn a_result_crosses_the_cluster_whole() {
        let sent = Seen { up: true, latency_ms: 3.5, message: "2 of 2 values read".into(), cert_days: Some(12), readings: vec![json!(Reading { label: "Battery".into(), unit: "%".into(), value: Some(12.0), text: String::new(), level: "crit" })], at: 7 };
        let got: Seen = serde_json::from_value(json!(sent)).unwrap();
        let o = got.outcome().unwrap();
        assert_eq!((o.latency_ms, o.cert_days, o.readings.unwrap()[0].level), (3.5, Some(12), "crit"));
        let down: Seen = serde_json::from_value(json!({"up": false, "message": "no reply"})).unwrap();
        assert_eq!(down.outcome().unwrap_err().to_string(), "no reply");
    }

    #[test]
    fn a_silent_node_is_not_heard() {
        let mut c = Cluster::default();
        c.nodes.insert("home".into(), node(1000, true));
        assert!(c.sees("home", "p1", 1010).is_some() && c.sees("home", "p2", 1010).is_none());
        assert!(c.sees("home", "p1", 1000 + SILENT_S + 1).is_none() && c.sees("office", "p1", 1010).is_none());
    }
}
