//! Relays the servers' notification events as native notifications.
//!
//! Every event the notification engine records (state changes, updates, SMART, temperature,
//! task and deployment reminders) lands in `notif_events`, which the monitor and the manager
//! both serve at `/api/c/notif_events`. This thread reads it with the session the window
//! already holds, so there is no second sign-in and no token to keep.
//!
//! Texts are translated into the app's language with the server's own table, and a click
//! on a notification opens the page it is about.

use crate::{i18n, Config, Shared};
use notify_rust::{Notification, NotificationResponse};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};

const EVERY: Duration = Duration::from_secs(30);
/// Past this many events in one poll, one summary instead of a burst.
const BURST: usize = 3;

#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Event {
    pub id: String,
    pub created: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub message: String,
    pub severity: String,
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    items: Vec<Event>,
}

/// The coloured dot of a severity, as in the server's messages.
fn dot(severity: &str) -> &'static str {
    match severity {
        "crit" => "🔴",
        "warn" => "🟠",
        "ok" => "🟢",
        _ => "🔵",
    }
}

fn rank(severity: &str) -> u8 {
    match severity {
        "crit" => 2,
        "warn" => 1,
        _ => 0,
    }
}

/// The events of a poll that were not told yet, oldest first. A server's first poll only sets
/// its mark, so starting the app does not replay the past. `seen` is shared by both servers:
/// on one nyx-db they read the same events. PocketBase dates sort as text.
pub fn fresh(items: Vec<Event>, mark: &mut Option<String>, seen: &mut HashSet<String>, min: &str) -> Vec<Event> {
    let first = mark.is_none();
    let since = mark.take().unwrap_or_default();
    let newer: Vec<Event> = items.into_iter().filter(|e| e.created > since).collect();
    *mark = Some(newer.iter().map(|e| e.created.clone()).max().unwrap_or(since));
    let mut out: Vec<Event> = newer.into_iter().filter(|e| seen.insert(e.id.clone())).collect();
    if first {
        return Vec::new();
    }
    out.retain(|e| rank(&e.severity) >= rank(min));
    out.reverse();
    out
}

/// A GET on a server with the window's session, signing in with the saved account if needed.
pub fn session_get(app: &AppHandle, agent: &ureq::Agent, base: &str, path: &str) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    Ok(crate::account::get(app, agent, base, path)?)
}

fn poll(app: &AppHandle, agent: &ureq::Agent, base: &str) -> Result<Vec<Event>, Box<dyn std::error::Error>> {
    let page: Page = serde_json::from_value(session_get(app, agent, base, "/api/c/notif_events?sort=-created&perPage=20")?)?;
    Ok(page.items)
}

/// The page a click opens: work items on the manager, updates and alerts on the monitor.
/// `None` (Tempo, or a server that is not set) only brings the window forward.
pub fn page(cfg: &Config, kind: &str) -> Option<Url> {
    let (base, path) = match kind {
        "task" => (&cfg.manager, "/work"),
        "update" => (&cfg.monitor, "/updates"),
        "tempo" => return None,
        _ => (&cfg.monitor, "/alerts"),
    };
    Url::parse(&format!("{base}{path}")).ok()
}

/// A native notification; a click on it runs `on_click`.
pub fn tell(app: &AppHandle, lang: &str, title: &str, body: &str, on_click: impl FnOnce(&AppHandle) + Send + 'static) {
    let mut n = Notification::new();
    n.appname("Nyx").summary(title).body(body);
    // On Linux a click on the body runs the action named `default`.
    #[cfg(all(unix, not(target_os = "macos")))]
    n.action("default", i18n::t(lang, "Open"));
    // The installers register this id with the Start menu shortcut; a debug build has none,
    // and notify-rust then borrows PowerShell's.
    #[cfg(windows)]
    if !cfg!(debug_assertions) {
        n.app_id(&app.config().identifier);
    }
    let _ = lang; // Only the Linux action label needs it.
    let app = app.clone();
    // shortcut: one parked thread per notification until it is clicked or dismissed; fine at
    // a few a day, switch to a single listener if notifications ever come by the hundred.
    std::thread::spawn(move || match n.show() {
        Ok(handle) => {
            let _ = handle.wait_for_response(|r: &NotificationResponse| {
                if r.is_default_action() {
                    on_click(&app);
                }
            });
        }
        Err(e) => eprintln!("cannot show a notification: {e}"),
    });
}

fn show(app: &AppHandle, cfg: &Config, events: &[Event]) {
    let lang = i18n::resolve(&cfg.lang);
    if events.len() <= BURST {
        for e in events {
            let url = page(cfg, &e.kind);
            let title = format!("{} {}", dot(&e.severity), i18n::event(lang, &e.title));
            tell(app, lang, &title, &i18n::event(lang, &e.message), move |app| crate::open_page(app, url));
        }
        return;
    }
    let titles = events.iter().rev().take(BURST).map(|e| format!("{} {}", dot(&e.severity), i18n::event(lang, &e.title))).collect::<Vec<_>>().join("\n");
    let title = i18n::t(lang, "Nyx: {n} new events").replace("{n}", &events.len().to_string());
    let url = events.last().and_then(|e| page(cfg, &e.kind));
    tell(app, lang, &title, &titles, move |app| crate::open_page(app, url));
}

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).build().into();
        let mut marks: HashMap<String, Option<String>> = HashMap::new();
        let mut seen = HashSet::new();
        loop {
            let cfg = app.state::<Shared>().get();
            if !cfg.notify {
                // Turned back on later: start from that moment, not from where it stopped.
                marks.clear();
            }
            for base in [&cfg.monitor, &cfg.manager].into_iter().filter(|b| cfg.notify && !b.is_empty()) {
                // A failed poll (signed out, server down) keeps the mark: nothing is lost or replayed.
                if let Ok(items) = poll(&app, &agent, base) {
                    let mark = marks.entry(base.clone()).or_default();
                    show(&app, &cfg, &fresh(items, mark, &mut seen, &cfg.min_severity));
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: &str, created: &str, severity: &str) -> Event {
        Event { id: id.into(), created: created.into(), severity: severity.into(), ..Default::default() }
    }

    #[test]
    fn first_poll_is_silent_then_only_newer_events_count() {
        let (mut mark, mut seen) = (None, HashSet::new());
        let old = vec![ev("a", "2026-12-05 10:00:00.000Z", "crit")];
        assert!(fresh(old.clone(), &mut mark, &mut seen, "info").is_empty());
        assert_eq!(mark.as_deref(), Some("2026-12-05 10:00:00.000Z"));
        // Newest first, as the server sorts them; told oldest first.
        let polled = vec![ev("c", "2026-12-05 10:02:00.000Z", "warn"), ev("b", "2026-12-05 10:01:00.000Z", "crit"), old[0].clone()];
        let ids: Vec<_> = fresh(polled.clone(), &mut mark, &mut seen, "info").into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["b", "c"]);
        assert!(fresh(polled, &mut mark, &mut seen, "info").is_empty());
    }

    #[test]
    fn a_click_opens_the_page_of_the_event() {
        let cfg = Config { monitor: "http://nas:8081".into(), manager: "http://nas:8082".into(), ..Default::default() };
        assert_eq!(page(&cfg, "task").unwrap().as_str(), "http://nas:8082/work");
        assert_eq!(page(&cfg, "update").unwrap().as_str(), "http://nas:8081/updates");
        assert_eq!(page(&cfg, "smart").unwrap().as_str(), "http://nas:8081/alerts");
        assert_eq!(page(&cfg, "tempo"), None);
        let monitor_only = Config { manager: String::new(), ..cfg };
        assert_eq!(page(&monitor_only, "task"), None);
    }

    #[test]
    fn severity_floor_and_shared_database_dedupe() {
        let mut seen = HashSet::new();
        let (mut monitor, mut manager) = (Some(String::new()), Some(String::new()));
        let items = vec![ev("x", "2026-12-05 10:00:00.000Z", "ok"), ev("y", "2026-12-05 10:00:01.000Z", "warn")];
        let told: Vec<_> = fresh(items.clone(), &mut monitor, &mut seen, "warn").into_iter().map(|e| e.id).collect();
        assert_eq!(told, ["y"]);
        // The manager on the same nyx-db reads the same rows: nothing twice, but its mark moves.
        assert!(fresh(items, &mut manager, &mut seen, "info").is_empty());
        assert_eq!(manager.as_deref(), Some("2026-12-05 10:00:01.000Z"));
    }
}
