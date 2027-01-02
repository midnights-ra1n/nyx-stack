//! Accounts and their roles, dashboard sessions (stateless signed cookie) and passkeys.

use crate::{audit, random_hex, totp, ApiError, ApiResult, Core};
use axum::{
    body::to_bytes,
    extract::{FromRequestParts, Path, Request, State},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
    Extension, Json, Router,
};
use nyx_proto::{sign, verify};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use webauthn_rs::prelude::*;

const SESSION_S: u64 = 7 * 86400;
const MAX_FAILS: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(60);
/// No address is longer, and the limiter keeps in memory what it is given.
const MAX_EMAIL: usize = 254;
const FLOW_TTL: Duration = Duration::from_secs(300);
/// How long a role is trusted without asking the database: what a change made on the other
/// server of a shared database, or straight in the database, takes to count here.
const ACCOUNT_TTL: Duration = Duration::from_secs(30);
/// Settings without a secret, which pages need to show things as they were set.
const PLAIN_SETTINGS: &[&str] = &["/api/settings/thresholds", "/api/settings/maintenance", "/api/settings/reminders", "/api/settings/charts", "/api/settings/map_layout", "/api/settings/monitor_dashboard", "/api/settings/dashboard", "/api/settings/costs"];
/// Requests with a body that only compute an answer.
const READS_BY_POST: &[&str] = &["/api/ipam/simulate", "/api/notify/translate"];
/// Room for a backup with its metrics history.
const SETUP_BODY: usize = 512 << 20;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Authenticated user id, and how: extracting it is what protects a route. A browser
/// session or an [API token](tokens), whose scope the extractor already enforced.
/// The flag is set for an account that may only read: the extractor refused it the rest.
#[derive(Clone)]
pub struct Session(pub String, pub Via, pub bool);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Via {
    Cookie,
    Token,
}

/// An administrator signed in with a browser, not an API token. For what hands out secrets or
/// credentials: tokens, keys, backups and accounts.
pub struct Person(pub String);

/// Anyone signed in with a browser, whatever their role, for what is their own: the password
/// and the passkeys.
pub struct Me(pub String);

const NOT_A_TOKEN: &str = "an API token cannot do this: sign in to the web interface";
const READ_ONLY: &str = "this account can only read";

#[derive(Clone)]
pub struct Account {
    pub email: String,
    pub viewer: bool,
    /// Sessions opened before this are over: the password changed since.
    since: u64,
}

/// `{user: epoch}` in the settings: when each account's password last changed.
const SESSIONS_SINCE: &str = "sessions_since";

/// Signs an account out everywhere, for a new password. Entries older than a session can last
/// no longer matter.
pub(crate) async fn end_sessions(core: &Core, uid: &str) -> anyhow::Result<()> {
    /// All accounts share one setting: two at once would forget one of them.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let now = now();
    let mut all = core.pb.setting(SESSIONS_SINCE).await?.and_then(|v| v.as_object().cloned()).unwrap_or_default();
    all.retain(|_, t| t.as_u64().is_some_and(|t| t + SESSION_S > now));
    all.insert(uid.into(), now.into());
    core.pb.set_setting(SESSIONS_SINCE, &Value::Object(all)).await?;
    core.accounts.lock().unwrap().0.remove(uid);
    Ok(())
}

/// Accounts lately seen, so that a page with twenty requests asks the database once.
#[derive(Default)]
pub struct Accounts(HashMap<String, (Option<Account>, Instant)>);

/// `None` for an account that was deleted: its sessions and tokens end with it.
pub async fn account(core: &Core, uid: &str) -> anyhow::Result<Option<Account>> {
    if let Some((a, _)) = core.accounts.lock().unwrap().0.get(uid).filter(|(_, t)| t.elapsed() < ACCOUNT_TTL) {
        return Ok(a.clone());
    }
    let row = core.pb.first("users", &format!("id = {}", crate::pb_quote(uid))).await?;
    // Any role but the two known ones only reads.
    let since = core.pb.setting(SESSIONS_SINCE).await?.map_or(0, |v| v[uid].as_u64().unwrap_or(0));
    let found = row.map(|r| Account { email: r["email"].as_str().unwrap_or_default().into(), viewer: !matches!(r["role"].as_str(), None | Some("" | "admin")), since });
    let mut seen = core.accounts.lock().unwrap();
    seen.0.retain(|_, (_, t)| t.elapsed() < ACCOUNT_TTL);
    seen.0.insert(uid.into(), (found.clone(), Instant::now()));
    Ok(found)
}

fn reads(method: &Method, path: &str) -> bool {
    matches!(*method, Method::GET | Method::HEAD) || (*method == Method::POST && READS_BY_POST.contains(&path))
}

/// The account of a session cookie that is still good.
async fn cookie_account(core: &Core, headers: &HeaderMap) -> anyhow::Result<Option<(String, Account)>> {
    let Some((uid, opened)) = cookie_value(headers, &cookie_name(&core.secret)).and_then(|v| decode(&core.secret, v, now())) else { return Ok(None) };
    Ok(account(core, &uid).await?.filter(|a| opened >= a.since).map(|a| (uid, a)))
}

/// Whether the browser says another site or another app of the same domain sent this. Our
/// cookie is `SameSite=Strict`, which lets `other.home.lan` act on `nyx.home.lan`, and other
/// ports of one address. Browsers only send the header to HTTPS addresses and to localhost.
fn foreign(method: &Method, headers: &HeaderMap) -> bool {
    !matches!(*method, Method::GET | Method::HEAD) && headers.get("sec-fetch-site").is_some_and(|v| v == "cross-site" || v == "same-site")
}

/// Who a request comes from and whether they may only read, before any check of the latter.
async fn identify(parts: &Parts) -> Result<Session, ApiError> {
    let core = parts.extensions.get::<Arc<Core>>().ok_or_else(|| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "core missing"))?;
    let signed_out = || ApiError::new(StatusCode::UNAUTHORIZED, "login required");
    let (uid, account, via) = match crate::tokens::bearer(&parts.headers) {
        Some(token) => {
            let uid = crate::tokens::check(core, token, &parts.method).await?;
            let account = account(core, &uid).await?.ok_or_else(signed_out)?;
            (uid, account, Via::Token)
        }
        None => {
            if foreign(&parts.method, &parts.headers) {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "this request came from another site"));
            }
            let (uid, account) = cookie_account(core, &parts.headers).await?.ok_or_else(signed_out)?;
            (uid, account, Via::Cookie)
        }
    };
    if let Some(trail) = parts.extensions.get::<audit::Trail>() {
        trail.who(&uid, via);
    }
    Ok(Session(uid, via, account.viewer))
}

impl<S: Send + Sync> FromRequestParts<S> for Me {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, ApiError> {
        match identify(parts).await? {
            Session(uid, Via::Cookie, _) => Ok(Me(uid)),
            _ => Err(ApiError::new(StatusCode::FORBIDDEN, NOT_A_TOKEN)),
        }
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Person {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        match Session::from_request_parts(parts, state).await? {
            Session(_, Via::Token, _) => Err(ApiError::new(StatusCode::FORBIDDEN, NOT_A_TOKEN)),
            Session(_, _, true) if !PLAIN_SETTINGS.contains(&parts.uri.path()) => Err(ApiError::new(StatusCode::FORBIDDEN, READ_ONLY)),
            Session(uid, ..) => Ok(Person(uid)),
        }
    }
}

fn encode(secret: &str, uid: &str, exp: u64) -> String {
    format!("{uid}.{exp}.{}", sign(secret, exp, uid.as_bytes()))
}

/// The user id and when the session was opened.
fn decode(secret: &str, value: &str, now: u64) -> Option<(String, u64)> {
    let mut p = value.splitn(3, '.');
    let (uid, exp, sig) = (p.next()?, p.next()?.parse::<u64>().ok()?, p.next()?);
    (exp > now && verify(secret, exp, uid.as_bytes(), sig)).then(|| (uid.to_string(), exp.saturating_sub(SESSION_S)))
}

/// Named after this install's secret: browsers share cookies between ports of one host, so a
/// fixed name let the other server, or an earlier install there, clobber or shadow the session.
/// A shared database shares the secret, hence the name, and its sessions stay valid on both.
fn cookie_name(secret: &str) -> String {
    format!("nyx_session_{}", &sign(secret, 0, b"cookie")[..8])
}

fn cookie_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(header::COOKIE)?.to_str().ok()?.split(';').find_map(|c| c.trim().strip_prefix(name)?.strip_prefix('='))
}

impl<S: Send + Sync> FromRequestParts<S> for Session {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, ApiError> {
        let session = identify(parts).await?;
        if session.2 && !reads(&parts.method, parts.uri.path()) {
            return Err(ApiError::new(StatusCode::FORBIDDEN, READ_ONLY));
        }
        Ok(session)
    }
}

/// Middleware making [`Core`] reachable from the [`Session`] extractor, and keeping the audit log.
pub async fn inject(State(core): State<Arc<Core>>, mut req: Request, next: Next) -> Response {
    req.extensions_mut().insert(core.clone());
    let Some(action) = audit::action(&req) else { return next.run(req).await };
    let trail = audit::Trail::default();
    req.extensions_mut().insert(trail.clone());
    let res = next.run(req).await;
    if res.status().is_success() {
        // The answer does not wait for the log.
        tokio::spawn(async move { audit::finish(&core, trail, action).await });
    }
    res
}

/// `Secure` follows the page the browser is on, not the public URL: a browser silently drops a
/// `Secure` cookie on plain HTTP, which sent people opening `http://IP:port` back to the sign-in page.
pub(crate) fn session_cookie(core: &Core, headers: &HeaderMap, uid: &str) -> String {
    let https = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()).map_or(core.https_enabled(), |o| o.starts_with("https://"));
    let secure = if https { "; Secure" } else { "" };
    format!("{}={}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_S}{secure}", cookie_name(&core.secret), encode(&core.secret, uid, now() + SESSION_S))
}

fn logged_in(core: &Core, headers: &HeaderMap, user: &Value) -> Response {
    let uid = user["id"].as_str().unwrap_or_default();
    ([(header::SET_COOKIE, session_cookie(core, headers, uid))], Json(json!({"email": user["email"]}))).into_response()
}

/// Per-identity failure counter, in memory on purpose: a restart forgives.
#[derive(Default)]
pub struct Limiter(HashMap<String, (u32, Instant)>);

impl Limiter {
    /// Counts an attempt before it is checked, so that many sent at once all count. False
    /// when there were too many.
    pub(crate) fn attempt(&mut self, id: &str) -> bool {
        self.0.retain(|_, (_, t)| t.elapsed() < LOCKOUT);
        let e = self.0.entry(id.to_lowercase()).or_insert((0, Instant::now()));
        if e.0 >= MAX_FAILS {
            return false;
        }
        *e = (e.0 + 1, Instant::now());
        true
    }
    pub(crate) fn succeeded(&mut self, id: &str) {
        self.0.remove(&id.to_lowercase());
    }
    /// Takes back one attempt, and no more: the others still count.
    fn undo(&mut self, id: &str) {
        if let Some(e) = self.0.get_mut(&id.to_lowercase()) {
            e.0 = e.0.saturating_sub(1);
        }
    }
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
    /// Of the authenticator app, or a recovery code, for an account that asks for one.
    #[serde(default)]
    code: String,
}

async fn has_users(core: &Core) -> anyhow::Result<bool> {
    Ok(core.pb.first("users", "").await?.is_some())
}

async fn status(State(core): State<Arc<Core>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let me = cookie_account(&core, &headers).await?.map(|(_, a)| a);
    let admin = me.as_ref().is_some_and(|a| !a.viewer);
    Ok(Json(json!({
        "needs_setup": !has_users(&core).await?,
        "authenticated": me.is_some(),
        "passkeys": core.webauthn.is_some(),
        "https": core.https_enabled(),
        "public_url": core.env.public_url,
        "shared_database": core.shared,
        "email": me.as_ref().map(|a| &a.email),
        "role": me.as_ref().map(|a| if a.viewer { "viewer" } else { "admin" }),
        // The link carries the key in its fragment, which browsers never send anywhere.
        "relay": core.env.relay_url.as_ref().map(|url| json!({
            "url": url,
            "connected": crate::relay::connected(),
            "link": Some(()).filter(|()| admin).and(core.env.relay_key.as_ref()).map(|k| format!("{url}/#relay={k}")),
        })),
    })))
}

#[derive(Deserialize)]
struct Setup {
    email: String,
    password: String,
    /// A file from `/api/backup`, restored before the account is created.
    backup: Option<Value>,
}

/// One first account at a time.
static SETUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Reads the body itself: only a server without accounts accepts one this large.
async fn setup(State(core): State<Arc<Core>>, req: Request) -> ApiResult<Response> {
    let done = || ApiError::new(StatusCode::CONFLICT, "already set up");
    if has_users(&core).await? {
        return Err(done());
    }
    let headers = req.headers().clone();
    let body = to_bytes(req.into_body(), SETUP_BODY).await.map_err(|_| ApiError::bad_request("request too large"))?;
    let c: Setup = serde_json::from_slice(&body).map_err(|e| ApiError::bad_request(e.to_string()))?;
    drop(body);
    if c.password.len() < 10 {
        return Err(ApiError::bad_request("password must be at least 10 characters"));
    }
    // Asked again: a body can be sent slowly enough for the owner to finish before it does.
    let _one = SETUP.lock().await;
    if has_users(&core).await? {
        return Err(done());
    }
    if let Some(backup) = &c.backup {
        crate::backup::restore(&core.pb, backup).await?;
    }
    let body = json!({"email": c.email, "password": c.password, "passwordConfirm": c.password, "verified": true});
    let user = core.pb.create("users", &body).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    if c.backup.is_some() {
        crate::backup::adopt_credentials(&core.pb, user["id"].as_str().unwrap_or_default()).await?;
        // Roles keep hosts, probes and settings in memory: a fresh start loads the restored ones.
        core.restart.notify_one();
    }
    Ok(logged_in(&core, &headers, &user))
}

async fn login(State(core): State<Arc<Core>>, headers: HeaderMap, Json(c): Json<Credentials>) -> ApiResult<Response> {
    if c.email.len() > MAX_EMAIL {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "invalid email or password"));
    }
    if !core.limiter.lock().unwrap().attempt(&c.email) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute"));
    }
    match core.pb.user_login(&c.email, &c.password).await {
        Ok(user) => {
            if let Err(e) = totp::pass(&core, user["id"].as_str().unwrap_or_default(), &c.code).await {
                match e.0 {
                    // An app that signs in on its own and knows no code must not lock its owner out.
                    StatusCode::PRECONDITION_REQUIRED => core.limiter.lock().unwrap().undo(&c.email),
                    _ => audit::write(&core, &c.email, "web", "login failed", "", "code").await,
                }
                return Err(e);
            }
            core.limiter.lock().unwrap().succeeded(&c.email);
            audit::write(&core, &c.email, "web", "login", "", "password").await;
            Ok(logged_in(&core, &headers, &user))
        }
        Err(_) => {
            // Only for an account that exists: made-up ones would let anyone fill the log.
            if core.pb.first("users", &format!("email = {}", crate::pb_quote(&c.email))).await.is_ok_and(|u| u.is_some()) {
                audit::write(&core, &c.email, "web", "login failed", "", "").await;
            }
            Err(ApiError::new(StatusCode::UNAUTHORIZED, "invalid email or password"))
        }
    }
}

async fn logout(State(core): State<Arc<Core>>) -> impl IntoResponse {
    ([(header::SET_COOKIE, format!("{}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", cookie_name(&core.secret)))], Json(Value::Null))
}

#[derive(Deserialize)]
struct PasswordChange {
    current: String,
    password: String,
}

/// Signs out every other browser of the account; this one gets a new session.
async fn change_password(session: Me, State(core): State<Arc<Core>>, headers: HeaderMap, Json(b): Json<PasswordChange>) -> ApiResult<Response> {
    if b.password.len() < 10 {
        return Err(ApiError::bad_request("password must be at least 10 characters"));
    }
    if !core.limiter.lock().unwrap().attempt(&session.0) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute"));
    }
    let user = core.pb.get("users", &session.0).await?;
    // 400, not 401: the session is fine, and the UI treats 401 as being signed out.
    if core.pb.user_login(user["email"].as_str().unwrap_or_default(), &b.current).await.is_err() {
        return Err(ApiError::bad_request("the current password is wrong"));
    }
    core.pb.update("users", &session.0, &json!({"password": b.password, "passwordConfirm": b.password})).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    core.limiter.lock().unwrap().succeeded(&session.0);
    end_sessions(&core, &session.0).await?;
    Ok(([(header::SET_COOKIE, session_cookie(&core, &headers, &session.0))], Json(Value::Null)).into_response())
}

// Accounts ---------------------------------------------------------------------

async fn accounts(Person(uid): Person, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let rows = core.pb.list("users", "", "email").await?;
    Ok(Json(json!(rows.iter().map(|u| json!({"id": u["id"], "email": u["email"], "role": if u["role"] == "viewer" { "viewer" } else { "admin" }, "created": u["created"], "me": u["id"] == uid, "totp": totp::of(u).is_some()})).collect::<Vec<_>>())))
}

#[derive(Deserialize)]
struct NewAccount {
    email: String,
    password: String,
    role: String,
}

fn role(name: &str) -> ApiResult<&str> {
    if ["admin", "viewer"].contains(&name) { Ok(name) } else { Err(ApiError::bad_request("role is admin or viewer")) }
}

async fn add_account(_: Person, State(core): State<Arc<Core>>, Extension(trail): Extension<audit::Trail>, Json(b): Json<NewAccount>) -> ApiResult<Json<Value>> {
    if b.password.len() < 10 {
        return Err(ApiError::bad_request("password must be at least 10 characters"));
    }
    let body = json!({"email": b.email.trim(), "password": b.password, "passwordConfirm": b.password, "verified": true, "role": role(&b.role)?});
    let user = core.pb.create("users", &body).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    trail.note(b.email.trim(), b.role);
    Ok(Json(json!({"id": user["id"]})))
}

#[derive(Deserialize)]
struct AccountPatch {
    role: Option<String>,
    /// A new one, for someone who forgot theirs.
    password: Option<String>,
    /// `false` stops asking a code, for someone who lost their phone. Only they can turn it on.
    totp: Option<bool>,
}

/// Never one's own: the last administrator could otherwise lock everyone out.
fn someone_else(me: &str, id: &str) -> ApiResult<()> {
    if me == id { Err(ApiError::bad_request("another administrator has to do this to your account")) } else { Ok(()) }
}

async fn update_account(Person(me): Person, State(core): State<Arc<Core>>, Path(id): Path<String>, Extension(trail): Extension<audit::Trail>, Json(b): Json<AccountPatch>) -> ApiResult<Json<Value>> {
    someone_else(&me, &id)?;
    let mut body = serde_json::Map::new();
    if let Some(r) = &b.role {
        body.insert("role".into(), role(r)?.into());
    }
    if let Some(p) = &b.password {
        if p.len() < 10 {
            return Err(ApiError::bad_request("password must be at least 10 characters"));
        }
        body.insert("password".into(), p.as_str().into());
        body.insert("passwordConfirm".into(), p.as_str().into());
    }
    if b.totp == Some(false) {
        body.insert("totp".into(), Value::Null);
    }
    let user = {
        let _one = totp::ONE.lock().await;
        core.pb.update("users", &id, &Value::Object(body)).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?
    };
    core.accounts.lock().unwrap().0.remove(&id);
    if b.password.is_some() {
        end_sessions(&core, &id).await?;
    }
    let changed = [b.role.as_deref(), b.password.as_ref().map(|_| "new password"), (b.totp == Some(false)).then_some("no code at sign-in")];
    trail.note(user["email"].as_str().unwrap_or_default(), changed.into_iter().flatten().collect::<Vec<_>>().join(", "));
    Ok(Json(Value::Null))
}

async fn delete_account(Person(me): Person, State(core): State<Arc<Core>>, Path(id): Path<String>, Extension(trail): Extension<audit::Trail>) -> ApiResult<Json<Value>> {
    someone_else(&me, &id)?;
    let user = core.pb.get("users", &id).await.map_err(|_| ApiError::not_found())?;
    for coll in ["passkeys", "api_tokens"] {
        for row in core.pb.list(coll, &format!("user = {}", crate::pb_quote(&id)), "").await? {
            core.pb.delete(coll, row["id"].as_str().unwrap_or_default()).await?;
        }
    }
    core.pb.delete("users", &id).await?;
    core.accounts.lock().unwrap().0.remove(&id);
    trail.note(user["email"].as_str().unwrap_or_default(), "");
    Ok(Json(Value::Null))
}

// Passkeys ---------------------------------------------------------------------

pub fn build_webauthn(public_url: &str) -> Option<Webauthn> {
    let origin = url::Url::parse(public_url).ok().filter(|u| u.scheme() == "https")?;
    WebauthnBuilder::new(origin.host_str()?, &origin).ok()?.rp_name("Nyx").build().ok()
}

/// Ceremonies in progress, kept in RAM for a few minutes.
#[derive(Default)]
pub struct PasskeyFlows {
    register: HashMap<String, (PasskeyRegistration, Instant)>,
    login: HashMap<String, (PasskeyAuthentication, String, Instant)>,
}

impl PasskeyFlows {
    fn expire(&mut self) {
        self.register.retain(|_, v| v.1.elapsed() < FLOW_TTL);
        self.login.retain(|_, v| v.2.elapsed() < FLOW_TTL);
    }
}

fn webauthn(core: &Core) -> ApiResult<&Webauthn> {
    core.webauthn.as_ref().ok_or_else(|| ApiError::bad_request("passkeys require an https:// NYX_PUBLIC_URL"))
}

fn user_uuid(uid: &str) -> Uuid {
    let hash = nyx_proto::sha256_hex(uid.as_bytes());
    Uuid::parse_str(&hash[..32]).unwrap_or_default()
}

async fn user_passkeys(core: &Core, uid: &str) -> anyhow::Result<Vec<(String, Passkey)>> {
    let rows = core.pb.list("passkeys", &format!("user = {}", crate::pb_quote(uid)), "").await?;
    Ok(rows.into_iter().filter_map(|r| Some((r["id"].as_str()?.to_string(), serde_json::from_value(r["data"].clone()).ok()?))).collect())
}

async fn register_start(session: Me, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let w = webauthn(&core)?;
    let user = core.pb.get("users", &session.0).await?;
    let email = user["email"].as_str().unwrap_or_default();
    let exclude: Vec<_> = user_passkeys(&core, &session.0).await?.iter().map(|(_, p)| p.cred_id().clone()).collect();
    let (options, state) = w
        .start_passkey_registration(user_uuid(&session.0), email, email, Some(exclude))
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let mut flows = core.passkey_flows.lock().unwrap();
    flows.expire();
    flows.register.insert(session.0, (state, Instant::now()));
    Ok(Json(serde_json::to_value(options)?))
}

#[derive(Deserialize)]
struct RegisterFinish {
    name: String,
    credential: RegisterPublicKeyCredential,
}

async fn register_finish(session: Me, State(core): State<Arc<Core>>, Json(b): Json<RegisterFinish>) -> ApiResult<Json<Value>> {
    let (state, _) = core.passkey_flows.lock().unwrap().register.remove(&session.0).ok_or_else(|| ApiError::bad_request("no registration in progress"))?;
    let key = webauthn(&core)?.finish_passkey_registration(&b.credential, &state).map_err(|e| ApiError::bad_request(e.to_string()))?;
    core.pb.create("passkeys", &json!({"user": session.0, "name": b.name, "data": key})).await?;
    Ok(Json(Value::Null))
}

async fn list_passkeys(session: Me, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let rows = core.pb.list("passkeys", &format!("user = {}", crate::pb_quote(&session.0)), "created").await?;
    Ok(Json(json!(rows.iter().map(|r| json!({"id": r["id"], "name": r["name"], "created": r["created"]})).collect::<Vec<_>>())))
}

async fn delete_passkey(session: Me, State(core): State<Arc<Core>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let row = core.pb.get("passkeys", &id).await.map_err(|_| ApiError::not_found())?;
    if row["user"] != session.0 {
        return Err(ApiError::not_found());
    }
    core.pb.delete("passkeys", &id).await?;
    Ok(Json(Value::Null))
}

#[derive(Deserialize)]
struct LoginStart {
    #[serde(default)]
    email: String,
}

async fn login_start(State(core): State<Arc<Core>>, Json(b): Json<LoginStart>) -> ApiResult<Json<Value>> {
    let w = webauthn(&core)?;
    let none = || ApiError::bad_request("no passkey for this account");
    // The email can be left out where there is a single account.
    let user = match b.email.trim() {
        "" => {
            let mut users = core.pb.list("users", "", "").await?;
            if users.len() > 1 {
                return Err(ApiError::bad_request("enter your email first: this server has several accounts"));
            }
            users.pop()
        }
        email => core.pb.first("users", &format!("email = {}", crate::pb_quote(email))).await?,
    }
    .ok_or_else(none)?;
    let uid = user["id"].as_str().unwrap_or_default().to_string();
    let keys: Vec<Passkey> = user_passkeys(&core, &uid).await?.into_iter().map(|(_, k)| k).collect();
    if keys.is_empty() {
        return Err(none());
    }
    let (options, state) = w.start_passkey_authentication(&keys).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let flow = random_hex(16);
    let mut flows = core.passkey_flows.lock().unwrap();
    flows.expire();
    flows.login.insert(flow.clone(), (state, uid, Instant::now()));
    Ok(Json(json!({"flow": flow, "options": options})))
}

#[derive(Deserialize)]
struct LoginFinish {
    flow: String,
    credential: PublicKeyCredential,
}

async fn login_finish(State(core): State<Arc<Core>>, headers: HeaderMap, Json(b): Json<LoginFinish>) -> ApiResult<Response> {
    let (state, uid, _) = core.passkey_flows.lock().unwrap().login.remove(&b.flow).ok_or_else(|| ApiError::bad_request("login expired, try again"))?;
    let result = webauthn(&core)?
        .finish_passkey_authentication(&b.credential, &state)
        .map_err(|_| ApiError::new(StatusCode::UNAUTHORIZED, "passkey rejected"))?;
    // Persist the signature counter so a cloned authenticator can be detected.
    for (id, mut key) in user_passkeys(&core, &uid).await? {
        if key.update_credential(&result) == Some(true) {
            core.pb.update("passkeys", &id, &json!({"data": key})).await?;
        }
    }
    let user = core.pb.get("users", &uid).await?;
    audit::write(&core, user["email"].as_str().unwrap_or_default(), "web", "login", "", "passkey").await;
    Ok(logged_in(&core, &headers, &user))
}

pub fn router() -> Router<Arc<Core>> {
    Router::new()
        .route("/api/auth/status", get(status))
        .route("/api/auth/setup", post(setup))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/password", post(change_password))
        .route("/api/auth/passkey/login/start", post(login_start))
        .route("/api/auth/passkey/login/finish", post(login_finish))
        .route("/api/auth/passkey/register/start", post(register_start))
        .route("/api/auth/passkey/register/finish", post(register_finish))
        .route("/api/auth/passkeys", get(list_passkeys))
        .route("/api/auth/passkeys/{id}", delete(delete_passkey))
        .route("/api/accounts", get(accounts).post(add_account))
        .route("/api/accounts/{id}", patch(update_account).delete(delete_account))
        .merge(crate::tokens::router())
        .merge(totp::router())
        .merge(audit::router())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_round_trip_and_tamper_detection() {
        let v = encode("s", "user1", 1000);
        assert_eq!(decode("s", &v, 999), Some(("user1".into(), 0)));
        assert_eq!(decode("s", &encode("s", "u", SESSION_S + 50), 60).unwrap().1, 50, "when it was opened");
        assert_eq!(decode("s", &v, 1000), None, "expired");
        assert_eq!(decode("other", &v, 999), None, "wrong secret");
        assert_eq!(decode("s", &v.replace("user1", "admin"), 999), None, "forged user");
        assert_eq!(decode("s", &v.replace(".1000.", ".9999."), 999), None, "extended expiry");
        assert_eq!(decode("s", "garbage", 0), None);
    }

    #[test]
    fn cookie_name_is_per_secret_and_matched_exactly() {
        assert_eq!(cookie_name("a"), cookie_name("a"));
        assert_ne!(cookie_name("a"), cookie_name("b"));
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, format!("{}=old; {}=new", cookie_name("b"), cookie_name("a")).parse().unwrap());
        assert_eq!(cookie_value(&h, &cookie_name("a")), Some("new"));
    }

    #[test]
    fn a_viewer_reads_and_changes_nothing() {
        assert!(reads(&Method::GET, "/api/hosts") && reads(&Method::HEAD, "/api/hosts") && reads(&Method::POST, "/api/ipam/simulate"));
        for m in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            assert!(!reads(&m, "/api/hosts/abc"), "{m}");
        }
        assert!(!reads(&Method::DELETE, "/api/ipam/simulate"));
        assert!(role("owner").is_err() && role("").is_err() && role("viewer").is_ok());
        assert!(someone_else("a", "a").is_err() && someone_else("a", "b").is_ok());
    }

    #[test]
    fn limiter_blocks_after_repeated_failures() {
        let mut l = Limiter::default();
        assert!((0..MAX_FAILS).all(|_| l.attempt("a@b")));
        assert!(!l.attempt("a@b") && !l.attempt("A@B") && l.attempt("c"));
        l.succeeded("A@b");
        assert!((0..20).all(|_| { let ok = l.attempt("a@b"); l.undo("a@b"); ok }), "asking for the code costs nothing");
        assert!((0..MAX_FAILS).all(|_| l.attempt("a@b")) && !l.attempt("a@b"));
    }

    #[test]
    fn another_app_of_the_domain_cannot_act_with_the_cookie() {
        let from = |site: &str| HeaderMap::from_iter([("sec-fetch-site".parse().unwrap(), site.parse().unwrap())]);
        assert!(foreign(&Method::POST, &from("same-site")) && foreign(&Method::DELETE, &from("cross-site")));
        assert!(!foreign(&Method::POST, &from("same-origin")) && !foreign(&Method::POST, &from("none")) && !foreign(&Method::POST, &HeaderMap::new()));
        assert!(!foreign(&Method::GET, &from("cross-site")), "a link to a page still opens");
    }

    /// As saved by webauthn-rs 0.5: a change of format would lock people out of their account,
    /// and `user_passkeys` skips what it cannot read.
    #[test]
    fn passkeys_already_saved_stay_readable() {
        let saved = r#"{"cred":{"cred_id":"uZcVDBVS68E_MtAgeQpElJxldF_6cY9sSvbWqx_qRh8wiu42lyRBRmh5yFeD_r9k130dMbFHBHI9RTFgdJQIzQ","cred":{"type_":"ES256","key":{"EC_EC2":{"curve":"SECP256R1","x":"wn5_bfwXgxX8Bt9jLP6MG-YRXgWFHGgpkEWrlaEayPM","y":"j3u3nBiyFfh1n6JFqzS8_Bo7Bi9nXBM6dWf5ANsIX8Q"}}},"counter":2,"transports":null,"user_verified":true,"backup_eligible":true,"backup_state":true,"registration_policy":"required","extensions":{"cred_protect":"Ignored","hmac_create_secret":"NotRequested","appid":"NotRequested","cred_props":"Ignored"},"attestation":{"data":"None","metadata":"None"},"attestation_format":"none"}}"#;
        let key: Passkey = serde_json::from_str(saved).unwrap();
        assert_eq!(serde_json::to_value(&key).unwrap(), serde_json::from_str::<Value>(saved).unwrap());
        assert!(build_webauthn("https://nyx.lan").unwrap().start_passkey_authentication(&[key]).is_ok());
    }

    #[test]
    fn passkeys_need_https() {
        assert!(build_webauthn("http://nyx.lan").is_none());
        assert!(build_webauthn("https://nyx.lan").is_some());
    }
}
