//! Read-only MCP server (Streamable HTTP, JSON responses, no SSE stream), HTTPS
//! only. Each role supplies its tools; tokens are stored hashed.

use jiff::Timestamp;
use crate::{auth::Person, pb_date, pb_quote, random_hex, ApiError, ApiResult, Core};
use axum::{
    extract::{Path, State},
    Extension,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{future::Future, pin::Pin, sync::Arc};

const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

pub type BoxFut = Pin<Box<dyn Future<Output = anyhow::Result<Value>> + Send>>;

/// A question worth asking often, which clients offer in their menus.
pub struct Prompt {
    pub name: &'static str,
    pub description: &'static str,
    pub text: &'static str,
}

pub struct Tools {
    /// What an assistant is told of this server before it calls anything.
    pub instructions: &'static str,
    pub prompts: Vec<Prompt>,
    /// `(name, description, JSON schema of the arguments)`.
    pub list: Vec<(&'static str, &'static str, Value)>,
    pub call: Box<dyn Fn(String, Value) -> BoxFut + Send + Sync>,
}

#[derive(Clone)]
struct Mcp {
    core: Arc<Core>,
    tools: Arc<Tools>,
}

fn reply(id: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn fail(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// What is wrong with the arguments of a call, in words an assistant can correct itself from.
/// Only what the tools rely on: required ones, types, listed values and names they know.
fn complaint(schema: &Value, args: &Value) -> Option<String> {
    let props = schema["properties"].as_object()?;
    if let Some(k) = schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str).find(|k| args[*k].is_null() || args[*k] == "") {
        return Some(format!("the argument {k} is required"));
    }
    // Some clients send a made-up argument to tools that take none.
    if props.is_empty() {
        return None;
    }
    let known = || props.keys().map(String::as_str).collect::<Vec<_>>().join(", ");
    args.as_object().into_iter().flatten().filter(|(_, v)| !v.is_null()).find_map(|(k, v)| {
        let Some(p) = props.get(k) else {
            return Some(format!("no argument {k}: this tool takes {}", known()));
        };
        let fits = match p["type"].as_str().unwrap_or_default() {
            "string" => v.is_string(),
            "boolean" => v.is_boolean(),
            "integer" => v.is_i64() || v.is_u64(),
            "number" => v.is_number(),
            "array" => v.is_array(),
            _ => true,
        };
        if !fits {
            return Some(format!("{k} must be of type {}", p["type"].as_str().unwrap_or_default()));
        }
        p["enum"].as_array().filter(|e| !e.contains(v)).map(|e| format!("{k} must be one of {}", e.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")))
    })
}

/// `list_hosts` → `List hosts`, for the clients that show a title.
fn title(name: &str) -> String {
    let t = name.replace('_', " ");
    t[..1].to_uppercase() + &t[1..]
}

/// Handle one JSON-RPC message; `None` for notifications, which get no answer.
pub async fn dispatch(tools: &Tools, msg: &Value) -> Option<Value> {
    let id = msg.get("id")?;
    let method = msg["method"].as_str().unwrap_or_default();
    Some(match method {
        "initialize" => {
            let asked = msg["params"]["protocolVersion"].as_str().unwrap_or_default();
            let version = PROTOCOL_VERSIONS.iter().find(|v| **v == asked).unwrap_or(&PROTOCOL_VERSIONS[0]);
            reply(id, json!({"protocolVersion": version, "capabilities": {"tools": {}, "prompts": {}}, "serverInfo": {"name": "nyx", "title": "Nyx", "version": env!("CARGO_PKG_VERSION")}, "instructions": tools.instructions}))
        }
        "ping" => reply(id, json!({})),
        "tools/list" => {
            // Read-only, on known data: clients may run them without asking each time.
            let list: Vec<Value> = tools.list.iter().map(|(n, d, s)| json!({"name": n, "title": title(n), "description": d, "inputSchema": s, "annotations": {"readOnlyHint": true, "openWorldHint": false}})).collect();
            reply(id, json!({"tools": list}))
        }
        "prompts/list" => {
            let list: Vec<Value> = tools.prompts.iter().map(|p| json!({"name": p.name, "title": title(p.name), "description": p.description})).collect();
            reply(id, json!({"prompts": list}))
        }
        "prompts/get" => match tools.prompts.iter().find(|p| msg["params"]["name"] == p.name) {
            Some(p) => reply(id, json!({"description": p.description, "messages": [{"role": "user", "content": {"type": "text", "text": p.text}}]})),
            None => fail(id, -32602, "unknown prompt"),
        },
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or_default();
            let Some((.., schema)) = tools.list.iter().find(|(n, ..)| *n == name) else {
                return Some(fail(id, -32602, "unknown tool"));
            };
            let args = msg["params"]["arguments"].clone();
            // As a result, not a protocol error: the assistant reads it and calls again.
            let wrong = |why: String| reply(id, json!({"content": [{"type": "text", "text": why}], "isError": true}));
            if let Some(why) = complaint(schema, &args) {
                return Some(wrong(why));
            }
            match (tools.call)(name.to_string(), args).await {
                Ok(v) => reply(id, json!({"content": [{"type": "text", "text": v.to_string()}]})),
                Err(e) => wrong(format!("{e:#}")),
            }
        }
        _ => fail(id, -32601, "method not found"),
    })
}

/// True only if the request truly arrived over TLS: natively, or through a proxy
/// that says so while the public URL is https as well. A request sealed through the
/// Cloudflare relay, by `nyx-mcp`, was encrypted end to end and counts too.
fn request_is_https(core: &Core, headers: &HeaderMap, sealed: bool) -> bool {
    let proxied = headers.get("x-forwarded-proto").is_some_and(|v| v == "https");
    sealed || (core.https_enabled() && (core.env.tls_cert.is_some() || proxied))
}

async fn token_valid(core: &Core, token: &str) -> anyhow::Result<bool> {
    let hash = nyx_proto::sha256_hex(token.as_bytes());
    let Some(row) = core.pb.first("mcp_tokens", &format!("token_hash = {}", pb_quote(&hash))).await? else { return Ok(false) };
    let id = row["id"].as_str().unwrap_or_default();
    core.pb.update("mcp_tokens", id, &json!({"last_used": pb_date(Timestamp::now())})).await?;
    Ok(true)
}

async fn handle(m: &Mcp, headers: &HeaderMap, sealed: bool, token: Option<&str>, msg: Value) -> Response {
    if !request_is_https(&m.core, headers, sealed) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "MCP is only served over HTTPS"}))).into_response();
    }
    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    match token.or(bearer) {
        Some(t) if token_valid(&m.core, t).await.unwrap_or(false) => {}
        _ => return (StatusCode::UNAUTHORIZED, Json(json!({"error": "invalid token"}))).into_response(),
    }
    match dispatch(&m.tools, &msg).await {
        Some(v) => Json(v).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

async fn with_header(State(m): State<Mcp>, sealed: Option<Extension<crate::relay::Sealed>>, headers: HeaderMap, Json(msg): Json<Value>) -> Response {
    handle(&m, &headers, sealed.is_some(), None, msg).await
}

/// For clients that can only be given a URL.
async fn with_path(State(m): State<Mcp>, sealed: Option<Extension<crate::relay::Sealed>>, Path(token): Path<String>, headers: HeaderMap, Json(msg): Json<Value>) -> Response {
    handle(&m, &headers, sealed.is_some(), Some(&token), msg).await
}

#[derive(Deserialize)]
struct NewToken {
    name: String,
}

async fn create_token(_: Person, State(core): State<Arc<Core>>, Json(b): Json<NewToken>) -> ApiResult<Json<Value>> {
    // Behind the relay, `nyx-mcp` seals the calls: no HTTPS address of its own needed.
    if !core.https_enabled() && core.env.relay_url.is_none() {
        return Err(ApiError::bad_request("MCP needs an https:// NYX_PUBLIC_URL or the Cloudflare relay"));
    }
    let token = random_hex(32);
    core.pb.create("mcp_tokens", &json!({"name": b.name, "token_hash": nyx_proto::sha256_hex(token.as_bytes())})).await?;
    Ok(Json(json!({"token": token, "url": format!("{}/mcp", core.env.public_url)})))
}

pub fn router(core: Arc<Core>, tools: Tools) -> Router {
    let m = Mcp { core: core.clone(), tools: Arc::new(tools) };
    let public = Router::new().route("/mcp", post(with_header)).route("/mcp/{token}", post(with_path)).with_state(m);
    let admin = Router::new().route("/api/mcp/tokens", post(create_token)).with_state(core);
    public.merge(admin)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools() -> Tools {
        Tools {
            instructions: "Start with status.",
            prompts: vec![Prompt { name: "health_check", description: "The state of the lab", text: "How is my lab?" }],
            list: vec![("status", "Infra status", json!({"type": "object"})), ("find_it", "Finds", json!({"type": "object", "required": ["name"], "properties": {"name": {"type": "string"}, "limit": {"type": "integer"}, "state": {"type": "string", "enum": ["up", "down"]}}}))],
            call: Box::new(|name, _| Box::pin(async move { if name == "status" { Ok(json!({"ok": true})) } else { anyhow::bail!("no") } })),
        }
    }

    fn rpc(id: i64, method: &str, params: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
    }

    #[tokio::test]
    async fn negotiates_and_lists() {
        let t = tools();
        let r = dispatch(&t, &rpc(1, "initialize", json!({"protocolVersion": "2025-06-18"}))).await.unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-06-18");
        let r = dispatch(&t, &rpc(1, "initialize", json!({"protocolVersion": "1999-01-01"}))).await.unwrap();
        assert_eq!(r["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);
        let r = dispatch(&t, &rpc(2, "tools/list", json!({}))).await.unwrap();
        assert_eq!(r["result"]["tools"][0]["name"], "status");
        assert_eq!((r["result"]["tools"][1]["title"].as_str(), r["result"]["tools"][1]["annotations"]["readOnlyHint"].as_bool()), (Some("Find it"), Some(true)));
    }

    #[tokio::test]
    async fn prompts_are_listed_and_given() {
        let t = tools();
        let r = dispatch(&t, &rpc(1, "prompts/list", json!({}))).await.unwrap();
        assert_eq!(r["result"]["prompts"][0]["name"], "health_check");
        let r = dispatch(&t, &rpc(2, "prompts/get", json!({"name": "health_check"}))).await.unwrap();
        assert_eq!(r["result"]["messages"][0]["content"]["text"], "How is my lab?");
        assert_eq!(dispatch(&t, &rpc(3, "prompts/get", json!({"name": "x"}))).await.unwrap()["error"]["code"], -32602);
    }

    #[test]
    fn wrong_arguments_are_told_in_words() {
        let schema = tools().list[1].2.clone();
        let says = |args: Value| complaint(&schema, &args).unwrap_or_default();
        assert_eq!(says(json!({"name": "nas", "limit": 5, "state": "up"})), "");
        assert_eq!(says(json!({"name": "nas", "limit": null})), "", "null is absent");
        assert_eq!(says(Value::Null), "the argument name is required");
        assert_eq!(says(json!({"name": "nas", "limit": "5"})), "limit must be of type integer");
        assert_eq!(says(json!({"name": "nas", "state": "off"})), "state must be one of up, down");
        assert!(says(json!({"name": "nas", "nom": "x"})).starts_with("no argument nom"));
        assert_eq!(complaint(&json!({"type": "object"}), &json!({"any": 1})), None);
    }

    #[tokio::test]
    async fn calls_tools_and_rejects_unknown_ones() {
        let t = tools();
        let r = dispatch(&t, &rpc(3, "tools/call", json!({"name": "status"}))).await.unwrap();
        assert_eq!(r["result"]["content"][0]["text"], r#"{"ok":true}"#);
        let r = dispatch(&t, &rpc(4, "tools/call", json!({"name": "rm"}))).await.unwrap();
        assert_eq!(r["error"]["code"], -32602);
    }

    #[tokio::test]
    async fn notifications_get_no_reply() {
        assert!(dispatch(&tools(), &json!({"method": "notifications/initialized"})).await.is_none());
    }
}
