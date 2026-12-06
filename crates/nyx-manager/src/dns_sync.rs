//! Two-way sync of the DNS records with NextDNS rewrites and with reverse proxies
//! (Nginx Proxy Manager, Caddy, Zoraxy).
//!
//! A record kept in NextDNS (its `source`) is a rewrite there: name to address. A record
//! with a `proxy` is a host of that proxy: name to `backend`. Each side is read, then
//! compared with what both sides held after the last sync (`dns_sync` setting), so a
//! change made on either side wins, and a deletion on either side is carried over. When
//! both changed, Nyx wins; a name both sides have but the last sync did not, the remote
//! side wins, so linking a proxy never overwrites it.

use crate::App;
use anyhow::{bail, ensure, Context};
use axum::{extract::State, Json};
use nyx_srv::{auth::Session, ApiError, ApiResult};
use reqwest::{header, Client, Method, Url};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Arc, time::Duration};

/// The settings key, label and kind of each reverse proxy.
pub const PROXIES: [(&str, &str); 3] = [("npm", "Nginx Proxy Manager"), ("caddy", "Caddy"), ("zoraxy", "Zoraxy")];
const NEXTDNS: &str = "https://api.nextdns.io";
/// Past this many names held at the last sync, a side that lists none is taken for a
/// fault (a wrong profile, a reset proxy), not for everything deleted.
const EMPTY_GUARD: usize = 3;

type Map = BTreeMap<String, String>;

#[derive(Debug, PartialEq)]
pub enum Act {
    Import(String, String),
    SetLocal(String, String),
    DeleteLocal(String),
    Push(String, String),
    DeleteRemote(String),
}

/// What to do so that both sides agree, from both sides and what they held last time.
pub fn plan(local: &Map, remote: &Map, known: &Map) -> Vec<Act> {
    let mut keys: Vec<&String> = local.keys().chain(remote.keys()).chain(known.keys()).collect();
    keys.sort();
    keys.dedup();
    let mut out = vec![];
    for k in keys {
        let (l, r, was) = (local.get(k), remote.get(k), known.get(k));
        let k = k.clone();
        match (l, r) {
            (Some(l), Some(r)) if l == r => {}
            (Some(l), Some(r)) => out.push(if was.is_none() || was == Some(l) { Act::SetLocal(k, r.clone()) } else { Act::Push(k, l.clone()) }),
            (Some(l), None) => out.push(if was == Some(l) { Act::DeleteLocal(k) } else { Act::Push(k, l.clone()) }),
            (None, Some(r)) => out.push(if was == Some(r) { Act::DeleteRemote(k) } else { Act::Import(k, r.clone()) }),
            (None, None) => {}
        }
    }
    out
}

/// `http://10.0.0.20:8080` from `10.0.0.20:8080`, `HTTP://host:8080/` and the like.
pub fn backend(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let url = Url::parse(&if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") }).ok()?;
    let scheme = url.scheme();
    let (host, port) = (url.host_str()?, url.port_or_known_default()?);
    matches!(scheme, "http" | "https").then(|| format!("{scheme}://{host}:{port}"))
}

/// Scheme, host and port of a backend.
fn parts(b: &str) -> anyhow::Result<(String, String, u16)> {
    let url = Url::parse(b).ok().filter(|_| backend(b).is_some()).with_context(|| format!("{b:?} is not a backend such as http://10.0.0.20:8080"))?;
    Ok((url.scheme().into(), url.host_str().unwrap_or_default().into(), url.port_or_known_default().unwrap_or(80)))
}

/// A for an IPv4 address, AAAA for IPv6, CNAME for a name.
fn kind_of(value: &str) -> &'static str {
    match value.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(_)) => "A",
        Ok(std::net::IpAddr::V6(_)) => "AAAA",
        Err(_) => "CNAME",
    }
}

fn name_key(r: &Value) -> String {
    r["name"].as_str().unwrap_or_default().trim().trim_end_matches('.').to_ascii_lowercase()
}

fn is_nextdns(r: &Value) -> bool {
    r["source"].as_str().is_some_and(|s| s.trim().eq_ignore_ascii_case("nextdns"))
}

/// The key of a record on one side: `name TYPE` for NextDNS, the name for a proxy.
fn key_of(target: &str, r: &Value) -> Option<String> {
    if target == "nextdns" {
        let t = r["type"].as_str().unwrap_or("A");
        (is_nextdns(r) && matches!(t, "A" | "AAAA" | "CNAME") && !r["value"].as_str().unwrap_or_default().trim().is_empty()).then(|| format!("{} {t}", name_key(r)))
    } else {
        (r["proxy"].as_str() == Some(target)).then(|| name_key(r))
    }
}

fn value_of(target: &str, r: &Value) -> String {
    if target == "nextdns" {
        r["value"].as_str().unwrap_or_default().trim().to_string()
    } else {
        let b = r["backend"].as_str().unwrap_or_default();
        backend(b).unwrap_or_else(|| b.trim().to_string())
    }
}

fn zone(name: &str) -> String {
    name.split_once('.').map_or(String::new(), |(_, z)| z.to_string())
}

fn client(insecure: bool) -> anyhow::Result<Client> {
    Ok(Client::builder().tls_danger_accept_invalid_certs(insecure).timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build()?)
}

async fn checked(res: reqwest::Response, who: &str) -> anyhow::Result<Value> {
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    if !status.is_success() {
        let why = body["error"]["message"].as_str().or(body["error"].as_str()).or(body["errors"][0]["detail"].as_str()).or(body.as_str()).unwrap_or_default();
        bail!("{who} answered {status}: {}", why.chars().take(200).collect::<String>());
    }
    // Zoraxy answers errors with 200.
    if let Some(e) = body["error"].as_str() {
        bail!("{who}: {e}");
    }
    Ok(body)
}

/* ---------- The remote sides ---------- */

/// NextDNS rewrites: `name TYPE` to the address or name it answers.
struct NextDns {
    c: Client,
    key: String,
    profile: String,
    ids: BTreeMap<String, String>,
}

impl NextDns {
    fn url(&self, tail: &str) -> String {
        format!("{NEXTDNS}/profiles/{}/rewrites{tail}", self.profile)
    }
    async fn list(&mut self) -> anyhow::Result<Map> {
        let v = checked(self.c.get(self.url("")).header("x-api-key", &self.key).send().await.context("cannot reach NextDNS")?, "NextDNS").await?;
        let mut out = Map::new();
        self.ids.clear();
        for r in v["data"].as_array().into_iter().flatten() {
            let (Some(id), Some(name), Some(content)) = (r["id"].as_str(), r["name"].as_str(), r["content"].as_str()) else { continue };
            let k = format!("{} {}", name.trim_end_matches('.').to_ascii_lowercase(), kind_of(content));
            self.ids.insert(k.clone(), id.into());
            out.insert(k, content.into());
        }
        Ok(out)
    }
    async fn delete(&self, k: &str) -> anyhow::Result<()> {
        if let Some(id) = self.ids.get(k).filter(|id| id.chars().all(|c| c.is_ascii_alphanumeric())) {
            checked(self.c.delete(self.url(&format!("/{id}"))).header("x-api-key", &self.key).send().await?, "NextDNS").await?;
        }
        Ok(())
    }
    async fn push(&self, k: &str, value: &str) -> anyhow::Result<()> {
        // Rewrites cannot be edited: the old one goes, the new one comes.
        self.delete(k).await?;
        let name = k.split(' ').next().unwrap_or_default();
        checked(self.c.post(self.url("")).header("x-api-key", &self.key).json(&json!({"name": name, "content": value})).send().await?, "NextDNS").await?;
        Ok(())
    }
}

/// Nginx Proxy Manager: its proxy hosts, one entry per domain name.
struct Npm {
    c: Client,
    base: String,
    token: String,
}

impl Npm {
    async fn login(c: Client, base: &str, user: &str, password: &str) -> anyhow::Result<Self> {
        let v = checked(c.post(format!("{base}/api/tokens")).json(&json!({"identity": user, "secret": password})).send().await.context("cannot reach Nginx Proxy Manager")?, "Nginx Proxy Manager").await?;
        let token = v["token"].as_str().context("Nginx Proxy Manager sent no token")?.to_string();
        Ok(Npm { c, base: base.into(), token })
    }
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> anyhow::Result<Value> {
        let mut req = self.c.request(method, format!("{}/api/nginx/proxy-hosts{path}", self.base)).bearer_auth(&self.token);
        if let Some(b) = body {
            req = req.json(&b);
        }
        checked(req.send().await?, "Nginx Proxy Manager").await
    }
    async fn hosts(&self) -> anyhow::Result<Vec<Value>> {
        Ok(self.call(Method::GET, "", None).await?.as_array().cloned().unwrap_or_default())
    }
}

pub fn npm_entries(hosts: &[Value]) -> Map {
    let mut out = Map::new();
    for h in hosts {
        let (scheme, host, port) = (h["forward_scheme"].as_str().unwrap_or("http"), h["forward_host"].as_str().unwrap_or_default(), h["forward_port"].as_u64().unwrap_or(80));
        for d in h["domain_names"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            out.insert(d.to_ascii_lowercase(), format!("{scheme}://{host}:{port}"));
        }
    }
    out
}

fn npm_host<'a>(hosts: &'a [Value], name: &str) -> Option<&'a Value> {
    hosts.iter().find(|h| h["domain_names"].as_array().is_some_and(|d| d.iter().any(|d| d.as_str().is_some_and(|d| d.eq_ignore_ascii_case(name)))))
}

/// A Caddy route that proxies a host: where it sits in the config, to change it there.
#[derive(Debug, PartialEq)]
pub struct CaddyHit {
    pub name: String,
    pub backend: String,
    pub route: String,
    pub host_path: String,
    pub hosts: Vec<String>,
    /// Hosts of the route's other matchers: when there are any, the route stays.
    pub others: usize,
    pub handler: String,
    pub tls: bool,
}

/// The first reverse_proxy handler of `handle`, looking into subroutes as the Caddyfile writes them.
fn find_proxy(handle: &Value, path: &str) -> Option<(String, Value)> {
    for (j, h) in handle.as_array()?.iter().enumerate() {
        let here = format!("{path}/{j}");
        match h["handler"].as_str() {
            Some("reverse_proxy") => return Some((here, h.clone())),
            Some("subroute") => {
                for (k, r) in h["routes"].as_array().into_iter().flatten().enumerate() {
                    if let Some(found) = find_proxy(&r["handle"], &format!("{here}/routes/{k}/handle")) {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

/// Every proxied host of Caddy's HTTP servers (the answer of `/config/apps/http/servers`).
pub fn caddy_entries(servers: &Value) -> Vec<CaddyHit> {
    let mut out = vec![];
    for (srv, s) in servers.as_object().into_iter().flatten() {
        for (i, r) in s["routes"].as_array().into_iter().flatten().enumerate() {
            let route = format!("/config/apps/http/servers/{srv}/routes/{i}");
            let Some((handler, h)) = find_proxy(&r["handle"], &format!("{route}/handle")) else { continue };
            let Some(dial) = h["upstreams"][0]["dial"].as_str() else { continue };
            let tls = h["transport"]["tls"].is_object();
            let Some(b) = backend(&format!("{}://{dial}", if tls { "https" } else { "http" })) else { continue };
            let matchers = r["match"].as_array().cloned().unwrap_or_default();
            let total: usize = matchers.iter().map(|m| m["host"].as_array().map_or(0, Vec::len)).sum();
            for (m, matcher) in matchers.iter().enumerate() {
                let hosts: Vec<String> = matcher["host"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                for name in &hosts {
                    out.push(CaddyHit {
                        name: name.to_ascii_lowercase(),
                        backend: b.clone(),
                        route: route.clone(),
                        host_path: format!("{route}/match/{m}/host"),
                        hosts: hosts.clone(),
                        others: total - hosts.len(),
                        handler: handler.clone(),
                        tls,
                    });
                }
            }
        }
    }
    out
}

/// Caddy's admin API, which has no sign-in of its own: keep it on a trusted network.
struct Caddy {
    c: Client,
    base: String,
    server: String,
}

impl Caddy {
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> anyhow::Result<Value> {
        let mut req = self.c.request(method, format!("{}{path}", self.base));
        if let Some(b) = body {
            req = req.json(&b);
        }
        checked(req.send().await.context("cannot reach Caddy's admin API")?, "Caddy").await
    }
    async fn servers(&self) -> anyhow::Result<Value> {
        self.call(Method::GET, "/config/apps/http/servers", None).await
    }
    async fn push(&self, name: &str, b: &str) -> anyhow::Result<()> {
        let (scheme, host, port) = parts(b)?;
        let servers = self.servers().await?;
        let dial = format!("{host}:{port}");
        if let Some(hit) = caddy_entries(&servers).into_iter().find(|h| h.name == name) {
            self.call(Method::PATCH, &format!("{}/upstreams", hit.handler), Some(json!([{"dial": dial}]))).await?;
            if scheme == "https" && !hit.tls {
                self.call(Method::POST, &format!("{}/transport", hit.handler), Some(json!({"protocol": "http", "tls": {}}))).await?;
            } else if scheme == "http" && hit.tls {
                self.call(Method::DELETE, &format!("{}/transport/tls", hit.handler), None).await?;
            }
            return Ok(());
        }
        let srv = if !self.server.is_empty() {
            self.server.clone()
        } else {
            let obj = servers.as_object().context("Caddy has no HTTP server to add routes to")?;
            let https = obj.iter().find(|(_, s)| s["listen"].as_array().is_some_and(|l| l.iter().any(|a| a.as_str().is_some_and(|a| a.ends_with(":443")))));
            https.or_else(|| obj.iter().next()).map(|(k, _)| k.clone()).context("Caddy has no HTTP server to add routes to")?
        };
        ensure!(srv.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'), "the Caddy server name {srv:?} has unexpected characters");
        let mut handler = json!({"handler": "reverse_proxy", "upstreams": [{"dial": dial}]});
        if scheme == "https" {
            handler["transport"] = json!({"protocol": "http", "tls": {}});
        }
        let id: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        let route = json!({"@id": format!("nyx-{id}"), "match": [{"host": [name]}], "handle": [handler], "terminal": true});
        // First, so a catch-all route of the Caddyfile does not answer before it.
        if servers[&srv]["routes"].as_array().is_some_and(|r| !r.is_empty()) {
            self.call(Method::PUT, &format!("/config/apps/http/servers/{srv}/routes/0"), Some(route)).await?;
        } else {
            self.call(Method::POST, &format!("/config/apps/http/servers/{srv}/routes"), Some(json!([route]))).await?;
        }
        Ok(())
    }
    async fn remove(&self, name: &str) -> anyhow::Result<()> {
        let Some(hit) = caddy_entries(&self.servers().await?).into_iter().find(|h| h.name == name) else { return Ok(()) };
        if hit.hosts.len() == 1 && hit.others == 0 {
            self.call(Method::DELETE, &hit.route, None).await?;
        } else {
            let rest: Vec<&String> = hit.hosts.iter().filter(|h| !h.eq_ignore_ascii_case(name)).collect();
            self.call(Method::PATCH, &hit.host_path, Some(json!(rest))).await?;
        }
        Ok(())
    }
}

/// Zoraxy's web API: a session cookie and a CSRF token, as its own interface uses.
struct Zoraxy {
    c: Client,
    base: String,
    cookies: BTreeMap<String, String>,
    csrf: String,
}

/// A Zoraxy rule's names: its host first, then its aliases.
fn zoraxy_names(rule: &Value) -> Vec<String> {
    let mut names: Vec<String> = rule["RootOrMatchingDomain"].as_str().map(str::to_string).into_iter().collect();
    names.extend(rule["MatchingDomainAlias"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string));
    names
}

pub fn zoraxy_entries(rules: &[Value]) -> Map {
    let mut out = Map::new();
    for r in rules {
        let o = &r["ActiveOrigins"][0];
        let Some(origin) = o["OriginIpOrDomain"].as_str() else { continue };
        let Some(b) = backend(&format!("{}://{origin}", if o["RequireTLS"].as_bool() == Some(true) { "https" } else { "http" })) else { continue };
        for n in zoraxy_names(r) {
            out.insert(n.to_ascii_lowercase(), b.clone());
        }
    }
    out
}

/// `a=1&b=x%20y`, with the URL type's own encoder.
fn urlencoded(form: &[(&str, String)]) -> String {
    let mut u = Url::parse("http://x/").expect("static URL");
    u.query_pairs_mut().extend_pairs(form);
    u.query().unwrap_or_default().to_string()
}

impl Zoraxy {
    fn absorb(&mut self, res: &reqwest::Response) {
        for v in res.headers().get_all(header::SET_COOKIE) {
            if let Some((k, v)) = v.to_str().ok().and_then(|s| s.split(';').next()).and_then(|kv| kv.split_once('=')) {
                self.cookies.insert(k.trim().into(), v.trim().into());
            }
        }
        if let Some(t) = res.headers().get("x-csrf-token").and_then(|t| t.to_str().ok()).filter(|t| !t.is_empty()) {
            self.csrf = t.into();
        }
    }
    async fn call(&mut self, method: Method, path: &str, form: &[(&str, String)]) -> anyhow::Result<Value> {
        let cookie = self.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("; ");
        let mut req = self.c.request(method.clone(), format!("{}{path}", self.base)).header(header::COOKIE, cookie);
        if method != Method::GET {
            req = req.header("X-CSRF-Token", &self.csrf).header(header::ORIGIN, &self.base).header(header::REFERER, format!("{}/", self.base))
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(urlencoded(form));
        }
        let res = req.send().await.context("cannot reach Zoraxy")?;
        self.absorb(&res);
        // Signed out, Zoraxy sends its login page instead of an error.
        ensure!(!res.status().is_redirection(), "Zoraxy refused the session: check the user and password");
        checked(res, "Zoraxy").await
    }
    async fn login(c: Client, base: &str, user: &str, password: &str) -> anyhow::Result<Self> {
        let mut z = Zoraxy { c, base: base.into(), cookies: BTreeMap::new(), csrf: String::new() };
        z.call(Method::GET, "/api/auth/checkLogin", &[]).await?;
        ensure!(!z.csrf.is_empty(), "Zoraxy sent no CSRF token: is this the address of its web interface?");
        z.call(Method::POST, "/api/auth/login", &[("username", user.into()), ("password", password.into())]).await?;
        Ok(z)
    }
    async fn rules(&mut self) -> anyhow::Result<Vec<Value>> {
        Ok(self.call(Method::GET, "/api/proxy/list?type=host", &[]).await?.as_array().cloned().unwrap_or_default())
    }
    async fn push(&mut self, name: &str, b: &str) -> anyhow::Result<()> {
        let (scheme, host, port) = parts(b)?;
        let (origin, tls) = (format!("{host}:{port}"), (scheme == "https").to_string());
        let rules = self.rules().await?;
        if let Some(r) = rules.iter().find(|r| zoraxy_names(r).iter().any(|n| n.eq_ignore_ascii_case(name))) {
            let root = r["RootOrMatchingDomain"].as_str().unwrap_or_default().to_string();
            let old = r["ActiveOrigins"][0]["OriginIpOrDomain"].as_str().unwrap_or_default().to_string();
            let payload = json!({"OriginIpOrDomain": origin, "RequireTLS": scheme == "https"}).to_string();
            self.call(Method::POST, "/api/proxy/upstream/update", &[("ep", root), ("origin", old), ("payload", payload), ("active", "true".into())]).await?;
        } else {
            self.call(Method::POST, "/api/proxy/add", &[("type", "host".into()), ("rootname", name.into()), ("ep", origin), ("tls", tls)]).await?;
        }
        Ok(())
    }
    async fn remove(&mut self, name: &str) -> anyhow::Result<()> {
        let rules = self.rules().await?;
        let Some(r) = rules.iter().find(|r| zoraxy_names(r).iter().any(|n| n.eq_ignore_ascii_case(name))) else { return Ok(()) };
        let names = zoraxy_names(r);
        let root = names[0].clone();
        let rest: Vec<String> = names.into_iter().filter(|n| !n.eq_ignore_ascii_case(name)).collect();
        if rest.is_empty() {
            self.call(Method::POST, "/api/proxy/del", &[("ep", root)]).await?;
        } else if root.eq_ignore_ascii_case(name) {
            // The rule keeps its other names: the first alias becomes its host.
            self.call(Method::POST, "/api/proxy/setHostname", &[("oldHostname", root), ("newHostname", rest[0].clone())]).await?;
            self.call(Method::POST, "/api/proxy/setAlias", &[("ep", rest[0].clone()), ("alias", json!(rest[1..]).to_string())]).await?;
        } else {
            self.call(Method::POST, "/api/proxy/setAlias", &[("ep", root), ("alias", json!(rest[1..]).to_string())]).await?;
        }
        Ok(())
    }
}

enum Remote {
    NextDns(NextDns),
    Npm(Npm),
    Caddy(Caddy),
    Zoraxy(Zoraxy),
}

impl Remote {
    async fn list(&mut self) -> anyhow::Result<Map> {
        match self {
            Remote::NextDns(n) => n.list().await,
            Remote::Npm(n) => Ok(npm_entries(&n.hosts().await?)),
            Remote::Caddy(c) => Ok(caddy_entries(&c.servers().await?).into_iter().map(|h| (h.name, h.backend)).collect()),
            Remote::Zoraxy(z) => Ok(zoraxy_entries(&z.rules().await?)),
        }
    }
    async fn push(&mut self, k: &str, v: &str) -> anyhow::Result<()> {
        match self {
            Remote::NextDns(n) => n.push(k, v).await,
            Remote::Caddy(c) => c.push(k, v).await,
            Remote::Zoraxy(z) => z.push(k, v).await,
            Remote::Npm(n) => {
                let (scheme, host, port) = parts(v)?;
                let forward = json!({"forward_scheme": scheme, "forward_host": host, "forward_port": port});
                match npm_host(&n.hosts().await?, k).and_then(|h| h["id"].as_u64()) {
                    Some(id) => n.call(Method::PUT, &format!("/{id}"), Some(forward)).await?,
                    None => {
                        let mut body = json!({"domain_names": [k], "access_list_id": 0, "certificate_id": 0, "ssl_forced": false, "caching_enabled": false,
                            "block_exploits": true, "allow_websocket_upgrade": true, "http2_support": false, "hsts_enabled": false, "hsts_subdomains": false,
                            "advanced_config": "", "meta": {}, "locations": []});
                        body.as_object_mut().unwrap().extend(forward.as_object().unwrap().clone());
                        n.call(Method::POST, "", Some(body)).await?
                    }
                };
                Ok(())
            }
        }
    }
    async fn remove(&mut self, k: &str) -> anyhow::Result<()> {
        match self {
            Remote::NextDns(n) => n.delete(k).await,
            Remote::Caddy(c) => c.remove(k).await,
            Remote::Zoraxy(z) => z.remove(k).await,
            Remote::Npm(n) => {
                let hosts = n.hosts().await?;
                let Some(h) = npm_host(&hosts, k) else { return Ok(()) };
                let id = h["id"].as_u64().context("a proxy host without id")?;
                let rest: Vec<&Value> = h["domain_names"].as_array().into_iter().flatten().filter(|d| !d.as_str().is_some_and(|d| d.eq_ignore_ascii_case(k))).collect();
                if rest.is_empty() {
                    n.call(Method::DELETE, &format!("/{id}"), None).await?;
                } else {
                    n.call(Method::PUT, &format!("/{id}"), Some(json!({"domain_names": rest}))).await?;
                }
                Ok(())
            }
        }
    }
}

/* ---------- One pass ---------- */

fn text(cfg: &Value, k: &str) -> String {
    cfg[k].as_str().unwrap_or_default().trim().to_string()
}

/// The remote side of `target`, signed in, or None when it is not set up.
async fn connect(app: &App, target: &str) -> anyhow::Result<Option<(Remote, Value)>> {
    let key = if target == "nextdns" { "nextdns".to_string() } else { format!("proxy_{target}") };
    let cfg = app.core.pb.setting(&key).await?.unwrap_or_default();
    if target == "nextdns" {
        let (api_key, profile) = (text(&cfg, "api_key"), text(&cfg, "profile"));
        if cfg["rewrites"].as_bool() != Some(true) || api_key.is_empty() || profile.is_empty() {
            return Ok(None);
        }
        ensure!(profile.chars().all(|c| c.is_ascii_alphanumeric()), "The profile ID only has letters and digits, such as abc123.");
        return Ok(Some((Remote::NextDns(NextDns { c: client(false)?, key: api_key, profile, ids: BTreeMap::new() }), cfg)));
    }
    let base = text(&cfg, "url").trim_end_matches('/').to_string();
    if base.is_empty() {
        return Ok(None);
    }
    ensure!(Url::parse(&base).is_ok_and(|u| matches!(u.scheme(), "http" | "https")), "{base:?} is not an address such as http://10.0.0.3:81");
    let c = client(cfg["insecure"].as_bool() == Some(true))?;
    let (user, password) = (text(&cfg, "user"), cfg["password"].as_str().unwrap_or_default().to_string());
    let remote = match target {
        "npm" => Remote::Npm(Npm::login(c, &base, &user, &password).await?),
        "caddy" => Remote::Caddy(Caddy { c, base, server: text(&cfg, "server") }),
        _ => Remote::Zoraxy(Zoraxy::login(c, &base, &user, &password).await?),
    };
    Ok(Some((remote, cfg)))
}

/// Make the records of `target` agree with its remote side. Returns what changed.
async fn sync_one(app: &App, target: &str, known: &mut Map) -> anyhow::Result<Option<Value>> {
    let Some((mut remote, cfg)) = connect(app, target).await? else { return Ok(None) };
    let pb = &app.core.pb;
    let theirs = remote.list().await?;
    let records = pb.list("dns_records", "", "name").await?;
    let mut ours = Map::new();
    let mut ids: BTreeMap<String, String> = BTreeMap::new();
    for r in &records {
        if let Some(k) = key_of(target, r) {
            if !ours.contains_key(&k) {
                ours.insert(k.clone(), value_of(target, r));
                ids.insert(k, r["id"].as_str().unwrap_or_default().into());
            }
        }
    }
    let mut acts = plan(&ours, &theirs, known);
    let mut errors: Vec<String> = vec![];
    if theirs.is_empty() && known.len() >= EMPTY_GUARD && acts.iter().any(|a| matches!(a, Act::DeleteLocal(_))) {
        acts.retain(|a| !matches!(a, Act::DeleteLocal(_)));
        errors.push("It lists nothing any more: no record was deleted in Nyx. Delete them here if that is what you meant.".into());
    }
    for (k, v) in &ours {
        if theirs.get(k) == Some(v) {
            known.insert(k.clone(), v.clone());
        }
    }
    let (mut imported, mut updated, mut pushed, mut removed) = (0, 0, 0, 0);
    // The address the proxy's names point to, and the DNS server that holds them.
    let (address, source) = (text(&cfg, "address"), text(&cfg, "source"));
    for act in acts {
        let done: anyhow::Result<()> = async {
            match &act {
                Act::Import(k, v) => {
                    let name = k.split(' ').next().unwrap_or_default().to_string();
                    let body = if target == "nextdns" {
                        json!({"name": name, "type": kind_of(v), "value": v, "source": "NextDNS"})
                    } else {
                        json!({"name": name, "proxy": target, "backend": v})
                    };
                    // A record of that name already kept here is linked rather than doubled.
                    let same = records.iter().find(|r| name_key(r) == name && (target != "nextdns" || r["type"].as_str() == Some(kind_of(v))) && key_of(target, r).is_none());
                    match same.and_then(|r| r["id"].as_str()) {
                        Some(id) => pb.update("dns_records", id, &body).await.map(drop)?,
                        None => {
                            let mut body = body;
                            body["zone"] = zone(&name).into();
                            if target != "nextdns" {
                                body["type"] = kind_of(&address).into();
                                body["value"] = address.clone().into();
                                body["source"] = source.clone().into();
                            }
                            pb.create("dns_records", &body).await.map(drop)?
                        }
                    }
                    imported += 1;
                    known.insert(k.clone(), v.clone());
                }
                Act::SetLocal(k, v) => {
                    let field = if target == "nextdns" { "value" } else { "backend" };
                    pb.update("dns_records", &ids[k], &json!({ field: v })).await?;
                    updated += 1;
                    known.insert(k.clone(), v.clone());
                }
                Act::DeleteLocal(k) => {
                    pb.delete("dns_records", &ids[k]).await?;
                    removed += 1;
                    known.remove(k);
                }
                Act::Push(k, v) => {
                    remote.push(k, v).await.with_context(|| k.split(' ').next().unwrap_or_default().to_string())?;
                    pushed += 1;
                    known.insert(k.clone(), v.clone());
                }
                Act::DeleteRemote(k) => {
                    remote.remove(k).await.with_context(|| k.split(' ').next().unwrap_or_default().to_string())?;
                    removed += 1;
                    known.remove(k);
                }
            }
            Ok(())
        }
        .await;
        if let Err(e) = done {
            errors.push(format!("{e:#}"));
        }
    }
    Ok(Some(json!({"imported": imported, "updated": updated, "pushed": pushed, "removed": removed, "errors": errors})))
}

static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Every side that is set up, the proxies first so that the names they bring reach NextDNS
/// in the same pass.
pub async fn sync(app: &App) -> anyhow::Result<Value> {
    let _one = ONE.lock().await;
    let pb = &app.core.pb;
    let mut state = pb.setting("dns_sync").await?.unwrap_or_else(|| json!({}));
    let mut report = vec![];
    for (target, label) in PROXIES.iter().copied().chain([("nextdns", "NextDNS")]) {
        let mut known: Map = serde_json::from_value(state["known"][target].clone()).unwrap_or_default();
        let mut row = match sync_one(app, target, &mut known).await {
            Ok(None) => continue,
            Ok(Some(row)) => row,
            Err(e) => json!({"errors": [format!("{e:#}")]}),
        };
        row["target"] = target.into();
        row["label"] = label.into();
        report.push(row);
        state["known"][target] = json!(known);
    }
    state["report"] = json!(report);
    state["at"] = nyx_srv::pb_date(chrono::Utc::now()).into();
    pb.set_setting("dns_sync", &state).await?;
    Ok(json!({"at": state["at"], "report": report}))
}

pub async fn run(app: &App) -> anyhow::Result<()> {
    sync(app).await.map(drop)
}

pub async fn sync_now(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    Ok(Json(sync(&app).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?))
}

pub async fn last(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let s = app.core.pb.setting("dns_sync").await?.unwrap_or_default();
    Ok(Json(json!({"at": s["at"], "report": s["report"]})))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(pairs: &[(&str, &str)]) -> Map {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn each_side_wins_what_it_changed() {
        let known = m(&[("a", "1"), ("b", "1"), ("c", "1"), ("d", "1"), ("e", "1")]);
        let local = m(&[("a", "2"), ("b", "1"), ("c", "1"), ("e", "3"), ("new", "1")]);
        let remote = m(&[("a", "1"), ("b", "2"), ("d", "1"), ("e", "4"), ("theirs", "1")]);
        assert_eq!(plan(&local, &remote, &known), [
            Act::Push("a".into(), "2".into()),      // changed here
            Act::SetLocal("b".into(), "2".into()),  // changed there
            Act::DeleteLocal("c".into()),           // deleted there
            Act::DeleteRemote("d".into()),          // deleted here
            Act::Push("e".into(), "3".into()),      // changed on both: Nyx wins
            Act::Push("new".into(), "1".into()),
            Act::Import("theirs".into(), "1".into()),
        ]);
    }

    #[test]
    fn a_first_sync_never_overwrites_the_remote_side() {
        assert_eq!(plan(&m(&[("a", "1")]), &m(&[("a", "2")]), &Map::new()), [Act::SetLocal("a".into(), "2".into())]);
        assert!(plan(&m(&[("a", "1")]), &m(&[("a", "1")]), &Map::new()).is_empty());
    }

    #[test]
    fn backends_are_written_one_way() {
        assert_eq!(backend("10.0.0.20:8080").as_deref(), Some("http://10.0.0.20:8080"));
        assert_eq!(backend("HTTPS://App.lan/").as_deref(), Some("https://app.lan:443"));
        assert_eq!(backend("ftp://x"), None);
        assert_eq!(backend(""), None);
        assert_eq!(kind_of("10.0.0.5"), "A");
        assert_eq!(kind_of("fd00::5"), "AAAA");
        assert_eq!(kind_of("nas.lan"), "CNAME");
    }

    #[test]
    fn records_belong_to_their_side() {
        let r = json!({"name": "NAS.lan.", "type": "A", "value": "10.0.0.5", "source": "nextdns", "proxy": "npm", "backend": "10.0.0.20:5000"});
        assert_eq!(key_of("nextdns", &r).as_deref(), Some("nas.lan A"));
        assert_eq!(key_of("npm", &r).as_deref(), Some("nas.lan"));
        assert_eq!(key_of("caddy", &r), None);
        assert_eq!(value_of("npm", &r), "http://10.0.0.20:5000");
        assert_eq!(key_of("nextdns", &json!({"name": "x", "type": "TXT", "value": "v", "source": "NextDNS"})), None);
        assert_eq!(key_of("nextdns", &json!({"name": "x", "type": "A", "value": "", "source": "NextDNS"})), None);
    }

    #[test]
    fn npm_hosts_give_one_entry_per_domain() {
        let hosts = [json!({"id": 3, "domain_names": ["Cloud.lan", "nc.lan"], "forward_scheme": "https", "forward_host": "10.0.0.9", "forward_port": 443})];
        assert_eq!(npm_entries(&hosts), m(&[("cloud.lan", "https://10.0.0.9:443"), ("nc.lan", "https://10.0.0.9:443")]));
        assert_eq!(npm_host(&hosts, "NC.lan").unwrap()["id"], 3);
    }

    #[test]
    fn caddy_routes_are_found_in_subroutes_too() {
        let servers = json!({"srv0": {"listen": [":443"], "routes": [
            {"match": [{"host": ["files.lan"]}], "handle": [{"handler": "file_server"}]},
            {"match": [{"host": ["app.lan", "www.app.lan"]}], "handle": [{"handler": "subroute", "routes": [{"handle": [{"handler": "reverse_proxy", "upstreams": [{"dial": "10.0.0.20:8080"}]}]}]}], "terminal": true},
            {"@id": "nyx-git-lan", "match": [{"host": ["git.lan"]}], "handle": [{"handler": "reverse_proxy", "upstreams": [{"dial": "10.0.0.21:3000"}], "transport": {"protocol": "http", "tls": {}}}]},
        ]}});
        let hits = caddy_entries(&servers);
        assert_eq!(hits.iter().map(|h| (h.name.as_str(), h.backend.as_str())).collect::<Vec<_>>(), [("app.lan", "http://10.0.0.20:8080"), ("www.app.lan", "http://10.0.0.20:8080"), ("git.lan", "https://10.0.0.21:3000")]);
        assert_eq!(hits[0].handler, "/config/apps/http/servers/srv0/routes/1/handle/0/routes/0/handle/0");
        assert_eq!((hits[0].host_path.as_str(), hits[0].others), ("/config/apps/http/servers/srv0/routes/1/match/0/host", 0));
        assert!(hits[2].tls);
    }

    #[test]
    fn zoraxy_rules_with_their_aliases() {
        let rules = [json!({"RootOrMatchingDomain": "photos.lan", "MatchingDomainAlias": ["img.lan"], "ActiveOrigins": [{"OriginIpOrDomain": "10.0.0.30:2342", "RequireTLS": false}]})];
        assert_eq!(zoraxy_entries(&rules), m(&[("img.lan", "http://10.0.0.30:2342"), ("photos.lan", "http://10.0.0.30:2342")]));
        assert_eq!(zoraxy_names(&rules[0]), ["photos.lan", "img.lan"]);
        assert_eq!(urlencoded(&[("alias", "[\"a b\"]".into()), ("ep", "x&y".into())]), "alias=%5B%22a+b%22%5D&ep=x%26y");
    }
}
