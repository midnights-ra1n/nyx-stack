//! A node that stands in for its primary. It keeps a copy of everything the primary needs to
//! work: hosts with their keys, probes, channels, settings, and the history. While the primary
//! answers, the copy is passive: it runs probes for it, and neither takes reports nor alerts.
//! When the primary has been out of reach for [`TAKEOVER_S`], the copy takes over: agents, which
//! know its address, report to it, and it alerts. Once the primary answers again, what was
//! recorded meanwhile goes back to it, and the copy is passive again.
//!
//! Both can work at once, when only the link between them is cut: each then records the hosts
//! that reach it. So a stand-in alerts only on what it saw working since it took over: the
//! rest may be fine on the other side.
//!
//! Only a primary that knows this node and still has its hosts makes it stand by. One installed
//! again, empty, would watch nothing, and the copy may be all that is left: see [`Heard`].
//!
//! It joins with a token of its own, [`TOKEN`]: that of the other nodes only brings probes to run.
//! Its calls are sealed with it, as they carry the keys of every host: see [`nyx_srv::copy`].

use crate::{
    api, apps, cluster::{self, Join}, pages, probes,
    state::{self, epoch, App, Incident, OpenAlert},
    ups,
};
use axum::{
    extract::{Request, State},
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{post, put},
    Json, Router,
};
use jiff::{tz::TimeZone, Timestamp};
use nyx_proto::sha256_hex;
use nyx_srv::{auth::Person, autobackup, copy::{self, bare, changes, id, put_record, receive, remove}, pb_date, pb_quote, random_hex, vault, ApiError, ApiResult, Pb};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    sync::Arc,
};

/// Three missed calls, as for a node that is silent.
pub const TAKEOVER_S: i64 = 90;
/// How often the copy is brought up to date: the pace history is written at.
const COPY_S: i64 = 300;
const PAGE: usize = 1000;
/// Records sent back per call, and the size of one.
const CHUNK: usize = 200;
const MAX_BACK: usize = 16 << 20;
/// Files kept of what a copy was before hosts went from it.
const KEPT: usize = 5;
/// Two rows of a series closer than this tell the same five minutes.
const SAME_S: i64 = 150;

/// Copied whole: what is gone from the primary goes from the copy.
const COPIED: [&str; 10] = ["maintenance_windows", "hosts", "probes", "probe_categories", "pipelines", "pages", "notif_channels", "notif_rules", "mcp_tokens", "reports"];
/// Settings besides those of [`api::SETTINGS`].
const SETTINGS: [&str; 8] = ["runbooks", "interface_monitor", "history", "link_token_hash", "metrics", "power_token_hash", "tempo_told", "tempo_synced"];
/// Time series, with the field that says whose each row is.
const HISTORY: [(&str, &str); 3] = [("rollups", "host"), ("probe_rollups", "probe"), ("power_samples", "plug")];

/// On the primary: the hash of the token that makes a node a stand-in, null when none may be.
pub const TOKEN: &str = "cluster_standins";
const TAKEOVER: &str = "cluster_takeover";
const CURSORS: &str = "cluster_copied";
const COPY_OF: &str = "cluster_copy_of";

/// A primary that never made a node token: installed again, without its data.
pub const NO_TOKEN: &str = "this monitor never made a node token";
/// A primary that knows this node, but has nothing left of what was copied from it.
pub const BLANK: &str = "the primary answers, but has no hosts nor probes any more: restore a backup there, or leave the cluster here and keep the copy";

/// What came of a call to the primary.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Heard {
    /// Nobody who can watch the hosts: no answer, one of a proxy in front of it, or an empty Nyx.
    Lost,
    /// It is there and says no, as once its token was replaced: no reason to take over, nor to
    /// stop when already at work, as nothing could be handed back.
    Refused,
    Known,
}

impl Heard {
    /// From an error. Traefik answers 404 for a container that is stopped, others with a page.
    pub fn error(status: u16, body: &str) -> Self {
        let said = serde_json::from_str::<Value>(body).ok().and_then(|v| v["error"].as_str().map(String::from));
        match said {
            Some(e) if (400..500).contains(&status) && status != 404 && e != NO_TOKEN => Self::Refused,
            _ => Self::Lost,
        }
    }
}

/// What a node that stands in remembers, `None` in [`cluster::Cluster`] for any other monitor.
#[derive(Default)]
pub struct StandIn {
    /// Its name as a node: its place among those of a probe.
    pub me: String,
    /// When the primary last answered, or when this monitor started.
    pub heard: i64,
    /// It knew this node then, and still had its data.
    pub known: bool,
    /// Since when it works in place of the primary.
    pub active_since: Option<i64>,
    /// What was recorded from then on is still to be handed back.
    pub pending: Option<i64>,
    pub copying: bool,
    pub copied: i64,
    pub error: String,
}

impl StandIn {
    fn new(me: &str, now: i64) -> Self {
        Self { me: me.into(), heard: now, ..Self::default() }
    }

    fn due(&self, now: i64) -> bool {
        self.active_since.is_none() && now - self.heard > TAKEOVER_S
    }

    pub fn status(&self) -> Value {
        json!({"active": self.active_since.is_some(), "known": self.known, "since": self.active_since, "copied": self.copied, "copying": self.copying, "error": self.error, "to_hand_back": self.pending.is_some()})
    }
}

/// At start: takes up the role this monitor had.
pub async fn init(app: &App) -> anyhow::Result<()> {
    let Some(j) = cluster::joined(app).await.filter(|j| j.takeover) else { return Ok(()) };
    let mut s = StandIn::new(&j.name, Timestamp::now().as_second());
    s.pending = app.core.pb.setting(TAKEOVER).await?.and_then(|v| v["since"].as_i64());
    app.lock().cluster.standin = Some(s);
    Ok(())
}

/// Checks that a monitor can stand in for another: an address agents can use, a link that keeps
/// the keys it copies secret, and nothing of its own to lose.
pub async fn prepare(app: &App, j: &mut Join) -> ApiResult<()> {
    j.address = address(&j.address)?;
    j.primary = nyx_srv::database::check_url(&j.primary).await?;
    let pb = &app.core.pb;
    if app.core.shared {
        return Err(ApiError::bad_request("this monitor shares its database with a manager, which the copy would change too: use one with a database of its own"));
    }
    if pb.setting(COPY_OF).await?.is_none_or(|v| v != j.primary.as_str()) {
        if app.lock().has_own() {
            return Err(ApiError::bad_request("this monitor has hosts or probes of its own, which a copy would replace: use one without any"));
        }
        pb.set_setting(COPY_OF, &json!(j.primary)).await?;
        pb.set_setting(CURSORS, &json!({})).await?;
    }
    app.lock().cluster.standin = Some(StandIn::new(&j.name, Timestamp::now().as_second()));
    Ok(())
}

/// An address agents report to, `http://192.168.1.10:8081`.
pub fn address(given: &str) -> ApiResult<String> {
    match api::agent_url(Some(given), "")?.as_str() {
        "" => Err(ApiError::bad_request("enter the address agents reach this monitor at, such as http://192.168.1.10:8081")),
        ok => Ok(ok.into()),
    }
}

/// Whether leaving the cluster keeps the copy. While it stands in, the copy is all there is: it
/// stays, and this monitor becomes one of its own. Passive, its hosts report elsewhere and go, or
/// each would alert. When the primary does not know this node, only a person can tell.
pub fn keeps(app: &App, asked: Option<bool>) -> ApiResult<bool> {
    let st = app.lock();
    let Some(s) = &st.cluster.standin else { return Ok(true) };
    if s.copying {
        return Err(ApiError::new(StatusCode::CONFLICT, "a copy is under way: try again in a minute"));
    }
    decide(asked, s.active_since.is_some(), s.known)
}

fn decide(asked: Option<bool>, active: bool, known: bool) -> ApiResult<bool> {
    match asked {
        Some(keep) => Ok(keep),
        None if active => Ok(true),
        None if known => Ok(false),
        None => Err(ApiError::new(StatusCode::CONFLICT, "the primary does not answer as it did: say whether to keep the copy, which may be all that is left")),
    }
}

/// Out of the cluster, with the copy or without.
pub async fn leave(app: &App, keep: bool) -> anyhow::Result<()> {
    let Some(s) = app.lock().cluster.standin.take() else { return Ok(()) };
    let pb = &app.core.pb;
    for key in [TAKEOVER, CURSORS, COPY_OF] {
        pb.set_setting(key, &Value::Null).await?;
    }
    if keep {
        // Its own name was a place among others; it now is the monitor itself.
        let moved = pb.list("probes", "run_from != ''", "").await?.iter().map(|r| json!({
            "method": "PATCH", "url": format!("/api/collections/probes/records/{}", id(r)), "body": {"run_from": own_place(&r["run_from"], &s.me)},
        })).collect();
        pb.batch(moved).await?;
        return probes::reload(app).await;
    }
    for coll in ["hosts", "probes", "probe_categories", "pipelines", "reports"] {
        let gone = pb.list(coll, "", "").await?.iter().map(|r| remove(coll, id(r))).collect();
        pb.batch(gone).await?;
    }
    app.close_quietly(|k| !k.starts_with(cluster::PREFIX)).await?;
    adopt(app).await
}

/// Where a probe runs once the node `me` is a monitor of its own: the old primary is gone.
fn own_place(run_from: &Value, me: &str) -> String {
    let places = cluster::places(run_from);
    places.iter().filter(|p| *p != cluster::HERE).map(|p| if p == me { cluster::HERE } else { p.as_str() }).collect::<Vec<_>>().join(",")
}

// --- On the primary ---

async fn allowed(pb: &Pb) -> anyhow::Result<bool> {
    Ok(pb.setting(TOKEN).await?.is_some_and(|v| v.is_string()))
}

/// The addresses agents are told, when nodes may stand in.
pub async fn refresh(app: &App) -> anyhow::Result<bool> {
    let yes = allowed(&app.core.pb).await?;
    app.lock().cluster.allowed = yes;
    Ok(yes)
}

#[derive(Deserialize)]
struct Allow {
    allow: bool,
}

/// A token that makes a node a stand-in: what it gets holds every secret of this monitor. Shown
/// once, and a new one, or none, shuts out those that used the last: agents forget them too.
async fn allow(_: Person, State(app): State<Arc<App>>, Json(b): Json<Allow>) -> ApiResult<Json<Value>> {
    let token = b.allow.then(|| random_hex(32));
    app.core.pb.set_setting(TOKEN, &json!(token.as_ref().map(|t| sha256_hex(t.as_bytes())))).await?;
    {
        let mut st = app.lock();
        st.cluster.allowed = b.allow;
        st.cluster.nodes.values_mut().for_each(|n| n.address.clear());
    }
    cluster::remember(&app).await?;
    Ok(Json(json!({"token": token})))
}

#[derive(Deserialize)]
struct Ask {
    /// Empty: everything that is copied whole. Else a time series, or `alerts`.
    #[serde(default)]
    coll: String,
    /// Rows after this date only, in pages.
    #[serde(default)]
    after: String,
    #[serde(default)]
    page: usize,
}

/// What a stand-in copies from this monitor.
async fn give(State(app): State<Arc<App>>, req: Request) -> ApiResult<Response> {
    let pb = &app.core.pb;
    let (q, reply) = receive::<Ask>(pb, TOKEN, req, 64 << 10).await?;
    if q.coll.is_empty() {
        let mut out = Map::new();
        for coll in COPIED {
            let mut rows: Vec<Value> = pb.list(coll, "", "").await?.iter().map(bare).collect();
            rows.iter_mut().for_each(vault::open_all);
            out.insert(coll.into(), json!(rows));
        }
        let mut settings = Map::new();
        for r in pb.list("settings", "", "").await? {
            let key = r["key"].as_str().unwrap_or_default();
            if copied(key) {
                let mut v = r["value"].clone();
                vault::open_all(&mut v);
                settings.insert(key.into(), v);
            }
        }
        return reply.json(&json!({"collections": out, "settings": settings}));
    }
    // An alert that closes is news again: its rows go by their last change.
    let field = if q.coll == "alerts" { "updated" } else { "t" };
    if q.coll != "alerts" && !HISTORY.iter().any(|(c, _)| *c == q.coll) {
        return Err(ApiError::bad_request("unknown collection"));
    }
    let filter = if q.after.is_empty() { String::new() } else { format!("{field} > {}", pb_quote(&q.after)) };
    let (page, size) = (q.page.max(1).to_string(), PAGE.to_string());
    let res = pb.list_page(&q.coll, &[("filter", &filter), ("sort", field), ("page", &page), ("perPage", &size), ("skipTotal", "1")]).await?;
    let rows = res["items"].as_array().cloned().unwrap_or_default();
    let last = rows.last().map(|r| r[field].clone()).unwrap_or_default();
    let rows: Vec<Value> = rows.iter().map(|r| {
        let mut b = bare(r);
        if q.coll == "alerts" && epoch(&r["started_at"]) == 0 {
            b["started_at"] = r["created"].clone();
        }
        b
    }).collect();
    reply.json(&json!({"rows": rows, "last": last}))
}

/// `updates` is about the program of each server.
fn copied(setting: &str) -> bool {
    setting != "updates" && (api::SETTINGS.contains(&setting) || SETTINGS.contains(&setting))
}

#[derive(Deserialize)]
struct Back {
    #[serde(default)]
    coll: String,
    #[serde(default)]
    rows: Vec<Value>,
}

/// What a stand-in recorded in place of this monitor.
async fn take_back(State(app): State<Arc<App>>, req: Request) -> ApiResult<Response> {
    let (b, reply) = receive::<Back>(&app.core.pb, TOKEN, req, MAX_BACK).await?;
    if b.coll == "alerts" {
        for a in &b.rows {
            alert_back(&app, a).await?;
        }
        app.lock().incidents.sort_by_key(|i| i.start);
    } else {
        let Some((coll, key)) = HISTORY.into_iter().find(|(c, _)| *c == b.coll) else { return Err(ApiError::bad_request("unknown collection")) };
        rows_back(&app, coll, key, b.rows).await?;
    }
    reply.json(&Value::Null)
}

/// Rows for times this monitor has none of its own for. Those it has are its own view of the
/// same five minutes: adding both would count them twice.
fn missing(key: &str, mine: &[Value], theirs: Vec<Value>) -> Vec<Value> {
    let mut known: HashMap<&str, Vec<i64>> = HashMap::new();
    for r in mine {
        known.entry(r[key].as_str().unwrap_or_default()).or_default().push(epoch(&r["t"]));
    }
    theirs.into_iter().filter(|r| {
        let t = epoch(&r["t"]);
        t > 0 && !known.get(r[key].as_str().unwrap_or_default()).is_some_and(|ts| ts.iter().any(|k| (k - t).abs() < SAME_S))
    }).collect()
}

async fn rows_back(app: &App, coll: &str, key: &str, rows: Vec<Value>) -> anyhow::Result<()> {
    let times = || rows.iter().map(|r| epoch(&r["t"])).filter(|t| *t > 0);
    let (Some(first), Some(last)) = (times().min(), times().max()) else { return Ok(()) };
    let date = |t: i64| pb_quote(&Timestamp::from_second(t).ok().map(pb_date).unwrap_or_default());
    let mut mine = vec![];
    app.core.pb.each(coll, &format!("t >= {} && t <= {}", date(first - SAME_S), date(last + SAME_S)), "t", &format!("{key},t"), |r| mine.push(r)).await?;
    let new: Vec<Value> = {
        let st = app.lock();
        // A host or a probe deleted here since the last copy.
        let exists = |r: &Value| {
            let id = r[key].as_str().unwrap_or_default();
            match coll { "rollups" => st.hosts.contains_key(id), "probe_rollups" => st.probes.contains_key(id), _ => !id.is_empty() }
        };
        missing(key, &mine, rows).into_iter().filter(|r| exists(r)).map(|r| bare(&r)).collect()
    };
    app.core.pb.batch(new.iter().map(|r| put_record(coll, r)).collect()).await?;
    let mut st = app.lock();
    for r in &new {
        let (Some(t), id) = (Timestamp::from_second(epoch(&r["t"])).ok(), r[key].as_str().unwrap_or_default()) else { continue };
        let (day, n) = (t.to_zoned_datetime(TimeZone::system()).date(), |k: &str| r[k].as_u64().unwrap_or(0) as u32);
        match coll {
            "rollups" => st.uptime.add(id, day, n("n").max(1), n("n").max(1)),
            "probe_rollups" => st.uptime.add(id, day, n("up"), n("total")),
            _ => {}
        }
    }
    Ok(())
}

/// One alert the stand-in opened or closed. Nobody is told again: it already did.
async fn alert_back(app: &App, a: &Value) -> anyhow::Result<()> {
    let text = |k: &str| a[k].as_str().unwrap_or_default().to_string();
    let (key, open, start, end) = (text("key"), a["open"] == true, state::alert_start(a), epoch(&a["resolved_at"]));
    if key.is_empty() || key.starts_with(cluster::PREFIX) {
        return Ok(());
    }
    let pb = &app.core.pb;
    let mine = app.lock().alerts.get(&key).map(|m| m.id.clone());
    if let Some(mine) = mine {
        // A probe is seen from here again: its next check says whether it is over.
        if !open && !key.starts_with("probe:") {
            pb.update("alerts", &mine, &json!({"open": false, "resolved_at": a["resolved_at"]})).await?;
            let mut st = app.lock();
            st.alerts.remove(&key);
            st.end_incident(&key, end);
        } else if open && epoch(&a["acked_at"]) > 0 {
            pb.update("alerts", &mine, &json!({"acked_at": a["acked_at"], "acked_by": a["acked_by"], "ack_note": a["ack_note"]})).await?;
            if let Some(m) = app.lock().alerts.get_mut(&key) {
                m.acked = true;
            }
        }
        return Ok(());
    }
    // Copied from here, and closed here since.
    if pb.first("alerts", &format!("id = {}", pb_quote(id(a)))).await?.is_some() {
        return Ok(());
    }
    let mut r = bare(a);
    r["started_at"] = Timestamp::from_second(start).ok().map(pb_date).unwrap_or_default().into();
    let made = pb.create("alerts", &r).await?;
    let mut st = app.lock();
    st.incidents.push(Incident { key: key.clone(), severity: text("severity"), start, end: (!open).then_some(end) });
    if open {
        st.alerts.insert(key, OpenAlert { id: id(&made).into(), severity: text("severity"), message: text("message"), opened: r["started_at"].as_str().unwrap_or_default().into(), calm_since: Default::default(), acked: epoch(&a["acked_at"]) > 0 });
    }
    Ok(())
}

// --- On the stand-in ---

async fn call(app: &App, j: &Join, path: &str, body: &Value) -> anyhow::Result<Value> {
    let answer = copy::ask(&app.http, &j.primary, &format!("/api/cluster/{path}"), &j.token, body, std::time::Duration::from_secs(60)).await?;
    Ok(serde_json::from_slice(&answer)?)
}

/// After each call to the primary.
pub async fn after_call(app: &Arc<App>, j: &Join, heard: Heard) -> anyhow::Result<()> {
    let now = Timestamp::now().as_second();
    let (due, active, pending) = {
        let mut st = app.lock();
        let Some(s) = &mut st.cluster.standin else { return Ok(()) };
        s.known = heard == Heard::Known;
        if heard != Heard::Lost {
            s.heard = now;
        }
        (s.due(now), s.active_since.is_some(), s.pending)
    };
    if due {
        return take_over(app, now).await;
    }
    if heard != Heard::Known {
        return Ok(());
    }
    if active {
        // The last minutes too, while this monitor still writes.
        if let Err(e) = app.flush().await {
            eprintln!("cluster: last rollup before handing over: {e:#}");
        }
        println!("cluster: the primary answers again, this monitor stands down");
        if let Some(s) = &mut app.lock().cluster.standin {
            (s.active_since, s.copied) = (None, 0);
        }
    }
    // Apart, as a first copy takes longer than the primary waits for the next call.
    let start = {
        let mut st = app.lock();
        let Some(s) = &mut st.cluster.standin else { return Ok(()) };
        let start = !s.copying && (pending.is_some() || now - s.copied >= COPY_S);
        s.copying |= start;
        start
    };
    if start {
        let (app, j) = (app.clone(), j.clone());
        tokio::spawn(async move {
            let done = bring_up_to_date(&app, &j, pending).await;
            if let Some(s) = &mut app.lock().cluster.standin {
                s.copying = false;
                match done {
                    Ok(()) => (s.copied, s.error) = (Timestamp::now().as_second(), String::new()),
                    Err(e) => s.error = format!("{e:#}"),
                }
            }
        });
    }
    Ok(())
}

async fn take_over(app: &Arc<App>, now: i64) -> anyhow::Result<()> {
    println!("cluster: the primary is out of reach, this monitor takes over");
    let pending = app.lock().cluster.standin.as_ref().and_then(|s| s.pending).unwrap_or(now);
    // Kept, so that a restart meanwhile does not forget what is to be handed back.
    app.core.pb.set_setting(TAKEOVER, &json!({"since": pending})).await?;
    // What the last copy wrote, even one the primary left unfinished.
    adopt(app).await?;
    {
        let mut st = app.lock();
        (st.uptime, st.history_day) = (Default::default(), None);
        st.fleet.clear();
        if let Some(s) = &mut st.cluster.standin {
            (s.active_since, s.pending) = (Some(now), Some(pending));
        }
    }
    // Agents are taken from here on; the charts of the past follow.
    pages::load_history(app.clone()).await
}

async fn bring_up_to_date(app: &App, j: &Join, pending: Option<i64>) -> anyhow::Result<()> {
    if let Some(since) = pending {
        hand_back(app, j, since).await?;
        app.core.pb.set_setting(TAKEOVER, &Value::Null).await?;
        if let Some(s) = &mut app.lock().cluster.standin {
            s.pending = None;
        }
    }
    copy(app, j).await
}

/// Sends what was recorded since the takeover. Sent twice, as after an error, it changes nothing:
/// the primary then has rows for those times.
async fn hand_back(app: &App, j: &Join, since: i64) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    let since = pb_quote(&Timestamp::from_second(since).ok().map(pb_date).unwrap_or_default());
    for (coll, _) in HISTORY {
        // The monitor's own heartbeat says that the primary was working: it was not.
        let filter = format!("t >= {since}{}", if coll == "probe_rollups" { format!(" && probe != {}", pb_quote(pages::MONITOR)) } else { String::new() });
        let rows: Vec<Value> = pb.list(coll, &filter, "t").await?.iter().map(bare).collect();
        for rows in rows.chunks(CHUNK) {
            call(app, j, "back", &json!({"coll": coll, "rows": rows})).await?;
        }
    }
    let alerts: Vec<Value> = pb.list("alerts", &format!("updated >= {since}"), "created").await?.iter().map(|a| {
        let mut b = bare(a);
        b["started_at"] = Timestamp::from_second(state::alert_start(a)).ok().map(pb_date).unwrap_or_default().into();
        b
    }).collect();
    for rows in alerts.chunks(CHUNK) {
        call(app, j, "back", &json!({"coll": "alerts", "rows": rows})).await?;
    }
    Ok(())
}

/// Brings the copy to what the primary holds now, writing only what differs.
async fn copy(app: &App, j: &Join) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    let all = call(app, j, "copy", &json!({})).await?;
    let none = |coll: &str| all["collections"][coll].as_array().is_none_or(Vec::is_empty);
    if none("hosts") && none("probes") && app.lock().has_own() {
        anyhow::bail!(BLANK); // emptied since the last call
    }
    let mut writes = vec![];
    for coll in COPIED {
        // A primary older than this node may lack one.
        let Some(theirs) = all["collections"][coll].as_array() else { continue };
        writes.extend(changes(coll, &pb.list(coll, "", "").await?, theirs));
    }
    // A primary restored from an old backup lacks the hosts added since: this copy, with their
    // keys, may be the only one left.
    if writes.iter().any(|w| w["method"] == "DELETE" && w["url"].as_str().is_some_and(|u| u.starts_with("/api/collections/hosts/"))) {
        let file = autobackup::keep_here(&app.core, "standin", KEPT).await?;
        println!("cluster: hosts are gone from the primary, the copy as it was is kept in {file}");
    }
    pb.batch(writes).await?;
    for (key, v) in all["settings"].as_object().into_iter().flatten().filter(|(k, _)| copied(k)) {
        let mine = pb.setting(key).await?;
        let mut open = mine.clone().unwrap_or_default();
        vault::open_all(&mut open);
        if mine.is_some() && open == *v {
            continue;
        }
        let mut v = v.clone();
        match key.as_str() {
            "ups" => ups::seal(&mut v, &Value::Null),
            "apps" => apps::seal(&mut v, &Value::Null),
            _ => {}
        }
        pb.set_setting(key, &v).await?;
    }
    // Before the history, which can take long: the primary may be lost meanwhile.
    adopt(app).await?;
    let mut cursors = pb.setting(CURSORS).await?.filter(Value::is_object).unwrap_or_else(|| json!({}));
    for coll in HISTORY.iter().map(|(c, _)| *c).chain(["alerts"]) {
        let after = cursors[coll].as_str().unwrap_or_default().to_string();
        for page in 1.. {
            let got = call(app, j, "copy", &json!({"coll": coll, "after": after, "page": page})).await?;
            let rows = got["rows"].as_array().cloned().unwrap_or_default();
            let n = rows.len();
            pb.batch(rows.iter().filter(|r| !r["key"].as_str().is_some_and(|k| k.starts_with(cluster::PREFIX))).map(|r| put_record(coll, r)).collect()).await?;
            if n > 0 {
                cursors[coll] = got["last"].clone();
            }
            if n < PAGE {
                break;
            }
        }
    }
    pb.set_setting(CURSORS, &cursors).await?;
    if app.lock().cluster.standing_in().is_some() {
        return Ok(());
    }
    app.read_alerts().await
}

/// Takes the copy into memory.
async fn adopt(app: &App) -> anyhow::Result<()> {
    let hosts = app.core.pb.list("hosts", "", "name").await?;
    let pages = pages::load(&app.core).await?;
    // Taken over meanwhile: what agents say now wins over the copy.
    if app.lock().cluster.standing_in().is_some() {
        return Ok(());
    }
    app.lock().adopt(&hosts);
    *app.pages.lock().unwrap() = pages;
    app.reload_settings().await?;
    probes::reload(app).await?;
    app.read_alerts().await
}

/// What the web interface changes on the primary, and the copy would put back.
const FOLLOWED: [&str; 10] = ["/api/alerts/", "/api/interface", "/api/c/", "/api/settings/", "/api/pages", "/api/hosts", "/api/mcp/tokens", "/api/link/token", "/api/metrics", "/api/integrations/power/token"];

/// Whether a change made here would be lost. Orders to hosts are for the monitor they report to,
/// and who takes care of an alert goes back with it.
fn lost(path: &str, active: bool) -> bool {
    let order = path.ends_with("/command") || path == "/api/hosts/update-all" || path.starts_with("/api/alerts/");
    FOLLOWED.iter().any(|p| path.starts_with(p)) && !(order && active) && path != "/api/settings/updates" && path != "/api/pages/preview"
}

/// Refuses on a stand-in what belongs to the primary, rather than forget it at the next copy.
pub async fn guard(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        let active = app.lock().cluster.standin.as_ref().map(|s| s.active_since.is_some());
        if active.is_some_and(|a| lost(req.uri().path(), a)) {
            return ApiError::new(StatusCode::CONFLICT, "this monitor stands in for another one and copies it: make this change on the primary").into_response();
        }
    }
    next.run(req).await
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/cluster/standins", put(allow))
        .route("/api/cluster/copy", post(give))
        .route("/api/cluster/back", post(take_back))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_is_taken_back_only_where_there_is_none() {
        let at = |host: &str, t: &str| json!({"host": host, "t": format!("2027-01-01 {t}.000Z")});
        let mine = [at("a", "10:00:00"), at("b", "10:10:00")];
        let got = missing("host", &mine, vec![at("a", "10:01:40"), at("a", "10:05:00"), at("b", "10:00:00"), at("c", "10:10:00"), json!({"host": "a", "t": "never"})]);
        assert_eq!(got, [at("a", "10:05:00"), at("b", "10:00:00"), at("c", "10:10:00")]);
    }

    #[test]
    fn it_takes_over_after_three_missed_calls_and_not_twice() {
        let mut s = StandIn::new("home", 1000);
        assert!(!s.due(1000 + TAKEOVER_S) && s.due(1001 + TAKEOVER_S));
        s.active_since = Some(1100);
        assert!(!s.due(5000));
    }

    #[test]
    fn a_primary_that_lost_its_data_is_not_back() {
        assert_eq!(Heard::error(401, r#"{"error":"invalid token"}"#), Heard::Refused, "its token was replaced");
        assert_eq!(Heard::error(401, &json!({"error": NO_TOKEN}).to_string()), Heard::Lost, "installed again");
        for (status, body) in [(404, "404 page not found"), (404, r#"{"error":"not found"}"#), (502, "<html>"), (403, "<html>blocked"), (503, r#"{"error":"the Nyx server is offline"}"#)] {
            assert_eq!(Heard::error(status, body), Heard::Lost, "{status} {body}");
        }
    }

    #[test]
    fn leaving_never_drops_the_last_copy_unasked() {
        assert!(decide(None, true, false).is_ok_and(|k| k), "at work");
        assert!(decide(None, false, true).is_ok_and(|k| !k), "the primary has it all");
        assert!(decide(None, false, false).is_err() && decide(Some(false), true, false).is_ok_and(|k| !k));
    }

    #[test]
    fn its_probes_become_those_of_a_monitor_of_its_own() {
        let at = |v: &str| own_place(&json!(v), "home");
        assert_eq!((at("home,primary"), at("primary,home"), at("home"), at("primary"), at("primary,office")), ("primary".into(), "primary".into(), "primary".into(), String::new(), "office".into()));
    }

    #[test]
    fn changes_go_to_the_primary_and_orders_to_who_hears_the_host() {
        assert!(lost("/api/c/probes", false) && lost("/api/hosts/abc", true) && lost("/api/settings/thresholds", true));
        assert!(lost("/api/alerts/a/ack", false) && !lost("/api/alerts/a/ack", true));
        assert!(lost("/api/hosts/abc/command", false) && !lost("/api/hosts/abc/command", true) && !lost("/api/hosts/update-all", true));
        assert!(!lost("/api/cluster", false) && !lost("/api/auth/login", false) && !lost("/api/settings/updates", false) && !lost("/agent/v1/report", false));
    }

    #[test]
    fn a_primary_cannot_write_any_setting() {
        assert!(copied("ups") && copied("link_token_hash"));
        assert!(!["session_secret", "updates", "cluster_join", TOKEN].iter().any(|k| copied(k)));
    }

    #[test]
    fn an_address_for_agents_is_a_url() {
        assert_eq!(address("http://192.168.1.10:8081/").ok().as_deref(), Some("http://192.168.1.10:8081"));
        assert!(address("").is_err() && address("192.168.1.10").is_err() && address("http://a,http://b").is_err());
    }
}
