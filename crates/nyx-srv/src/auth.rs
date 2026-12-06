//! Dashboard sessions (stateless signed cookie) and passkeys.

use crate::{random_hex, ApiError, ApiResult, Core};
use axum::{
    body::to_bytes,
    extract::{FromRequestParts, Path, Request, State},
    http::{header, request::Parts, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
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
const FLOW_TTL: Duration = Duration::from_secs(300);
/// Room for a backup with its metrics history.
const SETUP_BODY: usize = 512 << 20;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Authenticated user id, and how: extracting it is what protects a route. A browser
/// session or an [API token](tokens), whose scope the extractor already enforced.
#[derive(Clone)]
pub struct Session(pub String, pub Via);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Via {
    Cookie,
    Token,
}

/// A person signed in with a browser, not an API token. For what hands out secrets or
/// credentials: tokens, keys, backups, the password and passkeys.
pub struct Person(pub String);

impl<S: Send + Sync> FromRequestParts<S> for Person {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        match Session::from_request_parts(parts, state).await? {
            Session(uid, Via::Cookie) => Ok(Person(uid)),
            Session(_, Via::Token) => Err(ApiError::new(StatusCode::FORBIDDEN, "an API token cannot do this: sign in to the web interface")),
        }
    }
}

fn encode(secret: &str, uid: &str, exp: u64) -> String {
    format!("{uid}.{exp}.{}", sign(secret, exp, uid.as_bytes()))
}

fn decode(secret: &str, value: &str, now: u64) -> Option<String> {
    let mut p = value.splitn(3, '.');
    let (uid, exp, sig) = (p.next()?, p.next()?.parse::<u64>().ok()?, p.next()?);
    (exp > now && verify(secret, exp, uid.as_bytes(), sig)).then(|| uid.to_string())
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
        let core = parts.extensions.get::<Arc<Core>>().ok_or_else(|| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "core missing"))?;
        if let Some(token) = crate::tokens::bearer(&parts.headers) {
            return crate::tokens::check(core, token, &parts.method).await.map(|uid| Session(uid, Via::Token));
        }
        cookie_value(&parts.headers, &cookie_name(&core.secret))
            .and_then(|v| decode(&core.secret, v, now()))
            .map(|uid| Session(uid, Via::Cookie))
            .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "login required"))
    }
}

/// Middleware making [`Core`] reachable from the [`Session`] extractor.
pub async fn inject(State(core): State<Arc<Core>>, mut req: Request, next: Next) -> Response {
    req.extensions_mut().insert(core);
    next.run(req).await
}

/// `Secure` follows the page the browser is on, not the public URL: a browser silently drops a
/// `Secure` cookie on plain HTTP, which sent people opening `http://IP:port` back to the sign-in page.
fn session_cookie(core: &Core, headers: &HeaderMap, uid: &str) -> String {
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
    fn blocked(&mut self, id: &str) -> bool {
        self.0.retain(|_, (_, t)| t.elapsed() < LOCKOUT);
        self.0.get(id).is_some_and(|(n, _)| *n >= MAX_FAILS)
    }
    fn fail(&mut self, id: &str) {
        let e = self.0.entry(id.to_string()).or_insert((0, Instant::now()));
        e.0 += 1;
        e.1 = Instant::now();
    }
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
}

async fn has_users(core: &Core) -> anyhow::Result<bool> {
    Ok(core.pb.first("users", "").await?.is_some())
}

async fn status(State(core): State<Arc<Core>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let uid = cookie_value(&headers, &cookie_name(&core.secret)).and_then(|v| decode(&core.secret, v, now()));
    let email = match &uid {
        Some(uid) => core.pb.get("users", uid).await.ok().map(|u| u["email"].clone()),
        None => None,
    };
    Ok(Json(json!({
        "needs_setup": !has_users(&core).await?,
        "authenticated": uid.is_some(),
        "passkeys": core.webauthn.is_some(),
        "https": core.https_enabled(),
        "public_url": core.env.public_url,
        "shared_database": core.shared,
        "email": email,
        // The link carries the key in its fragment, which browsers never send anywhere.
        "relay": core.env.relay_url.as_ref().map(|url| json!({
            "url": url,
            "connected": crate::relay::connected(),
            "link": uid.as_ref().and(core.env.relay_key.as_ref()).map(|k| format!("{url}/#relay={k}")),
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

/// Reads the body itself: only a server without accounts accepts one this large.
async fn setup(State(core): State<Arc<Core>>, req: Request) -> ApiResult<Response> {
    if has_users(&core).await? {
        return Err(ApiError::new(StatusCode::CONFLICT, "already set up"));
    }
    let headers = req.headers().clone();
    let body = to_bytes(req.into_body(), SETUP_BODY).await.map_err(|_| ApiError::bad_request("request too large"))?;
    let c: Setup = serde_json::from_slice(&body).map_err(|e| ApiError::bad_request(e.to_string()))?;
    drop(body);
    if c.password.len() < 10 {
        return Err(ApiError::bad_request("password must be at least 10 characters"));
    }
    if let Some(backup) = &c.backup {
        crate::backup::restore(&core.pb, backup).await?;
    }
    let body = json!({"email": c.email, "password": c.password, "passwordConfirm": c.password, "verified": true});
    let user = core.pb.create("users", &body).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    if c.backup.is_some() {
        crate::backup::adopt_passkeys(&core.pb, user["id"].as_str().unwrap_or_default()).await?;
        // Roles keep hosts, probes and settings in memory: a fresh start loads the restored ones.
        core.restart.notify_one();
    }
    Ok(logged_in(&core, &headers, &user))
}

async fn login(State(core): State<Arc<Core>>, headers: HeaderMap, Json(c): Json<Credentials>) -> ApiResult<Response> {
    if core.limiter.lock().unwrap().blocked(&c.email) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute"));
    }
    match core.pb.user_login(&c.email, &c.password).await {
        Ok(user) => Ok(logged_in(&core, &headers, &user)),
        Err(_) => {
            core.limiter.lock().unwrap().fail(&c.email);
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

/// shortcut: sessions are stateless, so other browsers stay signed in until their
/// cookie expires. Upgrade to a per-user session epoch if that ever matters.
async fn change_password(session: Person, State(core): State<Arc<Core>>, Json(b): Json<PasswordChange>) -> ApiResult<Json<Value>> {
    if b.password.len() < 10 {
        return Err(ApiError::bad_request("password must be at least 10 characters"));
    }
    if core.limiter.lock().unwrap().blocked(&session.0) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute"));
    }
    let user = core.pb.get("users", &session.0).await?;
    // 400, not 401: the session is fine, and the UI treats 401 as being signed out.
    if core.pb.user_login(user["email"].as_str().unwrap_or_default(), &b.current).await.is_err() {
        core.limiter.lock().unwrap().fail(&session.0);
        return Err(ApiError::bad_request("the current password is wrong"));
    }
    core.pb.update("users", &session.0, &json!({"password": b.password, "passwordConfirm": b.password})).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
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

async fn register_start(session: Person, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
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

async fn register_finish(session: Person, State(core): State<Arc<Core>>, Json(b): Json<RegisterFinish>) -> ApiResult<Json<Value>> {
    let (state, _) = core.passkey_flows.lock().unwrap().register.remove(&session.0).ok_or_else(|| ApiError::bad_request("no registration in progress"))?;
    let key = webauthn(&core)?.finish_passkey_registration(&b.credential, &state).map_err(|e| ApiError::bad_request(e.to_string()))?;
    core.pb.create("passkeys", &json!({"user": session.0, "name": b.name, "data": key})).await?;
    Ok(Json(Value::Null))
}

async fn list_passkeys(session: Person, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let rows = core.pb.list("passkeys", &format!("user = {}", crate::pb_quote(&session.0)), "created").await?;
    Ok(Json(json!(rows.iter().map(|r| json!({"id": r["id"], "name": r["name"], "created": r["created"]})).collect::<Vec<_>>())))
}

async fn delete_passkey(session: Person, State(core): State<Arc<Core>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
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
    // A server has a single account (setup refuses a second), so the email is optional.
    let filter = match b.email.trim() {
        "" => String::new(),
        email => format!("email = {}", crate::pb_quote(email)),
    };
    let user = core.pb.first("users", &filter).await?.ok_or_else(none)?;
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
        .merge(crate::tokens::router())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_round_trip_and_tamper_detection() {
        let v = encode("s", "user1", 1000);
        assert_eq!(decode("s", &v, 999).as_deref(), Some("user1"));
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
    fn limiter_blocks_after_repeated_failures() {
        let mut l = Limiter::default();
        (0..MAX_FAILS).for_each(|_| l.fail("a"));
        assert!(l.blocked("a") && !l.blocked("b"));
    }

    #[test]
    fn passkeys_need_https() {
        assert!(build_webauthn("http://nyx.lan").is_none());
        assert!(build_webauthn("https://nyx.lan").is_some());
    }
}
