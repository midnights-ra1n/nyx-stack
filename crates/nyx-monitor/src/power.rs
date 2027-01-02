//! Power readings from any source: the Meross plugs read on the LAN, and what Home
//! Assistant pushes. Each plug keeps the energy it used since the last flush, so the
//! history counts what was drawn between samples instead of a draw seen every five minutes.

use jiff::Timestamp;
use crate::state::App;
use axum::{extract::State, http::HeaderMap, routing::{get, post}, Json, Router};
use nyx_proto::sha256_hex;
use nyx_srv::{auth::Person, random_hex, ApiError, ApiResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// A plug unheard for this long is no longer shown as drawing anything.
pub const STALE_S: f64 = 180.0;
/// Without a counter, a longer silence is not bridged: the plug was off the network.
const MAX_GAP_S: f64 = 900.0;

#[derive(Default, Clone)]
pub struct Plug {
    pub watts: f64,
    pub volts: Option<f64>,
    pub amps: Option<f64>,
    pub source: &'static str,
    /// Unix time of the last reading, in seconds.
    pub at: f64,
    /// Wh used since the last flush, and whether any reading pair measured it.
    pub wh: f64,
    pub measured: bool,
    /// Wh used since the monitor started, never reset: a counter Grafana takes `increase()` of.
    pub total_wh: f64,
    /// The plug's own kWh counter as last read, when it has one.
    counter: Option<f64>,
}

#[derive(Deserialize, Clone, Copy, Default)]
pub struct Reading {
    pub watts: f64,
    pub volts: Option<f64>,
    pub amps: Option<f64>,
    pub kwh: Option<f64>,
}

impl Plug {
    pub fn read(&mut self, at: f64, r: Reading, source: &'static str) {
        let gap = at - self.at;
        if self.at > 0.0 && gap > 0.0 {
            match (self.counter, r.kwh) {
                // The plug's counter is exact whatever the gap; one that went back was reset.
                (Some(a), Some(b)) if b >= a => self.add((b - a) * 1000.0),
                _ if gap <= MAX_GAP_S => self.add((self.watts + r.watts) / 2.0 * gap / 3600.0),
                _ => {}
            }
        }
        (self.watts, self.volts, self.amps, self.counter, self.source, self.at) = (r.watts, r.volts, r.amps, r.kwh, source, at);
    }

    fn add(&mut self, wh: f64) {
        self.wh += wh;
        self.total_wh += wh;
        self.measured = true;
    }

    pub fn live(&self, now: f64) -> bool {
        now - self.at <= STALE_S
    }

    /// The mean draw over a sample of `hours`, which holds the energy used since the last
    /// flush, then start over. `None` when nothing was measured.
    pub fn take_mean(&mut self, hours: f64) -> Option<f64> {
        let w = self.measured.then(|| self.wh / hours);
        (self.wh, self.measured) = (0.0, false);
        w
    }

    pub fn json(&self, name: &str) -> Value {
        json!({"name": name, "watts": self.watts, "volts": self.volts, "amps": self.amps, "source": self.source})
    }
}

pub fn now() -> f64 {
    Timestamp::now().as_millisecond() as f64 / 1000.0
}

const TOKEN_SETTING: &str = "power_token_hash";

#[derive(Deserialize)]
struct Pushed {
    name: String,
    #[serde(flatten)]
    reading: Reading,
}

#[derive(Deserialize)]
struct Push {
    plugs: Vec<Pushed>,
}

fn valid(p: &Pushed) -> Result<(), String> {
    let name = p.name.trim();
    let ok = |v: Option<f64>, max: f64| v.is_none_or(|v| v.is_finite() && (0.0..=max).contains(&v));
    if name.is_empty() || name.chars().count() > 120 {
        return Err("each plug needs a name of at most 120 characters".into());
    }
    if !ok(Some(p.reading.watts), 100_000.0) || !ok(p.reading.volts, 1000.0) || !ok(p.reading.amps, 500.0) || !ok(p.reading.kwh, 1e9) {
        return Err(format!("{name}: a value is negative, too large or not a number"));
    }
    Ok(())
}

/// Readings sent by Home Assistant. An empty list only checks the token.
async fn push(State(app): State<Arc<App>>, headers: HeaderMap, Json(b): Json<Push>) -> ApiResult<Json<Value>> {
    nyx_srv::copy::authorize(&app.core.pb, &headers, TOKEN_SETTING).await?;
    if b.plugs.len() > 500 {
        return Err(ApiError::bad_request("at most 500 plugs at a time"));
    }
    b.plugs.iter().try_for_each(valid).map_err(ApiError::bad_request)?;
    let at = now();
    let mut st = app.lock();
    for p in &b.plugs {
        st.power.entry(p.name.trim().to_string()).or_default().read(at, p.reading, "home-assistant");
    }
    Ok(Json(json!({"accepted": b.plugs.len()})))
}

/// How many names a list of the summary holds: a dashboard card reads a few, not all.
const SUMMARY_LIST: usize = 5;

/// The lab in a few figures for Home Assistant's dashboard, polled every few minutes with the
/// same token: counts, and the few names worth reading. No metric per host.
async fn summary(State(app): State<Arc<App>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    nyx_srv::copy::authorize(&app.core.pb, &headers, TOKEN_SETTING).await?;
    let mut v = crate::api::overview_json(&app, false);
    if let Some(o) = v.as_object_mut() {
        o.remove("storage");
        o.remove("thresholds");
    }
    let (st, now) = (app.lock(), Timestamp::now().as_second());
    let mut offline: Vec<&str> =
        st.hosts.values().filter(|h| h.last_seen > 0 && !h.quiet() && crate::state::host_status(h, now, &st.thresholds) == "off").map(|h| h.name.as_str()).collect();
    offline.sort_unstable_by_key(|n| n.to_lowercase());
    let mut down: Vec<&str> = st.probes.values().filter(|p| p.up == Some(false) && !p.maintained).map(|p| p.def.name.as_str()).collect();
    down.sort_unstable_by_key(|n| n.to_lowercase());
    let mut alerts: Vec<_> = st.alerts.values().collect();
    // Critical first, then the newest.
    alerts.sort_by(|a, b| (b.severity == "crit").cmp(&(a.severity == "crit")).then_with(|| b.opened.cmp(&a.opened)));
    let crit = alerts.iter().any(|a| a.severity == "crit");
    v["status"] = (if crit { "crit" } else if alerts.is_empty() { "ok" } else { "warn" }).into();
    v["hosts_offline"] = offline.len().into();
    v["offline"] = json!(offline.into_iter().take(SUMMARY_LIST).collect::<Vec<_>>());
    v["probes_total"] = st.probes.len().into();
    v["probes_down"] = down.len().into();
    v["down"] = json!(down.into_iter().take(SUMMARY_LIST).collect::<Vec<_>>());
    v["problems"] = alerts.iter().take(SUMMARY_LIST).map(|a| json!({"severity": a.severity, "message": a.message})).collect();
    Ok(Json(v))
}

/// Shown once; only the hash is kept. Creating one replaces the previous one.
async fn new_token(_: Person, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let token = random_hex(32);
    app.core.pb.set_setting(TOKEN_SETTING, &sha256_hex(token.as_bytes()).into()).await?;
    Ok(Json(json!({"token": token})))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/integrations/power/push", post(push))
        .route("/api/integrations/power/token", post(new_token))
        .route("/api/integrations/ha/summary", get(summary))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(watts: f64, kwh: Option<f64>) -> Reading {
        Reading { watts, kwh, ..Default::default() }
    }

    #[test]
    fn energy_between_readings_is_counted() {
        let mut p = Plug::default();
        p.read(1000.0, r(100.0, None), "meross");
        assert_eq!(p.take_mean(1.0), None, "a single reading measures nothing");
        p.read(1600.0, r(300.0, None), "meross"); // ten minutes from 100 to 300 W
        p.read(1600.0 + 3600.0, r(300.0, None), "meross"); // gap too long: skipped
        assert!((p.take_mean(600.0 / 3600.0).unwrap() - 200.0).abs() < 1e-9);
        assert_eq!((p.wh, p.measured), (0.0, false));
    }

    #[test]
    fn the_plugs_counter_wins_over_the_draw() {
        let mut p = Plug::default();
        p.read(0.5, r(1000.0, Some(12.0)), "home-assistant");
        p.read(7200.0, r(0.0, Some(12.25)), "home-assistant"); // even across a long gap
        assert!((p.wh - 250.0).abs() < 1e-9);
        p.read(7260.0, r(600.0, Some(0.0)), "home-assistant"); // reset: the draw tells
        assert!((p.wh - 255.0).abs() < 1e-9);
    }

    #[test]
    fn pushed_values_are_checked() {
        let p = |name: &str, watts: f64| Pushed { name: name.into(), reading: r(watts, None) };
        assert!(valid(&p("Rack", 42.0)).is_ok());
        assert!(valid(&p(" ", 42.0)).is_err());
        assert!(valid(&p("Rack", -1.0)).is_err());
        assert!(valid(&p("Rack", f64::NAN)).is_err());
        let json: Push = serde_json::from_value(json!({"plugs": [{"name": "Rack", "watts": 5, "kwh": 1.5}]})).unwrap();
        assert_eq!(json.plugs[0].reading.kwh, Some(1.5));
    }
}
