//! Updates of the app itself, from the project's GitHub releases.
//!
//! Every release carries a `latest.json` that lists one signed installer per system; the app
//! only installs a file whose signature matches the public key in `tauri.conf.json`, and that
//! signature also binds the version number. The channel follows the servers' rule: stable is
//! the release GitHub marks as latest, beta the highest tag, beta or not.

use crate::{i18n, watch, Shared};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

const REPO: &str = "midnights-ra1n/nyx-stack";
/// Releases read to find the newest beta: plenty, as betas come several a week at most.
const BETA_LOOKBACK: usize = 20;
const DAY: Duration = Duration::from_secs(24 * 3600);

/// The highest `vX.Y.Z` or `vX.Y.Z-beta.N` tag of a GitHub releases list, drafts left out.
pub fn newest(releases: &[Value]) -> Option<String> {
    releases
        .iter()
        .filter(|r| r["draft"] != true)
        .filter_map(|r| r["tag_name"].as_str())
        .filter_map(|t| Some((semver::Version::parse(t.strip_prefix('v')?).ok()?, t)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, t)| t.to_string())
}

fn manifest(channel: &str) -> Result<Url, String> {
    if channel != "beta" {
        return Ok(Url::parse(&format!("https://github.com/{REPO}/releases/latest/download/latest.json")).unwrap());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(20))).build().into();
    let releases: Vec<Value> = agent
        .get(format!("https://api.github.com/repos/{REPO}/releases?per_page={BETA_LOOKBACK}"))
        .header("Accept", "application/vnd.github+json")
        // GitHub refuses requests without one; a generic name, nothing about the user.
        .header("User-Agent", "nyx-desktop")
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    let tag = newest(&releases).ok_or("no release")?;
    Ok(Url::parse(&format!("https://github.com/{REPO}/releases/download/{tag}/latest.json")).unwrap())
}

/// The Arch package (its binary marked `pacman` by the release workflow) and the NixOS one
/// are updated by pacman and Nix: the app's own installer would run `dpkg` on them.
fn by_package_manager() -> bool {
    matches!(tauri::utils::platform::bundle_type(), Some(tauri::utils::config::BundleType::Pacman))
        || std::env::current_exe().is_ok_and(|p| p.starts_with("/nix/store"))
}

async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    if by_package_manager() {
        let lang = i18n::resolve(&app.state::<Shared>().get().lang);
        return Err(i18n::t(lang, "Nyx is updated by your package manager.").into());
    }
    let channel = app.state::<Shared>().get().update_channel;
    let url = tauri::async_runtime::spawn_blocking(move || manifest(&channel)).await.map_err(|e| e.to_string())??;
    let updater = app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Found {
    version: String,
    notes: Option<String>,
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<Found>, String> {
    Ok(find(&app).await?.map(|u| Found { version: u.version, notes: u.body }))
}

/// Downloads, checks the signature, installs, and starts the new version.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let Some(update) = find(&app).await? else { return Ok(()) };
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart()
}

/// A minute after start (the network may still be coming up), then once a day: a new
/// version shows a notification that opens the settings at the update.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let mut told = String::new();
        std::thread::sleep(Duration::from_secs(60));
        loop {
            let cfg = app.state::<Shared>().get();
            if cfg.auto_update {
                if let Ok(Some(update)) = tauri::async_runtime::block_on(find(&app)) {
                    if update.version != told {
                        let lang = i18n::resolve(&cfg.lang);
                        let title = i18n::t(lang, "Nyx {v} is available").replace("{v}", &update.version);
                        watch::tell(&app, lang, &title, i18n::t(lang, "Click to install it."), |app| crate::open_settings(app, "#update"));
                        told = update.version;
                    }
                }
            }
            std::thread::sleep(DAY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn beta_takes_the_highest_tag_and_a_stable_outranks_its_betas() {
        let list = json!([
            {"tag_name": "v1.4.0", "draft": false},
            {"tag_name": "v1.5.0-beta.10", "draft": false},
            {"tag_name": "v1.5.0-beta.9", "draft": false},
            {"tag_name": "v9.9.9", "draft": true},
            {"tag_name": "nightly", "draft": false},
        ]);
        assert_eq!(newest(list.as_array().unwrap()).as_deref(), Some("v1.5.0-beta.10"));
        let with_stable = json!([{"tag_name": "v1.5.0-beta.10"}, {"tag_name": "v1.5.0"}]);
        assert_eq!(newest(with_stable.as_array().unwrap()).as_deref(), Some("v1.5.0"));
        assert_eq!(newest(&[]), None);
    }
}
