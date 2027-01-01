//! The look a server gives every device that has not chosen its own: theme, menu, name. What
//! each value means is for the web interface (web/src/ui/look.ts), which drops what it does not
//! know.

use crate::{auth::{Person, Session}, ApiError, ApiResult, Core};
use axum::{extract::State, routing::get, Json, Router};
use serde_json::{json, Value};
use std::sync::Arc;

const MAX: usize = 8 * 1024;

fn check(v: &Value) -> ApiResult<()> {
    if !v.is_object() || v.to_string().len() > MAX {
        return Err(ApiError::bad_request("the look must be an object of 8 KB at most"));
    }
    Ok(())
}

/// `key`: one setting per server, as both may share a database and their menus differ.
pub fn router(key: &'static str) -> Router<Arc<Core>> {
    let read = move |_: Session, State(core): State<Arc<Core>>| async move { ApiResult::Ok(Json(core.pb.setting(key).await?.filter(Value::is_object).unwrap_or_else(|| json!({})))) };
    let write = move |_: Person, State(core): State<Arc<Core>>, Json(v): Json<Value>| async move {
        check(&v)?;
        core.pb.set_setting(key, &v).await?;
        ApiResult::Ok(Json(Value::Null))
    };
    Router::new().route("/api/interface", get(read).put(write))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_is_a_small_object() {
        assert!(check(&json!({"theme": "light"})).is_ok() && check(&json!([])).is_err() && check(&json!({"name": "x".repeat(MAX)})).is_err());
    }
}
