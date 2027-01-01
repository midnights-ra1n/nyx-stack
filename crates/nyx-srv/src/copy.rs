//! What a server needs to keep a copy of another one of its kind: the stand-in of a monitor's
//! cluster, and the manager's read-only copy.

use crate::{vault, ApiError, ApiResult, Pb};
use axum::http::{HeaderMap, StatusCode};
use nyx_proto::sha256_hex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// Fields each server writes for itself.
const OWN: [&str; 6] = ["created", "updated", "collectionId", "collectionName", "last_sent", "last_error"];

/// The bearer token of the other server must hash to the one kept in `setting`.
pub async fn authorize(pb: &Pb, headers: &HeaderMap, setting: &str) -> ApiResult<()> {
    let denied = || ApiError::new(StatusCode::UNAUTHORIZED, "invalid token");
    let given = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(denied)?;
    let stored = pb.setting(setting).await?.ok_or_else(denied)?;
    if stored.as_str() == Some(sha256_hex(given.as_bytes()).as_str()) { Ok(()) } else { Err(denied()) }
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
