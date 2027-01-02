//! The account of each server: its email and password in the system keychain (Keychain on
//! macOS, Credential Manager on Windows, Secret Service on Linux), and the session they open.
//!
//! The app signs in itself and puts the session cookie in the window's cookie store, so the
//! web pages open signed in and the home page reads both servers. The password never touches
//! the config file, the logs or a page other than the settings.
//!
//! The keychain, and what can go wrong with it:
//! - One item, `accounts`, holds every server's account: when the system asks the person
//!   (macOS does after an update whose signature changed), it asks once, not once per server.
//! - It is read once per launch, never on the main thread, and one read at a time: the lock is
//!   held while the system shows its prompt, so two threads never show two prompts.
//! - A refusal ("Deny"), a missing keychain service (Linux without one) or any other failure is
//!   kept until the person asks again (Retry, or Save in the settings): no new prompt every
//!   30 seconds. A keychain that is only locked for now (screen locked) is tried again later.
//! - A password the server refuses is not tried again until the settings change it: a stale
//!   password would otherwise lock the account out with the server's rate limit.

use crate::chrome::PAGE;
use crate::{i18n, Shared};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use tauri::webview::Cookie;
use tauri::{AppHandle, Manager, Url};

/// The keychain service: the app's identifier, so a build with another one (a test build made
/// with `cargo tauri dev --config '{"identifier":…}'`) keeps its own accounts.
static SERVICE: OnceLock<String> = OnceLock::new();

pub fn init(app: &AppHandle) {
    let _ = SERVICE.set(app.config().identifier.clone());
}
/// Only a person can give it, and the app signs in alone.
const CODE: &str = "This account asks for a code: save one without, such as a read-only account.";
/// The one keychain item: every account, keyed by server origin.
const ITEM: &str = "accounts";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Secret {
    email: String,
    password: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Vault {
    #[serde(default)]
    accounts: HashMap<String, Secret>,
}

enum Store {
    Unread,
    Open(HashMap<String, Secret>),
    /// Refused or unavailable: kept until `retry`.
    Shut(Problem),
}

static STORE: Mutex<Store> = Mutex::new(Store::Unread);
/// Origins whose saved account the server refused, and why.
static REFUSED: Mutex<Option<HashMap<String, Problem>>> = Mutex::new(None);
/// Each server's session cookie name, learnt at sign-in. Servers on one host share its cookies
/// (cookies ignore the port), so only this name says the session is this server's.
static NAMES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// A panic elsewhere must not leave the accounts unreadable for the rest of the launch.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn origin(base: &str) -> String {
    Url::parse(base).map(|u| u.origin().ascii_serialization()).unwrap_or_default()
}

/// Why the app cannot sign in to a server by itself.
#[derive(Clone, Debug, PartialEq)]
pub enum Problem {
    /// No account saved for this server.
    NoAccount,
    /// The server refused the saved password.
    Refused,
    /// The server wants a code after the password.
    Code,
    /// The settings name an account the keychain no longer holds (removed by hand, another computer).
    Missing,
    /// The keychain did not give it: an English message, with `{e}` for the detail.
    Keychain(&'static str, String),
}

impl Problem {
    pub fn code(&self) -> &'static str {
        match self {
            Problem::NoAccount => "no_account",
            Problem::Refused | Problem::Code => "refused",
            Problem::Missing => "missing",
            Problem::Keychain(..) => "keychain",
        }
    }

    pub fn say(&self, lang: &str) -> String {
        match self {
            Problem::NoAccount => i18n::t(lang, "No account saved.").into(),
            Problem::Refused => i18n::t(lang, "The saved password is refused: update it in the settings.").into(),
            Problem::Code => i18n::t(lang, CODE).into(),
            Problem::Missing => i18n::t(lang, "The password is no longer in the keychain: enter it again in the settings.").into(),
            Problem::Keychain(text, e) => i18n::t(lang, text).replace("{e}", e),
        }
    }
}

/// What a keychain error means for the person, and whether to try again by itself later.
fn explain(e: &keyring_core::Error) -> (Problem, bool) {
    let raw = format!("{e:?} {e}");
    let problem = |text| Problem::Keychain(text, e.to_string());
    // macOS: -128 the person chose Deny, -25293 a wrong keychain password, -25308 no prompt
    // can show now (the session is locked): only the last one passes by itself.
    if raw.contains("-128") || raw.contains("-25293") {
        (problem("Access to the keychain was refused."), false)
    } else if raw.contains("-25308") {
        (problem("The keychain is locked."), true)
    } else if raw.contains("org.freedesktop.secrets") || raw.contains("ServiceUnknown") {
        (problem("No keychain on this system: install GNOME Keyring or KWallet."), false)
    } else if matches!(e, keyring_core::Error::NoStorageAccess(_)) {
        (problem("The keychain is locked or unavailable."), true)
    } else {
        (problem("Keychain: {e}"), false)
    }
}

/// The system's keychain, connected to at each use: on Linux the one missing when the session
/// opens may start after the app.
fn keychain() -> keyring_core::Result<Arc<keyring_core::CredentialStore>> {
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new()?;
    #[cfg(windows)]
    let store = windows_native_keyring_store::Store::new()?;
    #[cfg(target_os = "linux")]
    let store = dbus_secret_service_keyring_store::Store::new()?;
    Ok(store)
}

fn entry() -> Result<keyring_core::Entry, Problem> {
    let service = SERVICE.get().map_or("fr.ngrt.nyx.desktop", String::as_str);
    keychain().and_then(|store| keyring_core::Entry::new_in_store(&store, service, ITEM)).map_err(|e| explain(&e).0)
}

/// Runs `f` on the saved accounts, reading the keychain first if this launch has not yet.
fn with_accounts<R>(f: impl FnOnce(&mut HashMap<String, Secret>) -> R) -> Result<R, Problem> {
    // Held through the read: a second caller waits for the first one's prompt.
    let mut store = lock(&STORE);
    if let Store::Unread = *store {
        *store = match entry()?.get_password() {
            // Unreadable text is no account; the next save writes a good one.
            Ok(text) => Store::Open(serde_json::from_str::<Vault>(&text).map(|v| v.accounts).unwrap_or_default()),
            Err(keyring_core::Error::NoEntry) => Store::Open(HashMap::new()),
            Err(e) => match explain(&e) {
                (p, true) => return Err(p),
                (p, false) => Store::Shut(p),
            },
        };
    }
    match &mut *store {
        Store::Open(accounts) => Ok(f(accounts)),
        Store::Shut(p) => Err(p.clone()),
        Store::Unread => unreachable!(),
    }
}

/// Writes every account at once; none left removes the item.
fn write(accounts: &HashMap<String, Secret>) -> Result<(), Problem> {
    let entry = entry()?;
    let done = if accounts.is_empty() {
        match entry.delete_credential() {
            Err(keyring_core::Error::NoEntry) => Ok(()),
            other => other,
        }
    } else {
        entry.set_password(&serde_json::to_string(&Vault { accounts: accounts.clone() }).unwrap())
    };
    done.map_err(|e| explain(&e).0)
}

/// Changes the accounts: written to the keychain first, kept in memory only once it is there.
fn change(edit: impl FnOnce(&mut HashMap<String, Secret>)) -> Result<(), Problem> {
    with_accounts(|accounts| {
        let mut next = accounts.clone();
        edit(&mut next);
        if next == *accounts {
            return Ok(());
        }
        write(&next)?;
        *accounts = next;
        Ok(())
    })?
}

/// The person asks again: a refused keychain is read again, refused passwords are tried again.
pub fn retry() {
    let mut store = lock(&STORE);
    if let Store::Shut(_) = *store {
        *store = Store::Unread;
    }
    drop(store);
    lock(&REFUSED).take();
}

/// Off the main thread: may show the system's prompt.
pub fn save(base: &str, email: &str, password: &str) -> Result<(), Problem> {
    retry();
    let key = origin(base);
    change(|a| {
        a.insert(key.clone(), Secret { email: email.into(), password: password.into() });
    })?;
    lock(&REFUSED).get_or_insert_with(HashMap::new).remove(&key);
    Ok(())
}

/// Off the main thread: may show the system's prompt.
pub fn forget(base: &str) -> Result<(), Problem> {
    retry();
    let key = origin(base);
    change(|a| {
        a.remove(&key);
    })
}

/// Signs in; the session cookie, ready for the cookie store.
pub fn login(agent: &ureq::Agent, base: &str, email: &str, password: &str) -> Result<Cookie<'static>, LoginError> {
    let body = serde_json::json!({ "email": email, "password": password });
    let res = match agent.post(format!("{base}/api/auth/login")).header("Accept", "application/json").send_json(&body) {
        Ok(res) => res,
        Err(ureq::Error::StatusCode(401)) => return Err(LoginError::Refused),
        Err(ureq::Error::StatusCode(428)) => return Err(LoginError::Code),
        Err(ureq::Error::StatusCode(429)) => return Err(LoginError::TooMany),
        Err(ureq::Error::StatusCode(code)) => return Err(LoginError::Other(format!("HTTP {code}"))),
        Err(e) => return Err(LoginError::Unreachable(e.to_string())),
    };
    let raw = res.headers().get("set-cookie").and_then(|v| v.to_str().ok()).ok_or(LoginError::Other("no session".into()))?;
    let mut cookie = Cookie::parse(raw.to_string()).map_err(|e| LoginError::Other(e.to_string()))?;
    // A cookie store wants the host; the server sets a host-only cookie on its own address.
    let url = Url::parse(base).map_err(|e| LoginError::Other(e.to_string()))?;
    cookie.set_domain(url.host_str().unwrap_or_default().to_string());
    cookie.set_path("/");
    // The server's own cookie is Strict, which WebKit leaves out when the app's home page opens
    // a server page (another site). Lax is sent then, and still never on a cross-site POST.
    cookie.set_same_site(tauri::webview::cookie::SameSite::Lax);
    Ok(cookie)
}

pub enum LoginError {
    Refused,
    /// The account asks for the code of an authenticator app, which only a person can give.
    Code,
    TooMany,
    Unreachable(String),
    Other(String),
}

impl LoginError {
    pub fn say(&self, lang: &str) -> String {
        match self {
            LoginError::Refused => i18n::t(lang, "Wrong email or password.").into(),
            LoginError::Code => i18n::t(lang, CODE).into(),
            LoginError::TooMany => i18n::t(lang, "Too many attempts: wait a minute.").into(),
            LoginError::Unreachable(e) => i18n::t(lang, "The server does not answer: {e}").replace("{e}", e),
            LoginError::Other(e) => e.clone(),
        }
    }
}

/// Why a read through the window's session failed.
#[derive(Debug)]
pub enum Fail {
    Account(Problem),
    Offline(String),
    /// The server answered with this error status: the request's fault, not the connection's.
    Http(u16),
    Other(String),
}

impl std::fmt::Display for Fail {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Fail::Account(p) => f.write_str(&p.say("en")),
            Fail::Offline(e) | Fail::Other(e) => f.write_str(e),
            Fail::Http(code) => write!(f, "HTTP {code}"),
        }
    }
}

impl std::error::Error for Fail {}

/// The session goes to the window; the Cookie header that carries it.
pub fn adopt(app: &AppHandle, base: &str, cookie: Cookie<'static>) -> String {
    let header = format!("{}={}", cookie.name(), cookie.value());
    lock(&NAMES).get_or_insert_with(HashMap::new).insert(origin(base), cookie.name().to_string());
    if let Some(page) = app.get_webview(PAGE) {
        if page.set_cookie(cookie).is_ok() {
            // The store takes it asynchronously: a page loaded before then would open signed out.
            for _ in 0..20 {
                if !session(app, base).is_empty() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
    header
}

/// Whether the settings name an account for this server.
pub fn named(app: &AppHandle, base: &str) -> bool {
    let cfg = app.state::<Shared>().get();
    [(&cfg.monitor, &cfg.monitor_email), (&cfg.manager, &cfg.manager_email)].iter().any(|(b, email)| origin(b) == origin(base) && !email.is_empty())
}

/// Signs in with the saved account and hands the session to the window. Off the main thread.
pub fn sign_in(app: &AppHandle, agent: &ureq::Agent, base: &str) -> Result<String, Fail> {
    let key = origin(base);
    if let Some(p) = lock(&REFUSED).as_ref().and_then(|r| r.get(&key)) {
        return Err(Fail::Account(p.clone()));
    }
    let secret = with_accounts(|a| a.get(&key).cloned()).map_err(Fail::Account)?;
    let Some(secret) = secret else {
        return Err(Fail::Account(if named(app, base) { Problem::Missing } else { Problem::NoAccount }));
    };
    match login(agent, base, &secret.email, &secret.password) {
        Ok(cookie) => Ok(adopt(app, base, cookie)),
        Err(e @ (LoginError::Refused | LoginError::Code)) => {
            let p = if matches!(e, LoginError::Code) { Problem::Code } else { Problem::Refused };
            lock(&REFUSED).get_or_insert_with(HashMap::new).insert(key, p.clone());
            Err(Fail::Account(p))
        }
        Err(LoginError::Unreachable(e)) => Err(Fail::Offline(e)),
        Err(e) => Err(Fail::Other(e.say("en"))),
    }
}

/// The window's cookies for this server's host, as a Cookie header, those named `only` alone
/// if given. Not `cookies_for_url`: it matches by domain name, so it finds nothing for a server
/// addressed by IP (`http://192.168.1.10:8081`), the usual case in a homelab.
fn host_cookies(app: &AppHandle, base: &str, only: Option<&str>) -> String {
    let (Some(page), Ok(url)) = (app.get_webview(PAGE), Url::parse(base)) else { return String::new() };
    let host = url.host_str().unwrap_or_default().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    page.cookies()
        .map(|list| {
            list.iter()
                .filter(|c| c.domain().is_some_and(|d| d.trim_start_matches('.').trim_start_matches('[').trim_end_matches(']').eq_ignore_ascii_case(&host)))
                .filter(|c| only.is_none_or(|n| c.name() == n))
                .map(|c| format!("{}={}", c.name(), c.value()))
                .collect::<Vec<_>>()
                .join("; ")
        })
        .unwrap_or_default()
}

/// This server's session in the window, as a Cookie header; empty when the app has not signed
/// in to it during this launch (a cookie left from before may belong to the other server).
pub fn session(app: &AppHandle, base: &str) -> String {
    let Some(name) = lock(&NAMES).as_ref().and_then(|m| m.get(&origin(base)).cloned()) else { return String::new() };
    host_cookies(app, base, Some(&name))
}

/// Every cookie the window holds for this server's host: what its pages send.
pub fn cookies(app: &AppHandle, base: &str) -> String {
    host_cookies(app, base, None)
}

/// A GET with the window's session, signing in again with the saved account when the session
/// is missing or refused. Off the main thread: WebView2 deadlocks when cookies are read from a
/// handler.
/// Signs in once when several reads find the session missing or expired at the same time:
/// the others take the session it made, and the server's rate limit is not hit.
fn fresh_session(app: &AppHandle, agent: &ureq::Agent, base: &str, stale: &str) -> Result<String, Fail> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let now = session(app, base);
    if !now.is_empty() && now != stale {
        return Ok(now);
    }
    sign_in(app, agent, base)
}

pub fn get(app: &AppHandle, agent: &ureq::Agent, base: &str, path: &str) -> Result<serde_json::Value, Fail> {
    let call = |cookie: &str| agent.get(format!("{base}{path}")).header("Cookie", cookie).header("Accept", "application/json").call();
    let mut cookie = session(app, base);
    if cookie.is_empty() {
        cookie = fresh_session(app, agent, base, "")?;
    }
    let res = match call(&cookie) {
        Err(ureq::Error::StatusCode(401)) => call(&fresh_session(app, agent, base, &cookie)?),
        other => other,
    };
    match res {
        Ok(mut res) => res.body_mut().read_json().map_err(|e| Fail::Other(e.to_string())),
        Err(ureq::Error::StatusCode(code)) => Err(Fail::Http(code)),
        Err(e) => Err(Fail::Offline(e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_errors_say_what_to_do_and_only_a_lock_is_retried() {
        let denied = keyring_core::Error::PlatformFailure("Error { code: -128, message: \"User canceled the operation.\" }".into());
        assert!(matches!(explain(&denied), (Problem::Keychain("Access to the keychain was refused.", _), false)));
        let locked = keyring_core::Error::PlatformFailure("Error { code: -25308 }".into());
        assert!(explain(&locked).1);
        let none = keyring_core::Error::PlatformFailure("org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.secrets was not provided".into());
        assert!(matches!(explain(&none), (Problem::Keychain("No keychain on this system: install GNOME Keyring or KWallet.", _), false)));
        let other = keyring_core::Error::Invalid("service".into(), "empty".into());
        assert_eq!(explain(&other).0.say("fr"), format!("Trousseau : {other}"));
    }

    #[test]
    fn every_account_is_one_item_keyed_by_origin() {
        let mut v = Vault::default();
        v.accounts.insert(origin("http://nas:8081/"), Secret { email: "a@b".into(), password: "p\"w".into() });
        let text = serde_json::to_string(&v).unwrap();
        let back: Vault = serde_json::from_str(&text).unwrap();
        assert_eq!(back.accounts["http://nas:8081"].password, "p\"w");
        // An item written by hand, or damaged, reads as no account rather than an error.
        assert!(serde_json::from_str::<Vault>("{}").unwrap().accounts.is_empty());
    }

    /// The item is written first by the system's own tool, as versions with keyring 3 left it.
    #[test]
    #[ignore = "needs a keychain with that item: run by the CI"]
    fn an_item_saved_before_is_read_changed_and_removed() {
        SERVICE.set("fr.ngrt.nyx.keychain-test".into()).unwrap();
        let read = || entry().unwrap().get_password();
        assert_eq!(read().unwrap(), "saved-before");
        entry().unwrap().set_password("{\"é\": \"p\\\"w\"}").unwrap();
        assert_eq!(read().unwrap(), "{\"é\": \"p\\\"w\"}");
        entry().unwrap().delete_credential().unwrap();
        assert!(matches!(read(), Err(keyring_core::Error::NoEntry)));
    }
}
