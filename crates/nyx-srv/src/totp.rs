//! A second step at sign-in: the code of an authenticator app, asked after the password.
//! Passkeys do better but need HTTPS, which many homelabs lack.
//!
//! On the account, `totp` holds the secret, the last code used so that none serves twice, and
//! the hashes of the recovery codes left. The secret is sealed as device passwords are, except on
//! a shared database: each server has its own key there, and both must read it.

use crate::{
    auth::{end_sessions, session_cookie, Me},
    autobackup::escape,
    random_hex, vault, ApiError, ApiResult, Core,
};
use axum::{extract::State, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use nyx_proto::{sha256_hex, totp, unhex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};

const RECOVERY: usize = 8;
/// What a sign-in page shows its code field for. 428, as 401 would say the password is wrong.
pub const ASK: &str = "enter the code of your authenticator app";
const SETUP_TTL: Duration = Duration::from_secs(600);
/// The limit on attempts forgets after a minute, which leaves thousands of tries a day to whoever
/// has the password. From this many wrong codes on, with no good one between them, every
/// [`MORE`] of them close the digits for [`CLOSED_S`]. Recovery codes, too long to guess, still work.
const MAX_WRONG: u32 = 20;
const MORE: u32 = 5;
const CLOSED_S: u64 = 3600;

/// Held from reading a second step to writing it back: two sign-ins at once would both find the
/// same code unused, and one could bring back what was just turned off.
pub(crate) static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Factor {
    /// Hexadecimal, sealed.
    secret: String,
    /// The last one that signed in.
    step: u64,
    /// SHA-256 of each.
    recovery: Vec<String>,
    /// Wrong codes since the last good one, and until when digits are refused for them.
    wrong: u32,
    closed_until: u64,
}

/// Secrets shown, not confirmed by a first code yet. In memory, by account.
#[derive(Default)]
pub struct Setups(HashMap<String, (String, Instant)>);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The second step of an account, if it has one.
pub fn of(user: &Value) -> Option<Factor> {
    // Anything there counts as on: a value that does not read must not open the account.
    user.get("totp").filter(|v| !v.is_null() && *v != "").map(|v| serde_json::from_value(v.clone()).unwrap_or_default())
}

fn digits(given: &str) -> String {
    given.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_lowercase()
}

/// The step of a good code, one before or after counting for a clock that is off.
fn matches(secret: &[u8], given: &str, after: u64, now: u64) -> Option<u64> {
    let at = totp::step(now);
    (at.saturating_sub(1)..=at + 1).find(|s| *s > after && totp::code(secret, *s) == given)
}

impl Factor {
    /// What is left once `given` is used, `None` when it is no good.
    pub fn take(&self, given: &str, now: u64) -> Option<Self> {
        let given = digits(given);
        let fresh = Self { wrong: 0, closed_until: 0, ..self.clone() };
        let secret = unhex(&vault::open(&self.secret)).filter(|s| !s.is_empty() && !self.closed(now));
        if let Some(step) = secret.and_then(|s| matches(&s, &given, self.step, now)) {
            return Some(Self { step, ..fresh });
        }
        let used = sha256_hex(given.as_bytes());
        let at = self.recovery.iter().position(|h| *h == used)?;
        let mut left = fresh;
        left.recovery.remove(at);
        Some(left)
    }

    fn closed(&self, now: u64) -> bool {
        now < self.closed_until
    }

    /// What a wrong code leaves.
    fn missed(&self, now: u64) -> Self {
        let wrong = self.wrong.saturating_add(1);
        Self { wrong, closed_until: if wrong >= MAX_WRONG && wrong % MORE == 0 { now + CLOSED_S } else { 0 }, ..self.clone() }
    }
}

pub(crate) async fn save(core: &Core, uid: &str, f: Option<&Factor>) -> anyhow::Result<()> {
    core.pb.update("users", uid, &json!({"totp": f})).await.map(drop)
}

/// After a good password: `Ok` when the account asks no code, or got a good one.
pub async fn pass(core: &Core, uid: &str, given: &str) -> ApiResult<()> {
    let _one = ONE.lock().await;
    // Read again: signing in does not give hidden fields.
    let Some(f) = of(&core.pb.get("users", uid).await?) else { return Ok(()) };
    if given.trim().is_empty() {
        return Err(ApiError::new(StatusCode::PRECONDITION_REQUIRED, ASK));
    }
    let (now, wrong) = (now(), || ApiError::new(StatusCode::UNAUTHORIZED, "wrong code, or one already used"));
    let Some(left) = f.take(given, now) else {
        if f.closed(now) {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many wrong codes: wait an hour, or use a recovery code"));
        }
        save(core, uid, Some(&f.missed(now))).await?;
        return Err(wrong());
    };
    if core.shared {
        // The other server may be reading the same code: the unique key lets one of them in.
        let key = format!("totp:{uid}:{}", sha256_hex(digits(given).as_bytes()));
        core.pb.create("notif_claims", &json!({"key": key})).await.map_err(|_| wrong())?;
    }
    save(core, uid, Some(&left)).await?;
    Ok(())
}

/// Asks the password again: an open browser left alone must not be enough.
async fn same_person(core: &Core, uid: &str, password: &str) -> ApiResult<Value> {
    if !core.limiter.lock().unwrap().attempt(uid) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute"));
    }
    let user = core.pb.get("users", uid).await?;
    if core.pb.user_login(user["email"].as_str().unwrap_or_default(), password).await.is_err() {
        return Err(ApiError::bad_request("the current password is wrong"));
    }
    core.limiter.lock().unwrap().succeeded(uid);
    Ok(user)
}

async fn status(Me(uid): Me, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let f = of(&core.pb.get("users", &uid).await?);
    Ok(Json(json!({"on": f.is_some(), "recovery": f.map_or(0, |f| f.recovery.len())})))
}

#[derive(Deserialize)]
struct Password {
    password: String,
}

/// A new secret, as text and as a QR code. Nothing changes until `confirm`.
async fn start(Me(uid): Me, State(core): State<Arc<Core>>, Json(b): Json<Password>) -> ApiResult<Json<Value>> {
    let user = same_person(&core, &uid, &b.password).await?;
    if of(&user).is_some() {
        return Err(ApiError::bad_request("codes are already asked for this account"));
    }
    let secret = random_hex(20);
    let text = totp::base32(&unhex(&secret).unwrap_or_default());
    // Named after the server: the monitor and the manager may each have their code.
    let host = url::Url::parse(&core.env.public_url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
    let issuer = escape(&format!("Nyx {host}"), false);
    let uri = format!("otpauth://totp/{issuer}:{}?secret={text}&issuer={issuer}", escape(user["email"].as_str().unwrap_or_default(), false));
    let qr = qrcode::QrCode::new(uri).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let svg = qr.render::<qrcode::render::svg::Color>().min_dimensions(200, 200).quiet_zone(true).build();
    let mut setups = core.totp.lock().unwrap();
    setups.0.retain(|_, (_, t)| t.elapsed() < SETUP_TTL);
    setups.0.insert(uid, (secret, Instant::now()));
    Ok(Json(json!({"secret": text, "svg": svg})))
}

#[derive(Deserialize)]
struct Code {
    code: String,
}

/// The first code proves the app has the secret. Answers the recovery codes, shown this once.
async fn confirm(Me(uid): Me, State(core): State<Arc<Core>>, headers: HeaderMap, Json(b): Json<Code>) -> ApiResult<Response> {
    let secret = core.totp.lock().unwrap().0.get(&uid).filter(|(_, t)| t.elapsed() < SETUP_TTL).map(|(s, _)| s.clone());
    let secret = secret.ok_or_else(|| ApiError::bad_request("too late: start again"))?;
    let step = matches(&unhex(&secret).unwrap_or_default(), &digits(&b.code), 0, now()).ok_or_else(|| ApiError::bad_request("wrong code: check that the phone and this server have the right time"))?;
    let codes: Vec<String> = (0..RECOVERY).map(|_| random_hex(5)).collect();
    let f = Factor { secret: if core.shared { secret } else { vault::seal(&secret) }, step, recovery: codes.iter().map(|c| sha256_hex(c.as_bytes())).collect(), ..Factor::default() };
    {
        let _one = ONE.lock().await;
        save(&core, &uid, Some(&f)).await?;
    }
    core.totp.lock().unwrap().0.remove(&uid);
    // Whoever signed in with the password alone is out; this browser stays.
    end_sessions(&core, &uid).await?;
    let shown: Vec<String> = codes.iter().map(|c| format!("{}-{}", &c[..5], &c[5..])).collect();
    Ok(([(header::SET_COOKIE, session_cookie(&core, &headers, &uid))], Json(json!({"codes": shown}))).into_response())
}

async fn off(Me(uid): Me, State(core): State<Arc<Core>>, Json(b): Json<Password>) -> ApiResult<Json<Value>> {
    same_person(&core, &uid, &b.password).await?;
    let _one = ONE.lock().await;
    save(&core, &uid, None).await?;
    Ok(Json(Value::Null))
}

/// `NYX_RESET_CODES=me@example.org`: the way back in for someone who lost the phone and the
/// recovery codes, and can reach the machine.
pub async fn reset(core: &Core) -> anyhow::Result<()> {
    let Some(email) = std::env::var("NYX_RESET_CODES").ok().filter(|e| !e.trim().is_empty()) else { return Ok(()) };
    let Some(u) = core.pb.first("users", &format!("email = {}", crate::pb_quote(email.trim()))).await? else {
        eprintln!("NYX_RESET_CODES: no account {}", email.trim());
        return Ok(());
    };
    save(core, u["id"].as_str().unwrap_or_default(), None).await?;
    println!("NYX_RESET_CODES: {} signs in without a code. Remove the variable now", email.trim());
    Ok(())
}

pub fn router() -> Router<Arc<Core>> {
    Router::new().route("/api/auth/totp", get(status)).route("/api/auth/totp/start", post(start)).route("/api/auth/totp/confirm", post(confirm)).route("/api/auth/totp/off", post(off))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "3132333435363738393031323334353637383930";

    fn factor() -> Factor {
        Factor { secret: SECRET.into(), step: 0, recovery: vec![sha256_hex(b"ab12cd34ef"), sha256_hex(b"0000000000")], ..Factor::default() }
    }

    #[test]
    fn a_code_serves_once_and_a_late_clock_is_forgiven() {
        let now = 1_111_111_109;
        let used = factor().take(" 081 804", now).unwrap();
        assert!(used.take("081804", now).is_none(), "the same one again");
        assert!(factor().take("081804", now + 30).is_some() && factor().take("081804", now + 90).is_none());
        assert!(factor().take("000000", now).is_none() && factor().take("", now).is_none());
    }

    #[test]
    fn a_recovery_code_serves_once() {
        let left = factor().take("AB12C-D34EF", 0).unwrap();
        assert_eq!(left.recovery.len(), 1);
        assert!(left.take("ab12c-d34ef", 0).is_none());
    }

    #[test]
    fn many_wrong_codes_close_the_digits_but_not_the_recovery_codes() {
        let now = 1_111_111_109;
        let mut f = factor();
        for _ in 1..MAX_WRONG {
            f = f.missed(now);
        }
        assert!(!f.closed(now) && f.take("081804", now).is_some_and(|f| f.wrong == 0), "a good code forgives");
        f = f.missed(now - 10);
        assert!(f.closed(now) && f.take("081804", now).is_none());
        assert!(f.take("ab12cd34ef", now).is_some_and(|f| !f.closed(now)));
        let later = now - 10 + CLOSED_S;
        assert!(!f.closed(later) && !f.missed(later).closed(later), "a few more tries, then an hour again");
        let again = (0..MORE).fold(f, |f, _| f.missed(later));
        assert!(again.closed(later));
    }

    #[test]
    fn a_damaged_second_step_stays_closed() {
        assert!(of(&json!({"email": "a"})).is_none() && of(&json!({"totp": null})).is_none());
        let broken = of(&json!({"totp": {"secret": 12}})).unwrap();
        assert!(broken.take("", 0).is_none() && broken.take("000000", 0).is_none());
    }
}
