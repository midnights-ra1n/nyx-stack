//! The runbooks of the linked manager, by what they apply to: an alert then says what to do about
//! it. Only titles and links come, as the text stays in the manager.

use crate::state::{alert_target, App, State as Monitor};
use axum::{extract::State, http::HeaderMap, routing::{get, put}, Json, Router};
use nyx_srv::{auth::Session, ApiResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

pub const SETTING: &str = "runbooks";
const MAX: usize = 500;
/// Shown under one alert.
const SHOWN: usize = 3;

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Runbook {
    pub title: String,
    pub url: String,
    /// Names of machines, as the manager records them.
    pub assets: Vec<String>,
}

/// It comes from another server, and ends in messages and links.
fn clean(list: Vec<Runbook>) -> Vec<Runbook> {
    let cut = |s: &str, n: usize| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(n).collect::<String>();
    list.into_iter().take(MAX).filter(|r| !r.title.trim().is_empty()).map(|r| Runbook {
        title: cut(&r.title, 200),
        url: Some(cut(&r.url, 500)).filter(|u| (u.starts_with("http://") || u.starts_with("https://")) && !u.contains(' ')).unwrap_or_default(),
        assets: r.assets.iter().take(50).map(|a| cut(a, 200).to_lowercase()).filter(|a| !a.is_empty()).collect(),
    }).collect()
}

pub fn parse(v: Option<Value>) -> Vec<Runbook> {
    v.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
}

/// `nas.lan` of `https://nas.lan:5001/x`, `nas.lan:22` or `nas.lan`.
fn host_of(target: &str) -> &str {
    let rest = target.split_once("://").map_or(target, |(_, r)| r);
    let host = rest.split('/').next().unwrap_or_default();
    match host.rsplit_once(':') {
        Some((h, port)) if !h.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => h,
        _ => host,
    }
}

/// The runbooks of what an alert is about: its host, or its probe and the machine it checks.
pub fn about<'a>(st: &'a Monitor, key: &str) -> Vec<&'a Runbook> {
    if st.runbooks.is_empty() {
        return vec![];
    }
    let names: Vec<String> = match alert_target(key) {
        Some(("host", id)) => st.hosts.get(id).map(|h| vec![h.name.to_lowercase(), h.hostname.to_lowercase()]),
        Some((_, id)) => st.probes.get(id).map(|p| {
            let target = host_of(&p.def.target).to_lowercase();
            // The machine that has this address, or this name.
            let machine = st.hosts.values().find(|h| !target.is_empty() && (h.ip == target || h.hostname.eq_ignore_ascii_case(&target))).map(|h| h.name.to_lowercase());
            [p.def.name.to_lowercase(), target].into_iter().chain(machine).collect()
        }),
        None => None,
    }.unwrap_or_default();
    st.runbooks.iter().filter(|r| r.assets.iter().any(|a| names.contains(a))).take(SHOWN).collect()
}

/// One line each, for the message about an alert.
pub fn lines(st: &Monitor, key: &str) -> String {
    about(st, key).iter().map(|r| format!("Runbook: {} {}", r.title, r.url).trim_end().to_string()).collect::<Vec<_>>().join("\n")
}

/// The manager sends all of them, every few minutes: only a change is written.
async fn take(State(app): State<Arc<App>>, headers: HeaderMap, Json(list): Json<Vec<Runbook>>) -> ApiResult<Json<Value>> {
    crate::link::authorize_with(&app, &headers, "link_token_hash").await?;
    let list = clean(list);
    if app.lock().runbooks != list {
        app.core.pb.set_setting(SETTING, &json!(list)).await?;
        app.lock().runbooks = list;
    }
    Ok(Json(Value::Null))
}

/// `{alert id: [{title, url}]}` of the open alerts that have some.
async fn of_alerts(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let st = app.lock();
    let found = st.alerts.iter().filter_map(|(key, a)| {
        let list: Vec<Value> = about(&st, key).iter().map(|r| json!({"title": r.title, "url": r.url})).collect();
        (!list.is_empty()).then(|| (a.id.clone(), json!(list)))
    });
    Json(Value::Object(found.collect()))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/link/runbooks", put(take)).route("/api/alerts/runbooks", get(of_alerts)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{probes::{parse_def, ProbeLive}, state::Host};

    fn book(title: &str, url: &str, assets: &[&str]) -> Runbook {
        Runbook { title: title.into(), url: url.into(), assets: assets.iter().map(|a| a.to_string()).collect() }
    }

    #[test]
    fn what_comes_from_the_manager_is_bounded() {
        let got = clean(vec![book("Restart\nthe NAS", "https://m.lan/runbooks/a", &["NAS", " "]), book("x", "javascript:alert(1)", &["nas"]), book(" ", "https://m.lan", &[])]);
        assert_eq!(got, [book("Restart the NAS", "https://m.lan/runbooks/a", &["nas"]), book("x", "", &["nas"])]);
        assert!(parse(None).is_empty() && parse(Some(json!("damaged"))).is_empty());
    }

    #[test]
    fn an_alert_finds_the_runbook_of_its_machine() {
        let mut st = Monitor::default();
        st.hosts.insert("h1".into(), Host::from_record(&json!({"id": "h1", "name": "NAS", "hostname": "nas.lan", "ip": "10.0.0.2"})));
        for (id, target) in [("p1", "https://nas.lan:5001/login"), ("p2", "10.0.0.2"), ("p3", "web.lan")] {
            st.probes.insert(id.into(), ProbeLive::new(parse_def(&json!({"id": id, "name": id, "type": "http", "target": target}))));
        }
        st.runbooks = vec![book("Restart it", "https://m.lan/a", &["nas"])];
        for key in ["offline:h1", "host:h1:disk:/", "probe:p1", "probe:p2:cert"] {
            assert_eq!(lines(&st, key), "Runbook: Restart it https://m.lan/a", "{key}");
        }
        assert!(lines(&st, "probe:p3").is_empty() && lines(&st, "cluster:x").is_empty());
    }

    #[test]
    fn the_machine_of_a_target() {
        for (t, h) in [("https://a.lan:8443/x", "a.lan"), ("a.lan:22", "a.lan"), ("a.lan", "a.lan"), ("fd00::1", "fd00::1"), ("http://a.lan", "a.lan")] {
            assert_eq!(host_of(t), h);
        }
    }
}
