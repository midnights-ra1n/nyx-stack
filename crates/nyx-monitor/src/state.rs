//! In-memory view of the fleet. All live metrics, logs and series are here; the
//! lock is never held across an await.

use anyhow::Context;
use nyx_srv::in_days;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ZonedDateTime};
use nyx_proto::*;
use nyx_srv::{notify, pb_date, Core};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};

/// One hour of samples at the default 15 s interval.
pub const RAM_POINTS: usize = 240;
/// Logs are kept in RAM only, so collecting them costs the server no disk I/O.
pub const LOG_LINES: usize = 500;
pub const REPORT_INTERVAL_S: u64 = 15;
/// Report pace while nobody looks at the monitor, with the eco pace on: 4 times fewer requests.
pub const IDLE_INTERVAL_S: u64 = 60;
/// How long a request to the monitor's API keeps agents at [`REPORT_INTERVAL_S`].
pub const VIEW_S: i64 = 120;
/// Report pace while an update runs, so that its bar moves.
pub const UPDATE_INTERVAL_S: u64 = 5;
/// An update without a result by then lost its agent, which keeps its queue in memory.
const UPDATE_TIMEOUT_S: i64 = 3600;
/// Lines of a live view kept in memory, and how long one request keeps it running.
pub const TAIL_LINES: usize = 1000;
pub const LIVE_WATCH_S: i64 = 15;
/// Points (percent or °C) a metric must recede before an alert eases.
const HYSTERESIS: f32 = 3.0;
/// Just under its threshold, an alert closes after this long without going back over it.
const CALM_S: i64 = 300;
/// The state of a host reads its CPU over this long: a busy minute is no problem.
const CPU_WINDOW_S: i64 = 300;
const VPN_FORGET_S: i64 = 86400;
/// Once a server is back, its guests get this long to start before they alert.
const GUESTS_BOOT_S: i64 = 300;
/// A disk alerts when the trend fills it within this many days, and stops past the second.
const FULL_WARN_DAYS: f32 = 7.0;
const FULL_CLEAR_DAYS: f32 = 10.0;

/// A figure a host alerts on, with what applies until the settings say otherwise.
pub struct Measure {
    pub key: &'static str,
    warn: f32,
    crit: f32,
    /// Minutes the figure is averaged over. 1 judges the last report alone.
    min: u32,
    /// The highest level accepted.
    max: f32,
    unit: &'static str,
    /// Alerts under its levels rather than over them.
    low: bool,
}

const fn measure(key: &'static str, (warn, crit): (f32, f32), min: u32, max: f32, unit: &'static str) -> Measure {
    Measure { key, warn, crit, min, max, unit, low: false }
}

const CPU: usize = 0;
const MEM: usize = 1;
const SWAP: usize = 2;
const DISK: usize = 3;
const TEMP: usize = 4;
const IOWAIT: usize = 5;
const STEAL: usize = 6;
const INODES: usize = 7;
const NET: usize = 8;
const LOAD1: usize = 9;
const GPU: usize = 12;
const BATTERY: usize = 13;

/// The first five have their levels on every page; the others only count where they alert.
pub const MEASURES: [Measure; 14] = [
    measure("cpu", (85.0, 95.0), 5, 200.0, "%"),
    measure("mem", (85.0, 95.0), 5, 200.0, "%"),
    measure("swap", (60.0, 85.0), 1, 200.0, "%"),
    measure("disk", (80.0, 90.0), 1, 200.0, "%"),
    measure("temp", (80.0, 90.0), 1, 200.0, " °C"),
    measure("iowait", (30.0, 60.0), 10, 100.0, "%"),
    measure("steal", (10.0, 30.0), 10, 100.0, "%"),
    measure("inodes", (80.0, 90.0), 1, 100.0, "%"),
    measure("net", (100.0, 200.0), 10, 100_000.0, " MB/s"),
    measure("load1", (10.0, 20.0), 10, 1000.0, ""),
    measure("load5", (10.0, 20.0), 10, 1000.0, ""),
    measure("load15", (10.0, 20.0), 10, 1000.0, ""),
    measure("gpu", (90.0, 98.0), 10, 100.0, "%"),
    Measure { low: true, ..measure("battery", (20.0, 10.0), 1, 100.0, "%") },
];
/// What a host can alert on besides its measures.
const STATES: [&str; 8] = ["offline", "smart", "ups", "services", "containers", "vpn", "updates", "reboot"];
/// Those on until the settings pick others.
const DEFAULT_CHECKS: [&str; 10] = ["offline", "mem", "disk", "temp", "smart", "ups", "services", "containers", "vpn", "updates"];
/// The longest a measure is averaged over.
const MAX_MINUTES: u32 = 60;
const MAX_OFFLINE_MIN: u32 = 7 * 24 * 60;

/// Every check with its bit in [`Thresholds::checks`].
fn checks() -> impl Iterator<Item = (u32, &'static str)> {
    MEASURES.iter().map(|m| m.key).chain(STATES).enumerate().map(|(i, k)| (1 << i, k))
}

fn mask<'a>(names: impl IntoIterator<Item = &'a str>) -> u32 {
    names.into_iter().filter_map(|n| checks().find(|(_, k)| *k == n)).fold(0, |m, (bit, _)| m | bit)
}

/// Two decimals, as the JSON number: 1.1 stays 1.1.
fn shown(v: f32) -> f64 {
    (v as f64 * 100.0).round() / 100.0
}

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Level {
    pub warn: f32,
    pub crit: f32,
    /// Minutes the measure is averaged over.
    pub min: u32,
}

/// What alerts, from which levels and over how long: for every host, or one host's own. In JSON,
/// `checks` with the names of those on, then `cpu_warn`, `cpu_crit`, `cpu_min` and the like. 0,
/// and no `checks`, in a host's own mean the global ones.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Thresholds {
    pub levels: [Level; MEASURES.len()],
    /// One bit per check, see [`checks`].
    checks: Option<u32>,
    /// Minutes of silence before an offline alert, 0 for the usual two missed reports.
    pub offline_min: u32,
    /// Up to 1.5 a single pair covered CPU, memory, swap and disks. Read from what was saved
    /// then, and sent as the disks' pair to the apps that only know this one.
    pub warn: f32,
    pub crit: f32,
}

impl Serialize for Thresholds {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut m = s.serialize_map(None)?;
        for (i, (l, d)) in self.levels.iter().zip(&MEASURES).enumerate() {
            for (end, v) in [("warn", l.warn), ("crit", l.crit)] {
                // The mobile app expects the first ones, even at 0.
                if v != 0.0 || i <= TEMP { m.serialize_entry(&format!("{}_{end}", d.key), &shown(v))?; }
            }
            if l.min > 0 { m.serialize_entry(&format!("{}_min", d.key), &l.min)?; }
        }
        if let Some(on) = self.checks {
            m.serialize_entry("checks", &checks().filter(|(bit, _)| on & bit != 0).map(|(_, k)| k).collect::<Vec<_>>())?;
        }
        m.serialize_entry("offline_min", &self.offline_min)?;
        m.serialize_entry("warn", &shown(self.warn))?;
        m.serialize_entry("crit", &shown(self.crit))?;
        m.end()
    }
}

impl<'de> Deserialize<'de> for Thresholds {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let map = serde_json::Map::<String, Value>::deserialize(d)?;
        let num = |k: &str| match map.get(k) {
            None | Some(Value::Null) => Ok(0.0),
            Some(v) => v.as_f64().ok_or_else(|| serde::de::Error::custom(format!("{k} is a number"))),
        };
        let minutes = |k: &str, most: u32| num(k).map(|v| v.clamp(0.0, most as f64) as u32);
        let mut t = Self { offline_min: minutes("offline_min", MAX_OFFLINE_MIN)?, warn: num("warn")? as f32, crit: num("crit")? as f32, ..Self::default() };
        for (l, m) in t.levels.iter_mut().zip(&MEASURES) {
            *l = Level { warn: num(&format!("{}_warn", m.key))? as f32, crit: num(&format!("{}_crit", m.key))? as f32, min: minutes(&format!("{}_min", m.key), MAX_MINUTES)? };
        }
        t.checks = match map.get("checks") {
            None | Some(Value::Null) => None,
            Some(Value::Array(a)) => Some(mask(a.iter().filter_map(Value::as_str))),
            Some(_) => return Err(serde::de::Error::custom("checks is a list of names")),
        };
        Ok(t)
    }
}

impl Thresholds {
    fn defaults() -> Self {
        let levels = std::array::from_fn(|i| Level { warn: MEASURES[i].warn, crit: MEASURES[i].crit, min: MEASURES[i].min });
        Self { levels, checks: Some(mask(DEFAULT_CHECKS)), offline_min: 0, warn: MEASURES[DISK].warn, crit: MEASURES[DISK].crit }
    }

    /// The global ones from the settings. A single pair saved by an older version still counts
    /// for every measure, unless it was that version's default.
    pub fn global(saved: Option<Value>) -> Self {
        let mut own: Self = saved.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
        if (own.warn, own.crit) == (75.0, 90.0) {
            (own.warn, own.crit) = (0.0, 0.0);
        }
        own.over(&Self::defaults())
    }

    /// These on top of `base`, field by field.
    fn over(&self, base: &Self) -> Self {
        let pick = |own: f32, all: f32, base: f32| if own > 0.0 { own } else if all > 0.0 { all } else { base };
        let levels: [Level; MEASURES.len()] = std::array::from_fn(|i| {
            let (own, base) = (self.levels[i], base.levels[i]);
            let (warn, crit) = if i <= DISK { (self.warn, self.crit) } else { (0.0, 0.0) };
            Level { warn: pick(own.warn, warn, base.warn), crit: pick(own.crit, crit, base.crit), min: if own.min > 0 { own.min } else { base.min } }
        });
        Self {
            levels,
            checks: self.checks.or(base.checks),
            offline_min: if self.offline_min > 0 { self.offline_min } else { base.offline_min },
            warn: levels[DISK].warn, crit: levels[DISK].crit,
        }
    }

    pub fn on(&self, check: &str) -> bool {
        self.checks.unwrap_or_default() & mask([check]) != 0
    }

    fn pair(&self, m: usize) -> (f32, f32) { (self.levels[m].warn, self.levels[m].crit) }
    pub fn cpu(&self) -> (f32, f32) { self.pair(CPU) }
    pub fn mem(&self) -> (f32, f32) { self.pair(MEM) }
    pub fn swap(&self) -> (f32, f32) { self.pair(SWAP) }
    pub fn disk(&self) -> (f32, f32) { self.pair(DISK) }
    pub fn temp(&self) -> (f32, f32) { self.pair(TEMP) }

    /// Trust boundary: they come from the browser.
    pub fn check(&self) -> Result<(), String> {
        for (l, m) in self.levels.iter().zip(&MEASURES).chain([(&Level { warn: self.warn, crit: self.crit, min: 0 }, &MEASURES[DISK])]) {
            if ![l.warn, l.crit].iter().all(|v| (0.0..=m.max).contains(v)) {
                return Err(format!("{}: thresholds go from 0 to {}", m.key, m.max));
            }
            if l.warn > 0.0 && l.crit > 0.0 && if m.low { l.warn < l.crit } else { l.warn > l.crit } {
                return Err(if m.low { "a warning threshold must stay over the critical one for a battery" } else { "a warning threshold must stay under the critical one" }.into());
            }
        }
        Ok(())
    }
}

/// What a host alerts on. Unset fields follow the global settings.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Alerting {
    #[serde(flatten)]
    pub levels: Thresholds,
    /// Mount points, services and containers never alerted on.
    pub ignore: Vec<String>,
    /// The probe of what it is reached through, such as a switch: see [`crate::depends`].
    pub depends_on: String,
}

impl Alerting {
    pub fn on(&self, check: &str, global: &Thresholds) -> bool {
        self.thresholds(global).on(check)
    }

    pub fn ignores(&self, name: &str) -> bool {
        self.ignore.iter().any(|i| i == name)
    }

    /// The global settings with this host's own on top.
    pub fn thresholds(&self, global: &Thresholds) -> Thresholds {
        self.levels.over(&global.over(&Thresholds::defaults())) // before the settings are read, the defaults
    }

    /// Trust boundary: it comes from the browser.
    pub fn clean(mut self) -> Result<Self, String> {
        self.levels.check()?;
        self.depends_on.truncate(self.depends_on.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(self.depends_on.len()));
        self.ignore = self.ignore.iter().map(|i| i.trim().chars().take(200).collect::<String>()).filter(|i| !i.is_empty()).take(50).collect();
        Ok(self)
    }
}

/// One figure of a host now, under the key of its alert.
struct Reading {
    m: usize,
    key: String,
    value: f32,
    /// What it is read on, as the host's `ignore` names it: a mount point or a UPS.
    name: String,
    /// What the alert says after the host's name, such as `memory at 91%`.
    what: fn(&str, &str) -> String,
}

impl Reading {
    fn says(&self, value: f32) -> String {
        (self.what)(&self.name, &figure(value, MEASURES[self.m].unit))
    }
}

/// `91%`, `84 °C`, `1.5`: whole numbers, but for a load and a rate.
fn figure(v: f32, unit: &str) -> String {
    if matches!(unit, "%" | " °C") { format!("{v:.0}{unit}") } else { format!("{}{unit}", (v * 10.0).round() / 10.0) }
}

/// Every figure of the latest report that has levels.
fn readings(live: &Live) -> Vec<Reading> {
    let r = &live.report;
    let mut out = vec![];
    let mut add = |m: usize, name: &str, value: f32, what| {
        let key = if name.is_empty() { MEASURES[m].key.to_string() } else { format!("{}:{name}", MEASURES[m].key) };
        out.push(Reading { m, key, value, name: name.into(), what });
    };
    add(CPU, "", r.cpu_pct, |_, v| format!("CPU at {v}"));
    add(MEM, "", pct(r.mem_used, r.mem_total), |_, v| format!("memory at {v}"));
    if r.swap_total > 0 {
        add(SWAP, "", pct(r.swap_used, r.swap_total), |_, v| format!("swap at {v}"));
    }
    for d in &r.disks {
        add(DISK, &d.mount, pct(d.used, d.total), |mount, v| format!("{mount} {v} full"));
        if d.inodes_total > 0 {
            add(INODES, &d.mount, pct(d.inodes_used, d.inodes_total), |mount, v| format!("{mount} inodes at {v}"));
        }
    }
    if let Some(t) = r.temp_c {
        add(TEMP, "", t, |_, v| format!("temperature at {v}"));
    }
    add(IOWAIT, "", r.iowait_pct, |_, v| format!("CPU waiting for disks at {v}"));
    add(STEAL, "", r.steal_pct, |_, v| format!("CPU taken by the hypervisor at {v}"));
    add(NET, "", (r.net_rx_bps + r.net_tx_bps) as f32 / 1_048_576.0, |_, v| format!("network at {v}"));
    add(LOAD1, "", r.load[0], |_, v| format!("load over 1 min at {v}"));
    add(LOAD1 + 1, "", r.load[1], |_, v| format!("load over 5 min at {v}"));
    add(LOAD1 + 2, "", r.load[2], |_, v| format!("load over 15 min at {v}"));
    if let Some(g) = live.gpus.iter().filter_map(|g| g.load_pct).reduce(f32::max) {
        add(GPU, "", g, |_, v| format!("GPU at {v}"));
    }
    if let Some(b) = r.battery_pct {
        add(BATTERY, "", b, |_, v| format!("battery at {v}"));
    }
    for u in &live.ups {
        if let Some(c) = u.charge_pct {
            add(BATTERY, &u.name, c, |name, v| format!("UPS {name} charged at {v}"));
        }
    }
    out
}

/// Value and levels as "higher is worse", which a battery is not.
fn upward(m: usize, value: f32, (warn, crit): (f32, f32)) -> (f32, f32, f32) {
    if MEASURES[m].low { (-value, -warn, -crit) } else { (value, warn, crit) }
}

/// Log lines nobody wants to read: those of a service, on one host or on all, every one or
/// only those holding a text. They stay in memory and are left out of what is shown.
#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct LogRule {
    /// As the line names it. Empty: any service.
    pub service: String,
    /// Host id. Empty: every host.
    pub host: String,
    /// Empty: every line. The case does not matter.
    pub text: String,
}

impl LogRule {
    /// The rules of the `log_ignore` setting, `{"rules": [...]}`.
    pub fn parse(v: &Value) -> Result<Vec<Self>, &'static str> {
        let mut rules: Vec<Self> = match v.get("rules") {
            Some(r) => serde_json::from_value(r.clone()).map_err(|_| "a rule is {service, host, text}")?,
            None => vec![],
        };
        if rules.len() > 200 { return Err("at most 200 rules"); }
        if rules.iter().any(|r| r.service.trim().is_empty() && r.text.trim().is_empty()) {
            return Err("a rule needs a service or a text, or it would hide everything");
        }
        rules.iter_mut().for_each(|r| r.text = r.text.trim().to_lowercase());
        Ok(rules)
    }

    /// `line` reads `<epoch> <<priority>> <service>: <message>`.
    pub fn hides(&self, host: &str, line: &str) -> bool {
        let mut parts = line.splitn(3, ' ');
        let rest = parts.nth(2).unwrap_or(line);
        let (service, message) = rest.split_once(": ").unwrap_or(("", line));
        (self.host.is_empty() || self.host == host)
            && (self.service.is_empty() || self.service == service)
            && (self.text.is_empty() || message.to_lowercase().contains(&self.text))
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Maintenance {
    /// Local hour of the update check.
    pub check_hour: u32,
    /// How often the check runs: `daily`, `weekdays` (only the days in `check_days`)
    /// or `monthly` (only the days of the month in `check_days`).
    #[serde(default = "default_check_frequency")]
    pub check_frequency: String,
    /// Comma-separated day numbers: weekdays as 0=Monday..6=Sunday, or days of the
    /// month from 1 to 31. Empty means every day for `daily`.
    #[serde(default)]
    pub check_days: String,
    /// Install system updates automatically when the check runs, instead of only
    /// reporting them.
    #[serde(default)]
    pub auto_install: bool,
    pub agent_auto_update: bool,
    /// Agents take the newest release from GitHub, not the one this server ships.
    pub agent_beta: bool,
    /// How long metrics and resolved alerts are kept.
    pub retention_days: u32,
    /// Ask the NVD, in the background, for the severity of every CVE the pending updates fix.
    /// Off by default: it sends their ids to the NVD without anyone opening them.
    pub cve_lookup: bool,
    /// Once a day, ask the registries whether the images of the running containers have a
    /// newer version. Off by default: it names these images to Docker Hub and the others.
    pub image_updates: bool,
    /// Agents slow down to [`IDLE_INTERVAL_S`] while nobody uses the monitor. Off by default:
    /// metrics stay live, as Grafana and other scrapers expect.
    pub eco_pace: bool,
}

fn default_check_frequency() -> String { "daily".into() }

impl Default for Maintenance {
    fn default() -> Self {
        Self { check_hour: 4, check_frequency: "daily".into(), check_days: String::new(), auto_install: false, agent_auto_update: true, agent_beta: false, retention_days: MIN_RETENTION_DAYS, cve_lookup: false, image_updates: false, eco_pace: false }
    }
}

impl Maintenance {
    /// Whether `day` (a weekday 0=Monday..6=Sunday, or a day of the month) is among
    /// the configured `check_days`. An empty list means "every day" for `daily`.
    pub fn days_include(&self, day: u8) -> bool {
        let list: Vec<u8> = self.check_days.split(',').filter_map(|s| s.trim().parse().ok()).collect();
        if list.is_empty() { true } else { list.contains(&day) }
    }
}

impl Maintenance {
    pub fn retention(&self) -> i64 {
        self.retention_days.clamp(MIN_RETENTION_DAYS, MAX_RETENTION_DAYS) as i64
    }
}

#[derive(Serialize, Clone, Copy)]
pub struct Point {
    pub t: i64,
    pub cpu: f32,
    pub mem: f32,
    pub disk: f32,
    pub temp: f32,
    pub rx: u64,
    pub tx: u64,
}

/// Running average for the current rollup window.
#[derive(Default)]
pub struct Acc {
    n: u32,
    cpu: f64,
    mem: f64,
    disk: f64,
    temp: f64,
    rx: f64,
    tx: f64,
}

impl Acc {
    fn add(&mut self, p: &Point) {
        self.n += 1;
        self.cpu += p.cpu as f64;
        self.mem += p.mem as f64;
        self.disk += p.disk as f64;
        self.temp += p.temp as f64;
        self.rx += p.rx as f64;
        self.tx += p.tx as f64;
    }

    fn take(&mut self) -> Option<[f64; 6]> {
        let n = self.n as f64;
        let out = (self.n > 0).then(|| [self.cpu / n, self.mem / n, self.disk / n, self.temp / n, self.rx / n, self.tx / n]);
        *self = Self::default();
        out
    }
}

#[derive(Default)]
pub struct Live {
    pub report: Report,
    pub containers: Vec<Container>,
    pub smart: Vec<SmartDisk>,
    pub updates: Vec<PackageUpdate>,
    pub guests: Vec<Guest>,
    pub vpn: Vec<VpnLink>,
    pub firewall: Option<nyx_proto::Firewall>,
    pub repos: Vec<nyx_proto::RepoFile>,
    pub services: Vec<nyx_proto::Service>,
    pub pools: Vec<nyx_proto::Pool>,
    pub ups: Vec<nyx_proto::Ups>,
    pub gpus: Vec<nyx_proto::Gpu>,
    pub zfs: Option<nyx_proto::Zfs>,
    pub truenas: Option<nyx_proto::TrueNas>,
    pub sudo: Option<nyx_proto::Sudo>,
    pub logs: VecDeque<String>,
    pub series: VecDeque<Point>,
    pub details: Details,
    /// The figures an alert averages, by its key, for as long as it needs and no longer.
    recent: HashMap<String, VecDeque<(i64, f32)>>,
    /// The CVEs and severity of each package update seen, kept after it is installed until the
    /// host no longer needs a restart: they tell how urgent that restart is. Memory only.
    // shortcut: a monitor restart forgets them, and a pending restart then reads as soon or recommended; persist them if that matters.
    pub fixes: HashMap<String, (Vec<String>, String)>,
}

impl Live {
    /// The CPU over the last [`CPU_WINDOW_S`], from three reports on, for the state of a host.
    fn recent_cpu(&self, now: i64) -> Option<f32> {
        let (sum, n) = self.series.iter().rev().take_while(|p| p.t > now - CPU_WINDOW_S).fold((0.0, 0), |(s, n), p| (s + p.cpu, n + 1));
        (n >= 3).then(|| sum / n as f32)
    }

    /// Keeps the figures of the latest report that an alert averages.
    fn remember(&mut self, th: &Thresholds, now: i64) {
        let mut before = std::mem::take(&mut self.recent);
        for x in readings(self) {
            let min = th.levels[x.m].min as i64;
            if min <= 1 || !th.on(MEASURES[x.m].key) { continue; }
            let mut w = before.remove(&x.key).unwrap_or_default();
            // After a silence, the average starts over: what happened meanwhile is unknown.
            if w.back().is_some_and(|(t, _)| now - t > offline_after(IDLE_INTERVAL_S)) { w.clear(); }
            w.push_back((now, x.value));
            // The one just before the window stays: it tells that the window is covered.
            while w.get(1).is_some_and(|(t, _)| *t <= now - min * 60) { w.pop_front(); }
            self.recent.insert(x.key, w);
        }
    }

    /// The average of a figure over `min` minutes, once that long has been measured.
    fn average(&self, key: &str, min: u32, now: i64) -> Option<f32> {
        let (w, from) = (self.recent.get(key)?, now - min as i64 * 60);
        if w.front()?.0 > from { return None; }
        let (sum, n) = w.iter().filter(|(t, _)| *t > from).fold((0.0, 0), |(s, n), (_, v)| (s + v, n + 1));
        (n > 0).then(|| sum / n as f32)
    }
}

/// Containers and sensors a host keeps the history of, at most.
const MAX_TRACKED: usize = 40;
/// The memory of the last hour holds one value a minute of each detail.
const DETAIL_S: i64 = 55;
/// Names come from the host. One that made up new ones all the time would grow its row past
/// what PocketBase takes, and the batch holds the rows of every host.
const MAX_DETAILS: usize = 400;
const MAX_DETAIL_NAME: usize = 100;

/// What a host reports besides a [`Point`], by key: `load1`, `read`, `temp:<sensor>`,
/// `ctcpu:<container>`… The last hour in memory, the rest in the `values` of its rollups.
#[derive(Default)]
pub struct Details {
    ring: HashMap<String, VecDeque<(i64, f32)>>,
    acc: HashMap<String, (f64, u32)>,
    last: i64,
}

impl Details {
    fn add(&mut self, values: Vec<(String, f32)>, now: i64) {
        let keep = now - self.last >= DETAIL_S;
        for (mut k, v) in values {
            if !v.is_finite() { continue }
            if let Some((cut, _)) = k.char_indices().nth(MAX_DETAIL_NAME) { k.truncate(cut); }
            if self.acc.len() >= MAX_DETAILS && !self.acc.contains_key(&k) { continue }
            if keep { self.ring.entry(k.clone()).or_default().push_back((now, v)); }
            let a = self.acc.entry(k).or_default();
            *a = (a.0 + v as f64, a.1 + 1);
        }
        if keep {
            self.last = now;
            self.ring.retain(|_, r| {
                while r.front().is_some_and(|(t, _)| now - t > 3600) { r.pop_front(); }
                !r.is_empty()
            });
        }
    }

    /// The averages since the last call, for a rollup.
    fn take(&mut self) -> Value {
        self.acc.drain().map(|(k, (sum, n))| (k, json!((sum / n as f64 * 100.0).round() / 100.0))).collect::<serde_json::Map<_, _>>().into()
    }

    pub fn since(&self, from: i64) -> impl Iterator<Item = (&String, i64, f32)> {
        self.ring.iter().flat_map(move |(k, r)| r.iter().filter(move |(t, _)| *t >= from).map(move |(t, v)| (k, *t, *v)))
    }
}

fn details(live: &Live) -> Vec<(String, f32)> {
    let r = &live.report;
    let mut out: Vec<(String, f32)> = vec![];
    let mut add = |k: &str, v: f32| out.push((k.into(), v));
    if r.swap_total > 0 { add("swap", pct(r.swap_used, r.swap_total)); }
    if r.cpus > 0 {
        for (k, v) in ["load1", "load5", "load15"].into_iter().zip(r.load) { add(k, v); }
        if r.kind != HostKind::Lxc {
            add("iowait", r.iowait_pct);
            add("steal", r.steal_pct);
        }
    }
    if !r.disk_io.is_empty() {
        add("read", r.disk_io.iter().map(|d| d.read_bps).sum::<u64>() as f32);
        add("write", r.disk_io.iter().map(|d| d.write_bps).sum::<u64>() as f32);
    }
    if r.tcp[0] > 0 {
        add("tcp", r.tcp[0] as f32);
        add("tcp_closing", r.tcp[1] as f32);
    }
    if let Some(b) = r.battery_pct { add("battery", b); }
    for (i, g) in live.gpus.iter().enumerate() {
        if let Some(v) = g.load_pct { add(&if i == 0 { format!("gpu:{}", g.name) } else { format!("gpu:{} #{}", g.name, i + 1) }, v); }
    }
    for s in r.sensors.iter().take(MAX_TRACKED) { add(&format!("temp:{}", s.name), s.temp_c); }
    for c in live.containers.iter().filter(|c| c.state == "running").take(MAX_TRACKED) {
        add(&format!("ctcpu:{}", c.name), c.cpu_pct);
        add(&format!("ctmem:{}", c.name), c.mem_used as f32);
    }
    out
}

/// The kernel and the libraries every process loads: only a restart puts their fixes to work.
const KERNEL: [&str; 6] = ["kernel", "linux-image", "linux-modules", "linux-signed", "pve-kernel", "proxmox-kernel"];
const CORE: [&str; 13] = ["glibc", "libc6", "libc-bin", "openssl", "libssl", "systemd", "libsystemd", "dbus", "openssh", "microcode", "intel-microcode", "amd64-microcode", "linux-firmware"];

fn kernel_like(name: &str) -> bool {
    KERNEL.iter().any(|k| name == *k || name.starts_with(&format!("{k}-")))
}

/// How soon a pending restart should happen, and the CVEs it puts to work:
/// - `urgent`: it activates a fix rated critical or high;
/// - `soon`: it activates a new kernel or core library, whose fixes wait for it;
/// - `recommended`: anything else, or nothing known about it.
pub fn restart_urgency(why: &[String], fixes: &HashMap<String, (Vec<String>, String)>) -> (&'static str, Vec<String>) {
    let (mut cves, mut severe, mut core) = (BTreeSet::new(), false, false);
    for w in why {
        let kernel = kernel_like(w);
        core |= kernel || CORE.iter().any(|c| w == c || w.starts_with(c));
        for (name, (ids, severity)) in fixes {
            if name == w || (kernel && kernel_like(name)) {
                cves.extend(ids.iter().cloned());
                severe |= severity == "critical" || severity == "high";
            }
        }
    }
    let level = if severe { "urgent" } else if core { "soon" } else { "recommended" };
    (level, cves.into_iter().collect())
}

/// Log lines of a host someone is watching. In memory only, dropped when they leave.
#[derive(Default)]
pub struct Tail {
    lines: VecDeque<String>,
    pub seq: u64,
}

impl Tail {
    pub fn push(&mut self, lines: Vec<String>) {
        for line in lines {
            if self.lines.len() == TAIL_LINES { self.lines.pop_front(); }
            self.lines.push_back(line);
            self.seq += 1;
        }
    }

    pub fn clear(&mut self) {
        self.lines.clear();
    }

    /// Lines after position `after`. A position past the end means the monitor restarted.
    pub fn since(&self, after: u64) -> Vec<&str> {
        let after = if after > self.seq { 0 } else { after };
        let skip = self.lines.len().saturating_sub((self.seq - after) as usize);
        self.lines.iter().skip(skip).map(String::as_str).collect()
    }
}

pub struct Host {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub token: String,
    pub key: String,
    pub parent: String,
    pub vmid: u32,
    /// For a VM with its own agent: the VMID it has on its Proxmox host, 0 until found.
    pub guest_vmid: u32,
    pub ct_autoinstall: bool,
    /// Proxmox only: VMIDs of the containers left without an agent, see `known_cts`.
    pub ct_known: Option<Vec<u32>>,
    pub hostname: String,
    pub ip: String,
    pub os: String,
    pub kernel: String,
    pub arch: String,
    pub agent_version: String,
    pub pve_node: String,
    /// Kept out of alerts and their notifications, still measured and shown.
    pub muted: bool,
    /// Epoch seconds it alerts again at, 0 for a mute without an end.
    pub muted_until: i64,
    /// Covered by planned maintenance now, see [`crate::windows`]. Memory only.
    pub maintained: bool,
    /// Left out of what the MCP server answers.
    pub mcp_hidden: bool,
    pub alerting: Alerting,
    /// Free labels to group, filter and chart hosts by.
    pub tags: Vec<String>,
    pub last_seen: i64,
    pub live: Option<Live>,
    pub queue: Vec<Command>,
    pub update: Option<Update>,
    pub acc: Acc,
    pub tail: Tail,
    pub watched_until: i64,
    pub tail_seen: i64,
    /// Pace given in the last reply. 0 until then, as after a restart: taken as idle.
    pub interval_s: u64,
    /// When the Proxmox host was last asked to put an agent in this container. Memory only.
    pub ct_install_at: i64,
    /// When it reported again after a silence. Memory only.
    pub back_at: i64,
    /// Days until the fullest disk is full at the pace of the last week, see [`crate::forecast`].
    pub full_days: Option<f32>,
    /// OCI application container: the image it follows, and its digest when Nyx last made it from it.
    pub oci_image: String,
    pub oci_digest: String,
    /// The key passwords are sealed with for this host: the first one it gave, until someone
    /// trusts another. An agent someone broke into could otherwise give its own.
    pub sudo_key: String,
}

impl Host {
    /// Whether this host takes a sudo password for an action, by its type.
    pub fn asks(&self, action: &str) -> bool {
        self.live.as_ref().and_then(|l| l.sudo.as_ref()).is_some_and(|s| s.asks.iter().any(|a| a == action))
    }

    /// Whether the wanted version is one this agent should move to. Those with a root part of
    /// their own refuse an older one: theirs then stays until the next release.
    pub fn agent_behind(&self, target: &str) -> bool {
        let keeps = self.live.as_ref().is_some_and(|l| l.sudo.is_some()) && nyx_srv::system::is_newer(&format!("v{}", self.agent_version), target);
        !self.agent_version.is_empty() && self.agent_version != target && !keeps
    }

    /// Still reporting at the pace it was given.
    pub fn online(&self, now: i64) -> bool {
        let pace = if self.interval_s == 0 { IDLE_INTERVAL_S } else { self.interval_s.max(REPORT_INTERVAL_S) };
        now - self.last_seen <= offline_after(pace)
    }

    /// Raises no alert now: kept out of them by hand, or under planned maintenance.
    pub fn quiet(&self) -> bool {
        self.muted || self.maintained
    }

    /// Silent for long enough to alert about, as this host is set up.
    pub fn down_for_alerts(&self, now: i64, global: &Thresholds) -> bool {
        let th = self.alerting.thresholds(global);
        let wait = th.offline_min as i64 * 60;
        !self.quiet() && th.on("offline") && !self.online(now) && now - self.last_seen > wait
    }
}

/// Whether the server a host runs on explains its silence: it is silent too, or just back and
/// still starting its guests. Only when that server alerts for itself, so that one alert goes out.
pub(crate) fn explained_by(parent: &Host, now: i64, global: &Thresholds) -> bool {
    let pace = if parent.interval_s == 0 { IDLE_INTERVAL_S } else { parent.interval_s.max(REPORT_INTERVAL_S) };
    // A single late report is enough: the guest may cross its own delay a few seconds earlier.
    let late = now - parent.last_seen > pace as i64 + 10;
    parent.last_seen > 0 && !parent.quiet() && parent.alerting.on("offline", global) && (late || now - parent.back_at < GUESTS_BOOT_S)
}

/// The latest update sent to a host. In memory only, like the commands themselves.
pub struct Update {
    pub started: i64,
    total: usize,
    /// Commands without a result yet.
    waiting: Vec<String>,
    errors: Vec<String>,
}

impl Update {
    fn lost(&self, now: i64, last_seen: i64) -> bool {
        !self.waiting.is_empty() && (now - last_seen > offline_after_s() || now - self.started > UPDATE_TIMEOUT_S)
    }

    fn finish(&mut self, res: &CommandResult) {
        if let Some(i) = self.waiting.iter().position(|id| *id == res.id) {
            self.waiting.remove(i);
            if !res.ok {
                self.errors.push(res.output.clone());
            }
        }
    }

    pub fn to_json(&self, now: i64, last_seen: i64, progress: Option<&Progress>) -> Value {
        let lost = self.lost(now, last_seen);
        let done = self.waiting.is_empty() || lost;
        let finished = self.total - self.waiting.len();
        let pct = if done { 100 } else { (finished * 100 + progress.map_or(0, |p| p.pct as usize)) / self.total };
        let mut errors = self.errors.clone();
        if lost {
            errors.push("The agent stopped answering before the end.".into());
        }
        json!({"started": self.started, "done": done, "pct": pct, "step": progress.map(|p| &p.step), "error": errors.join("\n")})
    }
}

impl Host {
    /// Containers belong to their node: an agent in one is the only sign it is a host at all.
    pub fn is_container(&self) -> bool {
        self.kind == "lxc" || self.vmid > 0
    }

    pub fn updating(&self, now: i64) -> bool {
        self.update.as_ref().is_some_and(|u| !u.waiting.is_empty() && !u.lost(now, self.last_seen))
    }

    /// Queue `actions` in order, unless an update is running: a second one could
    /// restart the agent under the first. Returns the id of the first command.
    pub fn start_update(&mut self, actions: Vec<Action>, now: i64) -> Option<String> {
        if self.updating(now) {
            return None;
        }
        let commands: Vec<Command> = actions.into_iter().map(|action| Command::new(nyx_srv::random_hex(8), action)).collect();
        let waiting: Vec<String> = commands.iter().map(|c| c.id.clone()).collect();
        let first = waiting.first().cloned();
        self.update = Some(Update { started: now, total: waiting.len(), waiting, errors: vec![] });
        self.queue.extend(commands);
        first
    }

    /// Joins the box a browser sealed to a command still in the queue.
    pub fn seal(&mut self, id: &str, sudo: Option<String>) {
        if let Some(c) = self.queue.iter_mut().find(|c| c.id == id) {
            c.sudo = sudo;
        }
    }

    pub fn from_record(r: &Value) -> Self {
        let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
        Self {
            id: s("id"),
            name: s("name"),
            kind: s("kind"),
            token: s("token"),
            key: s("key"),
            parent: s("parent"),
            vmid: r["vmid"].as_u64().unwrap_or(0) as u32,
            guest_vmid: r["guest_vmid"].as_u64().unwrap_or(0) as u32,
            ct_autoinstall: r["ct_autoinstall"].as_bool().unwrap_or(false),
            ct_known: serde_json::from_value(r["ct_known"].clone()).unwrap_or_default(),
            hostname: s("hostname"),
            ip: Some(s("ip")).filter(|ip| !is_vpn_ip(ip)).unwrap_or_default(),
            os: s("os"),
            kernel: s("kernel"),
            arch: s("arch"),
            agent_version: s("agent_version"),
            pve_node: s("pve_node"),
            muted: r["muted"].as_bool().unwrap_or(false),
            muted_until: epoch(&r["muted_until"]),
            maintained: false,
            mcp_hidden: r["mcp_hidden"].as_bool().unwrap_or(false),
            alerting: serde_json::from_value(r["alerting"].clone()).unwrap_or_default(),
            tags: parse_tags(r["tags"].as_str().unwrap_or_default().split(',')),
            last_seen: epoch(&r["last_seen"]),
            live: None,
            queue: vec![],
            update: None,
            acc: Acc::default(),
            tail: Tail::default(),
            watched_until: 0,
            tail_seen: 0,
            interval_s: 0,
            ct_install_at: 0,
            back_at: 0,
            full_days: None,
            oci_image: s("oci_image"),
            oci_digest: s("oci_digest"),
            sudo_key: s("sudo_key"),
        }
    }
}

/// A PocketBase date as epoch seconds, 0 when empty.
pub fn epoch(v: &Value) -> i64 {
    v.as_str().and_then(|t| t.parse::<Timestamp>().ok()).map_or(0, |d| d.as_second())
}

/// Trimmed, without duplicates or empty ones, and bounded: they come from the browser.
pub fn parse_tags<'a>(tags: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for t in tags.into_iter().map(str::trim).filter(|t| !t.is_empty()) {
        let t: String = t.replace(',', " ").chars().take(32).collect();
        if !out.contains(&t) && out.len() < 20 {
            out.push(t);
        }
    }
    out
}

pub fn pct(used: u64, total: u64) -> f32 {
    if total == 0 { 0.0 } else { used as f32 * 100.0 / total as f32 }
}

pub fn level(value: f32, warn: f32, crit: f32) -> &'static str {
    if value >= crit { "crit" } else if value >= warn { "warn" } else { "ok" }
}

pub fn level_of(value: f32, (warn, crit): (f32, f32)) -> &'static str {
    level(value, warn, crit)
}

pub fn worst(a: &'static str, b: &'static str) -> &'static str {
    let rank = |s| ["ok", "warn", "crit"].iter().position(|l| *l == s).unwrap_or(0);
    if rank(b) > rank(a) { b } else { a }
}

pub fn offline_after_s() -> i64 {
    offline_after(REPORT_INTERVAL_S)
}

/// Two missed reports, plus slack for a slow network.
pub fn offline_after(interval_s: u64) -> i64 {
    (interval_s as i64 * 2 + 30).max(60)
}

/// Health of a host: `off` when silent, otherwise its worst metric.
pub fn host_status(h: &Host, now: i64, th: &Thresholds) -> &'static str {
    if h.live.is_none() || !h.online(now) { return "off" }
    host_issues(h, now, th).iter().fold("ok", |s, (l, _)| worst(s, l))
}

/// Each metric past its threshold, with its level, so a badge can say why it is not green.
pub fn host_issues(h: &Host, now: i64, th: &Thresholds) -> Vec<(&'static str, String)> {
    let Some(live) = h.live.as_ref() else { return vec![] };
    let th = &h.alerting.thresholds(th);
    let r = &live.report;
    let mut out = vec![];
    let mut add = |l: &'static str, what: String| if l != "ok" { out.push((l, what)) };
    let cpu = live.recent_cpu(now).unwrap_or(r.cpu_pct);
    add(level_of(cpu, th.cpu()), format!("CPU at {cpu:.0} %"));
    let mem = pct(r.mem_used, r.mem_total);
    add(level_of(mem, th.mem()), format!("Memory at {mem:.0} %"));
    for d in r.disks.iter().filter(|d| !h.alerting.ignores(&d.mount)) {
        let p = pct(d.used, d.total);
        add(level_of(p, th.disk()), format!("Disk {} at {p:.0} %", d.mount));
    }
    if let Some(t) = r.temp_c {
        add(level_of(t, th.temp()), format!("Temperature at {t:.0} °C"));
    }
    // The others have no page of their own levels: they count where they alert.
    for x in readings(live).iter().filter(|x| x.m > TEMP && th.on(MEASURES[x.m].key) && !h.alerting.ignores(&x.name)) {
        let min = th.levels[x.m].min;
        let Some(v) = (if min <= 1 { Some(x.value) } else { live.average(&x.key, min, now) }) else { continue };
        let (value, warn, crit) = upward(x.m, v, th.pair(x.m));
        let said = x.says(v);
        add(level(value, warn, crit), said[..1].to_uppercase() + &said[1..]);
    }
    for d in &live.smart {
        let l = match d.health { Health::Ok => "ok", Health::Warn => "warn", Health::Crit => "crit" };
        add(l, if d.reason.is_empty() { format!("SMART {}", d.device) } else { format!("SMART {}: {}", d.device, d.reason) });
    }
    for p in live.pools.iter().filter(|p| !h.alerting.ignores(&p.name)) {
        let l = match p.health { Health::Ok => "ok", Health::Warn => "warn", Health::Crit => "crit" };
        add(l, format!("Pool {}: {}", p.name, p.reason));
    }
    for u in live.ups.iter().filter(|u| !h.alerting.ignores(&u.name)) {
        if let Some((l, what)) = ups_problem(u) {
            add(l, format!("UPS {} {what}", u.name));
        }
    }
    for s in live.services.iter().filter(|s| s.active == "failed" && !h.alerting.ignores(&s.name)) {
        add("warn", format!("Service {} failed", s.name));
    }
    for (l, _, what) in live.truenas.iter().flat_map(truenas_problems) {
        add(l, what);
    }
    out
}

/// TrueNAS's own warnings and errors, and its tasks whose last run failed, as `(level, key,
/// message)`: the key stays while the text moves, such as a pool filling up. Notices stay in TrueNAS.
pub fn truenas_problems(t: &nyx_proto::TrueNas) -> Vec<(&'static str, String, String)> {
    let mut out: Vec<(&'static str, String, String)> = t.alerts.iter().filter_map(|a| {
        let l = match a.level.as_str() { "WARNING" => "warn", "ERROR" | "CRITICAL" | "ALERT" | "EMERGENCY" => "crit", _ => return None };
        // One class can raise several alerts, one per pool or disk: the text without its figures tells them apart.
        let key = format!("{}:{}", a.klass, a.text.chars().filter(|c| !c.is_ascii_digit()).collect::<String>());
        Some((l, key, format!("TrueNAS: {}", a.text)))
    }).collect();
    out.extend(t.tasks.iter().filter(|k| k.enabled && matches!(k.state.as_str(), "ERROR" | "FAILED")).map(|k| ("warn", format!("{}:{}", k.kind, k.name), format!("TrueNAS {} task {} failed", k.kind, k.name))));
    out
}

pub struct OpenAlert {
    pub id: String,
    pub severity: String,
    /// Kept here so wall displays never need a database read.
    pub message: String,
    pub opened: String,
    /// Epoch seconds since when the value is back under the threshold of `severity`, 0 while over it.
    pub calm_since: std::cell::Cell<i64>,
    /// Someone takes care of it.
    pub acked: bool,
}

impl OpenAlert {
    /// Whether the value has stayed under the threshold of this alert for long enough to close it.
    fn calm(&self, value: f32, warn: f32, crit: f32, now: i64) -> bool {
        let under = value < if self.severity == "crit" { crit } else { warn };
        let since = match self.calm_since.get() { _ if !under => 0, 0 => now, t => t };
        self.calm_since.set(since);
        under && now - since >= CALM_S
    }
}

/// A problem that should currently be open.
pub struct Wanted {
    pub key: String,
    pub kind: &'static str,
    pub severity: &'static str,
    pub message: String,
    /// What it means or what to do, under the title of the notification. Not stored.
    pub detail: String,
    pub host: String,
}

/// How long an incident lasted, for "Lasted {d}." in lang.rs.
pub fn lasted(secs: i64) -> String {
    let m = (secs.max(0) + 30) / 60;
    match m {
        0 => "less than a minute".into(),
        1..=59 => format!("{m} min"),
        60..=2879 => format!("{} h {:02} min", m / 60, m % 60),
        _ => format!("{} days", m / 1440),
    }
}

/// A time of day, with the date when it is not today: in the server's time zone.
pub fn local_time(ts: i64) -> String {
    let Ok(t) = Timestamp::from_second(ts) else { return String::new() };
    let t = t.to_zoned_datetime(TimeZone::system());
    if t.date() == ZonedDateTime::now().date() { t.strftime("%H:%M").to_string() } else { t.strftime("%Y-%m-%d %H:%M").to_string() }
}

pub struct Applied {
    /// Static fields to persist, when any changed.
    pub patch: Option<Value>,
    /// First report since this monitor started.
    pub first: bool,
    pub new_updates: bool,
}

const MIN_RETENTION_DAYS: u32 = 30;
const MAX_RETENTION_DAYS: u32 = 365;
/// Five-minute points for the raw week, hourly ones for the rest of a year.
const FLEET_POINTS: usize = 2016 + 8760;

/// How far back status pages show incidents. Resolved alerts are kept at least this long.
pub const INCIDENT_DAYS: i64 = 90;

/// An alert as status pages tell it: what it was about and when, never its text.
#[derive(Clone, Debug, PartialEq)]
pub struct Incident {
    pub key: String,
    pub severity: String,
    pub start: i64,
    pub end: Option<i64>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct FleetPoint {
    pub t: i64,
    pub cpu: f32,
    pub mem: f32,
}

#[derive(Default)]
pub struct State {
    /// Latest EDF Tempo summary, and when RTE gave it.
    pub tempo: Option<(std::time::Instant, Value)>,
    /// Apps read through their API, by name, see [`crate::apps`].
    pub apps: std::collections::BTreeMap<String, crate::apps::Live>,
    pub hosts: HashMap<String, Host>,
    pub by_token: HashMap<String, String>,
    pub alerts: HashMap<String, OpenAlert>,
    pub probes: HashMap<String, crate::probes::ProbeLive>,
    /// What the linked manager says to do, by machine.
    pub runbooks: Vec<crate::runbooks::Runbook>,
    /// Planned maintenance, whether under way or not.
    pub windows: Vec<crate::windows::Window>,
    pub pipelines: HashMap<String, crate::pipelines::Live>,
    /// What the registries last said about the images running here.
    pub images: crate::images::Images,
    pub results: VecDeque<Value>,
    /// Image updates sent to a Proxmox host, by command: the container each one is for.
    pub oci_pending: HashMap<String, String>,
    /// Containers whose image update succeeded, for their new digest to be saved.
    pub oci_done: Vec<String>,
    pub thresholds: Thresholds,
    pub maintenance: Maintenance,
    pub last_check_day: i64,
    /// Plugs by name, from Meross or Home Assistant.
    pub power: HashMap<String, crate::power::Plug>,
    /// Plugs that could not be read, with the reason, by name.
    pub power_problems: HashMap<String, String>,
    /// UPSes of the network, by the name of their entry in the settings.
    pub ups: std::collections::BTreeMap<String, crate::ups::Live>,
    /// Shutdowns under way, by UPS.
    pub cuts: HashMap<(String, String), crate::ups::Cut>,
    /// A UPS that shuts hosts down runs on battery: agents report more often, to be told in time.
    pub on_battery: bool,
    /// Log lines left out of what is shown.
    pub log_ignore: Vec<LogRule>,
    /// Where nodes were placed on the map, by id. In memory as public pages read it.
    pub map_layout: Value,
    /// The `agent_dns` setting: servers every new agent resolves the monitor through.
    pub agent_dns: Vec<std::net::IpAddr>,
    /// Version of the agents fetched from GitHub, while beta agents are on.
    pub beta_agent: Option<String>,
    pub uptime: crate::pages::Uptime,
    /// Alerts of the last [`INCIDENT_DAYS`], oldest first, for the history of status pages.
    pub incidents: Vec<Incident>,
    /// Fleet-wide average of each flush, so that the overview chart needs no read
    /// of every host's rollups.
    pub fleet: VecDeque<FleetPoint>,
    /// Day of the last history snapshot. `None` until the history is loaded, as
    /// saving before that would overwrite it with a partial one.
    pub history_day: Option<Date>,
    /// Until when someone is using the monitor, see [`VIEW_S`].
    pub viewed_until: i64,
    /// The report of the week and of the month under way, and when each was worked out.
    pub live_reports: HashMap<&'static str, (std::time::Instant, Value)>,
    pub cluster: crate::cluster::Cluster,
}

pub struct App {
    pub core: Arc<Core>,
    pub st: Mutex<State>,
    pub http: reqwest::Client,
    pub agent_dir: String,
    pub probes: crate::probes::Shared,
    pub pages: Mutex<crate::pages::Pages>,
    started: std::time::Instant,
}

impl App {
    pub async fn load(core: Arc<Core>) -> anyhow::Result<Self> {
        let mut st = State::default();
        for r in core.pb.list("hosts", "", "name").await? {
            let h = Host::from_record(&r);
            st.by_token.insert(h.token.clone(), h.id.clone());
            st.hosts.insert(h.id.clone(), h);
        }
        let pages = crate::pages::load(&core).await?;
        let app = Self {
            core,
            st: Mutex::new(st),
            http: reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build()?,
            agent_dir: std::env::var("NYX_AGENT_DIR").unwrap_or_else(|_| "/usr/share/nyx/agents".into()),
            probes: crate::probes::Shared::new()?,
            pages: Mutex::new(pages),
            started: std::time::Instant::now(),
        };
        app.read_alerts().await?;
        app.reload_settings().await?;
        crate::probes::reload(&app).await?;
        Ok(app)
    }

    /// The open alerts and the incidents, as the database has them: at start, and on a monitor
    /// that copies another one.
    pub async fn read_alerts(&self) -> anyhow::Result<()> {
        let since = pb_date(Timestamp::now() - in_days(INCIDENT_DAYS));
        let (mut alerts, mut incidents) = (HashMap::new(), vec![]);
        for r in self.core.pb.list("alerts", &format!("open = true || resolved_at >= {}", nyx_srv::pb_quote(&since)), "created").await? {
            let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
            let (open, start) = (r["open"].as_bool().unwrap_or(false), alert_start(&r));
            if start > 0 {
                let end = Some(epoch(&r["resolved_at"])).filter(|e| *e > 0).unwrap_or(start);
                incidents.push(Incident { key: s("key"), severity: s("severity"), start, end: (!open).then_some(end) });
            }
            if open {
                let opened = Some(s("started_at")).filter(|t| !t.is_empty()).unwrap_or_else(|| s("created"));
                alerts.insert(s("key"), OpenAlert { id: s("id"), severity: s("severity"), message: s("message"), opened, calm_since: Default::default(), acked: epoch(&r["acked_at"]) > 0 });
            }
        }
        incidents.sort_by_key(|i: &Incident| i.start);
        let mut st = self.lock();
        (st.alerts, st.incidents) = (alerts, incidents);
        Ok(())
    }

    /// After a restart `last_seen` is stale for everyone: nothing can be told about a
    /// host before agents had one full window to report.
    pub fn settled(&self) -> bool {
        self.started.elapsed().as_secs() >= offline_after(IDLE_INTERVAL_S) as u64
    }

    pub fn uptime_s(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    pub fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.st.lock().expect("state lock poisoned")
    }

    pub async fn reload_settings(&self) -> anyhow::Result<()> {
        let thresholds = Thresholds::global(self.core.pb.setting("thresholds").await?);
        let maintenance = self.core.pb.setting("maintenance").await?.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
        let map_layout = self.core.pb.setting("map_layout").await?.unwrap_or_default();
        let log_ignore = LogRule::parse(&self.core.pb.setting("log_ignore").await?.unwrap_or_default()).unwrap_or_default();
        let probe_dns = self.core.pb.setting("probe_dns").await?.unwrap_or_default();
        *self.probes.dns.write().unwrap() = crate::probes::parse_servers(probe_dns["servers"].as_str().unwrap_or_default()).unwrap_or_default();
        let agent_dns = self.core.pb.setting("agent_dns").await?.unwrap_or_default();
        let windows = crate::windows::load(&self.core.pb).await?;
        let runbooks = crate::runbooks::parse(self.core.pb.setting(crate::runbooks::SETTING).await?);
        let mut st = self.lock();
        st.runbooks = runbooks;
        st.windows = windows;
        st.agent_dns = crate::probes::parse_servers(agent_dns["servers"].as_str().unwrap_or_default()).unwrap_or_default();
        st.map_layout = map_layout;
        st.log_ignore = log_ignore;
        st.thresholds = thresholds;
        st.maintenance = maintenance;
        Ok(())
    }

    pub fn enqueue(&self, host: &str, action: Action) -> Option<String> {
        let id = nyx_srv::random_hex(8);
        self.lock().hosts.get_mut(host)?.queue.push(Command::new(id.clone(), action));
        Some(id)
    }

    /// Make open alerts under `prefix` match `wanted`, writing only the differences.
    pub async fn reconcile(&self, prefix: &str, wanted: Vec<Wanted>) -> anyhow::Result<()> {
        let (resolved, changed): (Vec<(String, String)>, Vec<(Wanted, Option<String>)>) = {
            let mut st = self.lock();
            let resolved: Vec<String> = st.alerts.keys().filter(|k| k.starts_with(prefix) && !wanted.iter().any(|w| w.key == **k)).cloned().collect();
            let resolved = resolved.into_iter().filter_map(|k| st.alerts.remove(&k).map(|a| (k, a.id))).collect();
            let changed = wanted
                .into_iter()
                .filter_map(|w| match st.alerts.get(&w.key) {
                    Some(a) if a.severity == w.severity => None,
                    Some(a) => { let id = a.id.clone(); Some((w, Some(id))) }
                    None => Some((w, None)),
                })
                .collect();
            (resolved, changed)
        };
        let pb = &self.core.pb;
        for (key, id) in resolved {
            self.lock().end_incident(&key, Timestamp::now().as_second());
            let row = pb.update("alerts", &id, &json!({"open": false, "resolved_at": pb_date(Timestamp::now())})).await?;
            let (kind, msg, host) = (row["type"].as_str().unwrap_or("state"), row["message"].as_str().unwrap_or(&key), row["host"].as_str().unwrap_or(""));
            let since = Some(epoch(&row["created"])).filter(|t| *t > 0);
            let detail = since.map(|t| format!("Lasted {}.", lasted(Timestamp::now().as_second() - t))).unwrap_or_default();
            notify::emit(&self.core, kind, "ok", &format!("Back to normal: {msg}"), &detail, host).await;
        }
        for (w, existing) in changed {
            let mut body = json!({"key": w.key, "type": w.kind, "severity": w.severity, "message": w.message, "detail": w.detail, "host": w.host, "open": true});
            // Worse than what someone agreed to look at: it is news for everyone again.
            let acked = existing.is_some() && w.severity != "crit" && self.lock().alerts.get(&w.key).is_some_and(|a| a.acked);
            if existing.is_some() && !acked {
                (body["acked_at"], body["acked_by"], body["ack_note"]) = ("".into(), "".into(), "".into());
            }
            let id = match existing {
                Some(id) => pb.update("alerts", &id, &body).await?["id"].as_str().unwrap_or_default().to_string(),
                None => pb.create("alerts", &body).await?["id"].as_str().unwrap_or_default().to_string(),
            };
            {
                let mut st = self.lock();
                st.open_incident(&w.key, w.severity, Timestamp::now().as_second());
                st.alerts.insert(w.key.clone(), OpenAlert { id, severity: w.severity.to_string(), message: w.message.clone(), opened: pb_date(Timestamp::now()), calm_since: Default::default(), acked });
            }
            let todo = crate::runbooks::lines(&self.lock(), &w.key);
            let detail = [w.detail.as_str(), &todo].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n");
            notify::emit(&self.core, w.kind, w.severity, &w.message, &detail, &w.host).await;
        }
        Ok(())
    }

    /// Closes the open alerts of a host without telling anyone: muting it is no recovery.
    pub async fn silence(&self, id: &str) -> anyhow::Result<()> {
        let (state, prefix) = (format!("offline:{id}"), format!("host:{id}:"));
        self.close_quietly(|k| k == state || k.starts_with(&prefix)).await
    }

    /// Closes the open alerts `which` picks, with no notice: a change of settings is no recovery.
    pub async fn close_quietly(&self, which: impl Fn(&str) -> bool) -> anyhow::Result<()> {
        let now = Timestamp::now();
        let ids: Vec<String> = {
            let mut st = self.lock();
            let keys: Vec<String> = st.alerts.keys().filter(|k| which(k)).cloned().collect();
            keys.iter().filter_map(|k| { st.end_incident(k, now.as_second()); st.alerts.remove(k) }).map(|a| a.id).collect()
        };
        for aid in ids {
            self.core.pb.update("alerts", &aid, &json!({"open": false, "resolved_at": pb_date(now)})).await?;
        }
        Ok(())
    }

    /// Quietly closes what a host's new alert settings no longer want open.
    pub async fn settle_alerts(&self, id: &str) -> anyhow::Result<()> {
        let (wanted, offline): (Vec<String>, bool) = {
            let st = self.lock();
            let Some(h) = st.hosts.get(id) else { return Ok(()) };
            let w = if h.quiet() { vec![] } else { evaluate(h, &st.thresholds, &st.alerts, Timestamp::now().as_second()) };
            (w.into_iter().map(|w| w.key).collect(), h.down_for_alerts(Timestamp::now().as_second(), &st.thresholds))
        };
        let (state, prefix) = (format!("offline:{id}"), format!("host:{id}:"));
        self.close_quietly(|k| (k == state && !offline) || (k.starts_with(&prefix) && !wanted.iter().any(|w| w == k))).await
    }

    /// After a change of the global thresholds: `overwrite` drops what hosts set for themselves,
    /// save the names they ignore, then every host closes quietly what it no longer alerts on.
    pub async fn apply_thresholds(&self, overwrite: bool) -> anyhow::Result<()> {
        let own: Vec<(String, Alerting)> = self.lock().hosts.values()
            .filter(|h| overwrite && h.alerting.levels != Thresholds::default())
            .map(|h| (h.id.clone(), Alerting { levels: Thresholds::default(), ..h.alerting.clone() })).collect();
        for (id, alerting) in own {
            self.core.pb.update("hosts", &id, &json!({"alerting": alerting})).await?;
            if let Some(h) = self.lock().hosts.get_mut(&id) { h.alerting = alerting; }
        }
        let ids: Vec<String> = self.lock().hosts.keys().cloned().collect();
        for id in ids {
            self.settle_alerts(&id).await?;
        }
        Ok(())
    }

    pub async fn sweep_offline(&self) -> anyhow::Result<()> {
        if !self.settled() {
            return Ok(());
        }
        let now = Timestamp::now().as_second();
        let expired: Vec<String> = {
            let mut st = self.lock();
            st.hosts.values_mut().filter(|h| h.muted && h.muted_until > 0 && h.muted_until <= now).map(|h| { (h.muted, h.muted_until) = (false, 0); h.id.clone() }).collect()
        };
        for id in expired {
            self.core.pb.update("hosts", &id, &json!({"muted": false, "muted_until": ""})).await?;
        }
        let silent: Vec<(String, Option<Wanted>)> = {
            let mut guard = self.lock();
            let st = &mut *guard;
            let all = st.silent_hosts(now);
            // An alert already open stays, as below for guests.
            all.into_iter().map(|(id, wanted)| {
                let (on, seen) = st.hosts.get(&id).map(|h| (h.alerting.depends_on.clone(), h.last_seen)).unwrap_or_default();
                let held = wanted.is_some() && !on.is_empty() && !st.alerts.contains_key(&format!("offline:{id}")) && !crate::depends::circles(st, &on, &id) && crate::depends::blocked(st, &on, seen, now);
                (id, wanted.filter(|_| !held))
            }).collect()
        };
        for (id, wanted) in silent {
            self.reconcile(&format!("offline:{id}"), wanted.into_iter().collect()).await?;
        }
        Ok(())
    }

    /// The one periodic write: a rollup per host and the `last_seen` stamps, in a
    /// single transaction.
    pub async fn flush(&self) -> anyhow::Result<()> {
        let now = Timestamp::now();
        let t = pb_date(now);
        let today = ZonedDateTime::now().date();
        // The heartbeat tells "this host was silent" from "nobody was listening".
        let mut reqs = vec![json!({"method": "POST", "url": "/api/collections/probe_rollups/records",
            "body": {"probe": crate::pages::MONITOR, "t": t, "up": 1, "total": 1}})];
        {
            let mut guard = self.lock();
            let st = &mut *guard;
            if st.cluster.passive() {
                // The primary writes this history, and the copy brings it.
                st.probes.values_mut().for_each(|p| drop(p.take_rollup()));
                return Ok(());
            }
            st.uptime.add(crate::pages::MONITOR, today, 1, 1);
            let (mut cpu_sum, mut mem_sum, mut reporting) = (0.0, 0.0, 0.0);
            for h in st.hosts.values_mut() {
                let Some([cpu, mem, disk, temp, rx, tx]) = h.acc.take() else { continue };
                let values = h.live.as_mut().map(|l| l.details.take());
                st.uptime.add(&h.id, today, 1, 1);
                cpu_sum += cpu;
                mem_sum += mem;
                reporting += 1.0;
                reqs.push(json!({"method": "POST", "url": "/api/collections/rollups/records",
                    "body": {"host": h.id, "t": t, "cpu": cpu, "mem": mem, "disk": disk, "temp": temp, "rx": rx, "tx": tx, "values": values}}));
                let seen = Timestamp::from_second(h.last_seen).ok().map(pb_date);
                reqs.push(json!({"method": "PATCH", "url": format!("/api/collections/hosts/records/{}", h.id), "body": {"last_seen": seen}}));
            }
            for (id, p) in st.probes.iter_mut() {
                let (up, total, latency, values) = p.take_rollup();
                if total > 0 {
                    st.uptime.add(id, today, up, total);
                    reqs.push(json!({"method": "POST", "url": "/api/collections/probe_rollups/records",
                        "body": {"probe": id, "t": t, "up": up, "total": total, "latency_ms": latency, "values": values}}));
                }
            }
            // The mean over the five minutes since the last flush, so a sample holds what was used.
            for (plug, p) in st.power.iter_mut() {
                if let Some(watts) = p.take_mean(5.0 / 60.0) {
                    reqs.push(json!({"method": "POST", "url": "/api/collections/power_samples/records", "body": {"plug": plug, "t": t, "watts": watts}}));
                }
            }
            let at = crate::power::now();
            st.power.retain(|_, p| at - p.at < 86400.0); // a plug removed for a day is forgotten
            if reporting > 0.0 {
                st.add_fleet_point(FleetPoint { t: now.as_second(), cpu: (cpu_sum / reporting) as f32, mem: (mem_sum / reporting) as f32 });
            }
        }
        self.core.pb.batch(reqs).await.context("rollup batch")?;
        crate::pages::save_history(self, &t, today).await
    }

    /// Once a day at the chosen hour: ask agents to check for updates and offer
    /// them the agent version they should run.
    pub async fn maintenance(&self) -> anyhow::Result<()> {
        self.reload_settings().await?;
        let now = ZonedDateTime::now();
        let day = now.timestamp().as_second().div_euclid(86400);
        let mut st = self.lock();
        // Updates are the business of the primary, never of who stands in for it.
        if st.cluster.standin.is_some() {
            return Ok(());
        }
        if now.hour() as u32 != st.maintenance.check_hour || st.last_check_day == day {
            return Ok(());
        }
        // Does today match the configured schedule?
        let matches = match st.maintenance.check_frequency.as_str() {
            "weekdays" => {
                let wd = now.weekday().to_monday_zero_offset() as u8;
                st.maintenance.days_include(wd)
            }
            "monthly" => {
                let dom = now.day() as u8;
                st.maintenance.days_include(dom)
            }
            _ => true, // daily
        };
        if !matches {
            return Ok(());
        }
        st.last_check_day = day;
        let auto = st.maintenance.agent_auto_update;
        let auto_install = st.maintenance.auto_install;
        let target = st.agent_target();
        let now_ts = now.timestamp().as_second();
        // A queue for a dead host would only grow, so it waits for the next day.
        let hosts: Vec<String> = st.hosts.values().filter(|h| h.online(now_ts) && !h.agent_version.is_empty()).map(|h| h.id.clone()).collect();
        for id in &hosts {
            let Some(h) = st.hosts.get_mut(id) else { continue };
            let stale = auto && h.agent_behind(&target);
            // Nobody is there to type a password: such a host is only checked.
            if auto_install && !h.asks("update_system") {
                h.start_update(if stale { vec![Action::UpdateSystem, Action::UpdateAgent] } else { vec![Action::UpdateSystem] }, now_ts);
                continue;
            }
            h.queue.push(Command::new(nyx_srv::random_hex(8), Action::CheckUpdates));
            if stale {
                h.queue.push(Command::new(nyx_srv::random_hex(8), Action::UpdateAgent));
            }
        }
        Ok(())
    }

    pub async fn retention(&self) -> anyhow::Result<()> {
        self.reload_settings().await?;
        let now = Timestamp::now();
        let days = self.lock().maintenance.retention();
        let cutoff = now - in_days(days);
        let pb = &self.core.pb;
        for tier in &crate::compact::TIERS {
            crate::compact::compact(pb, tier, now).await?;
        }
        self.lock().thin_fleet(now.as_second(), days);
        pb.prune("rollups", "t", cutoff).await?;
        pb.prune("probe_rollups", "t", cutoff).await?;
        pb.prune("power_samples", "t", cutoff).await?;
        self.lock().incidents.retain(|i| i.end.is_none_or(|e| e >= now.as_second() - INCIDENT_DAYS * 86400));
        // Status pages show three months of incidents, whatever the retention of metrics.
        pb.prune("alerts", "resolved_at", now - in_days(days.max(INCIDENT_DAYS))).await
    }
}

/// When an alert opened: its own time when it came from another monitor, else that of its record.
pub fn alert_start(r: &Value) -> i64 {
    Some(epoch(&r["started_at"])).filter(|t| *t > 0).unwrap_or_else(|| epoch(&r["created"]))
}

/// The host or probe an alert is about, from its key: `("host", id)` or `("probe", id)`.
pub fn alert_target(key: &str) -> Option<(&'static str, &str)> {
    if let Some(id) = key.strip_prefix("offline:") {
        return Some(("host", id));
    }
    if let Some(rest) = key.strip_prefix("host:") {
        return rest.split(':').next().map(|id| ("host", id));
    }
    key.strip_prefix("probe:").and_then(|rest| rest.split(':').next()).map(|id| ("probe", id))
}

impl State {
    /// Whether this monitor has hosts or probes, those run for a primary aside.
    pub fn has_own(&self) -> bool {
        !self.hosts.is_empty() || self.probes.keys().any(|id| !id.starts_with(crate::cluster::PREFIX))
    }

    /// The hosts of the database in place of those in memory, on a monitor that copies another one.
    pub fn adopt(&mut self, records: &[Value]) {
        self.hosts = records.iter().map(Host::from_record).map(|h| (h.id.clone(), h)).collect();
        self.by_token = self.hosts.values().map(|h| (h.token.clone(), h.id.clone())).collect();
    }

    /// Whether a rule hides this log line.
    pub fn ignores(&self, host: &str, line: &str) -> bool {
        self.log_ignore.iter().any(|r| r.hides(host, line))
    }

    /// Each host that ever reported, with the alert its silence should have open, if any.
    fn silent_hosts(&self, now: i64) -> Vec<(String, Option<Wanted>)> {
        // A host that never reported is pending installation, not down.
        self.hosts
            .values()
            // One that never reached this stand-in may report to the primary all the same.
            .filter(|h| h.last_seen > 0 && self.cluster.vouches(h.last_seen))
            .map(|h| {
                let key = format!("offline:{}", h.id);
                // An alert already open stays, whatever its server does next: closing it would say the guest is back.
                // So does a host whose site is cut off, as its cluster node tells.
                let explained = || !self.alerts.contains_key(&key) && (self.hosts.get(&h.parent).is_some_and(|p| explained_by(p, now, &self.thresholds)) || self.cluster.explains(&h.tags, now));
                let wanted = (h.down_for_alerts(now, &self.thresholds) && !explained()).then(|| {
                    let mut guests: Vec<&str> = self.hosts.values().filter(|g| g.parent == h.id).map(|g| g.name.as_str()).collect();
                    guests.sort_unstable();
                    let mut detail = format!("No report from its agent since {}.", local_time(h.last_seen));
                    if !guests.is_empty() {
                        detail += &format!(" It runs: {}.", guests.join(", "));
                    }
                    Wanted { key: key.clone(), kind: "state", severity: "crit", message: format!("{} is not responding", h.name), detail, host: h.name.clone() }
                });
                (h.id.clone(), wanted)
            })
            .collect()
    }

    /// Whether the MCP server keeps quiet about this alert's host or probe. One that was deleted may
    /// have been hidden: nothing tells any more.
    pub fn mcp_hides(&self, alert_key: &str) -> bool {
        match alert_target(alert_key) {
            Some(("host", id)) => self.hosts.get(id).is_none_or(|h| h.mcp_hidden),
            Some((_, id)) => self.probes.get(id).is_none_or(|p| p.def.mcp_hidden),
            None => false,
        }
    }

    /// An alert opened, or changed severity: an incident keeps the worst it reached.
    pub fn open_incident(&mut self, key: &str, severity: &str, now: i64) {
        match self.incidents.iter_mut().rev().find(|i| i.key == key && i.end.is_none()) {
            Some(i) if severity == "crit" => i.severity = severity.into(),
            Some(_) => {}
            None => self.incidents.push(Incident { key: key.into(), severity: severity.into(), start: now, end: None }),
        }
    }

    pub fn end_incident(&mut self, key: &str, now: i64) {
        if let Some(i) = self.incidents.iter_mut().rev().find(|i| i.key == key && i.end.is_none()) {
            i.end = Some(now);
        }
    }

    /// The fetched beta, for as long as beta agents are on.
    pub fn beta(&self) -> Option<&str> {
        self.beta_agent.as_deref().filter(|_| self.maintenance.agent_beta)
    }

    /// The version agents should run.
    pub fn agent_target(&self) -> String {
        self.beta().unwrap_or(env!("CARGO_PKG_VERSION")).to_string()
    }

    /// Upgrade every host in contact, then bring its agent to the wanted version: in
    /// that order, as replacing the agent restarts it and drops what it has queued.
    /// `only` limits it to these hosts; empty, it is every host. `sudo` holds the box of each
    /// host that takes a password: without its own, one is left alone.
    pub fn update_all(&mut self, now: i64, only: &[String], mut sudo: HashMap<String, String>) -> usize {
        let target = self.agent_target();
        let online = self.hosts.values_mut().filter(|h| h.online(now) && !h.agent_version.is_empty() && (only.is_empty() || only.contains(&h.id)));
        online
            .filter_map(|h| {
                let sealed = sudo.remove(&h.id);
                if h.asks("update_system") && sealed.is_none() {
                    return None;
                }
                let first = h.start_update(if h.agent_behind(&target) { vec![Action::UpdateSystem, Action::UpdateAgent] } else { vec![Action::UpdateSystem] }, now)?;
                h.seal(&first, sealed);
                Some(())
            })
            .count()
    }

    pub fn add_fleet_point(&mut self, p: FleetPoint) {
        self.fleet.push_back(p);
        while self.fleet.len() > FLEET_POINTS {
            self.fleet.pop_front();
        }
    }

    /// The fleet chart ages like the rollups: hourly past the raw week, gone past
    /// the retention.
    fn thin_fleet(&mut self, now: i64, days: i64) {
        let (keep, hourly) = (now - days * 86400, now - crate::compact::RAW_DAYS * 86400);
        let mut out = VecDeque::<FleetPoint>::new();
        let mut merged = 1.0;
        for p in self.fleet.drain(..).filter(|p| p.t >= keep) {
            let hour = p.t - p.t.rem_euclid(3600);
            match out.back_mut() {
                Some(last) if p.t < hourly && last.t == hour => {
                    merged += 1.0;
                    last.cpu += (p.cpu - last.cpu) / merged;
                    last.mem += (p.mem - last.mem) / merged;
                }
                _ if p.t < hourly => {
                    merged = 1.0;
                    out.push_back(FleetPoint { t: hour, ..p });
                }
                _ => out.push_back(p),
            }
        }
        self.fleet = out;
    }

    /// Merge a report into the live view.
    pub fn apply(&mut self, id: &str, mut r: Report, now: i64) -> Option<Applied> {
        let h = self.hosts.get_mut(id)?;
        let first = h.live.is_none();
        let live = h.live.get_or_insert_with(Live::default);
        // At any pace it may have been given, this long without a report was a silence.
        if h.last_seen > 0 && now - h.last_seen > offline_after(IDLE_INTERVAL_S) { h.back_at = now; }
        h.last_seen = now;

        let mut new_updates = false;
        if let Some(c) = r.containers.take() { live.containers = c; }
        if let Some(s) = r.smart.take() { live.smart = s; }
        if let Some(f) = r.firewall.take() { live.firewall = Some(f); }
        if let Some(f) = r.repos.take() { live.repos = f; }
        if let Some(s) = r.services.take() { live.services = s; }
        if let Some(p) = r.pools.take() { live.pools = p; }
        if let Some(u) = r.ups.take() { live.ups = u; }
        if let Some(g) = r.gpus.take() { live.gpus = g; }
        if let Some(z) = r.zfs.take() { live.zfs = Some(z); }
        if let Some(t) = r.truenas.take() { live.truenas = Some(t); }
        let met = r.sudo.is_some() && h.sudo_key.is_empty();
        if let Some(s) = r.sudo.take() {
            if met { h.sudo_key = s.key.clone(); }
            live.sudo = Some(s);
        }
        if let Some(mut g) = r.guests.take() {
            if !r.ct_autoinstall { g.retain(|g| g.kind != "lxc"); } // Older agents always list them.
            live.guests = g;
        }
        if let Some(u) = r.updates.take() {
            new_updates = !u.is_empty() && u != live.updates;
            for p in u.iter().filter(|p| !p.cves.is_empty()) {
                live.fixes.insert(p.name.clone(), (p.cves.clone(), p.severity.clone()));
            }
            live.updates = u;
        }
        if !r.reboot_required {
            // Restarted, or nothing waits: only the fixes still to install matter now.
            let pending: HashSet<&str> = live.updates.iter().map(|p| p.name.as_str()).collect();
            live.fixes.retain(|name, _| pending.contains(name.as_str()));
        }
        for line in r.logs.drain(..) {
            if live.logs.len() == LOG_LINES { live.logs.pop_front(); }
            live.logs.push_back(line);
        }
        for res in r.results.drain(..) {
            if let Some(u) = &mut h.update { u.finish(&res); }
            if let Some(ct) = self.oci_pending.remove(&res.id).filter(|_| res.ok) { self.oci_done.push(ct); }
            if self.results.len() == 200 { self.results.pop_front(); }
            self.results.push_back(json!({"id": res.id, "host": h.id, "ok": res.ok, "output": res.output, "t": now}));
        }

        if is_vpn_ip(&r.ip) { r.ip.clear(); } // Older agents can report a mesh address.
        if r.kind == HostKind::Lxc { r.temp_c = None; } // The host's sensors, as older agents read them.
        merge_vpn(&mut live.vpn, std::mem::take(&mut r.vpn), now);

        let disk = r.disks.iter().map(|d| pct(d.used, d.total)).fold(0.0, f32::max);
        let point = Point { t: now, cpu: r.cpu_pct, mem: pct(r.mem_used, r.mem_total), disk, temp: r.temp_c.unwrap_or(0.0), rx: r.net_rx_bps, tx: r.net_tx_bps };
        if live.series.len() == RAM_POINTS { live.series.pop_front(); }
        live.series.push_back(point);
        h.acc.add(&point);

        let kind = r.kind.as_str();
        let dirty = met || h.hostname != r.hostname || h.ip != r.ip || h.os != r.os || h.kernel != r.kernel || h.arch != r.arch
            || h.agent_version != r.agent_version || h.kind != kind || h.ct_autoinstall != r.ct_autoinstall;
        (h.hostname, h.ip, h.os, h.kernel, h.arch, h.agent_version) = (r.hostname.clone(), r.ip.clone(), r.os.clone(), r.kernel.clone(), r.arch.clone(), r.agent_version.clone());
        h.kind = kind.to_string();
        h.ct_autoinstall = r.ct_autoinstall;
        live.report = r;
        let values = details(live);
        live.details.add(values, now);
        live.remember(&h.alerting.thresholds(&self.thresholds), now);
        let patch = dirty.then(|| {
            json!({"hostname": h.hostname, "ip": h.ip, "os": h.os, "kernel": h.kernel, "arch": h.arch,
                "agent_version": h.agent_version, "kind": h.kind, "ct_autoinstall": h.ct_autoinstall, "sudo_key": h.sudo_key})
        });
        Some(Applied { patch, first, new_updates })
    }
}

/// Latest tunnels, plus those that vanished, as down. A day later a missing tunnel
/// counts as removed on purpose, which also closes its alert.
fn merge_vpn(known: &mut Vec<VpnLink>, fresh: Vec<VpnLink>, now: i64) {
    let mut merged: Vec<VpnLink> = fresh
        .into_iter()
        .map(|mut f| {
            f.seen = if f.up { now } else { known.iter().find(|k| k.iface == f.iface).map_or(now, |k| k.seen) };
            f
        })
        .collect();
    for mut k in known.drain(..) {
        if now - k.seen < VPN_FORGET_S && !merged.iter().any(|m| m.iface == k.iface) {
            (k.up, k.rx_bps, k.tx_bps) = (false, 0, 0);
            merged.push(k);
        }
    }
    *known = merged;
}

/// Level for an alert already open at `current`: it only eases once the value is
/// clearly past the threshold, or has been under it for a while (`calm`), so a metric
/// hovering on it cannot flap.
fn held_level(value: f32, warn: f32, crit: f32, current: Option<&str>, calm: bool) -> &'static str {
    let ease = |from: f32| from - HYSTERESIS.min(from.abs() * 0.05); // three points mean nothing to a load of 2
    match (level(value, warn, crit), current) {
        ("crit", _) => "crit",
        (_, Some("crit")) if value >= ease(crit) && !calm => "crit",
        ("ok", Some(c)) if value >= ease(warn) && (c == "crit" || !calm) => "warn",
        (l, _) => l,
    }
}

/// What is wrong with a container, if anything. A container stopped on purpose is no problem,
/// but one that exited with an error in the last day is, as is one that keeps restarting.
pub fn container_problem(c: &Container) -> Option<(&'static str, &'static str)> {
    if c.state == "restarting" {
        return Some(("crit", "keeps restarting"));
    }
    if c.status.contains("(unhealthy)") {
        return Some(("warn", "is unhealthy"));
    }
    let code = c.status.strip_prefix("Exited (")?.split(')').next()?;
    let old = ["day", "week", "month", "year"].iter().any(|u| c.status.contains(u));
    (code != "0" && !old).then_some(("warn", "stopped with an error"))
}

/// What is left in its battery, for the text under an alert.
pub fn ups_left(u: &Ups) -> String {
    match (u.charge_pct, u.runtime_s) {
        (Some(c), Some(r)) => format!("Battery at {c:.0}%, {} min left.", r / 60),
        (Some(c), None) => format!("Battery at {c:.0}%."),
        _ => String::new(),
    }
}

/// What is wrong with a UPS, from the flags NUT gives it.
pub fn ups_problem(u: &Ups) -> Option<(&'static str, &'static str)> {
    let has = |f: &str| u.status.split_whitespace().any(|s| s == f);
    if has("LB") {
        Some(("crit", "has a low battery"))
    } else if has("OB") {
        Some(("warn", "runs on battery"))
    } else if has("RB") {
        Some(("warn", "needs a new battery"))
    } else {
        None
    }
}

/// Alerts a host's latest data should have open.
pub fn evaluate(h: &Host, th: &Thresholds, open: &HashMap<String, OpenAlert>, now: i64) -> Vec<Wanted> {
    let Some(live) = &h.live else { return vec![] };
    let r = &live.report;
    let (a, th) = (&h.alerting, &h.alerting.thresholds(th));
    let mut out = vec![];
    let held = |suffix: &str, value: f32, (warn, crit): (f32, f32)| {
        let alert = open.get(&format!("host:{}:{suffix}", h.id));
        held_level(value, warn, crit, alert.map(|a| a.severity.as_str()), alert.is_some_and(|a| a.calm(value, warn, crit, now)))
    };
    let mut push = |suffix: String, kind, severity: &'static str, message: String, detail: String| {
        if severity != "ok" {
            out.push(Wanted { key: format!("host:{}:{suffix}", h.id), kind, severity, message, detail, host: h.name.clone() });
        }
    };
    for x in readings(live) {
        let (m, l) = (&MEASURES[x.m], th.levels[x.m]);
        if !th.on(m.key) || a.ignores(&x.name) { continue; }
        // Nearly full memory is said at once: the kernel kills programs next.
        let over = if l.min <= 1 || (x.m == MEM && x.value >= l.crit) { None } else { Some(l.min) };
        let Some(v) = over.map_or(Some(x.value), |min| live.average(&x.key, min, now)) else {
            // Not measured for long enough, as after a restart: an open alert waits for the answer.
            if let Some(o) = open.get(&format!("host:{}:{}", h.id, x.key)) {
                push(x.key, "state", if o.severity == "crit" { "crit" } else { "warn" }, o.message.clone(), String::new());
            }
            continue;
        };
        let (value, warn, crit) = upward(x.m, v, (l.warn, l.crit));
        let (severity, kind) = (held(&x.key, value, (warn, crit)), if x.m == TEMP { "temperature" } else { "state" });
        let how_long = over.map_or(String::new(), |min| format!(" for {min} minutes"));
        let from = if m.low { "under" } else { "from" };
        let detail = format!("Warning {from} {}, critical {from} {}.", figure(l.warn, m.unit), figure(l.crit, m.unit));
        push(x.key.clone(), kind, severity, format!("{}: {}{how_long}", h.name, x.says(v)), detail);
    }
    // The trend, while nothing is full yet: past the threshold, the alert above says it.
    let fullest = r.disks.iter().filter(|d| !a.ignores(&d.mount)).map(|d| pct(d.used, d.total)).fold(0.0, f32::max);
    if let Some(days) = h.full_days.filter(|_| th.on("disk") && fullest < th.disk().0) {
        let limit = if open.contains_key(&format!("host:{}:diskfull", h.id)) { FULL_CLEAR_DAYS } else { FULL_WARN_DAYS };
        push("diskfull".into(), "state", if days <= limit { "warn" } else { "ok" }, format!("{}: fullest disk full in {} days", h.name, days.ceil()), "At the pace of the last week.".into());
    }
    if th.on("reboot") && r.reboot_required {
        let (urgency, cves) = restart_urgency(&r.reboot_for, &live.fixes);
        let fixes = if cves.is_empty() { String::new() } else { format!(" It puts to work the fixes of {}.", cves.iter().take(5).cloned().collect::<Vec<_>>().join(", ")) };
        match urgency {
            "urgent" if !r.reboot_for.is_empty() => push("reboot".into(), "update", "crit", format!("{}: urgent restart", h.name), format!("Restart as soon as you can: the update it waits for fixes a critical or high-severity flaw.{fixes}")),
            "soon" if !r.reboot_for.is_empty() => push("reboot".into(), "update", "warn", format!("{}: restart soon", h.name), format!("A new kernel or core library waits for a restart: its fixes only apply once restarted.{fixes}")),
            _ => push("reboot".into(), "update", "warn", format!("{}: restart required", h.name), "A kernel or system library update waits for a restart.".into()),
        }
    }
    for v in live.vpn.iter().filter(|v| th.on("vpn") && !v.up && !a.ignores(&v.iface)) {
        push(format!("vpn:{}", v.iface), "state", "warn", format!("{}: VPN {} ({}) is down", h.name, v.iface, v.kind), "The tunnel carries no traffic.".into());
    }
    for c in live.containers.iter().filter(|c| th.on("containers") && !a.ignores(&c.name)) {
        if let Some((severity, what)) = container_problem(c) {
            push(format!("ct:{}", c.name), "state", severity, format!("{}: container {} {what}", h.name, c.name), format!("Its logs: docker logs {}", c.name));
        }
        // Only with an explicit limit: without one Docker reports the memory of the host.
        if c.mem_limit > 0 && c.mem_limit < r.mem_total {
            let (suffix, p) = (format!("ct:{}:mem", c.name), pct(c.mem_used, c.mem_limit));
            push(suffix.clone(), "state", held(&suffix, p, th.mem()), format!("{}: container {} uses {p:.0}% of its memory limit", h.name, c.name), format!("Warning from {:.0}%, critical from {:.0}%.", th.mem().0, th.mem().1));
        }
    }
    for d in live.smart.iter().filter(|d| th.on("smart") && !a.ignores(&d.device)) {
        let severity = match d.health { Health::Ok => "ok", Health::Warn => "warn", Health::Crit => "crit" };
        let advice = if severity == "crit" { "Back up its data and plan to replace it." } else { "The disk is wearing out: keep an eye on it." };
        push(format!("smart:{}", d.device), "smart", severity, format!("{}: disk {}, {}", h.name, d.device, d.reason), advice.into());
    }
    for p in live.pools.iter().filter(|p| th.on("smart") && !a.ignores(&p.name)) {
        let severity = match p.health { Health::Ok => "ok", Health::Warn => "warn", Health::Crit => "crit" };
        push(format!("pool:{}", p.name), "smart", severity, format!("{}: pool {}, {}", h.name, p.name, p.reason), "Check its disks: another failure could lose its data.".into());
    }
    for u in live.ups.iter().filter(|u| th.on("ups") && !a.ignores(&u.name)) {
        if let Some((severity, what)) = ups_problem(u) {
            push(format!("ups:{}", u.name), "state", severity, format!("{}: UPS {} {what}", h.name, u.name), ups_left(u));
        }
    }
    for s in live.services.iter().filter(|s| th.on("services") && s.active == "failed" && !a.ignores(&s.name)) {
        push(format!("svc:{}", s.name), "state", "warn", format!("{}: service {} failed ({})", h.name, s.name, s.result), format!("Its logs: journalctl -u {}", s.name));
    }
    for (severity, key, what) in live.truenas.iter().flat_map(truenas_problems) {
        push(format!("truenas:{key}"), "state", severity, format!("{}: {what}", h.name), "Details in the TrueNAS web interface, under Alerts or Data Protection.".into());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations_read_as_people_say_them() {
        assert_eq!(lasted(20), "less than a minute");
        assert_eq!(lasted(12 * 60), "12 min");
        assert_eq!(lasted(125 * 60), "2 h 05 min");
        assert_eq!(lasted(30 * 3600), "30 h 00 min");
        assert_eq!(lasted(50 * 3600), "2 days");
    }

    #[test]
    fn a_restart_is_as_urgent_as_the_fixes_it_puts_to_work() {
        let fixes: HashMap<String, (Vec<String>, String)> = [
            ("linux-image-6.8.0-50-generic".to_string(), (vec!["CVE-2024-1".to_string()], "high".to_string())),
            ("curl".to_string(), (vec!["CVE-2024-2".to_string()], "medium".to_string())),
        ].into();
        let why = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(restart_urgency(&why(&["kernel"]), &fixes), ("urgent", vec!["CVE-2024-1".to_string()]), "any kernel package stands for the kernel");
        assert_eq!(restart_urgency(&why(&["libc6"]), &fixes).0, "soon");
        assert_eq!(restart_urgency(&why(&["curl"]), &fixes), ("recommended", vec!["CVE-2024-2".to_string()]));
        assert_eq!(restart_urgency(&why(&["dbus-user-session"]), &HashMap::new()).0, "soon");
        assert_eq!(restart_urgency(&why(&["nginx"]), &HashMap::new()).0, "recommended");
    }

    fn host() -> Host {
        Host::from_record(&json!({"id": "h1", "name": "pve-01", "token": "t", "key": "k"}))
    }

    #[test]
    fn tags_are_trimmed_unique_and_bounded() {
        assert_eq!(parse_tags([" lab ", "prod", "lab", "", "a,b"]), ["lab", "prod", "a b"]);
        assert_eq!(parse_tags(std::iter::repeat_n("x", 1).chain((0..40).map(|_| "y"))).len(), 2);
        let long = "z".repeat(50);
        assert_eq!(parse_tags([long.as_str()])[0].len(), 32);
        let h = Host::from_record(&json!({"id": "h", "name": "h", "tags": "lab, prod ,lab"}));
        assert_eq!(h.tags, ["lab", "prod"]);
    }

    fn report(cpu: f32, mem_pct: u64, disk_pct: u64) -> Report {
        Report { cpu_pct: cpu, mem_used: mem_pct, mem_total: 100, disks: vec![Disk { mount: "/".into(), used: disk_pct, total: 100, ..Disk::default() }], kind: HostKind::Vm, ..Report::default() }
    }

    fn result(id: &str, ok: bool) -> CommandResult {
        CommandResult { id: id.into(), ok, output: "out".into() }
    }

    #[test]
    fn an_update_tracks_its_commands_and_refuses_a_second_one() {
        let mut h = Host { last_seen: 100, ..host() };
        h.start_update(vec![Action::UpdateSystem, Action::UpdateAgent], 100).unwrap();
        assert!(h.start_update(vec![Action::UpdateAgent], 100).is_none());
        assert_eq!(h.queue.len(), 2);
        assert!(matches!(h.queue[0].action, Action::UpdateSystem), "the agent replaces itself last");
        let (first, second) = (h.queue[0].id.clone(), h.queue[1].id.clone());
        fn json(h: &Host, p: Option<&Progress>) -> Value {
            h.update.as_ref().unwrap().to_json(100, 100, p)
        }

        assert_eq!(json(&h, Some(&Progress { pct: 50, step: "x".into() }))["pct"], 25);
        h.update.as_mut().unwrap().finish(&result("someone-else", true));
        h.update.as_mut().unwrap().finish(&result(&first, true));
        assert_eq!(json(&h, None)["pct"], 50);
        h.update.as_mut().unwrap().finish(&result(&second, false));
        let end = json(&h, None);
        assert_eq!((&end["done"], &end["pct"], &end["error"]), (&json!(true), &json!(100), &json!("out")));
        assert!(!h.updating(100) && h.start_update(vec![Action::UpdateAgent], 100).is_some());
    }

    #[test]
    fn an_update_whose_agent_goes_quiet_ends_and_can_be_retried() {
        let mut h = Host { last_seen: 100, ..host() };
        h.start_update(vec![Action::UpdateSystem], 100);
        assert!(h.updating(100 + offline_after_s()));
        let now = 101 + offline_after_s();
        assert!(!h.updating(now));
        let json = h.update.as_ref().unwrap().to_json(now, h.last_seen, None);
        assert_eq!(json["done"], true);
        assert!(json["error"].as_str().unwrap().contains("stopped answering"));
        h.last_seen = now;
        assert!(h.updating(now), "still within the time an upgrade can take");
        assert!(!h.updating(100 + UPDATE_TIMEOUT_S + 1));
    }

    #[test]
    fn update_all_skips_silent_hosts_and_agents_already_current() {
        let mut st = State::default();
        let add = |st: &mut State, id: &str, last_seen, version: &str| {
            st.hosts.insert(id.into(), Host { last_seen, agent_version: version.into(), ..Host::from_record(&json!({"id": id})) });
        };
        add(&mut st, "old", 1000, "0.0.1");
        add(&mut st, "current", 1000, env!("CARGO_PKG_VERSION"));
        add(&mut st, "silent", 0, "0.0.1");
        assert_eq!(st.update_all(1000, &[], HashMap::new()), 2);
        assert_eq!((st.hosts["old"].queue.len(), st.hosts["current"].queue.len(), st.hosts["silent"].queue.len()), (2, 1, 0));
        assert_eq!(st.update_all(1000, &[], HashMap::new()), 0, "pressing twice changes nothing");
    }

    fn asking(version: &str) -> Report {
        let sudo = Some(nyx_proto::Sudo { key: "04aa".into(), asks: vec!["update_system".into()] });
        Report { sudo, agent_version: version.into(), ..report(1.0, 1, 1) }
    }

    #[test]
    fn a_host_that_asks_for_a_password_waits_for_its_box() {
        let mut st = state();
        st.apply("h1", asking("0.0.1"), 1000);
        assert_eq!(st.update_all(1000, &[], HashMap::from([("other".into(), "box".into())])), 0);
        assert!(st.hosts["h1"].queue.is_empty());
        assert_eq!(st.update_all(1000, &[], HashMap::from([("h1".into(), "box".into())])), 1);
        let q = &st.hosts["h1"].queue;
        assert_eq!((q[0].sudo.as_deref(), q[1].sudo.as_deref()), (Some("box"), None), "the agent's own update takes none");
    }

    #[test]
    fn the_first_key_of_a_host_stays_until_someone_trusts_another() {
        let mut st = state();
        let first = st.apply("h1", asking("1.0.0"), 1000).unwrap();
        assert_eq!((st.hosts["h1"].sudo_key.as_str(), &first.patch.unwrap()["sudo_key"]), ("04aa", &json!("04aa")));
        let other = Report { sudo: Some(nyx_proto::Sudo { key: "04bb".into(), asks: vec![] }), ..asking("1.0.0") };
        st.apply("h1", other, 1001);
        assert_eq!(st.hosts["h1"].sudo_key, "04aa");
        assert_eq!(st.hosts["h1"].live.as_ref().unwrap().sudo.as_ref().unwrap().key, "04bb");
    }

    #[test]
    fn an_agent_that_refuses_to_go_back_is_not_asked_to() {
        let mut st = state();
        st.apply("h1", asking("1.6.0"), 1000);
        let h = st.hosts.get_mut("h1").unwrap();
        assert!(h.agent_behind("1.6.1") && !h.agent_behind("1.6.0") && !h.agent_behind("1.6.0-beta.2"));
        h.live.as_mut().unwrap().sudo = None;
        assert!(h.agent_behind("1.6.0-beta.2"), "one that runs as root takes any version");
    }

    #[test]
    fn hosts_measured_by_their_node_have_no_agent_to_update() {
        let mut st = State::default();
        st.hosts.insert("ct".into(), Host { last_seen: 1000, ..Host::from_record(&json!({"id": "ct", "kind": "lxc"})) });
        assert_eq!(st.update_all(1000, &[], HashMap::new()), 0);
        assert!(st.hosts["ct"].queue.is_empty());
    }

    #[test]
    fn beta_agents_are_the_target_while_they_are_on() {
        let mut st = State::default();
        st.beta_agent = Some("9.9.9-beta.1".into());
        assert_eq!(st.agent_target(), env!("CARGO_PKG_VERSION"), "ticked off, the fetched files are ignored");
        st.maintenance.agent_beta = true;
        assert_eq!(st.agent_target(), "9.9.9-beta.1");
        st.hosts.insert("h".into(), Host { last_seen: 1000, agent_version: env!("CARGO_PKG_VERSION").into(), ..Host::from_record(&json!({"id": "h"})) });
        st.update_all(1000, &[], HashMap::new());
        assert_eq!(st.hosts["h"].queue.len(), 2, "an agent on the bundled version is behind");
    }

    #[test]
    fn a_failed_service_warns_and_a_later_report_without_the_list_keeps_it() {
        let mut st = state();
        let svc = |name: &str, active: &str| nyx_proto::Service { name: name.into(), active: active.into(), result: "exit-code".into(), ..Default::default() };
        st.apply("h1", Report { services: Some(vec![svc("ssh", "active"), svc("nginx", "failed")]), ..report(1.0, 1, 1) }, 1);
        st.apply("h1", report(1.0, 1, 1), 2);
        let h = &st.hosts["h1"];
        assert_eq!(h.live.as_ref().unwrap().services.len(), 2);
        assert_eq!(host_issues(h, 1, &Thresholds::global(None)), [("warn", "Service nginx failed".to_string())]);
        let wanted = evaluate(h, &Thresholds::global(None), &HashMap::new(), 0);
        assert!(wanted.iter().any(|w| w.key == "host:h1:svc:nginx" && w.severity == "warn"));
    }

    #[test]
    fn containers_of_an_unwatched_node_stay_out_of_view() {
        let mut st = state();
        let guests = vec![Guest { vmid: 101, kind: "lxc".into(), ..Guest::default() }, Guest { vmid: 100, kind: "qemu".into(), ..Guest::default() }];
        st.apply("h1", Report { guests: Some(guests.clone()), ..Report::default() }, 1);
        assert_eq!(st.hosts["h1"].live.as_ref().unwrap().guests.iter().map(|g| g.vmid).collect::<Vec<_>>(), [100]);
        st.apply("h1", Report { guests: Some(guests), ct_autoinstall: true, ..Report::default() }, 2);
        assert_eq!(st.hosts["h1"].live.as_ref().unwrap().guests.len(), 2);
    }

    #[test]
    fn retention_stays_within_its_bounds() {
        let days = |retention_days| Maintenance { retention_days, ..Maintenance::default() }.retention();
        assert_eq!((days(0), days(90), days(9999)), (30, 90, 365));
    }

    #[test]
    fn the_fleet_chart_turns_hourly_after_a_week_and_ends_with_the_retention() {
        let now = 400 * 86400;
        let point = |t, cpu| FleetPoint { t, cpu, mem: cpu };
        let hour = (now - 10 * 86400) / 3600 * 3600;
        let mut st = State::default();
        st.fleet = [point(now - 40 * 86400, 1.0), point(hour, 10.0), point(hour + 300, 20.0), point(hour + 600, 30.0), point(now - 60, 50.0)].into();
        st.thin_fleet(now, 30);
        let kept: Vec<(i64, f32)> = st.fleet.iter().map(|p| (p.t, p.cpu)).collect();
        assert_eq!(kept, [(hour, 20.0), (now - 60, 50.0)]);
        st.thin_fleet(now, 30);
        assert_eq!(st.fleet.len(), 2, "running it again changes nothing");
    }

    fn state() -> State {
        let mut st = State::default();
        st.hosts.insert("h1".into(), host());
        st
    }

    #[test]
    fn a_silent_server_alerts_once_for_all_its_guests() {
        let open = |st: &State, now| { let mut v: Vec<String> = st.silent_hosts(now).into_iter().filter_map(|(id, w)| w.map(|_| id)).collect(); v.sort(); v };
        let add = |st: &mut State, id: &str, parent: &str| { st.hosts.insert(id.into(), Host { last_seen: 1000, ..Host::from_record(&json!({"id": id, "name": id, "parent": parent})) }); };
        let mut st = State::default();
        add(&mut st, "pve", "");
        add(&mut st, "vm", "pve");
        assert!(open(&st, 1010).is_empty());
        assert_eq!(open(&st, 2000), ["pve"], "the guest is explained by its server");
        let told = st.silent_hosts(2000).into_iter().find(|(id, _)| id == "pve").unwrap().1.unwrap();
        assert!(told.detail.ends_with("It runs: vm."), "{}", told.detail);
        // The guest crosses its delay while the server's own report is only a little late.
        st.hosts.get_mut("pve").unwrap().last_seen = 1900;
        assert!(open(&st, 1990).is_empty());
        // Back, the server leaves its guests time to start, then they speak for themselves.
        st.apply("pve", Report::default(), 3000);
        assert!(open(&st, 3010).is_empty());
        st.hosts.get_mut("pve").unwrap().last_seen = 3400;
        assert_eq!(open(&st, 3400), ["vm"]);
        // A server that never alerts cannot speak for its guests.
        let pve = st.hosts.get_mut("pve").unwrap();
        (pve.muted, pve.last_seen) = (true, 1000);
        assert_eq!(open(&st, 4000), ["vm"]);
    }

    #[test]
    fn a_guest_already_alerting_stays_open_when_its_server_falls_too() {
        let mut st = State::default();
        st.hosts.insert("pve".into(), Host { last_seen: 1000, ..Host::from_record(&json!({"id": "pve"})) });
        st.hosts.insert("vm".into(), Host { last_seen: 500, ..Host::from_record(&json!({"id": "vm", "parent": "pve"})) });
        st.alerts.insert("offline:vm".into(), OpenAlert { id: "a".into(), severity: "crit".into(), message: String::new(), opened: String::new(), calm_since: Default::default(), acked: false });
        assert!(st.silent_hosts(5000).iter().all(|(_, w)| w.is_some()));
    }

    #[test]
    fn truenas_warnings_errors_and_failed_tasks_are_problems() {
        use nyx_proto::{NasAlert, NasTask, TrueNas};
        let alert = |level: &str| NasAlert { level: level.into(), klass: "K".into(), text: level.to_lowercase() };
        let task = |state: &str, enabled| NasTask { kind: "replication".into(), name: "r".into(), enabled, state: state.into(), ..NasTask::default() };
        let t = TrueNas { version: "25.04".into(), alerts: vec![alert("INFO"), alert("WARNING"), alert("CRITICAL")], tasks: vec![task("ERROR", true), task("ERROR", false), task("SUCCESS", true)] };
        let got: Vec<_> = truenas_problems(&t).into_iter().map(|(l, _, _)| l).collect();
        assert_eq!(got, ["warn", "crit", "warn"]);
    }

    #[test]
    fn pools_ups_and_the_trend_of_a_disk_alert() {
        let mut st = state();
        let pool = nyx_proto::Pool { name: "tank".into(), health: Health::Crit, reason: "DEGRADED".into(), ..Default::default() };
        let ups = |status: &str| Ups { name: "eaton".into(), status: status.into(), charge_pct: Some(80.0), runtime_s: Some(1200), ..Default::default() };
        st.apply("h1", Report { pools: Some(vec![pool]), ups: Some(vec![ups("OB DISCHRG")]), ..report(1.0, 1, 50) }, 1);
        st.hosts.get_mut("h1").unwrap().full_days = Some(5.2);
        let keys = |st: &State, open: &HashMap<String, OpenAlert>| evaluate(&st.hosts["h1"], &Thresholds::global(None), open, 0).into_iter().map(|w| (w.key, w.severity, w.message, w.detail)).collect::<Vec<_>>();
        let got = keys(&st, &HashMap::new());
        assert_eq!(got[0], ("host:h1:diskfull".into(), "warn", "pve-01: fullest disk full in 6 days".into(), "At the pace of the last week.".into()));
        assert_eq!((got[1].0.as_str(), got[1].1, got[1].2.as_str()), ("host:h1:pool:tank", "crit", "pve-01: pool tank, DEGRADED"));
        assert_eq!((got[2].1, got[2].2.as_str(), got[2].3.as_str()), ("warn", "pve-01: UPS eaton runs on battery", "Battery at 80%, 20 min left."));
        // Open, the trend clears only once well past the limit; a full disk speaks for itself.
        let open: HashMap<String, OpenAlert> = [("host:h1:diskfull".to_string(), OpenAlert { id: "a".into(), severity: "warn".into(), message: String::new(), opened: String::new(), calm_since: Default::default(), acked: false })].into();
        st.hosts.get_mut("h1").unwrap().full_days = Some(9.0);
        assert!(keys(&st, &open).iter().any(|k| k.0 == "host:h1:diskfull"));
        assert!(!keys(&st, &HashMap::new()).iter().any(|k| k.0 == "host:h1:diskfull"));
        assert_eq!((ups_problem(&ups("OL CHRG")), ups_problem(&ups("OB LB")).unwrap().0, ups_problem(&ups("OL RB")).unwrap().1), (None, "crit", "needs a new battery"));
    }

    #[test]
    fn container_problems_are_loops_errors_and_unhealthy_ones_but_not_a_clean_stop() {
        let c = |state: &str, status: &str| Container { name: "web".into(), image: String::new(), state: state.into(), status: status.into(), ..Container::default() };
        assert_eq!(container_problem(&c("restarting", "Restarting (1) 3 seconds ago")), Some(("crit", "keeps restarting")));
        assert_eq!(container_problem(&c("running", "Up 2 hours (unhealthy)")), Some(("warn", "is unhealthy")));
        assert_eq!(container_problem(&c("exited", "Exited (137) 5 minutes ago")), Some(("warn", "stopped with an error")));
        assert_eq!(container_problem(&c("exited", "Exited (0) 5 minutes ago")), None);
        assert_eq!(container_problem(&c("exited", "Exited (1) 3 weeks ago")), None, "an old failure is no news");
        assert_eq!(container_problem(&c("running", "Up 2 hours")), None);
    }

    #[test]
    fn status_uses_worst_metric_and_goes_off_when_silent() {
        let mut st = state();
        let th = Thresholds::global(None);
        assert_eq!(host_status(&st.hosts["h1"], 1000, &th), "off", "never reported");
        st.apply("h1", report(10.0, 10, 10), 1000);
        assert_eq!(host_status(&st.hosts["h1"], 1000, &th), "ok");
        st.apply("h1", report(10.0, 88, 10), 1000);
        assert_eq!(host_status(&st.hosts["h1"], 1000, &th), "warn");
        st.apply("h1", report(10.0, 88, 95), 1000);
        assert_eq!(host_status(&st.hosts["h1"], 1000, &th), "crit");
        let issues = host_issues(&st.hosts["h1"], 1, &th);
        assert_eq!(issues.len(), 2);
        assert!(issues.iter().any(|(l, m)| *l == "crit" && m.starts_with("Disk ")), "{issues:?}");
        assert_eq!(host_status(&st.hosts["h1"], 1000 + offline_after(IDLE_INTERVAL_S) + 1, &th), "off");
    }

    #[test]
    fn offline_follows_the_pace_each_host_was_given() {
        let mut st = state();
        st.apply("h1", report(10.0, 10, 10), 1000);
        let h = st.hosts.get_mut("h1").unwrap();
        h.interval_s = REPORT_INTERVAL_S;
        assert!(h.online(1060) && !h.online(1061), "fast pace: same 60 s as before");
        h.interval_s = IDLE_INTERVAL_S;
        assert!(h.online(1150) && !h.online(1151), "idle pace: two missed reports");
        h.interval_s = UPDATE_INTERVAL_S;
        assert!(h.online(1060), "an update's quick pace never shortens the wait");
    }

    #[test]
    fn change_only_fields_survive_an_empty_report() {
        let mut st = state();
        let c = Container { name: "web".into(), image: "i".into(), state: "running".into(), status: "Up".into(), ..Container::default() };
        st.apply("h1", Report { containers: Some(vec![c]), ..report(1.0, 1, 1) }, 1);
        st.apply("h1", report(1.0, 1, 1), 2);
        assert_eq!(st.hosts["h1"].live.as_ref().unwrap().containers.len(), 1);
    }

    #[test]
    fn ring_buffers_are_bounded() {
        let mut st = state();
        for i in 0..(RAM_POINTS + 10) as i64 {
            st.apply("h1", Report { logs: vec!["x".into(); 10], ..report(1.0, 1, 1) }, i);
        }
        let live = st.hosts["h1"].live.as_ref().unwrap();
        assert_eq!((live.series.len(), live.logs.len()), (RAM_POINTS, LOG_LINES));
    }

    #[test]
    fn rollup_averages_then_resets() {
        let mut st = state();
        st.apply("h1", report(10.0, 1, 1), 1);
        st.apply("h1", report(30.0, 1, 1), 2);
        let h = st.hosts.get_mut("h1").unwrap();
        assert_eq!(h.acc.take().unwrap()[0], 20.0);
        assert!(h.acc.take().is_none());
    }

    #[test]
    fn static_changes_are_flagged_once() {
        let mut st = state();
        let r = Report { hostname: "a".into(), ..report(1.0, 1, 1) };
        assert!(st.apply("h1", r.clone(), 1).unwrap().patch.is_some());
        assert!(st.apply("h1", r, 2).unwrap().patch.is_none());
    }

    #[test]
    fn alerts_do_not_flap_around_a_threshold() {
        assert_eq!(held_level(74.0, 75.0, 90.0, None, false), "ok", "nothing open yet");
        assert_eq!(held_level(74.0, 75.0, 90.0, Some("warn"), false), "warn", "held just below");
        assert_eq!(held_level(71.0, 75.0, 90.0, Some("warn"), false), "ok", "clearly recovered");
        assert_eq!(held_level(89.0, 75.0, 90.0, Some("crit"), false), "crit");
        assert_eq!(held_level(86.0, 75.0, 90.0, Some("crit"), false), "warn", "eases one step");
        assert_eq!(held_level(91.0, 75.0, 90.0, Some("warn"), false), "crit", "worsening is immediate");
        assert_eq!(held_level(89.0, 75.0, 90.0, Some("crit"), true), "warn");
        assert_eq!(held_level(74.0, 75.0, 90.0, Some("crit"), true), "warn", "one step at a time");
    }

    #[test]
    fn tail_serves_new_lines_and_survives_overflow_and_restart() {
        let mut t = Tail::default();
        t.push(vec!["a".into(), "b".into()]);
        assert_eq!(t.since(0), ["a", "b"]);
        assert_eq!(t.since(1), ["b"]);
        assert!(t.since(2).is_empty());
        assert_eq!(t.since(99), ["a", "b"]);
        t.push((0..TAIL_LINES).map(|i| i.to_string()).collect());
        assert_eq!(t.since(0).len(), TAIL_LINES); // older lines are gone, not an error
        t.clear();
        assert!(t.since(0).is_empty());
    }

    #[test]
    fn a_vanished_tunnel_stays_down_for_a_day_then_is_forgotten() {
        let up = || VpnLink { iface: "wg0".into(), kind: "WireGuard".into(), ip: "10.8.0.1".into(), up: true, rx_bps: 5, ..VpnLink::default() };
        let mut known = vec![];
        merge_vpn(&mut known, vec![up()], 100);
        assert!(known[0].up && known[0].seen == 100);
        merge_vpn(&mut known, vec![], 200);
        assert!(!known[0].up && known[0].rx_bps == 0 && known[0].seen == 100);
        merge_vpn(&mut known, vec![], 100 + VPN_FORGET_S);
        assert!(known.is_empty());

        merge_vpn(&mut known, vec![up()], 300);
        merge_vpn(&mut known, vec![VpnLink { up: false, ..up() }], 400);
        assert_eq!((known.len(), known[0].up, known[0].seen), (1, false, 300));
    }

    #[test]
    fn mesh_addresses_never_become_the_host_address() {
        let mut st = state();
        st.apply("h1", Report { ip: "100.100.1.2".into(), ..report(1.0, 1, 1) }, 1).unwrap();
        assert_eq!(st.hosts["h1"].ip, "");
    }

    #[test]
    fn an_alert_just_under_its_threshold_closes_after_five_minutes() {
        let mut st = state();
        let open: HashMap<String, OpenAlert> = [("host:h1:swap".to_string(), OpenAlert { id: "a".into(), severity: "warn".into(), message: String::new(), opened: String::new(), calm_since: Default::default(), acked: false })].into();
        let th = Thresholds::global(Some(json!({"checks": ["swap"]})));
        let mut at = |swap: u64, t: i64| {
            st.apply("h1", Report { swap_used: swap, swap_total: 100, ..report(1.0, 1, 10) }, t);
            evaluate(&st.hosts["h1"], &th, &open, t).len()
        };
        assert_eq!((at(59, 1000), at(59, 1299)), (1, 1), "not long enough");
        assert_eq!((at(65, 1310), at(59, 1320), at(59, 1610)), (1, 1, 1), "over it again: the wait starts over");
        assert_eq!(at(59, 1910), 0);
    }

    #[test]
    fn evaluate_opens_expected_alerts() {
        let mut st = state();
        let r = Report {
            temp_c: Some(95.0),
            smart: Some(vec![SmartDisk { device: "/dev/sda".into(), model: "m".into(), health: Health::Warn, reason: "8 bad sectors".into(), ..Default::default() }]),
            ..report(1.0, 96, 10)
        };
        st.apply("h1", r, 1);
        let w = evaluate(&st.hosts["h1"], &Thresholds::global(None), &HashMap::new(), 0);
        let keys: Vec<(&str, &str)> = w.iter().map(|w| (w.key.as_str(), w.severity)).collect();
        assert_eq!(keys, [("host:h1:mem", "crit"), ("host:h1:temp", "crit"), ("host:h1:smart:/dev/sda", "warn")]);
    }

    fn keys(st: &State, now: i64) -> Vec<String> {
        evaluate(&st.hosts["h1"], &Thresholds::global(None), &HashMap::new(), now).into_iter().map(|w| w.key).collect()
    }

    #[test]
    fn log_rules_hide_a_service_on_a_host_or_a_text() {
        let rules = LogRule::parse(&json!({"rules": [{"service": "sshd", "host": "h1"}, {"text": " Serial Port "}]})).unwrap();
        let hidden = |host, line| rules.iter().any(|r| r.hides(host, line));
        assert!(hidden("h1", "1 <3> sshd: bad key: rsa"));
        assert!(!hidden("h2", "1 <3> sshd: bad key: rsa"));
        assert!(!hidden("h1", "1 <3> sshd-session: bad key"));
        assert!(hidden("h2", "1 <3> zigbee2mqtt: Error: serial port not found"));
        assert!(LogRule::parse(&json!({"rules": [{"host": "h1"}]})).is_err());
        assert!(LogRule::parse(&json!({})).unwrap().is_empty());
    }

    #[test]
    fn a_host_picks_what_it_alerts_on_and_its_own_thresholds() {
        let mut st = state();
        st.apply("h1", Report { temp_c: Some(95.0), swap_used: 99, swap_total: 100, reboot_required: true, ..report(1.0, 96, 84) }, 1);
        assert_eq!(keys(&st, 1), ["host:h1:mem", "host:h1:disk:/", "host:h1:temp"], "swap and restarts stay quiet by default");
        let h = st.hosts.get_mut("h1").unwrap();
        h.alerting = serde_json::from_value(json!({"checks": ["swap", "reboot", "disk"], "warn": 97, "crit": 98, "ignore": ["/"]})).unwrap();
        assert_eq!(keys(&st, 1), ["host:h1:swap", "host:h1:reboot"]);
        assert!(host_issues(&st.hosts["h1"], 1, &Thresholds::global(None)).iter().all(|(_, m)| !m.contains("Memory") && !m.starts_with("Disk")), "96% is fine under 97, and / is ignored");
    }

    #[test]
    fn each_measure_has_its_own_levels() {
        let th = Thresholds::global(None);
        assert_eq!((th.cpu(), th.mem(), th.disk(), th.temp()), ((85.0, 95.0), (85.0, 95.0), (80.0, 90.0), (80.0, 90.0)));
        assert_eq!(Thresholds::global(Some(json!({"warn": 75, "crit": 90, "temp_warn": 70}))), { let mut t = th; t.levels[TEMP].warn = 70.0; t }, "what 1.5 saved by default");
        let old = Thresholds::global(Some(json!({"warn": 70, "crit": 85})));
        assert_eq!((old.cpu(), old.disk(), old.temp()), ((70.0, 85.0), (70.0, 85.0), (80.0, 90.0)), "a choice made in 1.5 stays");
        let new = Thresholds::global(Some(json!({"warn": 80, "crit": 90, "disk_warn": 92, "disk_crit": 97, "cpu_warn": 50, "cpu_crit": 60, "mem_warn": 1, "mem_crit": 2, "swap_warn": 3, "swap_crit": 4})));
        assert_eq!((new.cpu(), new.disk(), new.warn), ((50.0, 60.0), (92.0, 97.0), 92.0), "older apps read the disks' pair");
        let own: Alerting = serde_json::from_value(json!({"disk_warn": 95, "disk_crit": 98, "offline_min": 3})).unwrap();
        assert_eq!((own.thresholds(&th).disk(), own.thresholds(&th).mem(), own.thresholds(&th).offline_min), ((95.0, 98.0), (85.0, 95.0), 3));
    }

    #[test]
    fn a_peak_of_memory_stays_quiet_unless_it_is_nearly_full() {
        let mut st = state();
        for t in (0..=285).step_by(15) {
            st.apply("h1", report(1.0, 40, 1), t);
        }
        st.apply("h1", report(1.0, 90, 1), 300);
        assert!(keys(&st, 300).is_empty());
        st.apply("h1", report(1.0, 97, 1), 315);
        assert_eq!(keys(&st, 315), ["host:h1:mem"]);
    }

    #[test]
    fn cpu_alerts_only_after_five_busy_minutes() {
        let mut st = state();
        st.hosts.get_mut("h1").unwrap().alerting.levels.checks = Some(mask(["cpu"]));
        for t in (0..=120).step_by(15) {
            st.apply("h1", report(99.0, 1, 1), t);
        }
        assert!(keys(&st, 120).is_empty(), "two minutes are not enough");
        for t in (135..=300).step_by(15) {
            st.apply("h1", report(99.0, 1, 1), t);
        }
        assert_eq!(keys(&st, 300), ["host:h1:cpu"]);
        for t in (315..=600).step_by(15) {
            st.apply("h1", report(5.0, 1, 1), t);
        }
        assert!(keys(&st, 600).is_empty());
    }

    #[test]
    fn alert_settings_are_checked_at_the_boundary() {
        let a = |v: Value| serde_json::from_value::<Alerting>(v).map_err(|e| e.to_string())?.clean();
        let ok = a(json!({"checks": ["cpu", "rm -rf", "cpu"], "cpu_min": 500, "offline_min": 999_999, "ignore": [" /boot ", ""]})).unwrap();
        assert_eq!((ok.levels.checks, ok.levels.levels[CPU].min, ok.levels.offline_min, &ok.ignore), (Some(mask(["cpu"])), MAX_MINUTES, MAX_OFFLINE_MIN, &vec!["/boot".to_string()]));
        for bad in [json!({"warn": 95, "crit": 90}), json!({"temp_crit": -1}), json!({"battery_warn": 10, "battery_crit": 30}), json!({"cpu_warn": "many"}), json!({"checks": "cpu"})] {
            assert!(a(bad.clone()).is_err(), "{bad}");
        }
        // Saved, then read again after a restart, or by the interface.
        let saved = json!({"checks": ["cpu", "load5"], "load5_warn": 1.1, "load5_crit": 2.5, "load5_min": 3, "ignore": ["/boot"]});
        let back = json!(a(saved.clone()).unwrap());
        for k in ["checks", "load5_warn", "load5_crit", "load5_min", "ignore"] { assert_eq!(back[k].as_f64().map_or(back[k].clone(), |v| json!(v)), saved[k].as_f64().map_or(saved[k].clone(), |v| json!(v)), "{k}"); }
        assert_eq!(a(back).unwrap(), a(saved).unwrap());
    }

    #[test]
    fn a_measure_alerts_on_its_average_over_the_minutes_set() {
        let mut st = state();
        st.thresholds = Thresholds::global(Some(json!({"checks": ["load5", "battery", "net"], "load5_warn": 1.5, "load5_crit": 4, "load5_min": 3})));
        let th = st.thresholds;
        let mut open = HashMap::new();
        let mut at = |load: f32, battery: f32, t: i64, open: &HashMap<String, OpenAlert>| {
            st.apply("h1", Report { load: [9.0, load, 9.0], battery_pct: Some(battery), ..report(99.0, 99, 99) }, t);
            evaluate(&st.hosts["h1"], &th, open, t).into_iter().map(|w| (w.severity, w.message, w.detail)).collect::<Vec<_>>()
        };
        for t in [0, 60, 120] { assert!(at(2.0, 80.0, t, &open).is_empty(), "three minutes are not over"); }
        assert_eq!(at(2.0, 80.0, 180, &open), [("warn", "pve-01: load over 5 min at 2 for 3 minutes".into(), "Warning from 1.5, critical from 4.".into())]);
        open.insert("host:h1:load5".into(), OpenAlert { id: "a".into(), severity: "warn".into(), message: "kept".into(), opened: String::new(), calm_since: Default::default(), acked: false });
        assert_eq!(at(0.1, 80.0, 900, &open)[0].1, "kept", "a silence starts the average over: too soon to close");
        for t in [960, 1020] { at(0.1, 80.0, t, &open); }
        assert!(at(0.1, 80.0, 1400, &HashMap::new()).is_empty());
        assert_eq!(at(0.1, 15.0, 1460, &HashMap::new()), [("warn", "pve-01: battery at 15%".into(), "Warning under 20%, critical under 10%.".into())], "a battery alerts when low");
        assert_eq!(at(0.1, 9.0, 1520, &HashMap::new())[0].0, "crit");
        assert_eq!(st.hosts["h1"].live.as_ref().unwrap().recent.len(), 2, "only what alerts is remembered");
    }

    #[test]
    fn the_details_of_a_host_keep_an_hour_and_average_for_a_rollup() {
        let mut st = state();
        let ct = |cpu| vec![Container { name: "web".into(), state: "running".into(), cpu_pct: cpu, ..Container::default() }, Container { name: "old".into(), state: "exited".into(), ..Container::default() }];
        for (i, t) in (0..=7200).step_by(15).enumerate() {
            st.apply("h1", Report { cpus: 2, load: [(i % 2) as f32, 0.0, 0.0], containers: (i == 0).then(|| ct(4.0)), ..report(1.0, 1, 1) }, t + 1_000_000);
        }
        let d = &mut st.hosts.get_mut("h1").unwrap().live.as_mut().unwrap().details;
        assert_eq!(d.since(0).filter(|(k, ..)| *k == "ctcpu:web").count(), 61, "an hour, one a minute");
        let values = d.take();
        assert_eq!((values["load1"].as_f64(), values["ctcpu:web"].as_f64(), values.get("ctcpu:old")), (Some(0.5), Some(4.0), None));
        assert_eq!(d.take(), json!({}));
        for i in 0..5000 { d.add(vec![(format!("ctcpu:{i}{}", "é".repeat(300)), 1.0)], 2_000_000 + i); }
        let values = d.take();
        assert!(values.as_object().unwrap().len() == MAX_DETAILS && values.to_string().len() < 200_000, "a host cannot fill the batch of all");
    }

    #[test]
    fn an_offline_alert_waits_for_the_host_delay() {
        let mut h = Host { last_seen: 1000, interval_s: 15, ..host() };
        assert!(h.down_for_alerts(1100, &Thresholds::default()));
        h.alerting.levels.offline_min = 10;
        assert!(!h.down_for_alerts(1100, &Thresholds::default()) && h.down_for_alerts(1000 + 601, &Thresholds::default()));
        h.alerting.levels.checks = Some(0);
        assert!(!h.down_for_alerts(5000, &Thresholds::default()));
    }

    #[test]
    fn an_alert_key_names_its_host_or_probe() {
        assert_eq!(alert_target("offline:h1"), Some(("host", "h1")));
        assert_eq!(alert_target("host:h1:disk:/srv:data"), Some(("host", "h1")));
        assert_eq!(alert_target("probe:p1"), Some(("probe", "p1")));
        assert_eq!(alert_target("probe:p1:snmp:Battery"), Some(("probe", "p1")));
        assert_eq!(alert_target("pipeline:x"), None);
    }

    #[test]
    fn an_incident_keeps_its_worst_severity_until_it_ends() {
        let mut st = State::default();
        st.open_incident("offline:h1", "warn", 10);
        st.open_incident("offline:h1", "crit", 20);
        st.open_incident("offline:h1", "warn", 30);
        st.end_incident("offline:h1", 40);
        st.open_incident("offline:h1", "warn", 50);
        assert_eq!(st.incidents, [
            Incident { key: "offline:h1".into(), severity: "crit".into(), start: 10, end: Some(40) },
            Incident { key: "offline:h1".into(), severity: "warn".into(), start: 50, end: None },
        ]);
    }
}
