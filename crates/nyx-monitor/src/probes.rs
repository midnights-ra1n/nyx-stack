//! Active checks: ICMP, TCP, HTTP(S), DNS, TLS certificate expiry and SNMP. And one passive:
//! a heartbeat, a job that calls Nyx when it is done, and is missed when it does not.
//!
//! Hundreds of probes must stay cheap: start times are spread out, at most
//! [`MAX_CONCURRENT`] run at once, and sockets and HTTP clients are shared.

use crate::{
    snmp,
    state::{epoch, App, Wanted},
};
use anyhow::{bail, Context};
use axum::extract::{Path, State};
use jiff::{Timestamp, ZonedDateTime};
use hickory_resolver::{
    config::{NameServerConfig, ResolverConfig},
    net::runtime::TokioRuntimeProvider,
    Resolver,
};
use nyx_srv::{pb_date, random_hex, ApiError, ApiResult};
use serde_json::{json, Value};
use tokio::sync::Semaphore;
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, SocketAddr},
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

const HISTORY: usize = 60;
/// Consecutive failures before alerting, so one lost packet stays silent.
const FAILS_TO_ALERT: u32 = 2;
const CERT_CRIT_DAYS: i64 = 7;
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const SNMP_TIMEOUT: Duration = Duration::from_secs(25);
const DEFAULT_INTERVAL_S: u64 = 60;
const MAX_CONCURRENT: usize = 32;
/// Upper bound of the start offset that keeps probes from firing together.
const MAX_STAGGER_S: u64 = 30;
/// How much of a page is searched for the text it must hold.
const KEYWORD_BODY: usize = 1 << 20;
/// How often a heartbeat is looked at, and the least delay allowed past its period.
const HEARTBEAT_CHECK_S: u64 = 60;

/// Long-lived handles shared by every probe.
pub struct Shared {
    limit: Semaphore,
    icmp4: Option<surge_ping::Client>,
    icmp6: Option<surge_ping::Client>,
    /// Resolves through [`Shared::dns`].
    http: reqwest::Client,
    /// Accepts any certificate, so expired ones can still be measured.
    cert_http: reqwest::Client,
    /// The `probe_dns` setting: servers every probe resolves names through, empty for the system's.
    pub dns: Arc<RwLock<Vec<IpAddr>>>,
    /// Website clients for probes with their own DNS server, one per server, built on first use.
    http_by_dns: std::sync::Mutex<HashMap<IpAddr, reqwest::Client>>,
}

/// Lets website and certificate probes resolve through [`Shared::dns`].
struct ProbeResolver(Arc<RwLock<Vec<IpAddr>>>);

impl reqwest::dns::Resolve for ProbeResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let servers = self.0.read().unwrap().clone();
        let name = name.as_str().to_string();
        Box::pin(async move {
            let ip = resolve(&name, &servers).await?;
            Ok(Box::new(std::iter::once(SocketAddr::new(ip, 0))) as reqwest::dns::Addrs)
        })
    }
}

/// `"1.1.1.1, 9.9.9.9"` or one per line; empty means the system's resolver.
pub fn parse_servers(s: &str) -> anyhow::Result<Vec<IpAddr>> {
    s.split(|c: char| c == ',' || c.is_whitespace()).filter(|x| !x.is_empty()).map(|x| x.parse().with_context(|| format!("{x} is not an IP address"))).collect()
}

impl Shared {
    pub fn new() -> anyhow::Result<Self> {
        let icmp = |kind| surge_ping::Client::new(&surge_ping::Config::builder().kind(kind).build()).map_err(|e| eprintln!("ICMP socket unavailable ({kind:?}): {e}")).ok();
        let dns = Arc::new(RwLock::new(vec![]));
        Ok(Self {
            limit: Semaphore::new(MAX_CONCURRENT),
            icmp4: icmp(surge_ping::ICMP::V4),
            icmp6: icmp(surge_ping::ICMP::V6),
            http: reqwest::Client::builder().timeout(CHECK_TIMEOUT).dns_resolver(ProbeResolver(dns.clone())).build()?,
            cert_http: reqwest::Client::builder().dns_resolver(ProbeResolver(dns.clone())).tls_danger_accept_invalid_certs(true).tls_info(true).timeout(CHECK_TIMEOUT).redirect(reqwest::redirect::Policy::none()).build()?,
            dns,
            http_by_dns: Default::default(),
        })
    }

    /// The website client resolving through the probe's own server, else through [`Shared::dns`].
    fn http_via(&self, own: Option<IpAddr>) -> anyhow::Result<reqwest::Client> {
        let Some(ip) = own else { return Ok(self.http.clone()) };
        let mut cache = self.http_by_dns.lock().unwrap();
        if let Some(c) = cache.get(&ip) {
            return Ok(c.clone());
        }
        let c = reqwest::Client::builder().timeout(CHECK_TIMEOUT).dns_resolver(ProbeResolver(Arc::new(RwLock::new(vec![ip])))).build()?;
        cache.insert(ip, c.clone());
        Ok(c)
    }
}

#[derive(Clone)]
pub struct ProbeDef {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub target: String,
    pub interval_s: u64,
    pub dns_server: String,
    pub warn_days: i64,
    pub expect_status: u16,
    /// Text a website must hold, empty for any page.
    pub keyword: String,
    /// Heartbeats: the secret of the address the job calls, and its last call.
    pub push_token: String,
    last_push: i64,
    /// An `https://` website probe also follows its certificate.
    pub watch_cert: bool,
    pub snmp: Option<Arc<snmp::Config>>,
    /// Still checked, never alerted on.
    pub muted: bool,
    /// Left out of what the MCP server answers.
    pub mcp_hidden: bool,
    /// Where it runs, in order: [`cluster::HERE`](crate::cluster::HERE) or the name of a node.
    /// Empty: here, and the nodes confirm what fails.
    pub run_from: Vec<String>,
    /// What it is reached through, see [`crate::depends`].
    pub depends_on: String,
}

impl ProbeDef {
    /// Run for the primary of a cluster, whatever the places: the primary sorts them out.
    fn lent(&self) -> bool {
        self.id.starts_with(crate::cluster::PREFIX)
    }
}

pub struct ProbeLive {
    pub def: ProbeDef,
    /// Covered by planned maintenance now, see [`crate::windows`].
    pub maintained: bool,
    pub next: Instant,
    pub running: bool,
    pub up: Option<bool>,
    pub latency_ms: f64,
    pub message: String,
    pub cert_days: Option<i64>,
    pub fails: u32,
    /// When it was last checked, in Unix seconds, and from where when it has places.
    pub checked_at: i64,
    from: String,
    /// The check of its first place, when that is a node, already taken in.
    pub heard_at: i64,
    /// When it was last seen up.
    up_at: i64,
    /// When the failures under way began, and when the last ones ended.
    down_at: i64,
    pub back_at: i64,
    /// Heartbeats: last time the job said it was done, 0 for never, and whether it failed since.
    pub last_push: i64,
    push_failed: bool,
    saved_push: i64,
    pub history: VecDeque<bool>,
    /// `(unix time, ms)`, for charts on wall displays.
    pub latencies: VecDeque<(i64, f32)>,
    pub readings: Vec<snmp::Reading>,
    counters: HashMap<String, (f64, Instant)>,
    window_up: u32,
    window_total: u32,
    window_latency: f64,
    /// Checks the latency above sums: those of the first place only.
    window_timed: u32,
    /// Sum and sample count per SNMP value since the last rollup.
    window_values: HashMap<String, (f64, u32)>,
}

impl ProbeLive {
    pub(crate) fn new(def: ProbeDef) -> Self {
        let spread = def.interval_s.min(MAX_STAGGER_S).max(1);
        let offset = def.id.bytes().map(u64::from).sum::<u64>() % spread;
        let last_push = def.last_push;
        Self {
            last_push, push_failed: false, saved_push: last_push, maintained: false, def, next: Instant::now() + Duration::from_secs(offset), running: false, up: None, latency_ms: 0.0, message: String::new(), cert_days: None,
            fails: 0, checked_at: 0, from: String::new(), heard_at: 0, up_at: 0, down_at: 0, back_at: 0, history: VecDeque::new(), latencies: VecDeque::new(), readings: vec![], counters: HashMap::new(),
            window_up: 0, window_total: 0, window_latency: 0.0, window_timed: 0, window_values: HashMap::new(),
        }
    }

    /// `(up, total, mean latency, mean SNMP values)` since the last call.
    pub fn take_rollup(&mut self) -> (u32, u32, f64, Value) {
        let latency = if self.window_timed > 0 { self.window_latency / self.window_timed as f64 } else { 0.0 };
        let values: serde_json::Map<String, Value> = self.window_values.drain().map(|(k, (sum, n))| (k, json!(sum / n as f64))).collect();
        let out = (self.window_up, self.window_total, latency, Value::Object(values));
        (self.window_up, self.window_total, self.window_latency, self.window_timed) = (0, 0, 0.0, 0);
        out
    }

    fn record(&mut self, result: anyhow::Result<Outcome>) {
        self.record_from(result, "", true);
    }

    /// `timed`: its response time belongs on the chart. From a second place, it would show a
    /// slowdown where only the way there changed.
    fn record_from(&mut self, result: anyhow::Result<Outcome>, from: &str, timed: bool) {
        let up = result.is_ok();
        self.up = Some(up);
        (self.checked_at, self.from) = (Timestamp::now().as_second(), from.into());
        if up {
            self.up_at = self.checked_at;
        }
        match (up, self.fails) {
            (false, 0) => self.down_at = self.checked_at,
            (true, 1..) => self.back_at = self.checked_at,
            _ => {}
        }
        self.fails = if up { 0 } else { self.fails + 1 };
        if self.history.len() == HISTORY {
            self.history.pop_front();
        }
        self.history.push_back(up);
        self.window_total += 1;
        match result {
            Ok(o) => {
                self.window_up += 1;
                self.latency_ms = o.latency_ms;
                if timed {
                    self.window_latency += o.latency_ms;
                    self.window_timed += 1;
                    if self.latencies.len() == crate::state::RAM_POINTS {
                        self.latencies.pop_front();
                    }
                    self.latencies.push_back((self.checked_at, o.latency_ms as f32));
                }
                self.message = o.message;
                self.cert_days = o.cert_days;
                let readings = match (o.readings, &self.def.snmp) {
                    (Some(r), _) => Some(r),
                    (None, Some(cfg)) => Some(snmp::readings(&cfg.items, o.snmp, &mut self.counters, Instant::now())),
                    (None, None) => None,
                };
                if let Some(readings) = readings {
                    self.readings = readings;
                    for r in &self.readings {
                        if let Some(v) = r.value {
                            let e = self.window_values.entry(r.label.clone()).or_default();
                            e.0 += v;
                            e.1 += 1;
                        }
                    }
                }
            }
            Err(e) => self.message = format!("{e:#}"),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({"id": self.def.id, "name": self.def.name, "type": self.def.kind, "target": self.def.target, "up": self.up,
            "latency_ms": self.latency_ms, "message": self.message, "cert_days": self.cert_days, "warn_days": self.def.warn_days,
            "from": self.from, "run_from": self.def.run_from, "checked_at": self.checked_at,
            "last_push": self.last_push, "readings": self.readings, "history": self.history.iter().collect::<Vec<_>>(), "muted": self.def.muted, "maintained": self.maintained, "mcp_hidden": self.def.mcp_hidden})
    }
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub latency_ms: f64,
    pub message: String,
    pub cert_days: Option<i64>,
    pub snmp: Vec<snmp::Val>,
    /// Values already worked out, by the node that read the device.
    pub readings: Option<Vec<snmp::Reading>>,
}

pub(crate) fn parse_def(r: &Value) -> ProbeDef {
    let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
    let n = |k: &str| r[k].as_u64().unwrap_or(0);
    ProbeDef {
        id: s("id"),
        name: s("name"),
        kind: s("type"),
        target: s("target"),
        interval_s: Some(n("interval_s")).filter(|i| *i > 0).unwrap_or(DEFAULT_INTERVAL_S).max(10),
        dns_server: s("dns_server"),
        warn_days: Some(n("warn_days") as i64).filter(|d| *d > 0).unwrap_or(21),
        expect_status: n("expect_status") as u16,
        keyword: s("keyword"),
        push_token: s("push_token"),
        last_push: epoch(&r["last_push"]),
        watch_cert: s("target").starts_with("https://"),
        snmp: (r["type"] == "snmp").then(|| serde_json::from_value(r["snmp"].clone()).unwrap_or_default()).map(Arc::new),
        muted: r["muted"].as_bool().unwrap_or(false),
        mcp_hidden: r["mcp_hidden"].as_bool().unwrap_or(false),
        run_from: crate::cluster::places(&r["run_from"]),
        depends_on: s("depends_on"),
    }
}

/// Sync the running set with the `probes` collection. The alerts of probes kept out of
/// them close without a notice.
pub async fn reload(app: &App) -> anyhow::Result<()> {
    let mut rows = app.core.pb.list("probes", "enabled = true", "").await?;
    for r in &mut rows {
        let patch = housekeeping(r, Timestamp::now().as_second());
        if let Some(p) = patch {
            *r = app.core.pb.update("probes", r["id"].as_str().unwrap_or_default(), &p).await?;
        }
    }
    let mut defs: Vec<ProbeDef> = rows.iter().map(parse_def).collect();
    crate::depends::untie(&mut defs);
    let muted: Vec<String> = defs.iter().filter(|d| d.muted).map(|d| d.id.clone()).collect();
    let live: Vec<String> = defs.iter().map(|d| d.id.clone()).collect();
    {
        let mut st = app.lock();
        st.probes.retain(|id, _| id.starts_with(crate::cluster::PREFIX) || defs.iter().any(|d| d.id == *id));
        for d in defs {
            match st.probes.get_mut(&d.id) {
                Some(p) => p.def = d,
                None => {
                    st.probes.insert(d.id.clone(), ProbeLive::new(d));
                }
            }
        }
    }
    app.close_quietly(|k| quiet_alert(k, &live, &muted)).await
}

/// What a probe's record needs before it runs: a heartbeat its secret address, and a mute
/// that reached its date its end.
fn housekeeping(r: &Value, now: i64) -> Option<Value> {
    let until = epoch(&r["muted_until"]);
    if r["muted"] == true && until > 0 && until <= now {
        return Some(json!({"muted": false, "muted_until": ""}));
    }
    (r["type"] == "push" && r["push_token"].as_str().is_none_or(str::is_empty)).then(|| json!({"push_token": random_hex(16)}))
}

/// Whether a probe alert is to close without a word: its probe is muted, or no longer runs
/// (deleted or paused), so no check would ever close it.
fn quiet_alert(key: &str, live: &[String], muted: &[String]) -> bool {
    let Some(id) = key.strip_prefix("probe:").map(|rest| rest.split(':').next().unwrap_or(rest)) else { return false };
    muted.iter().any(|m| m == id) || !live.iter().any(|l| l == id)
}

/// Start every probe that is due; each runs detached so one slow target never
/// delays the others.
pub async fn tick(app: &Arc<App>) -> anyhow::Result<()> {
    let due: Vec<ProbeDef> = {
        let mut guard = app.lock();
        let st = &mut *guard;
        let now = Instant::now();
        let cluster = &st.cluster;
        st.probes
            .values_mut()
            .filter(|p| !p.running && p.next <= now)
            .filter_map(|p| {
                let heartbeat = p.def.kind == "push";
                p.next = now + Duration::from_secs(if heartbeat { HEARTBEAT_CHECK_S.min(p.def.interval_s) } else { p.def.interval_s });
                // Not set up on its side yet: neither up nor down. Nor is a job that calls the
                // primary, as seen from its stand-in.
                let called = p.last_push > 0 && (cluster.standin.is_none() || cluster.standing_in().is_some_and(|t| p.last_push >= t));
                if heartbeat && !called && !p.push_failed {
                    p.message = "Waiting for the first call.".into();
                    return None;
                }
                p.running = true;
                Some(p.def.clone())
            })
            .collect()
    };
    for def in due {
        let app = app.clone();
        tokio::spawn(async move {
            let round = round(&app, &def).await;
            if let Err(e) = conclude(&app, &def, round).await {
                eprintln!("probe {}: {e:#}", def.name);
            }
        });
    }
    Ok(())
}

/// What one round of a probe brought.
enum Round {
    /// A result, the place it comes from, and whether that is the first one.
    Told(anyhow::Result<Outcome>, String, bool),
    /// The node that runs it has not checked it again since the last round.
    Nothing,
    /// No place it runs from can be heard: neither up nor down.
    Silent,
}

/// The check itself, from here.
async fn here(app: &App, def: &ProbeDef) -> anyhow::Result<Outcome> {
    let _slot = app.probes.limit.acquire().await?;
    let limit = if def.snmp.is_some() { SNMP_TIMEOUT } else { CHECK_TIMEOUT };
    tokio::time::timeout(limit, check(app, def, Instant::now())).await.unwrap_or_else(|_| Err(anyhow::anyhow!("timed out")))
}

/// Asks the places of a probe in order, until one sees it up. Down from all those that can be
/// heard, it is down, in the words of the first.
async fn round(app: &App, def: &ProbeDef) -> Round {
    if def.run_from.is_empty() || def.lent() {
        return Round::Told(here(app, def).await, String::new(), true);
    }
    let (mut failed, me) = (None, app.lock().cluster.me().to_string());
    for (i, place) in def.run_from.iter().enumerate() {
        let result = if *place == me {
            here(app, def).await
        } else {
            let mut guard = app.lock();
            let st = &mut *guard;
            let Some(seen) = st.cluster.sees(place, &def.id, Timestamp::now().as_second()) else { continue };
            if i == 0 {
                let Some(p) = st.probes.get_mut(&def.id) else { return Round::Nothing };
                if p.heard_at == seen.at {
                    return Round::Nothing;
                }
                p.heard_at = seen.at;
            }
            seen.outcome()
        };
        match result {
            Ok(o) => return Round::Told(Ok(o), place.clone(), i == 0),
            Err(e) => { failed.get_or_insert((e, place)); }
        }
    }
    failed.map_or(Round::Silent, |(e, place)| Round::Told(Err(e), place.clone(), true))
}

async fn conclude(app: &App, def: &ProbeDef, round: Round) -> anyhow::Result<()> {
    let wanted = {
        let mut guard = app.lock();
        let st = &mut *guard;
        let Some(p) = st.probes.get_mut(&def.id) else { return Ok(()) };
        p.running = false;
        match round {
            Round::Told(result, from, first) => p.record_from(result, &from, first),
            Round::Nothing => return Ok(()),
            // An open alert stays: nobody saw it come back.
            Round::Silent => {
                (p.up, p.message) = (None, format!("No news from {}", def.run_from.join(", ")));
                return Ok(());
            }
        }
        // Run for a primary, which alerts on what this node sees.
        if def.lent() || st.cluster.passive() {
            return Ok(());
        }
        // Never up since this monitor took over: it may be out of reach from here only. An alert
        // the primary had open stays open.
        if p.up == Some(false) && !st.cluster.vouches(p.up_at) {
            return Ok(());
        }
        let now = Timestamp::now().as_second();
        let (mut wanted, down_at, key) = (alerts_for(p, &st.cluster, now), p.down_at, format!("probe:{}", def.id));
        if let Some(i) = wanted.iter().position(|w| w.key == key) {
            // One already open stays: closing it would say the probe is back.
            if !def.depends_on.is_empty() && !st.alerts.contains_key(&key) && crate::depends::blocked(st, &def.depends_on, down_at, now) {
                wanted.remove(i);
            } else {
                let names = crate::depends::behind(st, &def.id);
                if !names.is_empty() {
                    let gap = if wanted[i].detail.is_empty() { "" } else { "\n" };
                    wanted[i].detail += &format!("{gap}Behind it: {}", names.join(", "));
                }
            }
        }
        wanted
    };
    app.reconcile(&format!("probe:{}", def.id), wanted).await
}

fn alerts_for(p: &ProbeLive, cluster: &crate::cluster::Cluster, now: i64) -> Vec<Wanted> {
    let d = &p.def;
    let mut out = vec![];
    if d.muted || p.maintained {
        return out;
    }
    // Another site of the cluster sees it up, or saw it up before its own site went silent.
    // With places of its own, the probe was already asked there.
    let held = d.run_from.is_empty() && cluster.up_elsewhere(&d.id, now).or_else(|| cluster.waits_for(&d.id, now)).is_some();
    // A missed heartbeat already had its delay: no lost packet to rule out.
    if !held && p.fails >= if d.kind == "push" { 1 } else { FAILS_TO_ALERT } {
        out.push(Wanted { key: format!("probe:{}", d.id), kind: "state", severity: "crit", message: format!("{} is down: {}", d.name, p.message), detail: if d.kind == "push" { String::new() } else { format!("Target: {}", d.target) }, host: if d.kind == "push" { d.name.clone() } else { d.target.clone() } });
    }
    if let (Some(days), true) = (p.cert_days, p.up == Some(true)) {
        if days <= d.warn_days {
            let severity = if days <= CERT_CRIT_DAYS { "crit" } else { "warn" };
            out.push(Wanted { key: format!("probe:{}:cert", d.id), kind: "state", severity, message: format!("{}: certificate expires in {days} days", d.name), detail: "Renew it before it expires.".into(), host: d.target.clone() });
        }
    }
    // Stale readings mean nothing while the device is unreachable.
    if p.up == Some(true) {
        for r in p.readings.iter().filter(|r| r.level != "ok") {
            let value = r.value.map_or(String::new(), |v| format!("{v:.1}"));
            out.push(Wanted { key: format!("probe:{}:snmp:{}", d.id, r.label), kind: "state", severity: r.level, message: format!("{}: {} is {value} {}", d.name, r.label, r.unit).trim_end().to_string(), detail: String::new(), host: d.target.clone() });
        }
    }
    out
}

async fn check(app: &App, def: &ProbeDef, started: Instant) -> anyhow::Result<Outcome> {
    let ms = || started.elapsed().as_secs_f64() * 1000.0;
    // The probe's own server wins over the `probe_dns` setting.
    let servers = match def.dns_server.parse::<IpAddr>() {
        Ok(ip) => vec![ip],
        Err(_) if def.dns_server.is_empty() => app.probes.dns.read().unwrap().clone(),
        Err(_) => bail!("DNS server must be an IP address"),
    };
    match def.kind.as_str() {
        "ping" => {
            let ip = resolve(&def.target, &servers).await?;
            let client = if ip.is_ipv4() { &app.probes.icmp4 } else { &app.probes.icmp6 };
            let client = client.as_ref().context("ICMP socket unavailable, see the deployment docs")?;
            let id = surge_ping::PingIdentifier(started.elapsed().subsec_nanos() as u16);
            let mut pinger = client.pinger(ip, id).await;
            pinger.timeout(Duration::from_secs(3));
            let (_, rtt) = pinger.ping(surge_ping::PingSequence(0), &[0; 32]).await.context("no reply")?;
            Ok(Outcome { latency_ms: rtt.as_secs_f64() * 1000.0, message: format!("reply from {ip}"), ..Outcome::default() })
        }
        "http" => {
            let mut res = app.probes.http_via(def.dns_server.parse().ok())?.get(&def.target).send().await.context("request failed")?;
            let code = res.status().as_u16();
            let ok = if def.expect_status > 0 { code == def.expect_status } else { res.status().is_success() || res.status().is_redirection() };
            if !ok {
                bail!("HTTP {code}");
            }
            let latency_ms = ms();
            if !def.keyword.is_empty() {
                let mut body = vec![];
                while let Some(chunk) = res.chunk().await.context("the page was cut short")? {
                    body.extend_from_slice(&chunk);
                    if body.len() >= KEYWORD_BODY {
                        break;
                    }
                }
                if !String::from_utf8_lossy(&body).contains(&def.keyword) {
                    bail!("HTTP {code}, but the page does not hold the expected text");
                }
            }
            // A failure here says nothing about the site, which just answered.
            let cert_days = if def.watch_cert { cert_days_left(&app.probes.cert_http, &def.target).await.ok() } else { None };
            let message = cert_days.map_or(format!("HTTP {code}"), |d| format!("HTTP {code}, certificate expires in {d} days"));
            Ok(Outcome { latency_ms, message, cert_days, ..Outcome::default() })
        }
        "tcp" => {
            let (host, port) = host_port(&def.target)?;
            let ip = resolve(host, &servers).await?;
            tokio::net::TcpStream::connect((ip, port)).await.with_context(|| format!("port {port} does not answer"))?;
            Ok(Outcome { latency_ms: ms(), message: format!("port {port} open on {ip}"), ..Outcome::default() })
        }
        "push" => {
            let (last, failed) = app.lock().probes.get(&def.id).map_or((0, false), |p| (p.last_push, p.push_failed));
            heartbeat(last, failed, def.interval_s as i64, Timestamp::now().as_second())?;
            Ok(Outcome { message: "called in time".into(), ..Outcome::default() })
        }
        "dns" => {
            let message = lookup(&def.target, &servers).await?.to_string();
            Ok(Outcome { latency_ms: ms(), message, ..Outcome::default() })
        }
        "cert" => {
            let days = cert_days_left(&app.probes.cert_http, &def.target).await?;
            Ok(Outcome { latency_ms: ms(), message: format!("expires in {days} days"), cert_days: Some(days), ..Outcome::default() })
        }
        "snmp" => {
            let cfg = def.snmp.as_ref().context("SNMP settings missing")?;
            let vals = snmp::poll(&def.target, cfg).await?;
            let shown = vals.iter().filter(|v| !matches!(v, snmp::Val::Missing)).count();
            Ok(Outcome { latency_ms: ms(), message: format!("{shown} of {} values read", vals.len()), snmp: vals, ..Outcome::default() })
        }
        other => bail!("unknown probe type {other}"),
    }
}

/// `nas.lan:22` or `[fd00::1]:22`.
fn host_port(target: &str) -> anyhow::Result<(&str, u16)> {
    let (host, port) = target.trim().rsplit_once(':').context("the target is a host and a port, such as nas.lan:22")?;
    let port = port.parse().ok().filter(|p| *p > 0).context("the port is a number from 1 to 65535")?;
    Ok((host.trim_start_matches('[').trim_end_matches(']'), port))
}

/// A job may run long: a tenth of its period, and at least a minute, is no miss.
fn heartbeat(last: i64, failed: bool, period: i64, now: i64) -> anyhow::Result<()> {
    if failed {
        bail!("the job said it failed");
    }
    if now - last > period + (period / 10).max(HEARTBEAT_CHECK_S as i64) {
        bail!("no call for {}", crate::state::lasted(now - last));
    }
    Ok(())
}

/// The address a job calls: `/api/push/{token}` when it is done, `/fail` after it when it failed.
async fn called(app: &App, token: &str, failed: bool) -> ApiResult<&'static str> {
    let now = Timestamp::now().as_second();
    let save = {
        let mut st = app.lock();
        let p = st.probes.values_mut().find(|p| p.def.kind == "push" && !p.def.push_token.is_empty() && p.def.push_token == token).ok_or_else(ApiError::not_found)?;
        p.push_failed = failed;
        p.next = Instant::now();
        if failed {
            None
        } else {
            p.last_push = now;
            // Once a minute is precise enough to survive a restart, whatever the job does.
            (now - p.saved_push >= 60).then(|| { p.saved_push = now; p.def.id.clone() })
        }
    };
    if let Some(id) = save {
        app.core.pb.update("probes", &id, &json!({"last_push": pb_date(Timestamp::now())})).await?;
    }
    Ok("ok")
}

async fn push_done(State(app): State<Arc<App>>, Path(token): Path<String>) -> ApiResult<&'static str> {
    called(&app, &token, false).await
}

async fn push_failed(State(app): State<Arc<App>>, Path(token): Path<String>) -> ApiResult<&'static str> {
    called(&app, &token, true).await
}

/// Without a session: the token in the address is the secret. GET and POST, as `curl` and
/// `wget` have it.
pub fn router(app: Arc<App>) -> axum::Router {
    use axum::routing::get;
    axum::Router::new()
        .route("/api/push/{token}", get(push_done).post(push_done))
        .route("/api/push/{token}/fail", get(push_failed).post(push_failed))
        .with_state(app)
}

/// Through `servers` when set, so a local resolver such as NextDNS does not log every probe.
async fn resolve(target: &str, servers: &[IpAddr]) -> anyhow::Result<IpAddr> {
    if let Ok(ip) = target.parse() {
        return Ok(ip);
    }
    if !servers.is_empty() {
        return lookup(target, servers).await;
    }
    tokio::net::lookup_host((target, 0)).await.context("cannot resolve")?.next().map(|a| a.ip()).context("no address")
}

async fn lookup(name: &str, servers: &[IpAddr]) -> anyhow::Result<IpAddr> {
    let provider = TokioRuntimeProvider::default();
    let builder = if servers.is_empty() {
        Resolver::builder(provider)?
    } else {
        Resolver::builder_with_config(ResolverConfig::from_parts(None, vec![], servers.iter().map(|ip| NameServerConfig::udp_and_tcp(*ip)).collect::<Vec<_>>()), provider)
    };
    let ips = builder.build()?.lookup_ip(name).await.context("DNS lookup failed")?;
    ips.iter().next().context("empty answer")
}

/// `target` is a host, `host:port`, or URL. Connects without validating so an
/// already expired or self-signed certificate is still measured and reported.
async fn cert_days_left(client: &reqwest::Client, target: &str) -> anyhow::Result<i64> {
    let url = if target.contains("://") { target.to_string() } else { format!("https://{target}") };
    let res = client.head(&url).send().await.context("TLS connection failed")?;
    let info = res.extensions().get::<reqwest::tls::TlsInfo>().context("no TLS info")?;
    let der = info.peer_certificate().context("no peer certificate")?;
    let (_, cert) = x509_parser::parse_x509_certificate(der).context("bad certificate")?;
    Ok((cert.validity().not_after.timestamp() - Timestamp::now().as_second()).div_euclid(86400))
}

/// Latest state of every probe, for the UI.
pub fn snapshot(app: &App) -> Vec<Value> {
    let st = app.lock();
    let mut v: Vec<&ProbeLive> = st.probes.values().collect();
    v.sort_by(|a, b| a.def.name.cmp(&b.def.name));
    let today = ZonedDateTime::now().date();
    v.iter().map(|p| {
        let mut j = p.to_json();
        j["uptime_90d"] = json!(st.uptime.overall(&p.def.id, today, false));
        j["days"] = json!(st.uptime.series(&p.def.id, today, false));
        j["interval_s"] = json!(p.def.interval_s);
        j["nodes"] = json!(st.cluster.nodes.iter().filter_map(|(name, n)| {
            let s = n.results.get(&p.def.id)?;
            Some(json!({"name": name, "up": s.up, "latency_ms": s.latency_ms, "message": s.message, "last_seen": n.last_seen}))
        }).collect::<Vec<_>>());
        j["cluster"] = json!(p.def.id.starts_with(crate::cluster::PREFIX));
        j
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alerts_of_muted_deleted_or_paused_probes_close() {
        let (live, muted) = (vec!["a".to_string(), "b".to_string()], vec!["b".to_string()]);
        assert!(!quiet_alert("probe:a", &live, &muted));
        assert!(!quiet_alert("probe:a:cert", &live, &muted));
        assert!(quiet_alert("probe:b:snmp:temp", &live, &muted), "muted");
        assert!(quiet_alert("probe:gone", &live, &muted), "deleted or paused");
        assert!(!quiet_alert("host:x:disk:/", &live, &muted), "not a probe's");
    }

    #[test]
    fn a_tcp_target_is_a_host_and_a_port() {
        assert_eq!(host_port("nas.lan:22").unwrap(), ("nas.lan", 22));
        assert_eq!(host_port("[fd00::1]:443").unwrap(), ("fd00::1", 443));
        for bad in ["nas.lan", "nas.lan:", "nas.lan:0", "nas.lan:70000"] {
            assert!(host_port(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_heartbeat_is_missed_past_its_period_and_some_slack() {
        let day = 86400;
        assert!(heartbeat(0, false, day, day + 8000).is_ok(), "a tenth late");
        assert!(heartbeat(0, false, day, day + 9000).is_err());
        assert!(heartbeat(0, false, 60, 119).is_ok() && heartbeat(0, false, 60, 121).is_err());
        assert!(heartbeat(100, true, day, 101).is_err(), "the job failed");
        let mut p = ProbeLive::new(parse_def(&json!({"id": "p", "name": "backup", "type": "push"})));
        p.record(Err(anyhow::anyhow!("no call for 2 days")));
        assert_eq!((alerts_for(&p, &Default::default(), 0)[0].severity, alerts_for(&p, &Default::default(), 0)[0].host.as_str()), ("crit", "backup"), "at the first miss");
    }

    #[test]
    fn records_get_their_token_and_lose_a_mute_that_ended() {
        let past = json!({"type": "ping", "muted": true, "muted_until": "2026-01-01 00:00:00.000Z"});
        assert_eq!(housekeeping(&past, 1_900_000_000), Some(json!({"muted": false, "muted_until": ""})));
        assert_eq!(housekeeping(&past, 0), None, "not yet");
        assert_eq!(housekeeping(&json!({"type": "ping", "muted": true, "muted_until": ""}), 1_900_000_000), None, "without an end");
        assert_eq!(housekeeping(&json!({"type": "push", "push_token": ""}), 0).unwrap()["push_token"].as_str().unwrap().len(), 32);
        assert_eq!(housekeeping(&json!({"type": "push", "push_token": "x"}), 0), None);
    }

    #[test]
    fn probe_dns_servers_parse() {
        assert_eq!(parse_servers("1.1.1.1, 2606:4700:4700::1111\n9.9.9.9").unwrap().len(), 3);
        assert!(parse_servers("  ").unwrap().is_empty());
        assert!(parse_servers("1.1.1.1, dns.google").is_err());
    }

    fn probe(warn_days: u64) -> ProbeLive {
        ProbeLive::new(parse_def(&json!({"id": "p", "name": "site", "type": "cert", "target": "x", "warn_days": warn_days})))
    }

    fn ok(cert_days: Option<i64>) -> anyhow::Result<Outcome> {
        Ok(Outcome { latency_ms: 10.0, message: "ok".into(), cert_days, ..Outcome::default() })
    }

    #[test]
    fn single_failure_stays_quiet_two_alert_recovery_clears() {
        let mut p = probe(21);
        p.record(Err(anyhow::anyhow!("x")));
        assert!(alerts_for(&p, &Default::default(), 0).is_empty());
        p.record(Err(anyhow::anyhow!("x")));
        assert_eq!(alerts_for(&p, &Default::default(), 0)[0].severity, "crit");
        p.record(ok(None));
        assert!(alerts_for(&p, &Default::default(), 0).is_empty());
    }

    #[test]
    fn a_node_that_sees_it_up_holds_the_alert_back() {
        let mut p = probe(21);
        p.record(Err(anyhow::anyhow!("x")));
        p.record(Err(anyhow::anyhow!("x")));
        let mut c = crate::cluster::Cluster::default();
        let seen = crate::cluster::Seen { up: true, ..Default::default() };
        c.nodes.insert("home".into(), crate::cluster::Node { last_seen: 1000, results: [(p.def.id.clone(), seen)].into(), ..Default::default() });
        assert!(alerts_for(&p, &c, 1010).is_empty(), "up from home");
        assert!(alerts_for(&p, &c, 5000).is_empty(), "home went silent while it saw it up");
        c.nodes.get_mut("home").unwrap().results.clear();
        assert_eq!(alerts_for(&p, &c, 1010).len(), 1, "home does not run it");
    }

    #[test]
    fn only_the_first_place_draws_the_response_time() {
        let mut p = ProbeLive::new(parse_def(&json!({"id": "p", "name": "nas", "type": "ping", "target": "x", "run_from": "home, primary"})));
        assert_eq!(p.def.run_from, ["home", "primary"]);
        let at = |latency_ms| Ok(Outcome { latency_ms, ..Outcome::default() });
        p.record_from(at(2.0), "home", true);
        p.record_from(at(80.0), "primary", false);
        assert_eq!((p.latencies.len(), p.latency_ms, p.to_json()["from"].as_str()), (1, 80.0, Some("primary")));
        let (up, total, latency, _) = p.take_rollup();
        assert_eq!((up, total, latency), (2, 2, 2.0), "both count as up, only home is on the chart");
    }

    #[test]
    fn values_read_by_a_node_are_taken_as_they_are() {
        let mut p = ProbeLive::new(parse_def(&json!({"id": "p", "name": "ups", "type": "snmp", "target": "x", "run_from": "home", "snmp": {"items": [{"oid": "1.3", "label": "Load", "rate": true}]}})));
        let r = snmp::Reading { label: "Load".into(), unit: "%".into(), value: Some(95.0), text: String::new(), level: "crit" };
        p.record_from(Ok(Outcome { readings: Some(vec![r]), ..Outcome::default() }), "home", true);
        assert_eq!(alerts_for(&p, &Default::default(), 0)[0].message, "ups: Load is 95.0 %");
        assert_eq!(p.take_rollup().3["Load"], 95.0);
    }

    #[test]
    fn a_probe_kept_out_of_alerts_still_runs_but_never_alerts() {
        let mut p = ProbeLive::new(parse_def(&json!({"id": "p", "name": "site", "type": "ping", "target": "x", "muted": true})));
        p.record(Err(anyhow::anyhow!("x")));
        p.record(Err(anyhow::anyhow!("x")));
        assert_eq!((p.up, p.fails), (Some(false), 2));
        assert!(alerts_for(&p, &Default::default(), 0).is_empty());
    }

    #[test]
    fn certificate_severity_follows_days_left() {
        let mut p = probe(21);
        p.record(ok(Some(30)));
        assert!(alerts_for(&p, &Default::default(), 0).is_empty());
        p.record(ok(Some(20)));
        assert_eq!(alerts_for(&p, &Default::default(), 0)[0].severity, "warn");
        p.record(ok(Some(3)));
        assert_eq!(alerts_for(&p, &Default::default(), 0)[0].severity, "crit");
    }

    #[test]
    fn only_an_https_website_can_watch_its_certificate() {
        let def = |target: &str| parse_def(&json!({"type": "http", "target": target})).watch_cert;
        assert!(def("https://cloud.home.lan"));
        assert!(!def("http://cloud.home.lan"));
    }

    #[test]
    fn rollup_counts_and_resets() {
        let mut p = probe(21);
        p.record(ok(None));
        p.record(ok(None));
        p.record(Err(anyhow::anyhow!("x")));
        let (up, total, latency, _) = p.take_rollup();
        assert_eq!((up, total, latency), (2, 3, 10.0));
        assert_eq!(p.take_rollup().1, 0);
    }

    #[test]
    fn snmp_readings_alert_only_while_the_device_answers() {
        let items = vec![snmp::Item { label: "Battery".into(), unit: "%".into(), low: true, crit: Some(20.0), ..snmp::Item::default() }];
        let mut p = probe(21);
        p.def.snmp = Some(Arc::new(snmp::Config { items, ..snmp::Config::default() }));
        p.record(Ok(Outcome { snmp: vec![snmp::Val::Num(12.0)], ..Outcome::default() }));
        let a = alerts_for(&p, &Default::default(), 0);
        assert_eq!((a[0].severity, a[0].message.as_str()), ("crit", "site: Battery is 12.0 %"));
        assert_eq!(p.take_rollup().3["Battery"], 12.0);
        p.record(Err(anyhow::anyhow!("x")));
        assert!(alerts_for(&p, &Default::default(), 0).is_empty(), "one failed poll is silent and hides stale values");
    }

    #[test]
    fn start_offsets_stay_within_the_interval() {
        let p = ProbeLive::new(parse_def(&json!({"id": "zzzzzz", "interval_s": 10})));
        assert!(p.next <= Instant::now() + Duration::from_secs(10));
    }

    #[test]
    fn interval_has_a_floor_and_a_default() {
        assert_eq!(parse_def(&json!({"interval_s": 1})).interval_s, 10);
        assert_eq!(parse_def(&json!({})).interval_s, DEFAULT_INTERVAL_S);
    }
}
