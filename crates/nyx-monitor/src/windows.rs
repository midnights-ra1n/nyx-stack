//! Planned maintenance: hosts and probes kept out of alerts from a set time and for a while, once
//! or every day, week or month. They are still measured. It works as a mute that comes and goes
//! by itself: open alerts close quietly at its start, and what is still wrong at its end alerts.

use crate::state::{App, Host, State as Monitor};
use axum::{extract::State, routing::get, Json, Router};
use chrono::{Datelike, Duration, Local, Months, NaiveDateTime, TimeZone};
use nyx_srv::{auth::Session, ApiResult, Pb};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc};

pub const EVERY_S: u64 = 15;
const MAX_MINUTES: i64 = 7 * 24 * 60;

#[derive(Clone, Default)]
pub struct Window {
    /// Local time of the server.
    start: Option<NaiveDateTime>,
    minutes: i64,
    repeat: String,
    everything: bool,
    /// Ids, with the guests of each.
    hosts: HashSet<String>,
    tags: HashSet<String>,
    probes: HashSet<String>,
}

impl Window {
    fn parse(r: &Value) -> Self {
        let text = |k: &str| r[k].as_str().unwrap_or_default();
        let ids = |k: &str| r[k].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
        Self {
            start: text("start").get(..16).and_then(|t| NaiveDateTime::parse_from_str(t, "%Y-%m-%dT%H:%M").ok()).filter(|_| r["enabled"] == true),
            minutes: r["minutes"].as_i64().unwrap_or(0).clamp(1, MAX_MINUTES),
            repeat: text("repeat").into(),
            everything: r["everything"] == true,
            hosts: ids("hosts"),
            tags: text("tags").split(',').map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()).collect(),
            probes: ids("probes"),
        }
    }

    /// The last start at or before `now`, and the next one.
    fn around(&self, now: NaiveDateTime) -> (Option<NaiveDateTime>, Option<NaiveDateTime>) {
        let Some(first) = self.start else { return (None, None) };
        if now < first {
            return (None, Some(first));
        }
        let days = match self.repeat.as_str() {
            "daily" => 1,
            "weekly" => 7,
            "monthly" => {
                // From the first one each time, or the 31st would become the 28th for good.
                let at = |n: i32| first.checked_add_months(Months::new(n.max(0) as u32));
                let n = (now.year() - first.year()) * 12 + now.month() as i32 - first.month() as i32;
                return if at(n).is_some_and(|t| t <= now) { (at(n), at(n + 1)) } else { (at(n - 1), at(n)) };
            }
            _ => return (Some(first), None),
        };
        let last = first + Duration::days((now - first).num_days() / days * days);
        (Some(last), Some(last + Duration::days(days)))
    }

    /// When the one under way ends.
    fn until(&self, now: NaiveDateTime) -> Option<NaiveDateTime> {
        self.around(now).0.map(|s| s + Duration::minutes(self.minutes)).filter(|end| now < *end)
    }

    fn names(&self, h: &Host) -> bool {
        self.everything || self.hosts.contains(&h.id) || h.tags.iter().any(|t| self.tags.contains(&t.to_lowercase()))
    }
}

pub async fn load(pb: &Pb) -> anyhow::Result<Vec<Window>> {
    Ok(pb.list("maintenance_windows", "", "").await?.iter().map(Window::parse).collect())
}

/// Marks what the windows under way cover. Returns the hosts and the probes newly covered.
fn cover(st: &mut Monitor, now: NaiveDateTime) -> (Vec<String>, Vec<String>) {
    let on: Vec<&Window> = st.windows.iter().filter(|w| w.until(now).is_some()).collect();
    let named: HashSet<String> = st.hosts.values().filter(|h| on.iter().any(|w| w.names(h))).map(|h| h.id.clone()).collect();
    let probes: HashSet<String> = st.probes.keys().filter(|id| on.iter().any(|w| w.everything || w.probes.contains(*id))).cloned().collect();
    let (mut new_hosts, mut new_probes) = (vec![], vec![]);
    for h in st.hosts.values_mut() {
        // A server that restarts takes its guests with it.
        let covered = named.contains(&h.id) || named.contains(&h.parent);
        if covered && !h.maintained {
            new_hosts.push(h.id.clone());
        }
        h.maintained = covered;
    }
    for (id, p) in &mut st.probes {
        let covered = probes.contains(id);
        if covered && !p.maintained {
            new_probes.push(id.clone());
        }
        p.maintained = covered;
    }
    (new_hosts, new_probes)
}

pub async fn tick(app: &App) -> anyhow::Result<()> {
    let (hosts, probes) = cover(&mut app.lock(), Local::now().naive_local());
    for id in hosts {
        app.silence(&id).await?;
    }
    for id in probes {
        let (key, prefix) = (format!("probe:{id}"), format!("probe:{id}:"));
        app.close_quietly(|k| k == key || k.starts_with(&prefix)).await?;
    }
    Ok(())
}

/// The windows with what comes of them, read again: the page asks right after a change.
async fn list(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let mut rows = app.core.pb.list("maintenance_windows", "", "name").await?;
    let windows: Vec<Window> = rows.iter().map(Window::parse).collect();
    let now = Local::now().naive_local();
    let epoch = |t: Option<NaiveDateTime>| t.and_then(|t| Local.from_local_datetime(&t).earliest()).map(|t| t.timestamp());
    for (r, w) in rows.iter_mut().zip(&windows) {
        (r["until"], r["next"]) = (json!(epoch(w.until(now))), json!(epoch(w.around(now).1)));
    }
    app.lock().windows = windows;
    if !app.lock().cluster.passive() {
        tick(&app).await?;
    }
    Ok(Json(json!(rows)))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/maintenance", get(list)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(start: &str, minutes: i64, repeat: &str) -> Window {
        Window::parse(&json!({"start": start, "minutes": minutes, "repeat": repeat, "enabled": true, "hosts": ["pve"], "tags": "Lab"}))
    }
    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").unwrap()
    }

    #[test]
    fn a_window_comes_back_as_asked() {
        let on = |w: &Window, t: &str| w.until(at(t)).is_some();
        let once = window("2027-01-05T03:00", 60, "");
        assert!(!on(&once, "2027-01-05T02:59") && on(&once, "2027-01-05T03:00") && on(&once, "2027-01-05T03:59") && !on(&once, "2027-01-05T04:00") && !on(&once, "2027-01-06T03:30"));
        let late = window("2027-01-05T23:30", 60, "daily");
        assert!(on(&late, "2027-01-08T00:15") && !on(&late, "2027-01-08T00:30"), "across midnight");
        let weekly = window("2027-01-05T03:00", 60, "weekly");
        assert!(on(&weekly, "2027-02-02T03:10") && !on(&weekly, "2027-02-03T03:10"));
        let monthly = window("2027-01-31T03:00", 60, "monthly");
        assert!(on(&monthly, "2027-02-28T03:10") && on(&monthly, "2027-03-31T03:10") && !on(&monthly, "2027-03-28T03:10"));
        assert_eq!(monthly.around(at("2027-02-01T00:00")).1, Some(at("2027-02-28T03:00")));
    }

    #[test]
    fn a_paused_or_unreadable_one_covers_nothing() {
        for r in [json!({"start": "2027-01-05T03:00", "minutes": 60}), json!({"start": "soon", "enabled": true}), json!({})] {
            assert_eq!(Window::parse(&r).around(at("2027-01-05T03:10")), (None, None));
        }
    }

    #[test]
    fn it_covers_a_server_with_its_guests_and_tags() {
        let mut st = Monitor::default();
        for (id, parent, tags) in [("pve", "", ""), ("vm", "pve", ""), ("nas", "", "lab,prod"), ("web", "", "prod")] {
            st.hosts.insert(id.into(), Host::from_record(&json!({"id": id, "parent": parent, "tags": tags})));
        }
        st.windows = vec![window("2027-01-05T03:00", 60, "")];
        let mut new = cover(&mut st, at("2027-01-05T03:10")).0;
        new.sort();
        assert_eq!(new, ["nas", "pve", "vm"]);
        assert!(cover(&mut st, at("2027-01-05T03:20")).0.is_empty(), "told once");
        cover(&mut st, at("2027-01-05T05:00"));
        assert!(st.hosts.values().all(|h| !h.maintained));
    }
}
