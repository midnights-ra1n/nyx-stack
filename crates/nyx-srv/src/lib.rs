//! Plumbing shared by `nyx-monitor` and `nyx-manager`, so that each role can run
//! alone: the embedded database and access to it, sessions, passkeys, generic CRUD,
//! notifications, the MCP endpoint and static UI serving.

pub mod audit;
pub mod auth;
pub mod autobackup;
pub mod backup;
pub mod copy;
pub mod crud;
pub mod lang;
pub mod database;
pub mod interface;
pub mod mcp;
pub mod nextdns;
pub mod notify;
pub mod pb;
pub mod prices;
pub mod proxmox;
pub mod relay;
pub mod system;
pub mod tokens;
pub mod totp;
pub mod vault;
pub mod web;

pub use pb::{in_days, pb_date, pb_quote, Pb};
pub use web::{ApiError, ApiResult};

use std::sync::{Arc, Mutex};

/// Runtime configuration, all from the environment.
pub struct Env {
    pub bind: String,
    /// With the two below, skips the first-start choice: see [`database`].
    pub pb_url: Option<String>,
    pub data_dir: std::path::PathBuf,
    pub pb_email: Option<String>,
    pub pb_password: Option<String>,
    pub public_url: String,
    pub tls_cert: Option<String>,
    pub tls_key: Option<String>,
    pub notifier_bin: String,
    /// The Cloudflare relay: its address, the secret it admits this server with, and
    /// the key agents and browsers seal requests with. See `relay.rs`.
    pub relay_url: Option<String>,
    pub relay_secret: Option<String>,
    pub relay_key: Option<String>,
}

impl Env {
    pub fn load(default_bind: &str) -> anyhow::Result<Self> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let relay_url = var("NYX_RELAY_URL").map(|u| u.trim_end_matches('/').to_string());
        let (relay_secret, relay_key) = (var("NYX_RELAY_SECRET"), var("NYX_RELAY_KEY"));
        if relay_url.is_some() {
            anyhow::ensure!(relay_secret.as_ref().is_some_and(|s| s.len() >= 32), "NYX_RELAY_SECRET of 32 characters or more is required with NYX_RELAY_URL");
            anyhow::ensure!(relay_key.as_deref().is_some_and(|k| nyx_proto::relay::Key::parse(k).is_some()), "NYX_RELAY_KEY must be 64 hexadecimal characters (openssl rand -hex 32)");
        }
        Ok(Self {
            bind: var("NYX_BIND").unwrap_or_else(|| default_bind.into()),
            pb_url: var("NYX_PB_URL").map(|u| u.trim_end_matches('/').into()),
            data_dir: var("NYX_DATA_DIR").unwrap_or_else(|| "nyx-data".into()).into(),
            pb_email: var("NYX_PB_EMAIL"),
            pb_password: var("NYX_PB_PASSWORD"),
            public_url: var("NYX_PUBLIC_URL").unwrap_or_else(|| format!("http://{}", default_bind.replace("0.0.0.0", "localhost"))).trim_end_matches('/').into(),
            tls_cert: var("NYX_TLS_CERT"),
            tls_key: var("NYX_TLS_KEY"),
            notifier_bin: var("NYX_NOTIFIER_BIN").unwrap_or_else(|| "nyx-notify".into()),
            relay_url,
            relay_secret,
            relay_key,
        })
    }
}

/// State shared by every shared route; roles keep their own state next to it.
pub struct Core {
    pub pb: Pb,
    db: Option<nyx_db::Database>,
    /// On a shared `nyx-db`, next to the other server.
    pub shared: bool,
    pub env: Env,
    pub secret: String,
    pub crud: &'static [crud::Spec],
    pub webauthn: Option<webauthn_rs::Webauthn>,
    pub passkey_flows: Mutex<auth::PasskeyFlows>,
    pub totp: Mutex<totp::Setups>,
    pub limiter: Mutex<auth::Limiter>,
    pub accounts: Mutex<auth::Accounts>,
    /// Stops the server so that its supervisor starts it again, as after a restore.
    pub restart: tokio::sync::Notify,
}

impl Core {
    /// `U` is the server's UI, shown by the first-start choice.
    pub async fn start<U: rust_embed::Embed + Send + Sync + 'static>(env: Env, crud: &'static [crud::Spec]) -> anyhow::Result<Arc<Self>> {
        vault::init(&env.data_dir)?;
        let conn = database::resolve::<U>(&env).await?;
        let shared = conn.url.is_some();
        let (db, pb_url) = match conn.url {
            Some(url) => (None, url),
            None => {
                anyhow::ensure!(!nyx_db::POCKETBASE.is_empty(), "built without NYX_PB_BIN: set NYX_PB_URL");
                let addr = nyx_db::loopback()?;
                (Some(nyx_db::start(&env.data_dir, addr, &conn.email, &conn.password)?), format!("http://{addr}"))
            }
        };
        let pb = Pb::connect(&pb_url, &conn.email, &conn.password).await?;
        let secret = match pb.setting("session_secret").await? {
            Some(v) => v.as_str().unwrap_or_default().to_string(),
            None => {
                let s = random_hex(32);
                pb.set_setting("session_secret", &s.clone().into()).await?;
                s
            }
        };
        let webauthn = auth::build_webauthn(&env.public_url);
        let core = Arc::new(Self {
            pb,
            db,
            shared,
            env,
            secret,
            crud,
            webauthn,
            passkey_flows: Mutex::default(),
            totp: Mutex::default(),
            limiter: Mutex::default(),
            accounts: Mutex::default(),
            restart: tokio::sync::Notify::new(),
        });
        totp::reset(&core).await?;
        Ok(core)
    }

    /// Stops the embedded database, if any. The last thing a server does.
    pub async fn stop_db(&self) {
        if let Some(db) = &self.db {
            db.stop().await;
        }
    }

    /// Passkeys and MCP are refused unless the instance is really served over HTTPS.
    pub fn https_enabled(&self) -> bool {
        self.env.public_url.starts_with("https://")
    }
}

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("OS random source");
    nyx_proto::hex(&buf)
}
