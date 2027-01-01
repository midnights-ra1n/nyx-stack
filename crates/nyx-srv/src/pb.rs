//! Minimal PocketBase REST client, authenticated as superuser. Collections have
//! null API rules, so this process is the only thing that can reach the data.

use anyhow::{anyhow, bail, Context};
use jiff::{SignedDuration, Timestamp};
use reqwest::{Client, Method, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::RwLock;

pub struct Pb {
    http: Client,
    url: String,
    email: String,
    password: String,
    token: RwLock<String>,
}

/// Quote a value for a PocketBase filter expression.
pub fn pb_quote(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

fn prune_filter(field: &str, cutoff: Timestamp) -> String {
    format!("{field} != '' && {field} < {}", pb_quote(&pb_date(cutoff)))
}

/// So many times 24 hours.
pub fn in_days(n: i64) -> SignedDuration {
    SignedDuration::from_hours(24 * n)
}

/// PocketBase's datetime format.
pub fn pb_date(t: Timestamp) -> String {
    t.strftime("%Y-%m-%d %H:%M:%S%.3fZ").to_string()
}

/// The address of one record. Ids come from request paths, already decoded: a `/`, a `?` or a
/// `..` in one would reach another collection, with this client's superuser rights.
fn record_path(coll: &str, id: &str) -> anyhow::Result<String> {
    anyhow::ensure!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'), "not a record id");
    Ok(format!("/api/collections/{coll}/records/{id}"))
}

impl Pb {
    pub fn new(url: &str, email: &str, password: &str) -> anyhow::Result<Self> {
        Ok(Self {
            http: Client::builder().timeout(Duration::from_secs(30)).build()?,
            url: url.into(),
            email: email.into(),
            password: password.into(),
            token: RwLock::default(),
        })
    }

    /// Waits for PocketBase, which usually starts alongside us.
    pub async fn connect(url: &str, email: &str, password: &str) -> anyhow::Result<Self> {
        let pb = Self::new(url, email, password)?;
        let mut last = anyhow!("no attempt");
        for _ in 0..30 {
            match pb.login().await {
                Ok(()) => return Ok(pb),
                Err(e) => last = e,
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        Err(last.context(format!("cannot reach PocketBase at {url}")))
    }

    pub async fn login(&self) -> anyhow::Result<()> {
        let v: Value = self
            .http
            .post(format!("{}/api/collections/_superusers/auth-with-password", self.url))
            .json(&json!({"identity": self.email, "password": self.password}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        *self.token.write().await = v["token"].as_str().context("no token in auth response")?.to_string();
        Ok(())
    }

    async fn send(&self, method: Method, path: &str, query: &[(&str, &str)], body: Option<&Value>) -> reqwest::Result<reqwest::Response> {
        let mut r = self.http.request(method, format!("{}{path}", self.url)).query(query).header("authorization", self.token.read().await.clone());
        if let Some(b) = body {
            r = r.json(b);
        }
        r.send().await
    }

    pub async fn req(&self, method: Method, path: &str, query: &[(&str, &str)], body: Option<&Value>) -> anyhow::Result<Value> {
        let mut res = self.send(method.clone(), path, query, body).await?;
        if matches!(res.status(), StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            self.login().await?;
            res = self.send(method, path, query, body).await?;
        }
        let status = res.status();
        let text = res.text().await?;
        if !status.is_success() {
            bail!("PocketBase {status} on {path}: {text}");
        }
        Ok(if text.is_empty() { Value::Null } else { serde_json::from_str(&text)? })
    }

    pub async fn list_page(&self, coll: &str, query: &[(&str, &str)]) -> anyhow::Result<Value> {
        self.req(Method::GET, &format!("/api/collections/{coll}/records"), query, None).await
    }

    /// All records matching `filter`, walking pages.
    pub async fn list(&self, coll: &str, filter: &str, sort: &str) -> anyhow::Result<Vec<Value>> {
        let mut out = vec![];
        self.each(coll, filter, sort, "*", |r| out.push(r)).await?;
        Ok(out)
    }

    /// Visit matching records with only one page in memory: long ranges hold
    /// thousands of rows, which must not pile up as JSON values.
    pub async fn each(&self, coll: &str, filter: &str, sort: &str, fields: &str, mut f: impl FnMut(Value)) -> anyhow::Result<()> {
        for page in 1.. {
            let page = page.to_string();
            let mut res = self.list_page(coll, &[("filter", filter), ("sort", sort), ("fields", fields), ("page", &page), ("perPage", "1000"), ("skipTotal", "1")]).await?;
            let Value::Array(items) = res["items"].take() else { bail!("malformed list response") };
            let done = items.len() < 1000;
            items.into_iter().for_each(&mut f);
            if done {
                break;
            }
        }
        Ok(())
    }

    pub async fn first(&self, coll: &str, filter: &str) -> anyhow::Result<Option<Value>> {
        let mut res = self.list_page(coll, &[("filter", filter), ("perPage", "1"), ("skipTotal", "1")]).await?;
        Ok(res["items"].as_array_mut().and_then(|a| (!a.is_empty()).then(|| a.remove(0))))
    }

    pub async fn get(&self, coll: &str, id: &str) -> anyhow::Result<Value> {
        self.req(Method::GET, &record_path(coll, id)?, &[], None).await
    }

    pub async fn create(&self, coll: &str, body: &Value) -> anyhow::Result<Value> {
        self.req(Method::POST, &format!("/api/collections/{coll}/records"), &[], Some(body)).await
    }

    pub async fn update(&self, coll: &str, id: &str, body: &Value) -> anyhow::Result<Value> {
        self.req(Method::PATCH, &record_path(coll, id)?, &[], Some(body)).await
    }

    pub async fn delete(&self, coll: &str, id: &str) -> anyhow::Result<()> {
        self.req(Method::DELETE, &record_path(coll, id)?, &[], None).await.map(drop)
    }

    /// A record with one file, sent as PocketBase wants files: a multipart form.
    pub async fn upload(&self, coll: &str, fields: &[(&str, String)], field: &str, name: &str, mime: &str, bytes: Vec<u8>) -> anyhow::Result<Value> {
        let form = || -> anyhow::Result<reqwest::multipart::Form> {
            let part = reqwest::multipart::Part::bytes(bytes.clone()).file_name(name.to_string()).mime_str(mime)?;
            Ok(fields.iter().fold(reqwest::multipart::Form::new(), |f, (k, v)| f.text(k.to_string(), v.clone())).part(field.to_string(), part))
        };
        let url = format!("{}/api/collections/{coll}/records", self.url);
        let mut res = self.http.post(&url).header("authorization", self.token.read().await.clone()).multipart(form()?).send().await?;
        if matches!(res.status(), StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            self.login().await?;
            res = self.http.post(&url).header("authorization", self.token.read().await.clone()).multipart(form()?).send().await?;
        }
        let status = res.status();
        let text = res.text().await?;
        if !status.is_success() {
            bail!("PocketBase {status} on upload to {coll}: {text}");
        }
        Ok(serde_json::from_str(&text)?)
    }

    /// The bytes of a file stored on a record.
    pub async fn file(&self, coll: &str, id: &str, name: &str) -> anyhow::Result<Vec<u8>> {
        let res = self.http.get(format!("{}/api/files/{coll}/{id}/{name}", self.url)).header("authorization", self.token.read().await.clone()).send().await?;
        Ok(res.error_for_status()?.bytes().await?.to_vec())
    }

    /// One transaction, one fsync: the reason rollups stay cheap on disk.
    pub async fn batch(&self, requests: Vec<Value>) -> anyhow::Result<()> {
        for chunk in requests.chunks(500) {
            self.req(Method::POST, "/api/batch", &[], Some(&json!({"requests": chunk}))).await?;
        }
        Ok(())
    }

    /// Delete records whose `field` is older than `cutoff`. An empty date means
    /// "not happened yet", and must not match: `''` sorts before every date.
    pub async fn prune(&self, coll: &str, field: &str, cutoff: Timestamp) -> anyhow::Result<()> {
        let filter = prune_filter(field, cutoff);
        // One batch at a time, so that lowering the retention of a large base does
        // not hold every deletion in memory. Page 1 is always the next batch.
        loop {
            let mut res = self.list_page(coll, &[("filter", &filter), ("sort", field), ("fields", "id"), ("perPage", "500"), ("skipTotal", "1")]).await?;
            let Value::Array(old) = res["items"].take() else { bail!("malformed list response") };
            if old.is_empty() {
                return Ok(());
            }
            let reqs = old.iter().map(|r| json!({"method": "DELETE", "url": format!("/api/collections/{coll}/records/{}", r["id"].as_str().unwrap_or_default())})).collect();
            self.batch(reqs).await?;
        }
    }

    pub async fn setting(&self, key: &str) -> anyhow::Result<Option<Value>> {
        Ok(self.first("settings", &format!("key = {}", pb_quote(key))).await?.map(|mut r| r["value"].take()))
    }

    pub async fn set_setting(&self, key: &str, value: &Value) -> anyhow::Result<()> {
        match self.first("settings", &format!("key = {}", pb_quote(key))).await? {
            Some(r) => self.update("settings", r["id"].as_str().unwrap_or_default(), &json!({"value": value})).await.map(drop),
            None => self.create("settings", &json!({"key": key, "value": value})).await.map(drop),
        }
    }

    /// Log in a dashboard user; returns the PocketBase record.
    pub async fn user_login(&self, email: &str, password: &str) -> anyhow::Result<Value> {
        let res = self
            .http
            .post(format!("{}/api/collections/users/auth-with-password", self.url))
            .json(&json!({"identity": email, "password": password}))
            .send()
            .await?
            .error_for_status()?;
        Ok(res.json::<Value>().await?["record"].take())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_id_cannot_reach_another_collection() {
        assert_eq!(record_path("hosts", "a1b2c3d4e5f6g7h").unwrap(), "/api/collections/hosts/records/a1b2c3d4e5f6g7h");
        for bad in ["", "..", "x/../../../settings/records", "x?fields=*", "x#", "%2e%2e", "a b", "é"] {
            assert!(record_path("hosts", bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn filter_values_cannot_escape_their_quotes() {
        assert_eq!(pb_quote(r"a'b\"), r"'a\'b\\'");
    }

    #[test]
    fn prune_never_matches_empty_dates() {
        let t = "2026-11-05T10:00:00Z".parse::<Timestamp>().unwrap();
        assert!(prune_filter("resolved_at", t).starts_with("resolved_at != '' && "));
    }

    #[test]
    fn dates_use_the_pocketbase_format() {
        let t = "2026-11-05T10:00:01.5Z".parse::<Timestamp>().unwrap();
        assert_eq!(pb_date(t), "2026-11-05 10:00:01.500Z");
    }
}
