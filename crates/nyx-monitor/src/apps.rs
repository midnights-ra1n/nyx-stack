//! Apps of the lab read through their own API: DNS filters, media servers, the *arr apps,
//! backups... A preset is a few lines of the table below; any JSON API and any Prometheus
//! exporter work too. Read once a minute into RAM, never written to disk, and served by
//! `/metrics` so that Grafana shows them next to the hosts.

use crate::state::App;
use anyhow::{bail, Context};
use axum::{extract::State, routing::get, Json, Router};
use nyx_srv::{auth::Session, vault};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashSet}, fmt::Write, sync::Arc, time::{Duration, Instant}};

pub const EVERY_S: u64 = 60;
const SETTING: &str = "apps";
pub const SECRETS: &[&str] = &["token", "password"];
/// A page is held in RAM until the next read: the bound keeps a wrong URL from filling it.
const MAX_BODY: usize = 4 << 20;

enum Auth {
    /// `user` and `password`.
    Basic,
    /// The token in this header, after a prefix such as `Bearer `.
    Header(&'static str, &'static str),
    /// The token as this query parameter.
    Query(&'static str),
    /// Pi-hole 6: a session opened with the password, closed after the read.
    PiHole,
}

enum Pick {
    /// A number, a boolean or a number written as text, at a JSON pointer.
    Num(&'static str),
    /// Length of the array at a pointer, `""` for the whole answer.
    Len(&'static str),
    /// Items of an array whose field has this text or boolean, `*` for any value.
    Count(&'static str, &'static str, &'static str),
    /// One sample per item of an array, labelled by one of its fields: array, label name, label field, value field.
    Each(&'static str, &'static str, &'static str, &'static str),
}

struct Metric {
    name: &'static str,
    help: &'static str,
    /// A fixed label, such as `type="movies"`.
    label: Option<(&'static str, &'static str)>,
    pick: Pick,
}

struct Call {
    path: &'static str,
    metrics: &'static [Metric],
}

struct Preset {
    kind: &'static str,
    auth: Auth,
    /// Address used when the settings give none, for hosted services.
    url: &'static str,
    calls: &'static [Call],
}

macro_rules! m {
    ($name:literal, $help:literal, $pick:expr) => { Metric { name: $name, help: $help, label: None, pick: $pick } };
    ($name:literal, $help:literal, $k:literal = $v:literal, $pick:expr) => { Metric { name: $name, help: $help, label: Some(($k, $v)), pick: $pick } };
}
use Pick::*;

// Families are named by what they count, not by app: one Grafana panel shows every DNS filter.

const ARR_V3: &[Call] = &[
    Call { path: "/api/v3/queue?pageSize=1", metrics: &[m!("nyx_app_queue_items", "Items waiting in the download queue.", Num("/totalRecords"))] },
    Call { path: "/api/v3/health", metrics: &[m!("nyx_app_health_issues", "Problems the app reports about itself.", Len(""))] },
    Call { path: "/api/v3/wanted/missing?pageSize=1", metrics: &[m!("nyx_app_missing_items", "Wanted items not downloaded yet.", Num("/totalRecords"))] },
];

const PRESETS: &[Preset] = &[
    Preset { kind: "adguard", auth: Auth::Basic, url: "", calls: &[Call { path: "/control/stats", metrics: &[
        m!("nyx_app_dns_queries", "Queries of the last 24 hours.", Num("/num_dns_queries")),
        m!("nyx_app_dns_blocked", "Blocked queries of the last 24 hours.", Num("/num_blocked_filtering")),
        m!("nyx_app_dns_processing_seconds", "Average time to answer a query.", Num("/avg_processing_time")),
    ] }] },
    Preset { kind: "pihole", auth: Auth::PiHole, url: "", calls: &[Call { path: "/api/stats/summary", metrics: &[
        m!("nyx_app_dns_queries", "Queries of the last 24 hours.", Num("/queries/total")),
        m!("nyx_app_dns_blocked", "Blocked queries of the last 24 hours.", Num("/queries/blocked")),
        m!("nyx_app_dns_cached", "Queries answered from the cache over the last 24 hours.", Num("/queries/cached")),
        m!("nyx_app_dns_clients", "Clients seen over the last 24 hours.", Num("/clients/active")),
        m!("nyx_app_dns_blocklist_domains", "Domains on the block lists.", Num("/gravity/domains_being_blocked")),
    ] }] },
    Preset { kind: "technitium", auth: Auth::Query("token"), url: "", calls: &[Call { path: "/api/dashboard/stats/get?type=LastDay", metrics: &[
        m!("nyx_app_dns_queries", "Queries of the last 24 hours.", Num("/response/stats/totalQueries")),
        m!("nyx_app_dns_blocked", "Blocked queries of the last 24 hours.", Num("/response/stats/totalBlocked")),
        m!("nyx_app_dns_cached", "Queries answered from the cache over the last 24 hours.", Num("/response/stats/totalCached")),
        m!("nyx_app_dns_clients", "Clients seen over the last 24 hours.", Num("/response/stats/totalClients")),
    ] }] },
    Preset { kind: "sonarr", auth: Auth::Header("X-Api-Key", ""), url: "", calls: ARR_V3 },
    Preset { kind: "radarr", auth: Auth::Header("X-Api-Key", ""), url: "", calls: ARR_V3 },
    Preset { kind: "lidarr", auth: Auth::Header("X-Api-Key", ""), url: "", calls: &[
        Call { path: "/api/v1/queue?pageSize=1", metrics: &[m!("nyx_app_queue_items", "Items waiting in the download queue.", Num("/totalRecords"))] },
        Call { path: "/api/v1/health", metrics: &[m!("nyx_app_health_issues", "Problems the app reports about itself.", Len(""))] },
        Call { path: "/api/v1/wanted/missing?pageSize=1", metrics: &[m!("nyx_app_missing_items", "Wanted items not downloaded yet.", Num("/totalRecords"))] },
    ] },
    Preset { kind: "prowlarr", auth: Auth::Header("X-Api-Key", ""), url: "", calls: &[
        Call { path: "/api/v1/health", metrics: &[m!("nyx_app_health_issues", "Problems the app reports about itself.", Len(""))] },
        Call { path: "/api/v1/indexer", metrics: &[m!("nyx_app_indexers", "Indexers set up.", Len(""))] },
    ] },
    Preset { kind: "jellyfin", auth: Auth::Header("Authorization", "MediaBrowser Token="), url: "", calls: &[
        Call { path: "/Sessions?activeWithinSeconds=600", metrics: &[
            m!("nyx_app_sessions", "Clients seen over the last 10 minutes.", Len("")),
            m!("nyx_app_streams", "Media playing now.", Count("", "/NowPlayingItem", "*")),
        ] },
        Call { path: "/Items/Counts", metrics: &[
            m!("nyx_app_library_items", "Items in the library, by type.", "type" = "movies", Num("/MovieCount")),
            m!("nyx_app_library_items", "Items in the library, by type.", "type" = "series", Num("/SeriesCount")),
            m!("nyx_app_library_items", "Items in the library, by type.", "type" = "episodes", Num("/EpisodeCount")),
            m!("nyx_app_library_items", "Items in the library, by type.", "type" = "songs", Num("/SongCount")),
            m!("nyx_app_library_items", "Items in the library, by type.", "type" = "books", Num("/BookCount")),
        ] },
    ] },
    Preset { kind: "plex", auth: Auth::Header("X-Plex-Token", ""), url: "", calls: &[
        Call { path: "/status/sessions", metrics: &[m!("nyx_app_streams", "Media playing now.", Num("/MediaContainer/size"))] },
        Call { path: "/library/sections", metrics: &[m!("nyx_app_libraries", "Libraries of the server.", Num("/MediaContainer/size"))] },
    ] },
    Preset { kind: "immich", auth: Auth::Header("x-api-key", ""), url: "", calls: &[Call { path: "/api/server/statistics", metrics: &[
        m!("nyx_app_library_items", "Items in the library, by type.", "type" = "photos", Num("/photos")),
        m!("nyx_app_library_items", "Items in the library, by type.", "type" = "videos", Num("/videos")),
        m!("nyx_app_storage_used_bytes", "Space the app uses.", Num("/usage")),
    ] }] },
    Preset { kind: "nextcloud", auth: Auth::Basic, url: "", calls: &[Call { path: "/ocs/v2.php/apps/serverinfo/api/v1/info?format=json&skipApps=true&skipUpdate=true", metrics: &[
        m!("nyx_app_users", "Accounts.", Num("/ocs/data/nextcloud/storage/num_users")),
        m!("nyx_app_active_users", "People who used the app, by period.", "period" = "5m", Num("/ocs/data/activeUsers/last5minutes")),
        m!("nyx_app_active_users", "People who used the app, by period.", "period" = "24h", Num("/ocs/data/activeUsers/last24hours")),
        m!("nyx_app_files", "Files stored.", Num("/ocs/data/nextcloud/storage/num_files")),
        m!("nyx_app_shares", "Shares.", Num("/ocs/data/nextcloud/shares/num_shares")),
        m!("nyx_app_storage_free_bytes", "Free space where the app stores its data.", Num("/ocs/data/nextcloud/system/freespace")),
    ] }] },
    Preset { kind: "paperless", auth: Auth::Header("Authorization", "Token "), url: "", calls: &[Call { path: "/api/statistics/", metrics: &[
        m!("nyx_app_documents", "Documents stored.", Num("/documents_total")),
        m!("nyx_app_documents_inbox", "Documents waiting in the inbox.", Num("/documents_inbox")),
    ] }] },
    Preset { kind: "tailscale", auth: Auth::Header("Authorization", "Bearer "), url: "https://api.tailscale.com", calls: &[Call { path: "/api/v2/tailnet/-/devices", metrics: &[
        m!("nyx_app_devices", "Devices of the network.", Len("/devices")),
        m!("nyx_app_devices_update_available", "Devices with a newer version to install.", Count("/devices", "/updateAvailable", "true")),
    ] }] },
    Preset { kind: "pbs", auth: Auth::Header("Authorization", "PBSAPIToken="), url: "", calls: &[Call { path: "/api2/json/status/datastore-usage", metrics: &[
        m!("nyx_app_storage_used_bytes", "Space the app uses.", Each("/data", "store", "/store", "/used")),
        m!("nyx_app_storage_total_bytes", "Space the app may use.", Each("/data", "store", "/store", "/total")),
    ] }] },
    Preset { kind: "healthchecks", auth: Auth::Header("X-Api-Key", ""), url: "https://healthchecks.io", calls: &[Call { path: "/api/v3/checks/", metrics: &[
        m!("nyx_app_checks", "Checks of the project.", Len("/checks")),
        m!("nyx_app_checks_down", "Checks that missed their ping.", Count("/checks", "/status", "down")),
    ] }] },
];

/// Kinds without a preset: the user says where the figures are.
const FREE: [&str; 2] = ["json", "prometheus"];

pub struct Sample {
    pub name: &'static str,
    pub help: &'static str,
    pub labels: Vec<(&'static str, String)>,
    pub value: f64,
}

#[derive(Default)]
pub struct Live {
    pub kind: String,
    pub samples: Vec<Sample>,
    /// An exporter's page, relabelled, ready to append to `/metrics`.
    pub text: String,
    pub error: String,
    pub ms: f64,
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(f64::from(u8::from(*b))),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn at<'a>(doc: &'a Value, p: &str) -> Option<&'a Value> {
    if p.is_empty() { Some(doc) } else { doc.pointer(p) }
}

/// Figures an app leaves out, as an older version may, are skipped rather than failing the read.
fn pick(doc: &Value, m: &Metric, out: &mut Vec<Sample>) {
    let mut push = |extra: Option<(&'static str, String)>, v: Option<f64>| {
        if let Some(value) = v {
            let labels = m.label.map(|(k, v)| (k, v.to_string())).into_iter().chain(extra).collect();
            out.push(Sample { name: m.name, help: m.help, labels, value });
        }
    };
    let arr = |p| at(doc, p).and_then(Value::as_array);
    match m.pick {
        Num(p) => push(None, at(doc, p).and_then(num)),
        Len(p) => push(None, arr(p).map(|a| a.len() as f64)),
        Count(p, field, want) => push(None, arr(p).map(|a| {
            a.iter().filter(|i| i.pointer(field).is_some_and(|v| !v.is_null() && (want == "*" || v.as_str() == Some(want) || (v.is_boolean() && v.as_bool() == want.parse().ok())))).count() as f64
        })),
        Each(p, label, lp, vp) => {
            for item in arr(p).into_iter().flatten() {
                if let Some(l) = item.pointer(lp).and_then(Value::as_str) {
                    push(Some((label, l.to_string())), item.pointer(vp).and_then(num));
                }
            }
        }
    }
}

/// Lines `name = /json/pointer` of a custom JSON app.
fn fields(text: &str) -> anyhow::Result<Vec<(String, String)>> {
    let mut out = vec![];
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let (name, ptr) = line.split_once('=').with_context(|| format!("\"{line}\" is not name = /pointer"))?;
        let (name, ptr) = (name.trim(), ptr.trim());
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            bail!("\"{name}\": a name has only letters, digits and _");
        }
        if !ptr.is_empty() && !ptr.starts_with('/') {
            bail!("\"{ptr}\": a JSON pointer starts with /, such as /data/total");
        }
        out.push((name.to_string(), ptr.to_string()));
    }
    Ok(out)
}

/// The exporter's samples with `nyx_app="name"` added. Comments go: two exporters of the
/// same kind would otherwise declare their families twice, which Prometheus refuses.
pub fn relabel(page: &str, app: &str) -> String {
    let tag = format!("nyx_app=\"{}\"", app.replace('\\', r"\\").replace('"', "\\\""));
    let mut out = String::with_capacity(page.len() + page.len() / 4);
    for line in page.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        let (name, rest) = line.split_at(line.find(|c: char| c == '{' || c.is_whitespace()).unwrap_or(line.len()));
        // Quoted UTF-8 names of OpenMetrics 2 have no plain name: left out.
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':') {
            continue;
        }
        let _ = match rest.strip_prefix('{') {
            Some(r) if r.trim_start().starts_with('}') => writeln!(out, "{name}{{{tag}{r}"),
            Some(r) => writeln!(out, "{name}{{{tag},{r}"),
            None => writeln!(out, "{name}{{{tag}}}{rest}"),
        };
    }
    out
}

fn field<'a>(cfg: &'a Value, k: &str) -> Option<&'a str> {
    cfg.get(k)?.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn preset(kind: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.kind == kind)
}

/// Where the app answers, without a trailing slash.
fn base(cfg: &Value) -> anyhow::Result<String> {
    let url = field(cfg, "url").or_else(|| preset(field(cfg, "kind")?).map(|p| p.url).filter(|u| !u.is_empty())).context("the address is missing")?;
    let parsed = reqwest::Url::parse(url).context("the address is not a URL, such as http://192.168.1.10:3000")?;
    anyhow::ensure!(matches!(parsed.scheme(), "http" | "https"), "the address starts with http:// or https://");
    Ok(url.trim_end_matches('/').to_string())
}

/// Checks the `apps` setting before it is saved.
pub fn check(setting: &Value) -> anyhow::Result<()> {
    let mut names = HashSet::new();
    for a in setting["list"].as_array().into_iter().flatten() {
        let name = field(a, "name").context("each app needs a name")?;
        anyhow::ensure!(names.insert(name), "two apps are named {name}");
        let kind = field(a, "kind").unwrap_or_default();
        anyhow::ensure!(preset(kind).is_some() || FREE.contains(&kind), "{name}: unknown kind {kind}");
        base(a).with_context(|| name.to_string())?;
        if kind == "json" {
            anyhow::ensure!(!fields(a["fields"].as_str().unwrap_or_default()).with_context(|| name.to_string())?.is_empty(), "{name}: list the figures to read, one name = /pointer per line");
        }
    }
    Ok(())
}

/// Seals the secrets of a setting about to be saved; a masked one keeps the value of the app of the same name.
pub fn seal(setting: &mut Value, old: &Value) {
    let before = |name: &Value| old["list"].as_array().into_iter().flatten().find(|a| a["name"] == *name).cloned().unwrap_or_default();
    for a in setting.get_mut("list").and_then(Value::as_array_mut).into_iter().flatten() {
        let old = before(&a["name"]);
        vault::seal_fields(a, &old, SECRETS);
    }
}

pub fn mask(setting: &mut Value) {
    for a in setting.get_mut("list").and_then(Value::as_array_mut).into_iter().flatten() {
        vault::mask_fields(a, SECRETS);
    }
}

struct Creds {
    user: String,
    password: String,
    token: String,
}

async fn send(rb: reqwest::RequestBuilder, what: &str) -> anyhow::Result<Vec<u8>> {
    let res = rb.send().await.with_context(|| format!("cannot reach {what}"))?;
    match res.status().as_u16() {
        200..=299 => {}
        401 | 403 => bail!("{what} refused the credentials"),
        s => bail!("{what} answered with status {s}"),
    }
    anyhow::ensure!(res.content_length().is_none_or(|l| l as usize <= MAX_BODY), "the answer is over 4 MB");
    let body = res.bytes().await.context("the answer was cut short")?;
    anyhow::ensure!(body.len() <= MAX_BODY, "the answer is over 4 MB");
    Ok(body.to_vec())
}

async fn get_json(rb: reqwest::RequestBuilder, url: &str) -> anyhow::Result<Value> {
    let body = send(rb.header("accept", "application/json"), url).await?;
    serde_json::from_slice(&body).with_context(|| format!("{url} did not answer with JSON"))
}

/// Applies an auth that needs no request of its own.
fn authed(rb: reqwest::RequestBuilder, auth: &Auth, c: &Creds) -> reqwest::RequestBuilder {
    match auth {
        Auth::Basic => rb.basic_auth(&c.user, Some(&c.password)),
        Auth::Header(h, prefix) if !c.token.is_empty() => rb.header(*h, format!("{prefix}{}", c.token)),
        Auth::Query(q) if !c.token.is_empty() => rb.query(&[(*q, &c.token)]),
        _ => rb,
    }
}

async fn read(http: reqwest::Client, cfg: Value) -> anyhow::Result<(Vec<Sample>, String)> {
    let (name, kind, url) = (field(&cfg, "name").unwrap_or_default(), field(&cfg, "kind").unwrap_or_default(), base(&cfg)?);
    let open = |k| field(&cfg, k).map(vault::open).unwrap_or_default();
    let c = Creds { user: field(&cfg, "user").unwrap_or_default().to_string(), password: open("password"), token: open("token") };
    // An app's own sign-in, user and password, or its token as a bearer.
    let free_auth = if c.user.is_empty() { Auth::Header("Authorization", "Bearer ") } else { Auth::Basic };
    match kind {
        "prometheus" => {
            let page = send(authed(http.get(&url), &free_auth, &c).header("accept", "text/plain;version=0.0.4"), &url).await?;
            Ok((vec![], relabel(&String::from_utf8_lossy(&page), name)))
        }
        "json" => {
            let doc = get_json(authed(http.get(&url), &free_auth, &c), &url).await?;
            let out = fields(cfg["fields"].as_str().unwrap_or_default())?.into_iter()
                .filter_map(|(f, p)| Some(Sample { name: "nyx_app_value", help: "Figure read from a JSON API.", labels: vec![("field", f)], value: at(&doc, &p).and_then(num)? }))
                .collect();
            Ok((out, String::new()))
        }
        _ => {
            let p = preset(kind).with_context(|| format!("unknown kind {kind}"))?;
            // Pi-hole 6 gives a session for the password, then wants it as a header.
            let sid = if matches!(p.auth, Auth::PiHole) && !c.password.is_empty() {
                let v = get_json(http.post(format!("{url}/api/auth")).json(&json!({"password": c.password})), &url).await?;
                Some(Creds { user: String::new(), password: String::new(), token: v["session"]["sid"].as_str().context("Pi-hole refused the password")?.to_string() })
            } else {
                None
            };
            let (auth, creds) = match &sid {
                Some(s) => (&Auth::Header("X-FTL-SID", ""), s),
                None => (&p.auth, &c),
            };
            let mut out = vec![];
            let mut result = Ok(());
            for call in p.calls {
                match get_json(authed(http.get(format!("{url}{}", call.path)), auth, creds), &url).await {
                    Ok(doc) => call.metrics.iter().for_each(|m| pick(&doc, m, &mut out)),
                    Err(e) => { result = Err(e); break; }
                }
            }
            // Pi-hole keeps a few sessions only: one left open a minute would lock the next reads out.
            if sid.is_some() {
                let _ = authed(http.delete(format!("{url}/api/auth")), auth, creds).send().await;
            }
            result.map(|()| (out, String::new()))
        }
    }
}

/// Reads every app at once, so a slow one does not hold the others back.
pub async fn tick(app: &App) -> anyhow::Result<()> {
    let list = app.core.pb.setting(SETTING).await?.and_then(|s| s["list"].as_array().cloned()).unwrap_or_default();
    if list.is_empty() && app.lock().apps.is_empty() {
        return Ok(());
    }
    let mut jobs = tokio::task::JoinSet::new();
    for cfg in list {
        let http = if cfg["insecure"] == true { reqwest::Client::builder().tls_danger_accept_invalid_certs(true).timeout(Duration::from_secs(15)).build()? } else { app.http.clone() };
        jobs.spawn(async move {
            let started = Instant::now();
            let (name, kind) = (field(&cfg, "name").unwrap_or_default().to_string(), field(&cfg, "kind").unwrap_or_default().to_string());
            let got = read(http, cfg).await;
            (name, kind, got, started.elapsed().as_secs_f64() * 1000.0)
        });
    }
    let mut apps = BTreeMap::new();
    while let Some(done) = jobs.join_next().await {
        let (name, kind, got, ms) = done?;
        let live = match got {
            Ok((samples, text)) => Live { kind, samples, text, error: String::new(), ms },
            Err(e) => Live { kind, error: format!("{e:#}"), ms, ..Live::default() },
        };
        apps.insert(name, live);
    }
    app.lock().apps = apps;
    Ok(())
}

/// What was read, for the settings to show that an app works.
async fn status(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let st = app.lock();
    Json(st.apps.iter().map(|(name, l)| json!({
        "name": name, "kind": l.kind, "error": l.error, "ms": l.ms.round(),
        "series": l.text.lines().count(),
        "values": l.samples.iter().map(|s| json!({"metric": s.name, "labels": s.labels.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>(), "value": s.value})).collect::<Vec<_>>(),
    })).collect())
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/integrations/apps", get(status)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exporter_samples_get_the_app_label() {
        let page = "# HELP up Up.\n# TYPE up gauge\nup 1\nhttp_requests_total{code=\"200\"} 5 1700000000\nempty{} 2\n{\"utf8.name\"} 1\n\n";
        assert_eq!(relabel(page, "kuma \"lan\""), "up{nyx_app=\"kuma \\\"lan\\\"\"} 1\nhttp_requests_total{nyx_app=\"kuma \\\"lan\\\"\",code=\"200\"} 5 1700000000\nempty{nyx_app=\"kuma \\\"lan\\\"\"} 2\n");
    }

    #[test]
    fn picks_numbers_counts_and_lists() {
        let doc = json!({"a": {"b": 3}, "s": "4.5", "t": true, "list": [{"n": "x", "u": 1, "up": true, "st": "down"}, {"n": "y", "u": 2, "up": false, "st": "up", "p": null}], "gone": null});
        let mut out = vec![];
        for m in [
            m!("a", "", Num("/a/b")), m!("s", "", Num("/s")), m!("t", "", Num("/t")), m!("missing", "", Num("/nope")),
            m!("len", "", Len("/list")), m!("up", "", Count("/list", "/up", "true")), m!("down", "", Count("/list", "/st", "down")),
            m!("any", "", Count("/list", "/p", "*")), m!("each", "", "k" = "v", Each("/list", "n", "/n", "/u")),
        ] {
            pick(&doc, &m, &mut out);
        }
        let got: Vec<_> = out.iter().map(|s| (s.name, s.labels.clone(), s.value)).collect();
        let l = |v: &[(&'static str, &str)]| v.iter().map(|(k, v)| (*k, v.to_string())).collect::<Vec<_>>();
        assert_eq!(got, vec![
            ("a", l(&[]), 3.0), ("s", l(&[]), 4.5), ("t", l(&[]), 1.0), ("len", l(&[]), 2.0), ("up", l(&[]), 1.0), ("down", l(&[]), 1.0),
            ("any", l(&[]), 0.0), ("each", l(&[("k", "v"), ("n", "x")]), 1.0), ("each", l(&[("k", "v"), ("n", "y")]), 2.0),
        ]);
    }

    #[test]
    fn settings_are_checked() {
        assert!(check(&json!({"list": [{"name": "dns", "kind": "adguard", "url": "http://10.0.0.2"}, {"name": "ts", "kind": "tailscale"}]})).is_ok());
        assert!(check(&json!({"list": [{"name": "a", "kind": "adguard", "url": "http://x"}, {"name": "a", "kind": "pihole", "url": "http://y"}]})).is_err());
        assert!(check(&json!({"list": [{"name": "a", "kind": "adguard"}]})).is_err());
        assert!(check(&json!({"list": [{"name": "a", "kind": "nope", "url": "http://x"}]})).is_err());
        assert!(check(&json!({"list": [{"name": "a", "kind": "adguard", "url": "ftp://x"}]})).is_err());
        assert!(check(&json!({"list": [{"name": "a", "kind": "json", "url": "http://x", "fields": "temp = data/t"}]})).is_err());
        assert!(check(&json!({"list": [{"name": "a", "kind": "json", "url": "http://x", "fields": "temp = /data/t\n"}]})).is_ok());
    }
}
