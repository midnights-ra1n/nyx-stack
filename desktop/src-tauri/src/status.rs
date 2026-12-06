//! Each server's state, for the sidebar, the home page and the offline page: online (signed
//! in), signed out, or offline. A light look every 20 seconds at `/api/auth/status`, which
//! answers without a session and says whether the window's one is valid.
//!
//! The look signs in with the saved account once per launch, the first time the server answers;
//! after that, a person who signed out in a page stays signed out. The sidebar's Reconnect
//! signs in again, and so does opening a page with a saved account. A server that
//! does not answer gets the bundled offline page, which looks again every few seconds.

use crate::{account, address, Shared};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};


const EVERY: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Not looked at yet.
    Unknown,
    Online,
    SignedOut,
    Offline,
}

static STATES: Mutex<Option<HashMap<&'static str, State>>> = Mutex::new(None);
static TRIED: Mutex<Option<HashSet<&'static str>>> = Mutex::new(None);

fn first_try(which: &'static str) -> bool {
    TRIED.lock().unwrap().get_or_insert_with(HashSet::new).insert(which)
}

fn forget_try(which: &'static str) {
    TRIED.lock().unwrap().get_or_insert_with(HashSet::new).remove(which);
}

pub fn get(which: &str) -> State {
    STATES.lock().unwrap().as_ref().and_then(|m| m.get(which).copied()).unwrap_or(State::Unknown)
}

/// A server that no longer answers once the request is sent is down, as is one behind a proxy
/// that says so (502 to 504); any other answer means it is up.
fn read(answer: Result<serde_json::Value, ureq::Error>) -> State {
    match answer {
        Ok(v) if v["authenticated"] == true => State::Online,
        Ok(_) => State::SignedOut,
        Err(ureq::Error::StatusCode(502..=504)) => State::Offline,
        Err(ureq::Error::StatusCode(_)) => State::SignedOut,
        Err(_) => State::Offline,
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(5))).build().into()
}

/// Looks at one server now, and tells the sidebar if its state changed. Off the main thread.
pub fn check(app: &AppHandle, which: &'static str) -> State {
    let Some(base) = address(&app.state::<Shared>().get(), which).map(|u| u.origin().ascii_serialization()) else { return State::Unknown };
    let answer = agent()
        .get(format!("{base}/api/auth/status"))
        .header("Cookie", &account::cookies(app, &base))
        .header("Accept", "application/json")
        .call()
        .and_then(|mut r| r.body_mut().read_json::<serde_json::Value>());
    let mut state = read(answer);
    // Once per launch, as soon as the server answers: the saved account signs in by itself.
    // Not again after that, so a person who signs out in a page stays signed out.
    if state == State::SignedOut && account::named(app, &base) && first_try(which) {
        match account::sign_in(app, &agent(), &base) {
            Ok(_) => state = State::Online,
            Err(account::Fail::Offline(_)) => forget_try(which),
            Err(_) => {}
        }
    }
    set(app, which, state);
    state
}

/// Records a state; a change shows in the sidebar.
pub fn set(app: &AppHandle, which: &'static str, state: State) {
    let before = STATES.lock().unwrap().get_or_insert_with(HashMap::new).insert(which, state);
    if before != Some(state) {
        crate::push_sidebar(app);
    }
}

/// The page the offline page of `which` stands for, a path of that server only.
pub fn offline_target(url: &Url, which: &str) -> Option<String> {
    if !crate::is_local(url) || url.path() != "/offline.html" {
        return None;
    }
    let q: HashMap<_, _> = url.query_pairs().collect();
    (q.get("which").map(|w| w.as_ref()) == Some(which))
        .then(|| q.get("to").map(|t| t.to_string()).filter(|t| crate::server_path(&format!("{which}:{t}")).is_some()).unwrap_or("/".into()))
}

/// Every configured server, now and then every 20 seconds.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        for which in ["monitor", "manager"] {
            check(&app, which);
        }
        std::thread::sleep(EVERY);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_make_states() {
        assert_eq!(read(Ok(serde_json::json!({ "authenticated": true }))), State::Online);
        assert_eq!(read(Ok(serde_json::json!({ "authenticated": false }))), State::SignedOut);
        assert_eq!(read(Err(ureq::Error::StatusCode(502))), State::Offline);
        assert_eq!(read(Err(ureq::Error::StatusCode(404))), State::SignedOut);
        assert_eq!(read(Err(ureq::Error::ConnectionFailed)), State::Offline);
    }

    #[test]
    fn the_offline_page_waits_for_its_own_server_only() {
        let page = Url::parse("tauri://localhost/offline.html?which=manager&to=%2Fhardware%2Fx").unwrap();
        assert_eq!(offline_target(&page, "manager").as_deref(), Some("/hardware/x"));
        assert_eq!(offline_target(&page, "monitor"), None);
        let elsewhere = Url::parse("https://evil.example/offline.html?which=manager&to=/").unwrap();
        assert_eq!(offline_target(&elsewhere, "manager"), None);
        let odd = Url::parse("tauri://localhost/offline.html?which=manager&to=https://evil.example").unwrap();
        assert_eq!(offline_target(&odd, "manager").as_deref(), Some("/"));
    }
}
