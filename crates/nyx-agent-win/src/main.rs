//! Nyx agent for Windows (beta): a small tray application that lives in the
//! notification area. It keeps the agent's configuration (monitor URL, token,
//! key, deployment type) in a file and reports whether the monitor is reachable.
//!
//! Metric collection is not part of this beta yet: it configures and links the
//! host. The collection loop of `nyx-agent` is reused once it builds on Windows.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{Context, Result};
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, Submenu};
use tray_icon::TrayIconBuilder;

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(default)]
struct Config {
    url: String,
    token: String,
    key: String,
    kind: String,
}

fn config_path() -> PathBuf {
    if let Ok(p) = std::env::var("NYX_AGENT_CONFIG") {
        return PathBuf::from(p);
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("Nyx").join("agent.conf");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".config").join("nyx").join("agent.conf");
        }
    }
    PathBuf::from("nyx-agent.conf")
}

fn load_config() -> Config {
    let path = config_path();
    let text = fs::read_to_string(&path).unwrap_or_default();
    let mut cfg = Config::default();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let v = v.trim().to_string();
            match k.trim() {
                "NYX_URL" | "url" => cfg.url = v,
                "NYX_TOKEN" | "token" => cfg.token = v,
                "NYX_KEY" | "key" => cfg.key = v,
                "NYX_KIND" | "kind" => cfg.kind = v,
                _ => {}
            }
        }
    }
    if cfg.kind.is_empty() {
        cfg.kind = "vm".into();
    }
    cfg
}

fn save_default_config() -> Result<PathBuf> {
    let path = config_path();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).ok();
    }
    if !path.exists() {
        let body = "NYX_URL=\nNYX_TOKEN=\nNYX_KEY=\nNYX_KIND=vm\n";
        fs::write(&path, body).context("writing default config")?;
    }
    Ok(path)
}

/// The types a Windows machine can be: LXC and Proxmox are Linux only.
const KINDS: [(&str, &str); 3] = [("vm", "VM"), ("physical", "Physical server"), ("vps", "VPS")];

/// The configuration with its type set, every other line kept as written.
fn with_kind(text: &str, kind: &str) -> String {
    let mut out: Vec<String> = text.lines().filter(|l| !matches!(l.split_once('=').map(|(k, _)| k.trim()), Some("NYX_KIND" | "kind"))).map(String::from).collect();
    out.push(format!("NYX_KIND={kind}"));
    out.join("\n") + "\n"
}

fn save_kind(kind: &str) -> Result<()> {
    let path = save_default_config()?;
    let text = fs::read_to_string(&path).unwrap_or_default();
    fs::write(&path, with_kind(&text, kind)).context("writing config")
}

fn is_configured(cfg: &Config) -> bool {
    !cfg.url.trim().is_empty() && !cfg.token.trim().is_empty() && !cfg.key.trim().is_empty()
}

fn check_reachable(cfg: &Config) -> bool {
    if cfg.url.trim().is_empty() {
        return false;
    }
    let base = cfg.url.trim().trim_end_matches('/');
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(5)))
        .build()
        .into();
    // A plain GET on the root or /api/health is enough to know the monitor answers.
    agent.get(&format!("{base}/api/health")).call().is_ok()
        || agent.get(base).call().is_ok()
}

fn open_in_editor(path: &std::path::Path) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("notepad").arg(path).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-t").arg(path).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

fn build_menu(cfg: &Config, reachable: bool) -> (Menu, MenuItem, MenuItem, MenuItem, Vec<(MenuId, &'static str)>) {
    let menu = Menu::new();
    let title = MenuItem::new(format!("Nyx Agent {}", VERSION), false, None);
    let _ = menu.append(&title);
    let _ = menu.append(&MenuItem::new("", false, None)); // spacer-ish
    let configured = is_configured(cfg);
    let status = if configured {
        if reachable {
            "Status: configured, monitor reachable"
        } else {
            "Status: configured, monitor unreachable"
        }
    } else {
        "Status: not configured"
    };
    let _ = menu.append(&MenuItem::new(status, false, None));
    let _ = menu.append(&MenuItem::new(format!("Monitor: {}", if cfg.url.is_empty() { "(unset)" } else { &cfg.url }), false, None));
    let kinds: Vec<CheckMenuItem> = KINDS.iter().map(|(k, label)| CheckMenuItem::new(*label, true, cfg.kind == *k, None)).collect();
    let refs: Vec<&dyn tray_icon::menu::IsMenuItem> = kinds.iter().map(|k| k as &dyn tray_icon::menu::IsMenuItem).collect();
    if let Ok(sub) = Submenu::with_items("Type", true, &refs) {
        let _ = menu.append(&sub);
    }
    let kind_ids = kinds.iter().zip(KINDS).map(|(item, (k, _))| (item.id().clone(), k)).collect();
    let _ = menu.append(&MenuItem::new("", false, None));
    let edit = MenuItem::new("Edit configuration...", true, None);
    let reload = MenuItem::new("Reload configuration", true, None);
    let quit = MenuItem::new("Quit", true, None);
    let _ = menu.append(&edit);
    let _ = menu.append(&reload);
    let _ = menu.append(&quit);
    (menu, edit, reload, quit, kind_ids)
}

fn main() {
    let (status_tx, status_rx) = mpsc::channel::<(Config, bool)>();

    // Initial config + reachability.
    let cfg = load_config();
    let reachable = check_reachable(&cfg);
    let _ = status_tx.send((cfg.clone(), reachable));

    // Background: periodic reachability checks.
    let cfg_for_thread = cfg.clone();
    std::thread::spawn(move || {
        let mut current = cfg_for_thread;
        loop {
            std::thread::sleep(Duration::from_secs(30));
            let _ = check_reachable(&current);
            // Reload config from disk in case the user edited it.
            let new_cfg = load_config();
            if new_cfg.url != current.url || new_cfg.token != current.token || new_cfg.key != current.key || new_cfg.kind != current.kind {
                current = new_cfg.clone();
            }
            let r = check_reachable(&current);
            let _ = status_tx.send((current.clone(), r));
        }
    });

    let (menu, edit_item, reload_item, quit_item, mut kind_ids) = build_menu(&cfg, reachable);
    let edit_id = edit_item.id().clone();
    let reload_id = reload_item.id().clone();
    let quit_id = quit_item.id().clone();
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip(format!("Nyx Agent {}", VERSION))
        .build()
        .expect("tray icon");

    let mut current_cfg = cfg;
    let mut current_reachable = reachable;

    loop {
        // Handle menu events.
        if let Ok(event) = MenuEvent::receiver().try_recv() {
            if let Some((_, kind)) = kind_ids.iter().find(|(id, _)| *id == event.id) {
                let _ = save_kind(kind);
                current_cfg = load_config();
                let (new_menu, _, _, _, ids) = build_menu(&current_cfg, current_reachable);
                kind_ids = ids;
                let _ = tray.set_menu(Some(Box::new(new_menu)));
            } else if event.id == edit_id {
                let path = save_default_config().unwrap_or_else(|_| config_path());
                open_in_editor(&path);
            } else if event.id == reload_id {
                current_cfg = load_config();
                current_reachable = check_reachable(&current_cfg);
                let (new_menu, _, _, _, ids) = build_menu(&current_cfg, current_reachable);
                kind_ids = ids;
                let _ = tray.set_menu(Some(Box::new(new_menu)));
            } else if event.id == quit_id {
                break;
            }
        }

        // Apply status updates from background thread.
        while let Ok((cfg, reachable)) = status_rx.try_recv() {
            let changed = cfg.url != current_cfg.url
                || cfg.token != current_cfg.token
                || cfg.key != current_cfg.key
                || cfg.kind != current_cfg.kind
                || reachable != current_reachable;
            current_cfg = cfg;
            current_reachable = reachable;
            if changed {
                let (new_menu, _, _, _, ids) = build_menu(&current_cfg, current_reachable);
                kind_ids = ids;
                let _ = tray.set_menu(Some(Box::new(new_menu)));
            }
        }

        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::with_kind;

    #[test]
    fn kind_is_replaced_and_the_rest_kept() {
        assert_eq!(with_kind("NYX_URL=u\nNYX_KIND=vm\n# note\n", "vps"), "NYX_URL=u\n# note\nNYX_KIND=vps\n");
        assert_eq!(with_kind("", "physical"), "NYX_KIND=physical\n");
    }
}
