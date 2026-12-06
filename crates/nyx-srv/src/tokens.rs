//! Personal API tokens, for scripts and other apps: `Authorization: Bearer nyx_…`.
//!
//! Only a SHA-256 of each token is stored. A token is read-only (GET and HEAD) or read and
//! write, may expire, and can be revoked at once. It acts as the account that made it, but
//! never reaches what hands out secrets: see [`crate::auth::Person`].

use crate::{auth::Person, pb_date, pb_quote, random_hex, ApiError, ApiResult, Core};
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, Method, StatusCode},
    routing::{delete, get},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// Every token starts with it, so secret scanners and people recognize one.
pub const PREFIX: &str = "nyx_";
const MAX_DAYS: i64 = 3650;

/// The bearer token of a request, when it is an API token. Other bearer tokens (the
/// manager's link, metrics, Home Assistant) have their own routes and are not looked at.
pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let t = headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")?.trim();
    t.starts_with(PREFIX).then_some(t)
}

fn parse_date(v: &Value) -> Option<DateTime<Utc>> {
    let s = v.as_str().filter(|s| !s.is_empty())?;
    DateTime::parse_from_rfc3339(&s.replacen(' ', "T", 1)).ok().map(|d| d.to_utc())
}

/// Whether a token record allows this request now. Pure, for the tests.
fn allows(row: &Value, method: &Method, now: DateTime<Utc>) -> Result<(), ApiError> {
    if parse_date(&row["expires"]).is_some_and(|e| e <= now) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "this API token has expired"));
    }
    let reads = matches!(*method, Method::GET | Method::HEAD);
    if !reads && row["scope"] != "write" {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "this API token can only read"));
    }
    Ok(())
}

/// The account a valid token acts as.
pub async fn check(core: &Core, token: &str, method: &Method) -> ApiResult<String> {
    let invalid = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid API token");
    let hash = nyx_proto::sha256_hex(token.as_bytes());
    let row = core.pb.first("api_tokens", &format!("token_hash = {}", pb_quote(&hash))).await?.ok_or_else(invalid)?;
    let now = Utc::now();
    allows(&row, method, now)?;
    // Once an hour at most: a script polling every few seconds must not write to disk each time.
    if parse_date(&row["last_used"]).is_none_or(|t| now - t > Duration::hours(1)) {
        let _ = core.pb.update("api_tokens", row["id"].as_str().unwrap_or_default(), &json!({"last_used": pb_date(now)})).await;
    }
    row["user"].as_str().filter(|u| !u.is_empty()).map(str::to_string).ok_or_else(invalid)
}

fn public(r: &Value) -> Value {
    json!({"id": r["id"], "name": r["name"], "hint": r["hint"], "scope": r["scope"], "expires": r["expires"], "last_used": r["last_used"], "created": r["created"]})
}

async fn list(Person(uid): Person, State(core): State<Arc<Core>>) -> ApiResult<Json<Value>> {
    let rows = core.pb.list("api_tokens", &format!("user = {}", pb_quote(&uid)), "-created").await?;
    Ok(Json(json!(rows.iter().map(public).collect::<Vec<_>>())))
}

#[derive(Deserialize)]
struct NewToken {
    name: String,
    /// `read` or `write`.
    #[serde(default)]
    scope: String,
    /// Days until it expires; 0 or absent: never.
    #[serde(default)]
    days: i64,
}

async fn create(Person(uid): Person, State(core): State<Arc<Core>>, Json(b): Json<NewToken>) -> ApiResult<Json<Value>> {
    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(ApiError::bad_request("a token needs a name of 1 to 80 characters"));
    }
    let scope = match b.scope.as_str() {
        "" | "read" => "read",
        "write" => "write",
        _ => return Err(ApiError::bad_request("scope is read or write")),
    };
    if !(0..=MAX_DAYS).contains(&b.days) {
        return Err(ApiError::bad_request("days is between 0 (never expires) and 3650"));
    }
    let token = format!("{PREFIX}{}", random_hex(24));
    let expires = if b.days > 0 { pb_date(Utc::now() + Duration::days(b.days)) } else { String::new() };
    let row = json!({
        "user": uid, "name": name, "scope": scope, "expires": expires,
        "token_hash": nyx_proto::sha256_hex(token.as_bytes()),
        // Enough to tell tokens apart in the list, never enough to use one.
        "hint": format!("{}…{}", &token[..8], &token[token.len() - 4..]),
    });
    let rec = core.pb.create("api_tokens", &row).await?;
    let mut out = public(&rec);
    out["token"] = json!(token);
    Ok(Json(out))
}

async fn revoke(Person(uid): Person, State(core): State<Arc<Core>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let row = core.pb.get("api_tokens", &id).await.map_err(|_| ApiError::not_found())?;
    if row["user"] != uid {
        return Err(ApiError::not_found());
    }
    core.pb.delete("api_tokens", &id).await?;
    Ok(Json(Value::Null))
}

/// The API in OpenAPI 3.1, built from docs/api.md by dev/openapi.mjs. Public: it holds no data.
async fn openapi() -> impl axum::response::IntoResponse {
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "public, max-age=3600")], include_str!("../../../docs/openapi.json"))
}

pub fn router() -> Router<Arc<Core>> {
    Router::new().route("/api/tokens", get(list).post(create)).route("/api/tokens/{id}", delete(revoke)).route("/api/openapi.json", get(openapi))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(v: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, v.parse().unwrap());
        h
    }

    #[test]
    fn only_api_tokens_are_taken_from_the_header() {
        assert_eq!(bearer(&headers("Bearer nyx_abc")), Some("nyx_abc"));
        assert_eq!(bearer(&headers("Bearer linktoken")), None, "the manager's link token is not an API token");
        assert_eq!(bearer(&headers("Basic nyx_abc")), None);
        assert_eq!(bearer(&HeaderMap::new()), None);
    }

    #[test]
    fn scope_and_expiry_are_enforced() {
        let now = Utc::now();
        let read = json!({"scope": "read", "expires": ""});
        let write = json!({"scope": "write", "expires": ""});
        assert!(allows(&read, &Method::GET, now).is_ok());
        assert!(allows(&read, &Method::HEAD, now).is_ok());
        for m in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            assert!(allows(&read, &m, now).is_err(), "{m} with a read token");
            assert!(allows(&write, &m, now).is_ok(), "{m} with a write token");
        }
        // A scope other than "write", even a made-up one, only reads.
        assert!(allows(&json!({"scope": "admin"}), &Method::POST, now).is_err());
        let past = json!({"scope": "write", "expires": pb_date(now - Duration::minutes(1))});
        let future = json!({"scope": "write", "expires": pb_date(now + Duration::days(1))});
        assert!(allows(&past, &Method::GET, now).is_err());
        assert!(allows(&future, &Method::GET, now).is_ok());
    }
}
