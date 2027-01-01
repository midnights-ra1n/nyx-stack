//! What people do about open alerts: someone takes care of one, and says so, so that the others
//! need not look. The alert stays open until the problem is over.

use crate::state::App;
use axum::{
    extract::{Path, State},
    routing::post,
    Extension, Json, Router,
};
use chrono::Utc;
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
    let row = app.core.pb.update("alerts", &id, &json!({"acked_at": pb_date(Utc::now()), "acked_by": who, "ack_note": note})).await?;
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

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/alerts/{id}/ack", post(ack).delete(release)).with_state(app)
}
