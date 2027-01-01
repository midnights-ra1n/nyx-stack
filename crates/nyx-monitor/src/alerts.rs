//! What people do about open alerts: someone takes care of one, and says so, so that the others
//! need not look. The alert stays open until the problem is over. When nobody does, a rule of
//! schedule `unacked` tells someone else, through its own channel.

use crate::state::{alert_start, epoch, lasted, App};
use axum::{
    extract::{Path, State},
    routing::post,
    Extension, Json, Router,
};
use jiff::{Timestamp, ZonedDateTime};
use nyx_srv::{audit::Trail, auth::{account, Session}, notify, pb_date, ApiError, ApiResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

const MAX_NOTE: usize = 500;

#[derive(Deserialize, Default)]
struct Ack {
    #[serde(default)]
    note: String,
}

/// The key and the text of an open alert.
fn open(app: &App, id: &str) -> ApiResult<(String, String)> {
    let st = app.lock();
    st.alerts.iter().find(|(_, a)| a.id == id).map(|(k, a)| (k.clone(), a.message.clone())).ok_or_else(|| ApiError::bad_request("this alert is over"))
}

fn mark(app: &App, key: &str, acked: bool) {
    if let Some(a) = app.lock().alerts.get_mut(key) {
        a.acked = acked;
    }
}

async fn ack(Session(uid, ..): Session, State(app): State<Arc<App>>, Path(id): Path<String>, Extension(trail): Extension<Trail>, body: Option<Json<Ack>>) -> ApiResult<Json<Value>> {
    let note: String = body.map(|b| b.0).unwrap_or_default().note.trim().chars().take(MAX_NOTE).collect();
    let (key, message) = open(&app, &id)?;
    let who = account(&app.core, &uid).await?.map_or(uid, |a| a.email);
    let row = app.core.pb.update("alerts", &id, &json!({"acked_at": pb_date(Timestamp::now()), "acked_by": who, "ack_note": note})).await?;
    mark(&app, &key, true);
    trail.note(&message, note.clone());
    let detail = if note.is_empty() { format!("By {who}.") } else { format!("By {who}: {note}") };
    notify::emit(&app.core, row["type"].as_str().unwrap_or("state"), "info", &format!("Taken care of: {message}"), &detail, row["host"].as_str().unwrap_or_default()).await;
    Ok(Json(Value::Null))
}

async fn release(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Extension(trail): Extension<Trail>) -> ApiResult<Json<Value>> {
    let (key, message) = open(&app, &id)?;
    app.core.pb.update("alerts", &id, &json!({"acked_at": "", "acked_by": "", "ack_note": ""})).await?;
    mark(&app, &key, false);
    trail.note(&message, "");
    Ok(Json(Value::Null))
}

/// The open alerts a rule is to tell of now: nobody's, old enough, of its kinds, and not told
/// already, or long enough ago.
fn overdue(rule: &Value, open: &[Value], now: i64) -> Vec<usize> {
    let f: notify::Filter = serde_json::from_value(rule.clone()).unwrap_or_default();
    let minutes = |k: &str| rule[k].as_i64().unwrap_or(0) * 60;
    let (after, repeat, id) = (minutes("after_min"), minutes("repeat_min"), rule["id"].as_str().unwrap_or_default());
    let kinds = rule["events"].as_array().map(Vec::as_slice).unwrap_or_default();
    open.iter().enumerate().filter(|(_, a)| {
        let told = a["escalated"][id].as_i64();
        now - alert_start(a) >= after && kinds.contains(&a["type"]) && f.takes(a) && told.is_none_or(|t| repeat > 0 && now - t >= repeat)
    }).map(|(i, _)| i).collect()
}

/// Every minute, on the monitor that alerts.
pub async fn escalate(app: &App) -> anyhow::Result<()> {
    let pb = &app.core.pb;
    let rules = pb.list("notif_rules", "schedule = 'unacked'", "").await?;
    if rules.is_empty() {
        return Ok(());
    }
    let mut open = pb.list("alerts", "open = true", "created").await?;
    open.retain(|a| epoch(&a["acked_at"]) == 0);
    for rule in &rules {
        let now = Timestamp::now();
        let due = overdue(rule, &open, now.as_second());
        let f: notify::Filter = serde_json::from_value(rule.clone()).unwrap_or_default();
        let wakes = f.quiet_crit && due.iter().any(|i| open[*i]["severity"] == "crit");
        if due.is_empty() || (f.quiet(ZonedDateTime::now().hour() as u32) && !wakes) {
            continue;
        }
        let events: Vec<Value> = due.iter().map(|i| &open[*i]).map(|a| json!({
            "type": a["type"], "severity": a["severity"], "title": a["message"], "host": a["host"], "created": pb_date(now),
            "message": format!("Open for {}, and nobody takes care of it.", lasted(now.as_second() - alert_start(a))),
        })).collect();
        let (id, sent) = (rule["id"].as_str().unwrap_or_default(), notify::send_digest(&app.core, rule, &events).await);
        // On failure the alerts stay untold: the next minute tries again.
        if let Err(e) = sent {
            pb.update("notif_rules", id, &json!({"last_error": format!("{e:#}")})).await?;
            continue;
        }
        let mut writes = vec![];
        for i in due {
            if !open[i]["escalated"].is_object() {
                open[i]["escalated"] = json!({});
            }
            open[i]["escalated"][id] = now.as_second().into();
            writes.push(json!({"method": "PATCH", "url": format!("/api/collections/alerts/records/{}", open[i]["id"].as_str().unwrap_or_default()), "body": {"escalated": open[i]["escalated"]}}));
        }
        pb.batch(writes).await?;
        pb.update("notif_rules", id, &json!({"last_sent": pb_date(now), "last_error": ""})).await?;
    }
    Ok(())
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/alerts/{id}/ack", post(ack).delete(release)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_tells_once_of_what_nobody_took_then_again_as_asked() {
        let now = epoch(&json!("2027-01-01 10:30:00.000Z"));
        let mut a = json!({"type": "state", "severity": "crit", "host": "nas", "created": "2027-01-01 10:00:00.000Z"});
        let rule = |after: i64, repeat: i64| json!({"id": "r", "events": ["state"], "severities": ["crit"], "after_min": after, "repeat_min": repeat});
        let due = |rule: Value, a: &Value| overdue(&rule, std::slice::from_ref(a), now).len();
        assert_eq!((due(rule(30, 0), &a), due(rule(31, 0), &a)), (1, 0));
        a["escalated"] = json!({"r": now - 600});
        assert_eq!((due(rule(30, 0), &a), due(rule(30, 10), &a), due(rule(30, 11), &a)), (0, 1, 0));
        let other = json!({"type": "state", "severity": "warn", "host": "nas", "created": "2027-01-01 08:00:00.000Z"});
        assert_eq!(due(rule(0, 0), &other), 0, "a severity the rule leaves out");
        let elsewhere = json!({"id": "r", "events": ["state"], "hosts": "web", "after_min": 1});
        assert_eq!(due(elsewhere, &json!({"type": "state", "severity": "crit", "host": "nas", "created": "2027-01-01 08:00:00.000Z"})), 0);
    }
}
