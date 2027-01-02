//! Generic, allow-listed proxy to PocketBase collections, so inventory-style
//! pages need no bespoke endpoints.

use crate::{audit::Trail, auth::{Session, Via}, ApiError, ApiResult, Core};
use axum::{
    extract::{Path, Query, State},
    routing::get,
    Extension, Json, Router,
};
use serde_json::{Map, Value};
use std::{collections::HashMap, sync::Arc};

pub struct Spec {
    pub name: &'static str,
    /// Never returned to the browser and never writable from it.
    pub hidden: &'static [&'static str],
    /// Keep a history of the changes made from the web interface, shown on the record's page.
    pub history: bool,
}

/// Collections of credentials: an API token neither reads nor writes them, so it cannot
/// mint itself an MCP token.
const CREDENTIALS: &[&str] = &["mcp_tokens", "api_tokens", "passkeys"];

/// What an account that only reads never sees: channel addresses hold passwords and webhook keys.
const ADMIN_ONLY: &[&str] = &["notif_channels"];
/// Secrets among the fields of a collection it does see.
const PRIVATE: &[(&str, &[&str])] = &[("probes", &["snmp", "push_token"]), ("pipelines", &["token"]), ("notif_rules", &["last_error"])];

/// Objects whose password fields are sealed at rest and masked to the browser, see `vault`.
const SEALED: &[(&str, &str, &[&str])] = &[("probes", "snmp", crate::vault::SNMP)];

fn seal(coll: &str, body: &mut Value, old: &Value) {
    for (_, field, secrets) in SEALED.iter().filter(|(c, _, _)| *c == coll) {
        if let Some(v) = body.get_mut(*field).filter(|v| v.is_object()) {
            crate::vault::seal_fields(v, &old[*field], secrets);
        }
    }
}

fn private(session: &Session, coll: &str) -> &'static [&'static str] {
    PRIVATE.iter().find(|(c, _)| session.2 && *c == coll).map_or(&[], |(_, f)| f)
}

/// Whether a filter or a sort names a field that the answer would hide, or reaches into other
/// collections: telling which records match would give it away, one letter at a time. Comments are
/// refused too: PocketBase skips them, so a quote in one would hide what follows from this check.
fn pries(expr: &str, forbidden: &[&str]) -> bool {
    let (mut bare, mut quote, mut escaped) = (String::new(), None, false);
    for c in expr.chars() {
        match quote {
            Some(q) => {
                if !escaped && c == q { quote = None; }
                escaped = !escaped && c == '\\';
            }
            None if c == '"' || c == '\'' => { quote = Some(c); bare.push(' '); }
            None => bare.push(c),
        }
    }
    bare.contains("//") || bare.contains('@') && !bare.split('@').skip(1).all(|m| ["now", "today", "yesterday", "tomorrow", "month", "year", "week", "day", "hour", "minute", "second"].iter().any(|d| m.starts_with(d)))
        || bare.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|w| forbidden.contains(&w))
}

fn spec(core: &Core, session: &Session, name: &str) -> ApiResult<&'static Spec> {
    let s = core.crud.iter().find(|s| s.name == name).ok_or_else(ApiError::not_found)?;
    if session.1 == Via::Token && CREDENTIALS.contains(&s.name) {
        return Err(ApiError::new(axum::http::StatusCode::FORBIDDEN, "an API token cannot do this: sign in to the web interface"));
    }
    if session.2 && (CREDENTIALS.contains(&s.name) || ADMIN_ONLY.contains(&s.name)) {
        return Err(ApiError::new(axum::http::StatusCode::FORBIDDEN, "this account can only read"));
    }
    Ok(s)
}

fn strip(mut v: Value, s: &Spec, private: &[&str]) -> Value {
    for (_, field, secrets) in SEALED.iter().filter(|(c, _, _)| *c == s.name) {
        if let Some(o) = v.get_mut(*field) {
            crate::vault::mask_fields(o, secrets);
        }
    }
    if let Some(o) = v.as_object_mut() {
        s.hidden.iter().chain(private).for_each(|f| drop(o.remove(*f)));
        o.remove("collectionId");
        o.remove("collectionName");
    }
    v
}

fn writable(body: Map<String, Value>, s: &Spec) -> Value {
    Value::Object(body.into_iter().filter(|(k, _)| !s.hidden.contains(&k.as_str())).collect())
}

/// Fields set on the request that the save actually changed, with their values before and after.
fn diff(old: &Value, new: &Value, keys: &[String]) -> Vec<Value> {
    // Notes can be long; the history only needs to show what moved.
    let short = |v: &Value| match v.as_str() {
        Some(t) if t.chars().count() > 200 => Value::String(t.chars().take(200).chain("…".chars()).collect()),
        _ => v.clone(),
    };
    keys.iter().filter(|k| old[k.as_str()] != new[k.as_str()]).map(|k| serde_json::json!({"field": k, "from": short(&old[k.as_str()]), "to": short(&new[k.as_str()])})).collect()
}

fn title(v: &Value) -> &str {
    ["name", "title", "address"].iter().find_map(|k| v[*k].as_str().filter(|t| !t.is_empty())).unwrap_or_default()
}

/// One line of history. Written only when a person saves, so it adds no background disk writes.
async fn record(core: &Core, s: &Spec, rec: &Value, action: &str, changes: Vec<Value>) {
    if !s.history {
        return;
    }
    let row = serde_json::json!({"coll": s.name, "record": rec["id"], "name": title(rec), "action": action, "changes": changes});
    if let Err(e) = core.pb.create("history", &row).await {
        eprintln!("cannot record history of {}: {e:#}", s.name);
    }
}

async fn list(session: Session, State(core): State<Arc<Core>>, Path(coll): Path<String>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    let pick = |k: &str, d: &'static str| q.get(k).map_or(d, String::as_str);
    let private = private(&session, s.name);
    let forbidden: Vec<&str> = s.hidden.iter().chain(private).copied().collect();
    if pries(pick("filter", ""), &forbidden) || pries(pick("sort", ""), &forbidden) {
        return Err(ApiError::bad_request("this filter or sort names a hidden field"));
    }
    let res = core
        .pb
        .list_page(s.name, &[("filter", pick("filter", "")), ("sort", pick("sort", "")), ("page", pick("page", "1")), ("perPage", pick("perPage", "200"))])
        .await
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let items: Vec<Value> = res["items"].as_array().cloned().unwrap_or_default().into_iter().map(|v| strip(v, s, private)).collect();
    Ok(Json(serde_json::json!({"items": items, "totalItems": res["totalItems"]})))
}

async fn create(session: Session, State(core): State<Arc<Core>>, Path(coll): Path<String>, Extension(trail): Extension<Trail>, Json(body): Json<Map<String, Value>>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    let mut body = writable(body, s);
    seal(s.name, &mut body, &Value::Null);
    let rec = core.pb.create(s.name, &body).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    record(&core, s, &rec, "create", vec![]).await;
    trail.note(&format!("{} {}", s.name, title(&rec)), "");
    Ok(Json(strip(rec, s, &[])))
}

async fn one(session: Session, State(core): State<Arc<Core>>, Path((coll, id)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    let rec = core.pb.get(s.name, &id).await.map_err(|_| ApiError::not_found())?;
    Ok(Json(strip(rec, s, private(&session, s.name))))
}

async fn update(session: Session, State(core): State<Arc<Core>>, Path((coll, id)): Path<(String, String)>, Extension(trail): Extension<Trail>, Json(body): Json<Map<String, Value>>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    let mut body = writable(body, s);
    let sealed = SEALED.iter().any(|(c, f, _)| *c == s.name && body.get(*f).is_some());
    let old = if s.history || sealed { core.pb.get(s.name, &id).await.map_err(|_| ApiError::not_found())? } else { Value::Null };
    seal(s.name, &mut body, &old);
    let rec = core.pb.update(s.name, &id, &body).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let keys: Vec<String> = body.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    trail.note(&format!("{} {}", s.name, title(&rec)), keys.join(", "));
    let changes = diff(&old, &rec, &keys);
    if !changes.is_empty() {
        record(&core, s, &rec, "update", changes).await;
    }
    Ok(Json(strip(rec, s, &[])))
}

async fn remove(session: Session, State(core): State<Arc<Core>>, Path((coll, id)): Path<(String, String)>, Extension(trail): Extension<Trail>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    if let Ok(rec) = core.pb.get(s.name, &id).await {
        trail.note(&format!("{} {}", s.name, title(&rec)), "");
    }
    core.pb.delete(s.name, &id).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    // The record's files go with it. The manager's hourly sweep catches any left behind.
    if s.name != "attachments" && core.crud.iter().any(|c| c.name == "attachments") {
        let filter = format!("coll = {} && record = {}", crate::pb_quote(s.name), crate::pb_quote(&id));
        if let Ok(files) = core.pb.list("attachments", &filter, "").await {
            let reqs: Vec<Value> = files.iter().map(|f| serde_json::json!({"method": "DELETE", "url": format!("/api/collections/attachments/records/{}", f["id"].as_str().unwrap_or_default())})).collect();
            if !reqs.is_empty() {
                let _ = core.pb.batch(reqs).await;
            }
        }
    }
    Ok(Json(Value::Null))
}

/// Changes of one record, newest first.
async fn history(session: Session, State(core): State<Arc<Core>>, Path((coll, id)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let s = spec(&core, &session, &coll)?;
    if !s.history || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ApiError::not_found());
    }
    let filter = format!("coll = {} && record = {}", crate::pb_quote(s.name), crate::pb_quote(&id));
    let res = core.pb.list_page("history", &[("filter", &filter), ("sort", "-created"), ("perPage", "200")]).await?;
    Ok(Json(res["items"].clone()))
}

pub fn router() -> Router<Arc<Core>> {
    Router::new().route("/api/c/{coll}", get(list).post(create)).route("/api/c/{coll}/{id}", get(one).patch(update).delete(remove)).route("/api/c/{coll}/{id}/history", get(history))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hidden_fields_never_cross_the_boundary() {
        let s = Spec { name: "hosts", hidden: &["key"], history: false };
        assert_eq!(strip(json!({"id": "1", "key": "secret", "collectionId": "x"}), &s, &[]), json!({"id": "1"}));
        let Value::Object(body) = json!({"name": "a", "key": "attack"}) else { unreachable!() };
        assert_eq!(writable(body, &s), json!({"name": "a"}));
    }

    #[test]
    fn a_filter_cannot_guess_a_hidden_field() {
        let hidden = ["key", "token"];
        for bad in ["key ~ 'a'", "name = 'x' || token~\"a\"", "-token", "host.key = 'a'", "@collection.users.email ~ 'a'", "'it\\'s' = name && key = 'x'", "name = 'nas' // '\n&& key ~ 'a%'", "name = 'nas' // \"\n&& key ~ 'a%'"] {
            assert!(pries(bad, &hidden), "{bad}");
        }
        for fine in ["", "open=false && resolved_at>=\"2026-01-01\"", "name ~ 'key'", "name = 'a\\'key'", "created > @now", "url = 'https://nas.lan'", "coll = 'x' && record = 'token'", "-created"] {
            assert!(!pries(fine, &hidden), "{fine}");
        }
    }

    #[test]
    fn a_viewer_sees_no_secret_of_a_probe() {
        let viewer = |v| Session("u".into(), Via::Cookie, v);
        assert_eq!(private(&viewer(true), "probes"), ["snmp", "push_token"]);
        assert!(private(&viewer(false), "probes").is_empty() && private(&viewer(true), "hosts").is_empty());
    }

    #[test]
    fn history_keeps_only_what_the_save_changed() {
        let keys = ["name".to_string(), "status".to_string(), "notes".to_string()];
        let long = "x".repeat(300);
        let old = json!({"name": "nas", "status": "Spare", "notes": "", "updated": "a"});
        let new = json!({"name": "nas", "status": "In service", "notes": long, "updated": "b"});
        let d = diff(&old, &new, &keys);
        assert_eq!(d.len(), 2, "unchanged and unsent fields stay out: {d:?}");
        assert_eq!(d[0], json!({"field": "status", "from": "Spare", "to": "In service"}));
        assert_eq!(d[1]["to"].as_str().unwrap().chars().count(), 201);
        assert!(diff(&old, &old, &keys).is_empty());
    }
}
