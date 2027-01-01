//! Who changed what: one line per change made by a signed-in person or an API token, and per
//! sign-in. Written from the middleware every request crosses, so that a new route is covered
//! without a thought. Reads, and what agents send, are not changes: nothing is written for them.

use crate::{auth::{Person, Via}, ApiResult, Core};
use axum::{
    extract::{MatchedPath, Query, Request, State},
    http::Method,
    routing::get,
    Json, Router,
};
use crate::in_days;
use jiff::Timestamp;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

const KEEP_DAYS: i64 = 180;
const MAX_DETAIL: usize = 300;
const PAGE: &str = "100";
/// Routes that take a body but change nothing anyone would look for later.
const QUIET: &[&str] = &[
    "/api/notify/preview", "/api/notify/translate", "/api/pages/preview", "/api/probes/reload", "/api/pipelines/refresh",
    "/api/ipam/simulate", "/api/system/check", "/api/proxmox/test", "/api/dns/check", "/api/costs/cre", "/api/auth/passkey/register/start", "/api/auth/totp/start",
];

#[derive(Default, Clone)]
struct Entry {
    who: Option<(String, Via)>,
    target: String,
    detail: String,
}

/// Follows one request: the session extractor says who, a handler may say what.
#[derive(Default, Clone)]
pub struct Trail(Arc<Mutex<Entry>>);

impl Trail {
    pub(crate) fn who(&self, uid: &str, via: Via) {
        self.0.lock().unwrap().who = Some((uid.into(), via));
    }

    /// What was changed, by name, and how. Never a secret: admins read it in plain text.
    pub fn note(&self, target: &str, detail: impl Into<String>) {
        let mut e = self.0.lock().unwrap();
        (e.target, e.detail) = (target.into(), detail.into().chars().take(MAX_DETAIL).collect());
    }
}

/// What a request would be recorded as, `None` when it changes nothing.
pub(crate) fn action(req: &Request) -> Option<(String, String)> {
    let path = req.uri().path();
    if matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) || QUIET.contains(&path) {
        return None;
    }
    let route = req.extensions().get::<MatchedPath>().map_or(path, MatchedPath::as_str);
    Some((format!("{} {route}", req.method()), values(route, path)))
}

/// The variable parts of a path: `abc` of `/api/hosts/abc` on the route `/api/hosts/{id}`.
fn values(route: &str, path: &str) -> String {
    route.split('/').zip(path.split('/')).filter(|(r, _)| r.starts_with('{')).map(|(_, p)| p).collect::<Vec<_>>().join(" ")
}

pub(crate) async fn finish(core: &Core, trail: Trail, (action, values): (String, String)) {
    let e = trail.0.lock().unwrap().clone();
    let Some((uid, via)) = e.who else { return };
    let who = crate::auth::account(core, &uid).await.ok().flatten().map_or(uid, |a| a.email);
    write(core, &who, if via == Via::Token { "token" } else { "web" }, &action, if e.target.is_empty() { &values } else { &e.target }, &e.detail).await;
}

pub(crate) async fn write(core: &Core, who: &str, via: &str, action: &str, target: &str, detail: &str) {
    let row = json!({"who": who, "via": via, "action": action, "target": target, "detail": detail});
    if let Err(e) = core.pb.create("audit", &row).await {
        eprintln!("cannot write the audit log: {e:#}");
    }
}

async fn list(_: Person, State(core): State<Arc<Core>>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<Value>> {
    let page = q.get("page").and_then(|p| p.parse::<u32>().ok()).unwrap_or(1).to_string();
    let res = core.pb.list_page("audit", &[("sort", "-created"), ("page", &page), ("perPage", PAGE)]).await?;
    let rows = res["items"].as_array().into_iter().flatten().map(|r| json!({"id": r["id"], "created": r["created"], "who": r["who"], "via": r["via"], "action": r["action"], "target": r["target"], "detail": r["detail"]}));
    Ok(Json(json!({"items": rows.collect::<Vec<_>>(), "totalItems": res["totalItems"]})))
}

/// Forgets old lines, once a day.
pub fn spawn(core: Arc<Core>) {
    crate::web::every(std::time::Duration::from_secs(86400), "audit retention", move || {
        let core = core.clone();
        async move { core.pb.prune("audit", "created", Timestamp::now() - in_days(KEEP_DAYS)).await }
    });
}

pub fn router() -> Router<Arc<Core>> {
    Router::new().route("/api/audit", get(list))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_are_recorded_and_reads_are_not() {
        let req = |m: Method, p: &str| action(&Request::builder().method(m).uri(p).body(axum::body::Body::empty()).unwrap()).map(|a| a.0);
        assert_eq!(req(Method::DELETE, "/api/hosts/abc?x=1").as_deref(), Some("DELETE /api/hosts/abc"));
        assert_eq!(req(Method::GET, "/api/hosts"), None);
        assert_eq!(req(Method::POST, "/api/notify/preview"), None);
        assert_eq!(values("/api/c/{coll}/{id}", "/api/c/hardware/abc"), "hardware abc");
        assert_eq!(values("/api/settings/{key}", "/api/settings/tempo"), "tempo");
        assert_eq!(values("/api/sync", "/api/sync"), "");
    }
}
