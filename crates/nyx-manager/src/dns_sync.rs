//! Two-way sync of the DNS records with NextDNS rewrites.
//!
//! A record kept in NextDNS (its `source`) is a rewrite there: name to address. Each side is read, then
//! compared with what both sides held after the last sync (`dns_sync` setting), so a
//! change made on either side wins, and a deletion on either side is carried over. When
//! both changed, Nyx wins; a name both sides have but the last sync did not, the remote
//! side wins, so linking NextDNS never overwrites it.

use jiff::Timestamp;
use crate::App;
use anyhow::{bail, ensure, Context};
use axum::{extract::State, Json};
use nyx_srv::{auth::Session, ApiError, ApiResult};
use reqwest::Client;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Arc, time::Duration};

const NEXTDNS: &str = "https://api.nextdns.io";
/// Past this many names held at the last sync, a side that lists none is taken for a
/// fault (a wrong profile), not for everything deleted.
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

/// The key of a record in NextDNS: `name TYPE`.
fn key_of(r: &Value) -> Option<String> {
    let t = r["type"].as_str().unwrap_or("A");
    (is_nextdns(r) && matches!(t, "A" | "AAAA" | "CNAME") && !r["value"].as_str().unwrap_or_default().trim().is_empty()).then(|| format!("{} {t}", name_key(r)))
}

fn value_of(r: &Value) -> String {
    r["value"].as_str().unwrap_or_default().trim().to_string()
}

fn zone(name: &str) -> String {
    name.split_once('.').map_or(String::new(), |(_, z)| z.to_string())
}

fn client() -> anyhow::Result<Client> {
    Ok(Client::builder().timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build()?)
}

async fn checked(res: reqwest::Response, who: &str) -> anyhow::Result<Value> {
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    if !status.is_success() {
        let why = body["error"]["message"].as_str().or(body["error"].as_str()).or(body["errors"][0]["detail"].as_str()).or(body.as_str()).unwrap_or_default();
        bail!("{who} answered {status}: {}", why.chars().take(200).collect::<String>());
    }
    Ok(body)
}

/* ---------- NextDNS ---------- */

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

/* ---------- One pass ---------- */

fn text(cfg: &Value, k: &str) -> String {
    cfg[k].as_str().unwrap_or_default().trim().to_string()
}

/// NextDNS, signed in, or None when its rewrites are not set up.
async fn connect(app: &App) -> anyhow::Result<Option<NextDns>> {
    let cfg = app.core.pb.setting("nextdns").await?.unwrap_or_default();
    let (api_key, profile) = (text(&cfg, "api_key"), text(&cfg, "profile"));
    if cfg["rewrites"].as_bool() != Some(true) || api_key.is_empty() || profile.is_empty() {
        return Ok(None);
    }
    ensure!(profile.chars().all(|c| c.is_ascii_alphanumeric()), "The profile ID only has letters and digits, such as abc123.");
    Ok(Some(NextDns { c: client()?, key: api_key, profile, ids: BTreeMap::new() }))
}

/// Make the records kept in NextDNS agree with its rewrites. Returns what changed.
async fn sync_one(app: &App, known: &mut Map) -> anyhow::Result<Option<Value>> {
    let Some(mut remote) = connect(app).await? else { return Ok(None) };
    let pb = &app.core.pb;
    let theirs = remote.list().await?;
    let records = pb.list("dns_records", "", "name").await?;
    let mut ours = Map::new();
    let mut ids: BTreeMap<String, String> = BTreeMap::new();
    for r in &records {
        if let Some(k) = key_of(r) {
            if !ours.contains_key(&k) {
                ours.insert(k.clone(), value_of(r));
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
    for act in acts {
        let done: anyhow::Result<()> = async {
            match &act {
                Act::Import(k, v) => {
                    let name = k.split(' ').next().unwrap_or_default().to_string();
                    let body = json!({"name": name, "type": kind_of(v), "value": v, "source": "NextDNS"});
                    // A record of that name already kept here is linked rather than doubled.
                    let same = records.iter().find(|r| name_key(r) == name && r["type"].as_str() == Some(kind_of(v)) && key_of(r).is_none());
                    match same.and_then(|r| r["id"].as_str()) {
                        Some(id) => pb.update("dns_records", id, &body).await.map(drop)?,
                        None => {
                            let mut body = body;
                            body["zone"] = zone(&name).into();
                            pb.create("dns_records", &body).await.map(drop)?
                        }
                    }
                    imported += 1;
                    known.insert(k.clone(), v.clone());
                }
                Act::SetLocal(k, v) => {
                    pb.update("dns_records", &ids[k], &json!({ "value": v })).await?;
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
                    remote.delete(k).await.with_context(|| k.split(' ').next().unwrap_or_default().to_string())?;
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

pub async fn sync(app: &App) -> anyhow::Result<Value> {
    let _one = ONE.lock().await;
    let pb = &app.core.pb;
    let mut state = pb.setting("dns_sync").await?.unwrap_or_else(|| json!({}));
    let mut report = vec![];
    let mut known: Map = serde_json::from_value(state["known"]["nextdns"].clone()).unwrap_or_default();
    let row = match sync_one(app, &mut known).await {
        Ok(row) => row,
        Err(e) => Some(json!({"errors": [format!("{e:#}")]})),
    };
    if let Some(mut row) = row {
        row["target"] = "nextdns".into();
        row["label"] = "NextDNS".into();
        report.push(row);
        state["known"]["nextdns"] = json!(known);
    }
    state["report"] = json!(report);
    state["at"] = nyx_srv::pb_date(Timestamp::now()).into();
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
    fn records_belong_to_their_side() {
        let r = json!({"name": "NAS.lan.", "type": "A", "value": "10.0.0.5", "source": "nextdns"});
        assert_eq!(key_of(&r).as_deref(), Some("nas.lan A"));
        assert_eq!(value_of(&r), "10.0.0.5");
        assert_eq!(key_of(&json!({"name": "x", "type": "A", "value": "10.0.0.5", "source": ""})), None);
        assert_eq!(key_of(&json!({"name": "x", "type": "TXT", "value": "v", "source": "NextDNS"})), None);
        assert_eq!(key_of(&json!({"name": "x", "type": "A", "value": "", "source": "NextDNS"})), None);
        assert_eq!(kind_of("10.0.0.5"), "A");
        assert_eq!(kind_of("fd00::5"), "AAAA");
        assert_eq!(kind_of("nas.lan"), "CNAME");
    }



}
