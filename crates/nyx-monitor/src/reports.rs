//! Weekly and monthly reports: what happened on the homelab, next to the period before.
//!
//! A report is written once, when its period is over, then kept: the history it is made from
//! gets merged by the hour and deleted in time. The period under way is worked out when
//! someone asks, and compared with as many days of the one before.

use crate::state::{alert_start, epoch, App};
use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Datelike, Days, Duration, Local, Months, NaiveDate, TimeZone, Timelike, Utc};
use nyx_srv::{auth::Session, notify, pb_date, pb_quote, ApiError, ApiResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, sync::Arc, time::Instant};

const KINDS: [&str; 2] = ["week", "month"];
/// Lines of the longest incidents, and of those that came back.
const LISTED: usize = 10;
/// The period under way is read again after this long.
const LIVE_S: u64 = 600;
/// Hours a row stands for before it is merged, see [`crate::compact`].
const ROW_HOURS: f64 = 5.0 / 60.0;
const KEEP_DAYS: i64 = 3 * 365;

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub week: bool,
    pub month: bool,
    /// Local hour reports are written and sent at, the day after their period.
    pub hour: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self { week: true, month: true, hour: 8 }
    }
}

pub async fn settings(app: &App) -> anyhow::Result<Settings> {
    Ok(app.core.pb.setting("reports").await?.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default())
}

/// The first day of the period `day` is in, and of the next one. Weeks start on Monday.
fn period(kind: &str, day: NaiveDate) -> (NaiveDate, NaiveDate) {
    if kind == "month" {
        let first = day.with_day(1).unwrap_or(day);
        (first, first + Months::new(1))
    } else {
        let first = day - Days::new(day.weekday().num_days_from_monday().into());
        (first, first + Days::new(7))
    }
}

/// The days to compare `[start, end)` with: the period before, cut to the same length while
/// this one is under way.
fn before(kind: &str, start: NaiveDate, end: NaiveDate) -> (NaiveDate, NaiveDate) {
    let (from, to) = period(kind, start - Days::new(1));
    let whole = period(kind, start).1 == end;
    (from, if whole { to } else { to.min(from + (end - start)) })
}

fn midnight(day: NaiveDate) -> DateTime<Utc> {
    let naive = day.and_hms_opt(0, 0, 0).unwrap_or_default();
    // A day that starts at 01:00, where the clocks change at midnight.
    Local.from_local_datetime(&naive).earliest().map_or_else(|| naive.and_utc(), |t| t.to_utc())
}

/// A mean weighted by how many samples each row stands for.
#[derive(Default, Clone, Copy)]
struct Mean {
    sum: f64,
    n: f64,
}

impl Mean {
    fn add(&mut self, v: f64, n: f64) {
        self.sum += v * n;
        self.n += n;
    }

    fn get(self) -> Option<f64> {
        (self.n > 0.0).then(|| self.sum / self.n)
    }
}

#[derive(Default)]
struct HostSum {
    cpu: Mean,
    mem: Mean,
    temp: Mean,
    /// The fullest disk at the first and at the last sample.
    disk: Option<(f64, f64)>,
    rx: f64,
    tx: f64,
}

impl HostSum {
    fn add(&mut self, r: &Value) {
        let (n, v) = (r["n"].as_f64().unwrap_or(0.0).max(1.0), |k: &str| r[k].as_f64().unwrap_or(0.0));
        self.cpu.add(v("cpu"), n);
        self.mem.add(v("mem"), n);
        if v("temp") > 0.0 {
            self.temp.add(v("temp"), n); // 0 is a host without a sensor
        }
        if v("disk") > 0.0 {
            self.disk = Some((self.disk.map_or(v("disk"), |d| d.0), v("disk")));
        }
        let secs = n * ROW_HOURS * 3600.0;
        self.rx += v("rx") * secs;
        self.tx += v("tx") * secs;
    }
}

/// One alert that was open during the period.
#[derive(Clone, Debug, PartialEq)]
struct Trouble {
    key: String,
    message: String,
    host: String,
    severity: String,
    start: i64,
    /// What it lasted within the period.
    secs: i64,
    open: bool,
}

/// An alert cut to the period, `None` when it was not open then. Updates and restarts that
/// wait are chores, not incidents: open for weeks, they would hide everything else.
fn trouble(r: &Value, from: i64, to: i64) -> Option<Trouble> {
    let text = |k: &str| r[k].as_str().unwrap_or_default().to_string();
    let (start, open) = (alert_start(r), r["open"] == true);
    let end = if open { to } else { epoch(&r["resolved_at"]) };
    if r["type"] == "update" || start >= to || end < from {
        return None;
    }
    Some(Trouble { key: text("key"), message: text("message"), host: text("host"), severity: text("severity"), start, secs: (end.min(to) - start.max(from)).max(0), open: open || end > to })
}

/// Seconds during which at least one of them was open: two at once are not twice the time.
fn time_in_trouble(all: &[Trouble], from: i64) -> i64 {
    let mut spans: Vec<(i64, i64)> = all.iter().map(|t| (t.start.max(from), t.start.max(from) + t.secs)).collect();
    spans.sort_unstable();
    let (mut total, mut until) = (0, i64::MIN);
    for (a, b) in spans {
        total += (b - a.max(until)).max(0);
        until = until.max(b);
    }
    total
}

fn incidents(all: &[Trouble], from: i64) -> Value {
    let mut longest: Vec<&Trouble> = all.iter().collect();
    longest.sort_by_key(|t| (std::cmp::Reverse(t.secs), t.start));
    let mut again: HashMap<&str, (usize, i64, &Trouble)> = HashMap::new();
    for t in all {
        let e = again.entry(t.key.as_str()).or_insert((0, 0, t));
        *e = (e.0 + 1, e.1 + t.secs, t);
    }
    let mut again: Vec<_> = again.into_values().filter(|(n, ..)| *n > 1).collect();
    again.sort_by_key(|(n, secs, t)| (std::cmp::Reverse(*n), std::cmp::Reverse(*secs), t.start));
    json!({
        "count": all.len(), "crit": all.iter().filter(|t| t.severity == "crit").count(), "seconds": time_in_trouble(all, from),
        "longest": longest.iter().take(LISTED).map(|t| json!({"key": t.key, "message": t.message, "host": t.host, "severity": t.severity, "start": t.start, "seconds": t.secs, "open": t.open})).collect::<Vec<_>>(),
        "recurring": again.iter().take(LISTED).map(|(n, secs, t)| json!({"key": t.key, "message": t.message, "host": t.host, "severity": t.severity, "times": n, "seconds": secs})).collect::<Vec<_>>(),
    })
}

/// The figures of the days `[from, to)`, `None` when nothing was measured then. Without
/// `samples`, as for days whose samples may be deleted already, only the availability and the
/// incidents, which are kept longer.
async fn measure(app: &App, from: NaiveDate, to: NaiveDate, samples: bool) -> anyhow::Result<Option<Value>> {
    let pb = &app.core.pb;
    let (a, b) = (midnight(from), midnight(to).min(Utc::now()));
    let span = format!("t >= {} && t < {}", pb_quote(&pb_date(a)), pb_quote(&pb_date(b)));
    let mut sums: HashMap<String, HostSum> = HashMap::new();
    let mut latencies: HashMap<String, Mean> = HashMap::new();
    let mut kwh = None;
    if samples {
        pb.each("rollups", &span, "t", "host,t,n,cpu,mem,disk,temp,rx,tx", |r| sums.entry(r["host"].as_str().unwrap_or_default().to_string()).or_default().add(&r)).await?;
        pb.each("probe_rollups", &span, "t", "probe,t,up,latency_ms", |r| {
            // None for a row of failed checks only.
            if let Some(ms) = r["latency_ms"].as_f64().filter(|ms| *ms > 0.0) {
                latencies.entry(r["probe"].as_str().unwrap_or_default().to_string()).or_default().add(ms, r["up"].as_f64().unwrap_or(0.0).max(1.0));
            }
        }).await?;
        pb.each("power_samples", &span, "t", "t,watts,n", |r| {
            *kwh.get_or_insert(0.0) += r["watts"].as_f64().unwrap_or(0.0) * r["n"].as_f64().unwrap_or(0.0).max(1.0) * ROW_HOURS / 1000.0;
        }).await?;
    }
    // Not by `created`: one a stand-in handed back is younger than what it tells of.
    let filter = format!("open = true || resolved_at >= {}", pb_quote(&pb_date(a)));
    let (since, until) = (a.timestamp(), b.timestamp());
    let troubles: Vec<Trouble> = pb.list("alerts", &filter, "created").await?.iter().filter_map(|r| trouble(r, since, until)).collect();

    let st = app.lock();
    let (mut up_hosts, mut up_probes) = (Mean::default(), Mean::default());
    let (rx, tx) = sums.values().fold((0.0, 0.0), |(rx, tx), h| (rx + h.rx, tx + h.tx));
    let traffic = |bytes: f64| samples.then_some(bytes);
    // By id, so that the page finds the same one in both periods. Deleted ones are left out.
    let hosts: Map<String, Value> = st.hosts.values().filter_map(|host| {
        let (up, h) = (st.uptime.between(&host.id, from, to, true), sums.remove(&host.id));
        if up.is_none() && h.is_none() {
            return None;
        }
        up.into_iter().for_each(|u| up_hosts.add(u, 1.0));
        let h = h.unwrap_or_default();
        Some((host.id.clone(), json!({"name": host.name, "availability": up, "cpu": h.cpu.get(), "mem": h.mem.get(), "temp": h.temp.get(), "disk": h.disk.map(|d| d.1), "disk_change": h.disk.map(|d| d.1 - d.0), "rx": traffic(h.rx), "tx": traffic(h.tx)})))
    }).collect();
    let probes: Map<String, Value> = st.probes.iter().filter(|(id, _)| !id.starts_with(crate::cluster::PREFIX)).filter_map(|(id, p)| {
        let up = st.uptime.between(id, from, to, false)?;
        up_probes.add(up, 1.0);
        Some((id.clone(), json!({"name": p.def.name, "type": p.def.kind, "availability": up, "latency_ms": latencies.get(id).and_then(|l| l.get())})))
    }).collect();
    if hosts.is_empty() && probes.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({
        "hosts_availability": up_hosts.get(), "probes_availability": up_probes.get(), "incidents": incidents(&troubles, since),
        "kwh": kwh, "rx": traffic(rx), "tx": traffic(tx), "hosts": hosts, "probes": probes,
    })))
}

async fn written(app: &App, kind: &str, start: NaiveDate) -> anyhow::Result<Option<Value>> {
    let filter = format!("kind = {} && start = {}", pb_quote(kind), pb_quote(&start.to_string()));
    Ok(app.core.pb.first("reports", &filter).await?.map(|mut r| r["data"].take()))
}

/// The report of the days `[start, end)`. `None` when nothing was measured in them.
async fn build(app: &App, kind: &str, start: NaiveDate, end: NaiveDate) -> anyhow::Result<Option<Value>> {
    let Some(now) = measure(app, start, end, true).await? else { return Ok(None) };
    let (from, to) = before(kind, start, end);
    let complete = period(kind, start).1 == end && midnight(end) <= Utc::now();
    // As its own report told it, when there is one: its samples may be gone since.
    let was = if period(kind, from).1 == to { written(app, kind, from).await?.map(|mut r| r["now"].take()) } else { None };
    let was = match was {
        Some(w) => Some(w),
        None => {
            let kept = Duration::days(app.lock().maintenance.retention());
            measure(app, from, to, midnight(from) >= Utc::now() - kept).await?
        }
    };
    Ok(Some(json!({"kind": kind, "start": start, "end": end, "complete": complete, "now": now, "before": was, "before_start": from, "before_end": to})))
}

/// The report in two sentences, for a notification: `lang.rs` holds their French.
fn told(r: &Value) -> (String, String) {
    let figures = |p: &Value| p["probes_availability"].as_f64().or(p["hosts_availability"].as_f64()).map(|a| format!("{a:.2}% available, incidents: {}", p["incidents"]["count"]));
    let month = r["kind"] == "month";
    let title = format!("{} report: {}", if month { "Monthly" } else { "Weekly" }, figures(&r["now"]).unwrap_or_default());
    let mut lines = vec![];
    if let Some(f) = figures(&r["before"]) {
        lines.push(format!("{} before: {f}", if month { "The month" } else { "The week" }));
    }
    if let Some(worst) = r["now"]["incidents"]["longest"][0]["message"].as_str() {
        lines.push(format!("Longest incident: {worst}"));
    }
    (title, lines.join("\n"))
}

/// Writes the reports that are due, once each, and tells about them.
pub async fn tick(app: &App) -> anyhow::Result<()> {
    // Availability comes from the history read at start. A stand-in copies those of its primary.
    {
        let st = app.lock();
        if st.history_day.is_none() || st.cluster.standin.is_some() {
            return Ok(());
        }
    }
    let (cfg, now) = (settings(app).await?, Local::now());
    let today = now.date_naive();
    for kind in KINDS {
        let (end, _) = period(kind, today);
        let (start, _) = period(kind, end - Days::new(1));
        if !(if kind == "month" { cfg.month } else { cfg.week }) || (today == end && now.hour() < cfg.hour) {
            continue;
        }
        let pb = &app.core.pb;
        if written(app, kind, start).await?.is_some() {
            continue;
        }
        let Some(report) = build(app, kind, start, end).await? else { continue };
        pb.create("reports", &json!({"kind": kind, "start": start, "data": report})).await?;
        let (title, message) = told(&report);
        notify::emit(&app.core, "report", "info", &title, &message, "").await;
        pb.prune("reports", "created", Utc::now() - Duration::days(KEEP_DAYS)).await?;
    }
    Ok(())
}

/// The period under way, read again at most every [`LIVE_S`].
pub async fn current(app: &App, kind: &'static str) -> anyhow::Result<Value> {
    if let Some((_, v)) = app.lock().live_reports.get(kind).filter(|(at, _)| at.elapsed().as_secs() < LIVE_S) {
        return Ok(v.clone());
    }
    let today = Local::now().date_naive();
    let (start, _) = period(kind, today);
    let v = build(app, kind, start, today + Days::new(1)).await?.unwrap_or(Value::Null);
    app.lock().live_reports.insert(kind, (Instant::now(), v.clone()));
    Ok(v)
}

/// The last finished period, as it was written.
pub async fn last(app: &App, kind: &str) -> anyhow::Result<Option<Value>> {
    let rows = app.core.pb.list_page("reports", &[("filter", &format!("kind = {}", pb_quote(kind))), ("sort", "-start"), ("perPage", "1"), ("skipTotal", "1")]).await?;
    Ok(rows["items"].as_array().and_then(|r| r.first()).map(|r| r["data"].clone()))
}

fn known(kind: &str) -> ApiResult<&'static str> {
    KINDS.into_iter().find(|k| *k == kind).ok_or_else(ApiError::not_found)
}

/// Those written so far, latest first, without their content.
async fn list(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let mut out = vec![];
    app.core.pb.each("reports", "", "-start", "kind,start", |r| out.push(json!({"kind": r["kind"], "start": r["start"]}))).await?;
    Ok(Json(json!(out)))
}

async fn one(_: Session, State(app): State<Arc<App>>, Path((kind, start)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let kind = known(&kind)?;
    if start == "current" {
        return Ok(Json(current(&app, kind).await?));
    }
    let start: NaiveDate = start.parse().map_err(|_| ApiError::not_found())?;
    written(&app, kind, start).await?.map(Json).ok_or_else(ApiError::not_found)
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/reports", get(list)).route("/api/reports/{kind}/{start}", get(one)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    #[test]
    fn periods_are_calendar_weeks_and_months() {
        assert_eq!(period("week", day("2027-01-03")), (day("2026-12-28"), day("2027-01-04")), "a Sunday ends its week");
        assert_eq!(period("week", day("2027-01-04")).0, day("2027-01-04"));
        assert_eq!(period("month", day("2026-12-31")), (day("2026-12-01"), day("2027-01-01")));
    }

    #[test]
    fn a_period_under_way_is_compared_with_as_many_days() {
        assert_eq!(before("week", day("2026-12-28"), day("2027-01-04")), (day("2026-12-21"), day("2026-12-28")));
        assert_eq!(before("week", day("2026-12-28"), day("2026-12-30")), (day("2026-12-21"), day("2026-12-23")));
        assert_eq!(before("month", day("2027-03-01"), day("2027-03-31")), (day("2027-02-01"), day("2027-03-01")), "February is shorter");
        assert_eq!(before("month", day("2027-03-01"), day("2027-04-01")), (day("2027-02-01"), day("2027-03-01")));
    }

    fn alert(key: &str, from: &str, to: &str) -> Value {
        json!({"key": key, "type": "state", "severity": "crit", "message": key, "created": format!("2027-01-01 {from}:00.000Z"), "open": to.is_empty(), "resolved_at": if to.is_empty() { String::new() } else { format!("2027-01-01 {to}:00.000Z") }})
    }

    #[test]
    fn incidents_are_cut_to_the_period_and_overlaps_count_once() {
        let (from, to) = (epoch(&json!("2027-01-01 10:00:00.000Z")), epoch(&json!("2027-01-01 12:00:00.000Z")));
        let rows = [alert("offline:a", "09:00", "10:30"), alert("offline:b", "10:15", "10:45"), alert("offline:a", "11:00", "11:10"), alert("offline:c", "08:00", "09:00"), alert("offline:d", "11:50", "")];
        let all: Vec<Trouble> = rows.iter().filter_map(|r| trouble(r, from, to)).collect();
        assert_eq!(all.iter().map(|t| t.secs / 60).collect::<Vec<_>>(), [30, 30, 10, 10], "c was over before");
        let v = incidents(&all, from);
        assert_eq!((v["count"].as_u64(), v["seconds"].as_i64()), (Some(4), Some(65 * 60)));
        assert_eq!((v["recurring"][0]["key"].as_str(), v["recurring"][0]["times"].as_u64(), v["recurring"][0]["seconds"].as_i64()), (Some("offline:a"), Some(2), Some(40 * 60)));
        assert_eq!(v["recurring"].as_array().unwrap().len(), 1);
        let mut chore = alert("host:a:reboot", "10:00", "");
        chore["type"] = "update".into();
        assert_eq!(trouble(&chore, from, to), None, "a restart that waits is no incident");
    }

    #[test]
    fn merged_rows_weigh_what_they_stand_for() {
        let mut h = HostSum::default();
        h.add(&json!({"n": 11, "cpu": 10.0, "mem": 50.0, "disk": 70.0, "temp": 0.0, "rx": 1.0}));
        h.add(&json!({"n": 0, "cpu": 70.0, "mem": 50.0, "disk": 72.5, "temp": 40.0, "rx": 1.0}));
        assert_eq!((h.cpu.get(), h.temp.get(), h.disk), (Some(15.0), Some(40.0), Some((70.0, 72.5))));
        assert!((h.rx - 3600.0).abs() < 1e-6, "twelve samples of five minutes at 1 B/s");
    }

    #[test]
    fn the_notification_says_both_periods_and_the_worst() {
        let p = |a: f64, n: u64| json!({"probes_availability": a, "incidents": {"count": n, "longest": [{"message": "nas is not responding"}]}});
        let (title, text) = told(&json!({"kind": "week", "now": p(99.5, 3), "before": p(99.912, 1)}));
        assert_eq!(title, "Weekly report: 99.50% available, incidents: 3");
        assert_eq!(text, "The week before: 99.91% available, incidents: 1\nLongest incident: nas is not responding");
        assert_eq!(told(&json!({"kind": "month", "now": p(100.0, 0), "before": null})).0, "Monthly report: 100.00% available, incidents: 0");
        for s in [title.as_str(), "The week before: 99.91% available, incidents: 1", "Longest incident: nas is not responding"] {
            assert_ne!(nyx_srv::lang::tr("fr", s), s, "{s} has no French");
        }
        assert!(nyx_srv::lang::tr("fr", &text).ends_with("Incident le plus long : nas ne répond plus"));
    }
}
