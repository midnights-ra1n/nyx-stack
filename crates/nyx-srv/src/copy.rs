//! What a server needs to keep a copy of another one of its kind: the stand-in of a monitor's
//! cluster, and the manager's read-only copy.
//!
//! The answers hold every key and password, and may cross a local network over plain HTTP, so the
//! calls are sealed. Both sides know the hash of the token, and neither it nor the token travels:
//! the caller signs the path and the time with it, which is checked before the body is read, and
//! the body and the answer are sealed with a key made from it. The answer is bound to its request.

use crate::{vault, web, ApiError, ApiResult, Pb};
use axum::{
    body::to_bytes,
    extract::{FromRequest, Request},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use nyx_proto::{hex, hmac_sha256, relay::{nonce, Key}, sha256_hex, sign, verify};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, time::{Duration, SystemTime, UNIX_EPOCH}};

/// Fields each server writes for itself.
const OWN: [&str; 6] = ["created", "updated", "collectionId", "collectionName", "last_sent", "last_error"];

/// The bearer token of the other server must hash to the one kept in `setting`.
pub async fn authorize(pb: &Pb, headers: &HeaderMap, setting: &str) -> ApiResult<()> {
    let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid token");
    let given = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(denied)?;
    let stored = pb.setting(setting).await?.ok_or_else(denied)?;
    if stored.as_str() == Some(sha256_hex(given.as_bytes()).as_str()) { Ok(()) } else { Err(denied()) }
}

/// The body of a call with a bearer token, read once the token is known to be good.
pub async fn authorized<T: DeserializeOwned>(pb: &Pb, setting: &str, req: Request) -> ApiResult<T> {
    let (head, body) = req.into_parts();
    authorize(pb, &head.headers, setting).await?;
    Json::<T>::from_request(Request::from_parts(head, body), &()).await.map(|b| b.0).map_err(|e| ApiError::new(e.status(), e.body_text()))
}

// --- Sealed calls ---

const TIME: &str = "x-nyx-ts";
const SIGNATURE: &str = "x-nyx-sig";
/// How far apart the clocks of the two servers may be.
const WINDOW_S: u64 = 300;
const MAX_ANSWER: usize = 512 << 20;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn key(hash: &str) -> Key {
    Key::parse(&hex(&hmac_sha256(hash.as_bytes(), b"nyx copy"))).expect("a hash is 32 bytes")
}

fn bound(path: &str, ts: u64) -> Vec<u8> {
    format!("{path}\n{ts}").into_bytes()
}

/// Whether a request is one of these, rather than one with a bearer token.
pub fn is_sealed(headers: &HeaderMap) -> bool {
    headers.contains_key(SIGNATURE)
}

/// How to answer a sealed call.
pub struct Reply {
    key: Key,
    nonce: Vec<u8>,
}

impl Reply {
    pub fn send(&self, body: &[u8]) -> Response {
        ([(header::CONTENT_TYPE, "application/octet-stream")], self.key.seal(&self.nonce, body)).into_response()
    }

    pub fn json(&self, v: &Value) -> ApiResult<Response> {
        Ok(self.send(&serde_json::to_vec(v)?))
    }
}

/// Opens a call from who has the token whose hash is in `setting`.
pub async fn receive<T: DeserializeOwned>(pb: &Pb, setting: &str, req: Request, max: usize) -> ApiResult<(T, Reply)> {
    let stored = pb.setting(setting).await?;
    open_call(stored.as_ref().and_then(Value::as_str).unwrap_or_default(), req, max).await
}

async fn open_call<T: DeserializeOwned>(hash: &str, req: Request, max: usize) -> ApiResult<(T, Reply)> {
    let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid token");
    let (head, body) = req.into_parts();
    let given = |name: &str| head.headers.get(name).and_then(|v| v.to_str().ok());
    let (path, ts) = (head.uri.path(), given(TIME).and_then(|t| t.parse::<u64>().ok()).ok_or_else(denied)?);
    if hash.is_empty() || !given(SIGNATURE).is_some_and(|sig| verify(hash, ts, path.as_bytes(), sig)) {
        return Err(denied());
    }
    if ts.abs_diff(now()) > WINDOW_S {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "the clocks of the two servers are more than five minutes apart"));
    }
    let body = to_bytes(body, max).await.map_err(|_| ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "request too large"))?;
    let key = key(hash);
    let plain = key.open(&bound(path, ts), &body).ok_or_else(denied)?;
    let ask = serde_json::from_slice(&plain).map_err(|e| ApiError::bad_request(e.to_string()))?;
    Ok((ask, Reply { key, nonce: nonce(&body).to_vec() }))
}

/// The other server answered, and it is no.
#[derive(Debug)]
pub struct Refused {
    pub status: StatusCode,
    pub body: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let said = serde_json::from_str::<Value>(&self.body).ok().and_then(|v| v["error"].as_str().map(String::from));
        write!(f, "{}: {}", self.status, said.as_deref().unwrap_or(&self.body).chars().take(200).collect::<String>())
    }
}

impl std::error::Error for Refused {}

/// Calls the other server with the token it gave.
pub async fn ask(http: &reqwest::Client, server: &str, path: &str, token: &str, body: &Value, timeout: Duration) -> anyhow::Result<Vec<u8>> {
    let (hash, ts) = (sha256_hex(token.as_bytes()), now());
    let key = key(&hash);
    let sealed = key.seal(&bound(path, ts), &serde_json::to_vec(body)?);
    let nonce = nonce(&sealed).to_vec();
    let req = http.post(format!("{}{path}", server.trim_end_matches('/'))).header(TIME, ts).header(SIGNATURE, sign(&hash, ts, path.as_bytes()));
    let res = req.header("content-type", "application/octet-stream").body(sealed).timeout(timeout).send().await?;
    let status = res.status();
    let answer = web::body_up_to(res, MAX_ANSWER).await?;
    if !status.is_success() {
        return Err(Refused { status, body: String::from_utf8_lossy(&answer).into_owned() }.into());
    }
    key.open(&nonce, &answer).ok_or_else(|| anyhow::anyhow!("the answer does not come from the server that made this token"))
}

pub fn id(r: &Value) -> &str {
    r["id"].as_str().unwrap_or_default()
}

pub fn remove(coll: &str, id: &str) -> Value {
    json!({"method": "DELETE", "url": format!("/api/collections/{coll}/records/{id}")})
}

pub fn put_record(coll: &str, r: &Value) -> Value {
    json!({"method": "PUT", "url": format!("/api/collections/{coll}/records"), "body": r})
}

/// The record as the other server keeps it: without what each writes for itself.
pub fn bare(r: &Value) -> Value {
    Value::Object(r.as_object().into_iter().flatten().filter(|(k, _)| !OWN.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect())
}

/// Whether the copy already says what the other server says. Passwords are sealed with a key of
/// each server, and a new nonce each time: they are compared open.
fn same(mine: &Value, theirs: &Value) -> bool {
    let mut mine = mine.clone();
    vault::open_all(&mut mine);
    theirs.as_object().is_some_and(|o| o.iter().all(|(k, v)| mine[k] == *v))
}

/// The writes that turn `mine` into `theirs`. Deletions first: a record made again under
/// another id may hold a name that must be unique.
pub fn changes(coll: &str, mine: &[Value], theirs: &[Value]) -> Vec<Value> {
    let known: HashMap<&str, &Value> = mine.iter().map(|r| (id(r), r)).collect();
    let kept: HashSet<&str> = theirs.iter().map(id).collect();
    let mut out: Vec<Value> = mine.iter().map(id).filter(|i| !kept.contains(i)).map(|i| remove(coll, i)).collect();
    out.extend(theirs.iter().filter(|r| !known.get(id(r)).is_some_and(|m| same(m, r))).map(|r| {
        let mut r = r.clone();
        if let Some(snmp) = r.get_mut("snmp").filter(|s| coll == "probes" && s.is_object()) {
            vault::seal_fields(snmp, &Value::Null, vault::SNMP);
        }
        put_record(coll, &r)
    }));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A server that answers what it is asked, as the real routes do, and keeps what crossed the
    /// network.
    async fn echo(token: &'static str) -> (String, std::sync::Arc<std::sync::Mutex<Vec<(HeaderMap, Vec<u8>)>>>) {
        let seen = std::sync::Arc::new(std::sync::Mutex::new(vec![]));
        let kept = seen.clone();
        let app = axum::Router::new().fallback(move |req: Request| {
            let kept = kept.clone();
            async move {
                let (head, body) = req.into_parts();
                let bytes = to_bytes(body, 1 << 20).await.unwrap();
                kept.lock().unwrap().push((head.headers.clone(), bytes.to_vec()));
                let req = Request::from_parts(head, bytes.into());
                let (v, reply) = open_call::<Value>(&sha256_hex(token.as_bytes()), req, 1 << 20).await?;
                reply.json(&json!({"got": v}))
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });
        (format!("http://{addr}"), seen)
    }

    #[tokio::test]
    async fn a_sealed_call_shows_nothing_and_opens_for_its_token_alone() {
        let (server, seen) = echo("right").await;
        let http = reqwest::Client::new();
        let asked = json!({"key": "agent-secret"});
        let call = |token: &'static str| ask(&http, &server, "/api/x", token, &asked, Duration::from_secs(5));
        let got: Value = serde_json::from_slice(&call("right").await.unwrap()).unwrap();
        assert_eq!(got["got"]["key"], "agent-secret");
        let refused = call("wrong").await.unwrap_err();
        assert_eq!(refused.downcast_ref::<Refused>().map(|r| r.status.as_u16()), Some(401));

        let (head, body) = seen.lock().unwrap()[0].clone();
        let crossed = format!("{head:?} {}", String::from_utf8_lossy(&body));
        for secret in ["right", "agent-secret", &sha256_hex(b"right")] {
            assert!(!crossed.contains(secret), "{secret} crossed the network");
        }
        // What someone who listened can do with it: nothing on another path, nor later.
        let again = |path: &str, ts: &str| http.post(format!("{server}{path}")).header(TIME, ts).header(SIGNATURE, head[SIGNATURE].clone()).body(body.clone()).send();
        let ts = head[TIME].to_str().unwrap();
        assert_eq!(again("/api/y", ts).await.unwrap().status(), 401);
        assert_eq!(again("/api/x", &(now() + 10).to_string()).await.unwrap().status(), 401);
    }

    #[tokio::test]
    async fn an_old_call_or_one_without_a_token_set_is_refused() {
        let call = |hash: &str, ts: u64| Request::post("/api/x").header(TIME, ts).header(SIGNATURE, sign(hash, ts, b"/api/x")).body(key(hash).seal(&bound("/api/x", ts), b"{}").into()).unwrap();
        assert!(open_call::<Value>("h", call("h", now()), 99).await.is_ok());
        assert!(open_call::<Value>("h", call("h", now() - WINDOW_S - 5), 99).await.is_err());
        assert!(open_call::<Value>("", call("", now()), 99).await.is_err());
    }

    #[test]
    fn only_what_differs_is_written_and_what_is_gone_goes_first() {
        let mine = [json!({"id": "a", "name": "nas", "updated": "x", "last_sent": "mine"}), json!({"id": "b", "name": "old"}), json!({"id": "c", "name": "web"})];
        let theirs = [json!({"id": "a", "name": "nas"}), json!({"id": "c", "name": "web-01"}), json!({"id": "d", "name": "new"})];
        let w = changes("notif_rules", &mine, &theirs);
        assert_eq!(w.iter().map(|w| w["method"].as_str().unwrap()).collect::<Vec<_>>(), ["DELETE", "PUT", "PUT"]);
        assert_eq!((w[0]["url"].as_str(), w[1]["body"]["name"].as_str(), w[2]["body"]["id"].as_str()), (Some("/api/collections/notif_rules/records/b"), Some("web-01"), Some("d")));
        assert!(changes("hosts", &theirs, &theirs).is_empty(), "nothing to write");
    }

    #[test]
    fn what_each_server_writes_for_itself_is_not_copied() {
        assert_eq!(bare(&json!({"id": "a", "created": "x", "updated": "y", "collectionName": "hosts", "last_sent": "z", "token": "t"})), json!({"id": "a", "token": "t"}));
    }
}
