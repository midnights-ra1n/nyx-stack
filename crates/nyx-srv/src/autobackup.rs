//! Backups made on their own, at a chosen hour: the file of [`crate::backup`], put in a folder,
//! an S3 bucket or a WebDAV folder such as Nextcloud's, where only the last ones are kept.
//!
//! Nothing but files of this very server is ever deleted: their names say so, see [`named`].

use crate::{auth::Person, backup, notify, vault, ApiError, ApiResult, Core};
use anyhow::{bail, Context};
use axum::{extract::State, routing::{get, post}, Json, Router};
use jiff::{Timestamp, ZonedDateTime};
use nyx_proto::{hex, hmac_sha256, sha256_hex};
use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Write, os::unix::fs::OpenOptionsExt, path::{Path, PathBuf}, sync::Arc, time::Duration};

const EVERY: Duration = Duration::from_secs(600);
/// A failed backup is tried again this long after.
const RETRY_S: i64 = 3600;
const SECRETS: &[&str] = &["secret_key", "password"];
/// `20270102-0300`, in UTC.
const STAMP: &str = "%Y%m%d-%H%M";
const STAMP_LEN: usize = 13;

static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Config {
    enabled: bool,
    /// `daily`, `weekly` or `monthly`.
    schedule: String,
    hour: u32,
    day: u32,
    /// Files kept; older ones are deleted.
    keep: usize,
    history: bool,
    /// `folder`, `s3` or `webdav`.
    target: String,
    /// Empty: `backups` in the data folder.
    folder: String,
    /// Of the S3 service, or of the WebDAV folder.
    url: String,
    region: String,
    bucket: String,
    prefix: String,
    access_key: String,
    secret_key: String,
    user: String,
    password: String,
}

impl Config {
    fn check(&self) -> Result<(), &'static str> {
        if !["daily", "weekly", "monthly"].contains(&self.schedule.as_str()) || self.hour > 23 {
            return Err("unknown schedule");
        }
        if !(1..=365).contains(&self.keep) {
            return Err("keep between 1 and 365 backups");
        }
        let web = || Url::parse(&self.url).is_ok_and(|u| ["http", "https"].contains(&u.scheme()) && u.host().is_some());
        match self.target.as_str() {
            "folder" if self.folder.is_empty() || Path::new(&self.folder).is_absolute() => Ok(()),
            "folder" => Err("the folder must be a full path, starting with /"),
            "s3" | "webdav" if !web() => Err("enter a full address, such as https://s3.example.org"),
            "s3" if self.bucket.is_empty() || self.access_key.is_empty() || self.secret_key.is_empty() => Err("the bucket and both keys are required"),
            "s3" | "webdav" => Ok(()),
            _ => Err("unknown destination"),
        }
    }

    fn timing(&self) -> notify::Timing {
        notify::Timing { schedule: self.schedule.clone(), min_gap_s: 0, hour: self.hour, day: self.day }
    }
}

/// How the last ones went.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Status {
    last: i64,
    tried: i64,
    file: String,
    size: usize,
    error: String,
}

fn prefix(role: &str) -> String {
    format!("nyx-backup-{role}-")
}

/// Names of this server's backups found in `text`, whatever holds them: a folder's listing, the
/// XML of S3 or that of WebDAV. Oldest first, each once.
fn named(text: &str, role: &str) -> Vec<String> {
    let start = prefix(role);
    let mut out: Vec<String> = text.split(&start).skip(1).filter_map(|rest| {
        let stamp = rest.get(..STAMP_LEN)?;
        let dated = stamp.bytes().enumerate().all(|(i, b)| if i == 8 { b == b'-' } else { b.is_ascii_digit() });
        (dated && rest[STAMP_LEN..].starts_with(".json")).then(|| format!("{start}{stamp}.json"))
    }).collect();
    out.sort();
    out.dedup();
    out
}

/// Those past the last `keep`.
fn old(mut names: Vec<String>, keep: usize) -> Vec<String> {
    names.truncate(names.len().saturating_sub(keep));
    names
}

// --- Destinations ---

fn to_folder(dir: &Path, role: &str, name: &str, bytes: &[u8], keep: usize) -> anyhow::Result<()> {
    std::fs::create_dir_all(dir).with_context(|| format!("cannot create {}", dir.display()))?;
    // Renamed once whole: a full disk leaves no half backup under a good name.
    let part = dir.join(format!("{name}.part"));
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&part).with_context(|| format!("cannot write in {}", dir.display()))?;
    if let Err(e) = f.write_all(bytes).and_then(|()| f.sync_all()) {
        let _ = std::fs::remove_file(&part);
        return Err(e).with_context(|| format!("cannot write in {}", dir.display()));
    }
    std::fs::rename(&part, dir.join(name))?;
    let listing: Vec<String> = std::fs::read_dir(dir)?.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| !n.ends_with(".part")).collect();
    for n in old(named(&listing.join("\n"), role), keep) {
        std::fs::remove_file(dir.join(n))?;
    }
    Ok(())
}

/// What S3 wants of a path or a query: everything escaped but the unreserved characters.
pub(crate) fn escape(s: &str, slash: bool) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) || (slash && b == b'/') { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The `Authorization` of a request signed with AWS Signature Version 4.
fn signature(c: &Config, method: &str, host: &str, path: &str, query: &str, payload: &str, at: Timestamp) -> String {
    let region = if c.region.is_empty() { "us-east-1" } else { &c.region };
    let (time, day) = (at.strftime("%Y%m%dT%H%M%SZ").to_string(), at.strftime("%Y%m%d").to_string());
    let signed = "host;x-amz-content-sha256;x-amz-date";
    let request = format!("{method}\n{path}\n{query}\nhost:{host}\nx-amz-content-sha256:{payload}\nx-amz-date:{time}\n\n{signed}\n{payload}");
    let scope = format!("{day}/{region}/s3/aws4_request");
    let text = format!("AWS4-HMAC-SHA256\n{time}\n{scope}\n{}", sha256_hex(request.as_bytes()));
    let first = format!("AWS4{}", vault::open(&c.secret_key)).into_bytes();
    let key = [day.as_str(), region, "s3", "aws4_request"].iter().fold(first, |k, part| hmac_sha256(&k, part.as_bytes()));
    format!("AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed}, Signature={}", c.access_key, hex(&hmac_sha256(&key, text.as_bytes())))
}

async fn answered(res: reqwest::Response) -> anyhow::Result<String> {
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        // S3 and WebDAV both explain themselves in a <Message>.
        let why = text.split("essage>").nth(1).map_or(text.as_str(), |m| m.split('<').next().unwrap_or_default());
        bail!("{status} {}", why.chars().take(200).collect::<String>());
    }
    Ok(text)
}

/// Path-style, which every S3 service takes: MinIO, Garage, Backblaze, Scaleway, AWS.
async fn s3(http: &Client, c: &Config, method: Method, key: &str, query: &str, body: Vec<u8>) -> anyhow::Result<String> {
    let base = Url::parse(&c.url)?;
    let host = match base.port() {
        Some(p) => format!("{}:{p}", base.host_str().unwrap_or_default()),
        None => base.host_str().unwrap_or_default().to_string(),
    };
    let slash = if key.is_empty() { "" } else { "/" };
    let path = escape(&format!("{}/{}{slash}{key}", base.path().trim_end_matches('/'), c.bucket), true);
    let (at, payload) = (Timestamp::now(), sha256_hex(&body));
    let auth = signature(c, method.as_str(), &host, &path, query, &payload, at);
    let ask = if query.is_empty() { String::new() } else { format!("?{query}") };
    let url = format!("{}://{host}{path}{ask}", base.scheme());
    let req = http.request(method, url).header("x-amz-content-sha256", payload).header("x-amz-date", at.strftime("%Y%m%dT%H%M%SZ").to_string()).header("authorization", auth);
    answered(req.body(body).send().await?).await
}

async fn to_s3(http: &Client, c: &Config, role: &str, name: &str, bytes: Vec<u8>) -> anyhow::Result<()> {
    let folder = c.prefix.trim_matches('/');
    let key = |n: &str| if folder.is_empty() { n.to_string() } else { format!("{folder}/{n}") };
    s3(http, c, Method::PUT, &key(name), "", bytes).await?;
    let query = format!("list-type=2&prefix={}", escape(&key(&prefix(role)), false));
    for n in old(named(&s3(http, c, Method::GET, "", &query, vec![]).await?, role), c.keep) {
        s3(http, c, Method::DELETE, &key(&n), "", vec![]).await?;
    }
    Ok(())
}

async fn to_webdav(http: &Client, c: &Config, role: &str, name: &str, bytes: Vec<u8>) -> anyhow::Result<()> {
    let base = c.url.trim_end_matches('/');
    let ask = |method: &str, url: String| http.request(Method::from_bytes(method.as_bytes()).expect("a method"), url).basic_auth(&c.user, Some(vault::open(&c.password)));
    // Made when missing; one that exists answers 405.
    let made = ask("MKCOL", format!("{base}/")).send().await?;
    if made.status() != StatusCode::METHOD_NOT_ALLOWED {
        answered(made).await.context("cannot create the folder")?;
    }
    answered(ask("PUT", format!("{base}/{name}")).body(bytes).send().await?).await?;
    let list = answered(ask("PROPFIND", format!("{base}/")).header("depth", "1").send().await?).await?;
    for n in old(named(&list, role), c.keep) {
        answered(ask("DELETE", format!("{base}/{n}")).send().await?).await?;
    }
    Ok(())
}

// --- The server's own ---

fn setting(role: &str) -> String {
    format!("auto_backup_{role}")
}

async fn read<T: serde::de::DeserializeOwned + Default>(core: &Core, key: &str) -> anyhow::Result<T> {
    Ok(core.pb.setting(key).await?.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default())
}

async fn make(core: &Core, role: &str, c: &Config) -> anyhow::Result<(String, usize)> {
    // The keys of an account are its own: see `backup::PERSONAL`.
    let bytes = backup::dump(&core.pb, c.history, "").await?;
    let (name, size) = (format!("{}{}.json", prefix(role), Timestamp::now().strftime(STAMP)), bytes.len());
    if c.target == "folder" {
        let dir = if c.folder.is_empty() { core.env.data_dir.join("backups") } else { PathBuf::from(&c.folder) };
        let (role, file, keep) = (role.to_string(), name.clone(), c.keep);
        tokio::task::spawn_blocking(move || to_folder(&dir, &role, &file, &bytes, keep)).await??;
    } else {
        let http = Client::builder().timeout(Duration::from_secs(900)).build()?;
        if c.target == "s3" { to_s3(&http, c, role, &name, bytes).await? } else { to_webdav(&http, c, role, &name, bytes).await? }
    }
    Ok((name, size))
}

/// Makes one now, and says how it went. Tells of a failure once, and when it works again.
async fn run(core: &Core, role: &str, c: &Config) -> anyhow::Result<()> {
    let _running = RUNNING.lock().await;
    let key = format!("{}_state", setting(role));
    let mut s: Status = read(core, &key).await?;
    let failing = !s.error.is_empty();
    s.tried = Timestamp::now().as_second();
    let done = make(core, role, c).await;
    let title = format!("Automatic backup of the {role} failed");
    match &done {
        Ok((file, size)) => {
            s = Status { last: s.tried, tried: s.tried, file: file.clone(), size: *size, error: String::new() };
            if failing {
                notify::emit(core, "state", "ok", &format!("Back to normal: {title}"), "", "").await;
            }
        }
        Err(e) => {
            s.error = format!("{e:#}");
            if !failing {
                notify::emit(core, "state", "warn", &title, &s.error, "").await;
            }
        }
    }
    core.pb.set_setting(&key, &json!(s)).await?;
    done.map(drop)
}

fn due(c: &Config, s: &Status, now: &ZonedDateTime) -> bool {
    let waits = !s.error.is_empty() && now.timestamp().as_second() - s.tried < RETRY_S;
    c.enabled && !waits && notify::is_due(&c.timing(), now, Timestamp::from_second(s.last).ok().filter(|_| s.last > 0))
}

pub fn spawn(core: Arc<Core>, role: &'static str) {
    crate::web::every(EVERY, "automatic backup", move || {
        let core = core.clone();
        async move {
            let c: Config = read(&core, &setting(role)).await?;
            if !due(&c, &read(&core, &format!("{}_state", setting(role))).await?, &ZonedDateTime::now()) {
                return Ok(());
            }
            run(&core, role, &c).await
        }
    });
}

/// `role`: each server keeps its own, even on a database they share.
pub fn router(role: &'static str) -> Router<Arc<Core>> {
    let show = move |_: Person, State(core): State<Arc<Core>>| async move {
        let mut c = json!(read::<Config>(&core, &setting(role)).await?);
        vault::mask_fields(&mut c, SECRETS);
        c["state"] = json!(read::<Status>(&core, &format!("{}_state", setting(role))).await?);
        ApiResult::Ok(Json(c))
    };
    let save = move |_: Person, State(core): State<Arc<Core>>, Json(mut v): Json<Value>| async move {
        vault::seal_fields(&mut v, &json!(read::<Config>(&core, &setting(role)).await?), SECRETS);
        let c: Config = serde_json::from_value(v).map_err(|e| ApiError::bad_request(e.to_string()))?;
        if c.enabled {
            c.check().map_err(ApiError::bad_request)?;
        }
        core.pb.set_setting(&setting(role), &json!(c)).await?;
        ApiResult::Ok(Json(Value::Null))
    };
    let now = move |_: Person, State(core): State<Arc<Core>>| async move {
        let c: Config = read(&core, &setting(role)).await?;
        c.check().map_err(ApiError::bad_request)?;
        run(&core, role, &c).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
        ApiResult::Ok(Json(Value::Null))
    };
    Router::new().route("/api/backup/auto", get(show).put(save)).route("/api/backup/auto/run", post(now))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_old_backups_of_this_server_go() {
        let xml = "<Key>x/nyx-backup-monitor-20270103-0300.json</Key><Key>x/nyx-backup-monitor-20270101-0300.json</Key><d:href>/nyx-backup-monitor-20270102-0300.json</d:href>\
            <Key>nyx-backup-monitor-20270102-0300.json</Key><Key>nyx-backup-manager-20260101-0300.json</Key><Key>nyx-backup-monitor-mine.json</Key><Key>nyx-backup-monitor-20200101-0300.txt</Key>";
        let names = named(xml, "monitor");
        assert_eq!(names.len(), 3, "{names:?}");
        assert_eq!(old(names.clone(), 2), ["nyx-backup-monitor-20270101-0300.json"]);
        assert!(old(names, 3).is_empty());
    }

    /// "GET Bucket (List Objects)", from the examples of the AWS documentation.
    #[test]
    fn requests_are_signed_as_aws_says() {
        let c = Config { access_key: "AKIAIOSFODNN7EXAMPLE".into(), secret_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into(), ..Config::default() };
        let at = "2013-05-24T00:00:00Z".parse::<Timestamp>().unwrap();
        let auth = signature(&c, "GET", "examplebucket.s3.amazonaws.com", "/", "max-keys=2&prefix=J", &sha256_hex(b""), at);
        assert!(auth.ends_with("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"), "{auth}");
        assert_eq!((escape("a b/c", true), escape("a/b", false)), ("a%20b/c".into(), "a%2Fb".into()));
    }

    #[test]
    fn a_folder_keeps_the_last_ones_and_what_is_not_ours() {
        let dir = std::env::temp_dir().join(format!("nyx-autobackup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("notes.txt"), "mine").unwrap();
        for day in 1..=3 {
            to_folder(&dir, "monitor", &format!("nyx-backup-monitor-2027010{day}-0300.json"), b"{}", 2).unwrap();
        }
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(left, ["notes.txt", "nyx-backup-monitor-20270102-0300.json", "nyx-backup-monitor-20270103-0300.json"]);
    }

    #[test]
    fn a_failure_waits_an_hour_and_a_bad_setup_is_refused() {
        let c = Config { enabled: true, schedule: "daily".into(), hour: 3, keep: 7, target: "folder".into(), ..Config::default() };
        let now = &ZonedDateTime::now();
        let failed = |ago: i64| Status { tried: now.timestamp().as_second() - ago, error: "no".into(), ..Status::default() };
        assert!(due(&c, &Status::default(), now), "the first one right away");
        assert!(!due(&c, &failed(60), now) && due(&c, &failed(RETRY_S + 1), now));
        assert!(!due(&c, &Status { last: now.timestamp().as_second(), ..Status::default() }, now));
        assert!(c.check().is_ok());
        assert!(Config { folder: "backups".into(), ..c.clone() }.check().is_err() && Config { target: "s3".into(), url: "https://s3.lan".into(), ..c.clone() }.check().is_err() && Config { keep: 0, ..c }.check().is_err());
    }
}
