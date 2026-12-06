//! Nyx for Windows, Linux and macOS: one window for the monitor and the manager, the same
//! menu bar on every system, a tray icon, start at login and native notifications.
//!
//! The window shows the web interface each server already serves, so the app looks and
//! behaves exactly like the browser version and never lags behind a server update. Only the
//! settings page is bundled. Pages from the servers get no IPC: no capability names a remote URL.
//!
//! One language for everything: menus, tray, settings, notifications and the web pages. It is
//! chosen in the settings or in the web interface's own language menu, and each follows the other.

// No console window next to the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account;
mod chrome;
mod i18n;
mod status;
mod update;
mod watch;

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, Submenu, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, Url, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::{AppHandleExt as _, StateFlags};

/// What the window state plugin keeps: visibility stays ours, for the start in the tray.
const KEPT: StateFlags = StateFlags::all().difference(StateFlags::VISIBLE);

/// Passed by the login item, so a start at login can stay in the tray.
const AUTOSTART_FLAG: &str = "--autostart";
const REPO: &str = "https://github.com/midnights-ra1n/nyx-stack";
/// The links the menus and the about window may open, by id: pages never pass a URL.
const LINKS: &[(&str, &str)] = &[
    ("repo", ""),
    ("docs", "/blob/dev/docs/desktop.md"),
    ("releases", "/releases"),
    ("issues", "/issues"),
    ("license", "/blob/dev/LICENSE"),
    ("thirdparty", "/blob/dev/THIRD-PARTY.md"),
];
const ZOOM: (f64, f64, f64) = (0.5, 2.0, 0.1);
/// A page asks the app to take its language by navigating here; the navigation is cancelled.
const LANG_SCHEME: &str = "nyx-lang";

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Config {
    pub monitor: String,
    pub manager: String,
    pub notify: bool,
    /// `info`: every event, `warn`: problems, `crit`: critical only.
    pub min_severity: String,
    pub autostart: bool,
    pub start_hidden: bool,
    pub close_to_tray: bool,
    /// `auto` (the system's), or one of `i18n::LANGS`.
    pub lang: String,
    /// A daily look for a new version of the app.
    pub auto_update: bool,
    /// `stable` or `beta`, as on the servers.
    pub update_channel: String,
    /// `color` or `mono`: the tray icon.
    pub tray_icon: String,
    /// The pages' zoom, kept between launches.
    pub zoom: f64,
    /// The main window's title bar, `#rrggbb`.
    pub titlebar_color: String,
    /// The accounts' emails; their passwords are in the system keychain (`account.rs`).
    pub monitor_email: String,
    pub manager_email: String,
    /// The main window's sidebar, and its width in points.
    pub sidebar: bool,
    pub sidebar_width: f64,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            monitor: String::new(),
            manager: String::new(),
            notify: true,
            min_severity: "warn".into(),
            autostart: false,
            start_hidden: true,
            close_to_tray: true,
            lang: "auto".into(),
            auto_update: true,
            update_channel: "stable".into(),
            // A macOS menu bar is monochrome by convention; elsewhere the colour helps find it.
            tray_icon: if cfg!(target_os = "macos") { "mono" } else { "color" }.into(),
            zoom: 1.0,
            titlebar_color: chrome::DEFAULT_COLOR.into(),
            monitor_email: String::new(),
            manager_email: String::new(),
            sidebar: true,
            sidebar_width: chrome::SIDE,
        }
    }
}

pub struct Shared(Mutex<Config>);

impl Shared {
    pub fn get(&self) -> Config {
        self.0.lock().unwrap().clone()
    }
}

fn config_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("config.json"))
}

fn load(app: &AppHandle) -> Config {
    config_file(app).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn store(app: &AppHandle, cfg: &Config) -> Result<(), String> {
    let lang = i18n::resolve(&cfg.lang);
    let fail = |e: String| i18n::t(lang, "Cannot save: {e}").replace("{e}", &e);
    let file = config_file(app).ok_or(i18n::t(lang, "Configuration folder not found."))?;
    std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| fail(e.to_string()))?;
    std::fs::write(&file, serde_json::to_vec_pretty(cfg).unwrap()).map_err(|e| fail(e.to_string()))
}

fn lang_of(app: &AppHandle) -> &'static str {
    i18n::resolve(&app.state::<Shared>().get().lang)
}

/// `192.168.1.10:8081` becomes `http://192.168.1.10:8081`, as in the iOS app; empty stays empty.
fn normalize(lang: &str, raw: &str) -> Result<String, String> {
    let raw = raw.trim().trim_end_matches('/');
    if raw.is_empty() {
        return Ok(String::new());
    }
    let full = if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") };
    match Url::parse(&full) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host().is_some() => Ok(full),
        _ => Err(i18n::t(lang, "Invalid address: {raw}. Example: http://192.168.1.10:8081").replace("{raw}", raw)),
    }
}

/// The page to open first: the monitor, else the manager, else the bundled settings page.
fn home(cfg: &Config) -> Option<&'static str> {
    if !cfg.monitor.is_empty() {
        Some("monitor")
    } else if !cfg.manager.is_empty() {
        Some("manager")
    } else {
        None
    }
}

fn address(cfg: &Config, which: &str) -> Option<Url> {
    Url::parse(if which == "manager" { &cfg.manager } else { &cfg.monitor }).ok()
}

fn title(which: &str) -> &'static str {
    if which == "manager" { "Nyx — Manager" } else { "Nyx — Monitoring" }
}

fn is_local(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn reveal(w: &Window) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

fn reveal_main(app: &AppHandle) {
    if let Some(w) = app.get_window("main") {
        reveal(&w);
    }
}

fn open_app(app: &AppHandle, which: &str) {
    match address(&app.state::<Shared>().get(), which) {
        Some(url) => open_page(app, Some(url)),
        None => open_settings(app, ""),
    }
}

/// Shows `url` in the main window, or only brings the window forward when there is none.
pub(crate) fn open_page(app: &AppHandle, url: Option<Url>) {
    let (Some(w), Some(page)) = (app.get_window("main"), app.get_webview(chrome::PAGE)) else { return };
    if let Some(url) = url {
        let cfg = app.state::<Shared>().get();
        let manager = address(&cfg, "manager").is_some_and(|m| m.origin() == url.origin());
        let _ = w.set_title(title(if manager { "manager" } else { "monitor" }));
        chrome::push(app);
        let which = ["monitor", "manager"].into_iter().find(|w| address(&cfg, w).is_some_and(|a| a.origin() == url.origin()));
        let handle = app.clone();
        std::thread::spawn(move || {
            let Some(which) = which else { return drop(page.navigate(url)) };
            // Known to be down: its offline page at once, which looks again and opens the page
            // as soon as the server is back.
            let state = if status::get(which) == status::State::Offline { status::State::Offline } else { status::check(&handle, which) };
            match state {
                status::State::Offline => {
                    let _ = page.navigate(offline_page(which, &url));
                    return;
                }
                // Signed in with the saved account first, so the page opens without its sign-in form.
                status::State::SignedOut if account::sign_in(&handle, &agent(), &url.origin().ascii_serialization()).is_ok() => {
                    status::set(&handle, which, status::State::Online);
                }
                _ => {}
            }
            let _ = page.navigate(url);
        });
    }
    reveal(&w);
}

/// The home page: both servers at a glance.
pub(crate) fn open_home(app: &AppHandle) {
    if let (Some(w), Some(page)) = (app.get_window("main"), app.get_webview(chrome::PAGE)) {
        let _ = w.set_title("Nyx");
        let _ = page.navigate(local(HOME));
        reveal(&w);
    }
}

/// A bundled page, as the window's webview addresses it.
fn local(page: &str) -> Url {
    Url::parse(ROOT).unwrap().join(page).unwrap()
}

/// Shown instead of a page of a server that does not answer.
fn offline_page(which: &str, url: &Url) -> Url {
    let mut page = local("offline.html");
    let to = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_string(),
    };
    page.query_pairs_mut().append_pair("which", which).append_pair("to", &to);
    page
}

/// Where the bundled pages are, as the window's webview addresses them.
#[cfg(any(target_os = "windows", target_os = "android"))]
const ROOT: &str = "http://tauri.localhost/";
#[cfg(not(any(target_os = "windows", target_os = "android")))]
const ROOT: &str = "tauri://localhost/";
/// The home page: the web dashboard, built from web/src/desktop by `make desktop-ui`.
const HOME: &str = "home/index.html";

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(8))).build().into()
}

/// Pages of the configured servers, the only ones whose language the app touches.
fn is_server(cfg: &Config, url: &Url) -> bool {
    ["monitor", "manager"].iter().filter_map(|w| address(cfg, w)).any(|a| a.origin() == url.origin())
}

/// Run on each server page once loaded. The page keeps its language in `nyx.lang`, and the
/// language the app last gave it in `nyx.desktop.lang`. If the app's changed since, the page
/// takes it; if the page's own menu changed it, the app takes the page's.
fn lang_sync(lang: &str) -> String {
    format!(
        r#"(() => {{ try {{
  const app = {lang:?}, s = localStorage, page = s.getItem("nyx.lang")
  if (s.getItem("nyx.desktop.lang") !== app) {{
    s.setItem("nyx.desktop.lang", app)
    if (page !== app) {{ s.setItem("nyx.lang", app); location.reload() }}
  }} else if (page && page !== app) {{
    s.setItem("nyx.desktop.lang", page)
    location.href = "{LANG_SCHEME}:" + page
  }}
}} catch {{}} }})()"#
    )
}

/// The web interface's language menu was used: menus, tray and notifications follow.
fn adopt_lang(app: &AppHandle, lang: &str) {
    let state = app.state::<Shared>();
    let mut cfg = state.get();
    if !i18n::LANGS.contains(&lang) || i18n::resolve(&cfg.lang) == lang {
        return;
    }
    cfg.lang = lang.to_string();
    if store(app, &cfg).is_ok() {
        *state.0.lock().unwrap() = cfg;
        refresh(app);
    }
}

/// Menus, tray menu and tray icon, after a change of language or settings.
fn refresh(app: &AppHandle) {
    let cfg = app.state::<Shared>().get();
    let lang = i18n::resolve(&cfg.lang);
    if let Ok(m) = menu(app, &cfg, lang) {
        let _ = app.set_menu(m);
    }
    if let Some(tray) = app.tray_by_id("nyx") {
        if let Ok(m) = tray_menu(app, &cfg, lang) {
            let _ = tray.set_menu(Some(m));
        }
        let _ = match tray_icon(app, &cfg) {
            (icon, true) => tray.set_icon_templated(Some(icon)),
            (icon, false) => tray.set_icon(Some(icon)),
        };
    }
}

/// The settings, in the main window like any other page. `page`: `""`, `#update` (scrolls
/// to the update and looks for one), or `?setup` (the setup assistant).
pub(crate) fn open_settings(app: &AppHandle, page: &str) {
    if let (Some(w), Some(view)) = (app.get_window("main"), app.get_webview(chrome::PAGE)) {
        let _ = w.set_title(i18n::t(lang_of(app), "Nyx settings"));
        let _ = view.navigate(local(&format!("index.html{page}")));
        reveal(&w);
    }
}

fn open_about(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("about") {
        return reveal(&w.as_ref().window());
    }
    let _ = WebviewWindowBuilder::new(app, "about", WebviewUrl::App("about.html".into()))
        .title(i18n::t(lang_of(app), "About Nyx"))
        .inner_size(780.0, 560.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .build();
}

fn open_link(app: &AppHandle, id: &str) {
    if let Some((_, path)) = LINKS.iter().find(|(k, _)| *k == id) {
        open_external(app, &Url::parse(&format!("{REPO}{path}")).unwrap());
    }
}

/// A page of a server, from the menus: `/hosts` on the monitor, `/work` on the manager.
fn open_path(app: &AppHandle, which: &str, path: &str) {
    match address(&app.state::<Shared>().get(), which).and_then(|base| base.join(path).ok()) {
        Some(url) => open_page(app, Some(url)),
        None => open_settings(app, ""),
    }
}

fn png(bytes: &'static [u8]) -> Image<'static> {
    Image::from_bytes(bytes).expect("a bundled tray icon")
}

/// The tray icon and whether it is a macOS template (drawn by the system in the menu bar's
/// colour). A monochrome icon elsewhere is white on a dark panel, black on a light one.
fn tray_icon(app: &AppHandle, cfg: &Config) -> (Image<'static>, bool) {
    const COLOR: &[u8] = include_bytes!("../icons/tray-color.png");
    const DARK: &[u8] = include_bytes!("../icons/tray-dark.png");
    const LIGHT: &[u8] = include_bytes!("../icons/tray-light.png");
    if cfg.tray_icon != "mono" {
        return (png(COLOR), false);
    }
    if cfg!(target_os = "macos") {
        return (png(DARK), true);
    }
    let light_panel = app.get_window("main").and_then(|w| w.theme().ok()) == Some(tauri::Theme::Light);
    (png(if light_panel { DARK } else { LIGHT }), false)
}

fn set_zoom(app: &AppHandle, zoom: Option<f64>) {
    let state = app.state::<Shared>();
    let mut cfg = state.get();
    let (min, max, step) = ZOOM;
    cfg.zoom = match zoom {
        Some(delta) => ((cfg.zoom + delta * step) * 10.0).round() / 10.0,
        None => 1.0,
    }
    .clamp(min, max);
    // The bar keeps its size.
    for w in app.webviews().values().filter(|w| w.label() != chrome::TITLEBAR) {
        let _ = w.set_zoom(cfg.zoom);
    }
    let _ = store(app, &cfg);
    *state.0.lock().unwrap() = cfg;
}

fn open_external(app: &AppHandle, url: &Url) {
    // Only web and mail links: a page must not launch other URL handlers of the system.
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn main_window(app: &AppHandle, cfg: &Config, visible: bool) -> tauri::Result<Window> {
    let (url, name) = match home(cfg).and_then(|w| Some((address(cfg, w)?, w))) {
        // Both servers at a glance; their pages open from the sidebar.
        Some(_) => (WebviewUrl::App(HOME.into()), "Nyx"),
        None => (WebviewUrl::App("index.html?setup".into()), "Nyx"),
    };
    let (handle, page_handle, nav_handle, title_handle) = (app.clone(), app.clone(), app.clone(), app.clone());
    let window = WindowBuilder::from_config(app, &chrome::config(name, visible))?.build()?;
    #[cfg(target_os = "linux")]
    chrome::linux_frame(&window);
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    // The bar first: the bundled page, the only one of this window with IPC.
    let bar_handle = app.clone();
    window.add_child(
        WebviewBuilder::new(chrome::TITLEBAR, WebviewUrl::App("titlebar.html".into())).on_page_load(move |_, load| {
            if load.event() == PageLoadEvent::Finished {
                chrome::push(&bar_handle);
            }
        }),
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(size.width, chrome::BAR),
    )?;
    let side_handle = app.clone();
    window.add_child(
        WebviewBuilder::new(chrome::SIDEBAR, WebviewUrl::App("sidebar.html".into())).on_page_load(move |_, load| {
            if load.event() == PageLoadEvent::Finished {
                push_sidebar(&side_handle);
            }
        }),
        LogicalPosition::new(0.0, chrome::BAR),
        LogicalSize::new(0.0, size.height - chrome::BAR),
    )?;
    let page = WebviewBuilder::new(chrome::PAGE, url)
        // The interface's background while a page loads, rather than a white flash.
        .background_color(tauri::window::Color(0x14, 0x1a, 0x22, 0xff))
        // Tells the web interface it is inside the app, which has its own sidebar: the page
        // then leaves its own out (web/src/ui/shell.tsx). No IPC comes with it.
        .initialization_script("document.documentElement.classList.add('nyx-desktop')")
        // Links that open a tab (docs, Proxmox console, a vendor page) go to the browser.
        .on_new_window(move |url, _| {
            open_external(&handle, &url);
            NewWindowResponse::Deny
        })
        // CSV and map exports land in the Downloads folder, as in a browser.
        .on_download(|_, _| true)
        // The bar shows the page's title, as a browser tab would.
        .on_document_title_changed(move |_, page_title| {
            if let Some(w) = title_handle.get_window("main") {
                let _ = w.set_title(if page_title.trim().is_empty() { "Nyx" } else { page_title.trim() });
            }
            chrome::push(&title_handle);
            // A page of the web interface moves without loading: its title changes, though.
            push_sidebar(&title_handle);
        })
        .on_page_load(move |w, load| {
            let cfg = page_handle.state::<Shared>().get();
            if load.event() == PageLoadEvent::Finished && is_server(&cfg, load.url()) {
                let _ = w.eval(lang_sync(i18n::resolve(&cfg.lang)));
            }
            if load.event() == PageLoadEvent::Finished {
                push_sidebar(&page_handle);
            }
        })
        .on_navigation(move |url| {
            if url.scheme() != LANG_SCHEME {
                return true;
            }
            adopt_lang(&nav_handle, url.path());
            false
        })
        ;
    let view = window.add_child(page, LogicalPosition::new(0.0, chrome::BAR), LogicalSize::new(size.width, size.height - chrome::BAR))?;
    let _ = view.set_zoom(cfg.zoom);
    chrome::layout(app);
    Ok(window)
}

/// The pages each server menu opens: (id, label, path, shortcut).
const MONITOR_PAGES: &[(&str, &str, &str)] = &[
    ("Overview", "/", "CmdOrCtrl+1"),
    ("Hosts", "/hosts", "CmdOrCtrl+Shift+H"),
    ("Add a host…", "/hosts/new", ""),
    ("", "", ""),
    ("Containers", "/containers", ""),
    ("Services", "/services", ""),
    ("Charts", "/charts", ""),
    ("Map", "/map", ""),
    ("Storage", "/storage", ""),
    ("", "", ""),
    ("Alerts", "/alerts", "CmdOrCtrl+Shift+A"),
    ("Updates", "/updates", "CmdOrCtrl+Shift+U"),
    ("Logs", "/logs", ""),
    ("Status pages", "/pages", ""),
    ("", "", ""),
    ("Monitoring settings", "/settings", ""),
];
const MANAGER_PAGES: &[(&str, &str, &str)] = &[
    ("Overview", "/", "CmdOrCtrl+2"),
    ("Inventory", "/hardware", "CmdOrCtrl+Shift+I"),
    ("Virtual machines and containers", "/virtual", ""),
    ("Places and racks", "/racks", ""),
    ("", "", ""),
    ("IP addresses", "/ipam", ""),
    ("Network map", "/map", ""),
    ("DNS", "/dns", ""),
    ("", "", ""),
    ("Tasks and deployments", "/work", "CmdOrCtrl+Shift+T"),
    ("Planning", "/planning", ""),
    ("Journal", "/journal", ""),
    ("", "", ""),
    ("Manager settings", "/settings", ""),
];

/// A server's menu; its pages are greyed out until the server's address is set.
fn pages(app: &AppHandle, title: &str, which: &str, list: &[(&'static str, &str, &str)], on: bool, lang: &str) -> tauri::Result<Submenu<Wry>> {
    let mut sub = SubmenuBuilder::new(app, title);
    for (label, path, keys) in list {
        if label.is_empty() {
            sub = sub.separator();
            continue;
        }
        let mut item = MenuItemBuilder::with_id(format!("go:{which}:{path}"), i18n::t(lang, label)).enabled(on);
        if !keys.is_empty() {
            item = item.accelerator(*keys);
        }
        sub = sub.item(&item.build(app)?);
    }
    sub.build()
}

/// The same menus, in the same order, on macOS, Windows and Linux. macOS adds its own
/// application items (Services, Hide) where the system expects them.
fn menu(app: &AppHandle, cfg: &Config, lang: &str) -> tauri::Result<Menu<Wry>> {
    let tr = |key| i18n::t(lang, key);
    let item = |id: &str, key: &'static str, keys: &str| MenuItemBuilder::with_id(id, tr(key)).accelerator(keys).build(app);
    let nyx = SubmenuBuilder::new(app, "Nyx")
        .text("about", tr("About Nyx"))
        .text("update", tr("Check for updates…"))
        .separator()
        .item(&item("settings", "Settings…", "CmdOrCtrl+,")?)
        .text("setup", tr("Setup assistant…"))
        .separator();
    #[cfg(target_os = "macos")]
    let nyx = nyx.services().separator().hide().hide_others().show_all().separator();
    let nyx = nyx.item(&item("quit", "Quit Nyx", "CmdOrCtrl+Q")?).build()?;
    let edit = SubmenuBuilder::new(app, tr("Edit")).undo().redo().separator().cut().copy().paste().select_all().build()?;
    let fullscreen = if cfg!(target_os = "macos") { "Ctrl+Cmd+F" } else { "F11" };
    let view = SubmenuBuilder::new(app, tr("View"))
        .item(&item("home", "Home", "CmdOrCtrl+Shift+D")?)
        .item(&item("sidebar", "Show or hide the sidebar", "CmdOrCtrl+Shift+S")?)
        .separator()
        .item(&item("back", "Back", "CmdOrCtrl+[")?)
        .item(&item("forward", "Forward", "CmdOrCtrl+]")?)
        .item(&item("reload", "Reload", "CmdOrCtrl+R")?)
        .separator()
        .item(&item("zoom_in", "Zoom in", "CmdOrCtrl+=")?)
        .item(&item("zoom_out", "Zoom out", "CmdOrCtrl+-")?)
        .item(&item("zoom_reset", "Actual size", "CmdOrCtrl+0")?)
        .separator()
        .item(&item("browser", "Open in the browser", "CmdOrCtrl+Shift+O")?)
        .item(&item("fullscreen", "Full screen", fullscreen)?)
        .build()?;
    let monitor = pages(app, "Monitoring", "monitor", MONITOR_PAGES, !cfg.monitor.is_empty(), lang)?;
    let manager = pages(app, "Manager", "manager", MANAGER_PAGES, !cfg.manager.is_empty(), lang)?;
    let on_top = app.get_window("main").and_then(|w| w.is_always_on_top().ok()).unwrap_or(false);
    let window = SubmenuBuilder::new(app, tr("Window"))
        .item(&item("minimize", "Minimize", "CmdOrCtrl+M")?)
        .text("maximize", tr("Maximize"))
        .separator()
        .item(&CheckMenuItemBuilder::with_id("on_top", tr("Always on top")).checked(on_top).build(app)?)
        .separator()
        .item(&item("close", "Close window", "CmdOrCtrl+W")?)
        .build()?;
    let help = SubmenuBuilder::new(app, tr("Help"))
        .text("docs", tr("Nyx documentation"))
        .text("releases", tr("What's new"))
        .text("repo", tr("Nyx on GitHub"))
        .separator()
        .text("issues", tr("Report a problem"))
        .text("config_dir", tr("Show the settings folder"))
        .build()?;
    MenuBuilder::new(app).items(&[&nyx, &edit, &view, &monitor, &manager, &window, &help]).build()
}

fn tray_menu(app: &AppHandle, cfg: &Config, lang: &str) -> tauri::Result<Menu<Wry>> {
    let tr = |key| i18n::t(lang, key);
    let go = |which: &str, path: &str, key: &'static str, on: bool| MenuItemBuilder::with_id(format!("go:{which}:{path}"), tr(key)).enabled(on).build(app);
    let (mon, man) = (!cfg.monitor.is_empty(), !cfg.manager.is_empty());
    MenuBuilder::new(app)
        .text("show", tr("Open Nyx"))
        .separator()
        .item(&go("monitor", "/", "Monitoring", mon)?)
        .item(&go("monitor", "/alerts", "Alerts", mon)?)
        .item(&go("monitor", "/updates", "Updates", mon)?)
        .separator()
        .item(&go("manager", "/", "Manager", man)?)
        .item(&go("manager", "/work", "Tasks and deployments", man)?)
        .separator()
        .item(&CheckMenuItemBuilder::with_id("notify", tr("Notifications")).checked(cfg.notify).build(app)?)
        .separator()
        .text("settings", tr("Settings…"))
        .text("update", tr("Check for updates…"))
        .text("about", tr("About Nyx"))
        .separator()
        .text("quit", tr("Quit Nyx"))
        .build()
}

fn tray(app: &AppHandle, cfg: &Config, lang: &str) -> tauri::Result<()> {
    let tray = match tray_icon(app, cfg) {
        (icon, true) => TrayIconBuilder::with_id("nyx").icon_templated(icon),
        (icon, false) => TrayIconBuilder::with_id("nyx").icon(icon),
    };
    tray.tooltip("Nyx")
        .menu(&tray_menu(app, cfg, lang)?)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                reveal_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// One handler for the menu bar and the tray: their items share ids.
fn on_menu(app: &AppHandle, id: &str) {
    let focused = || app.windows().into_values().find(|w| w.is_focused().unwrap_or(false));
    // A window's page: the webview with its label (the main window's bar has another).
    let page = || focused().and_then(|w| app.get_webview(w.label()));
    let main = || app.get_window("main");
    if let Some((which, path)) = id.strip_prefix("go:").and_then(|r| r.split_once(':')) {
        return open_path(app, which, path);
    }
    match id {
        "monitor" | "manager" => open_app(app, id),
        "settings" => open_settings(app, ""),
        "setup" => open_settings(app, "?setup"),
        "update" => open_settings(app, "#update"),
        "about" => open_about(app),
        "show" => reveal_main(app),
        "home" => open_home(app),
        "sidebar" => toggle_sidebar(app),
        "back" | "forward" => {
            if let Some(w) = page() {
                let _ = w.eval(if id == "back" { "history.back()" } else { "history.forward()" });
            }
        }
        "reload" => {
            if let Some(w) = page() {
                let _ = w.reload();
            }
        }
        "zoom_in" => set_zoom(app, Some(1.0)),
        "zoom_out" => set_zoom(app, Some(-1.0)),
        "zoom_reset" => set_zoom(app, None),
        "browser" => {
            if let Some(url) = app.get_webview(chrome::PAGE).and_then(|w| w.url().ok()).filter(|u| !is_local(u)) {
                open_external(app, &url);
            }
        }
        "fullscreen" => {
            if let Some(w) = focused() {
                let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
            }
        }
        "minimize" => {
            if let Some(w) = focused() {
                let _ = w.minimize();
            }
        }
        "maximize" => {
            if let Some(w) = focused() {
                let _ = if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() };
            }
        }
        "on_top" => {
            if let Some(w) = main() {
                let _ = w.set_always_on_top(!w.is_always_on_top().unwrap_or(false));
            }
        }
        "close" => {
            if let Some(w) = focused() {
                let _ = w.close();
            }
        }
        "notify" => {
            let state = app.state::<Shared>();
            let mut cfg = state.get();
            cfg.notify = !cfg.notify;
            if store(app, &cfg).is_ok() {
                *state.0.lock().unwrap() = cfg;
            }
            refresh(app);
        }
        "config_dir" => {
            if let Some(dir) = config_file(app).and_then(|f| f.parent().map(|d| d.to_path_buf())) {
                let _ = std::fs::create_dir_all(&dir);
                let _ = app.opener().open_path(dir.to_string_lossy(), None::<&str>);
            }
        }
        "quit" => app.exit(0),
        _ => open_link(app, id),
    }
}

/// The about window's facts: the app, the system, and each server's version.
#[tauri::command]
async fn about_info(app: AppHandle) -> serde_json::Value {
    let cfg = app.state::<Shared>().get();
    let handle = app.clone();
    let servers = tauri::async_runtime::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(5))).build().into();
        [("monitor", &cfg.monitor), ("manager", &cfg.manager)]
            .into_iter()
            .map(|(role, base)| {
                let (state, version) = if base.is_empty() {
                    ("unset", None)
                } else {
                    match watch::session_get(&handle, &agent, base, "/api/system/version") {
                        Ok(v) => ("ok", v["version"].as_str().map(str::to_string)),
                        // No session yet: say so only if the server answers at all.
                        Err(e) if e.to_string() == "signed out" && agent.get(base.as_str()).call().is_ok() => ("signed_out", None),
                        Err(_) => ("unreachable", None),
                    }
                };
                serde_json::json!({ "role": role, "address": base, "state": state, "version": version })
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    let cfg = app.state::<Shared>().get();
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "channel": cfg.update_channel,
        "ui": i18n::resolve(&cfg.lang),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "tauri": tauri::VERSION,
        "webview": tauri::webview_version().unwrap_or_default(),
        "servers": servers,
    })
}

#[tauri::command]
fn open_about_link(app: AppHandle, id: String) {
    open_link(&app, &id);
}

/// What the sidebar shows: the pages of each server set up, and the one on screen.
fn push_sidebar(app: &AppHandle) {
    let Some(bar) = app.get_webview(chrome::SIDEBAR) else { return };
    let cfg = app.state::<Shared>().get();
    let lang = i18n::resolve(&cfg.lang);
    let url = app.get_webview(chrome::PAGE).and_then(|w| w.url().ok());
    let active = match &url {
        Some(u) if is_local(u) => match u.path() {
            "/home/index.html" => "home".to_string(),
            "/index.html" => "settings".to_string(),
            "/offline.html" => ["monitor", "manager"].into_iter().find_map(|w| status::offline_target(u, w).map(|to| format!("{w}:{to}"))).unwrap_or_default(),
            _ => String::new(),
        },
        Some(u) => ["monitor", "manager"]
            .into_iter()
            .find(|w| address(&cfg, w).is_some_and(|a| a.origin() == u.origin()))
            .map(|w| format!("{w}:{}", u.path()))
            .unwrap_or_default(),
        None => String::new(),
    };
    let list = |pages: &[(&'static str, &'static str, &'static str)]| {
        pages.iter().filter(|p| !p.0.is_empty()).map(|(label, path, _)| serde_json::json!({ "label": i18n::t(lang, label), "path": path })).collect::<Vec<_>>()
    };
    let state = serde_json::json!({
        "lang": lang,
        "active": active,
        "width": chrome::side_width(&cfg),
        "zoom": cfg.zoom,
        "status": { "monitor": status::get("monitor"), "manager": status::get("manager") },
        "monitor": if cfg.monitor.is_empty() { serde_json::Value::Null } else { list(MONITOR_PAGES).into() },
        "manager": if cfg.manager.is_empty() { serde_json::Value::Null } else { list(MANAGER_PAGES).into() },
    });
    let _ = bar.eval(format!("window.nyxSide && nyxSide({state})"));
}

fn toggle_sidebar(app: &AppHandle) {
    let state = app.state::<Shared>();
    let mut cfg = state.get();
    cfg.sidebar = !cfg.sidebar;
    let _ = store(app, &cfg);
    *state.0.lock().unwrap() = cfg;
    chrome::layout(app);
}

/// The sidebar's and the home page's links: `home`, `settings`, or `monitor:/path`.
#[tauri::command]
fn nav(app: AppHandle, to: String) {
    match to.as_str() {
        "home" => open_home(&app),
        "settings" => open_settings(&app, ""),
        "sidebar" => toggle_sidebar(&app),
        "retry:monitor" => reconnect(&app, "monitor"),
        "retry:manager" => reconnect(&app, "manager"),
        _ => {
            if let Some((which, path)) = server_path(&to) {
                open_path(&app, which, path);
            }
        }
    }
}

/// The sidebar's Reconnect: looks again, reads a refused keychain again, signs in with the
/// saved account and reloads the server's page on screen. Without a usable account, the
/// settings open.
fn reconnect(app: &AppHandle, which: &'static str) {
    account::retry();
    let app = app.clone();
    std::thread::spawn(move || {
        if status::check(&app, which) != status::State::SignedOut {
            return;
        }
        let Some(base) = address(&app.state::<Shared>().get(), which).map(|u| u.origin().ascii_serialization()) else { return };
        match account::sign_in(&app, &agent(), &base) {
            Ok(_) => {
                status::set(&app, which, status::State::Online);
                if let Some(page) = app.get_webview(chrome::PAGE).filter(|p| p.url().is_ok_and(|u| u.origin().ascii_serialization() == base)) {
                    let _ = page.eval("location.reload()");
                }
            }
            Err(account::Fail::Account(account::Problem::NoAccount | account::Problem::Missing | account::Problem::Refused)) => {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || open_settings(&handle, ""));
            }
            Err(_) => {}
        }
    });
}

/// The home page's layout: its widgets, in `home.json` beside the config. `null` until the
/// page is first customized, and the page then shows its default layout.
#[tauri::command]
fn get_home(app: AppHandle) -> serde_json::Value {
    home_file(&app).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Saves the home page's layout; `null` goes back to the default one.
#[tauri::command]
fn save_home(app: AppHandle, layout: serde_json::Value) -> Result<(), String> {
    let file = home_file(&app).ok_or("no configuration folder")?;
    if layout.is_null() {
        let _ = std::fs::remove_file(file);
        return Ok(());
    }
    let bytes = serde_json::to_vec(&layout).map_err(|e| e.to_string())?;
    // A page's layout, not a place to keep files: flowcharts with hundreds of steps still fit.
    if !layout["widgets"].is_array() || bytes.len() > HOME_MAX {
        return Err(i18n::t(lang_of(&app), "This layout is too large to save.").into());
    }
    std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    // Written whole, then renamed: a crash never leaves half a file.
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &file)).map_err(|e| e.to_string())
}

const HOME_MAX: usize = 1 << 20;

fn home_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("home.json"))
}

/// The offline page asks whether its server is back.
#[tauri::command]
async fn server_state(app: AppHandle, which: String) -> status::State {
    let which = if which == "manager" { "manager" } else { "monitor" };
    blocking(move || status::check(&app, which)).await
}

/// The sidebar's grip: its width as it is dragged, kept when it is let go.
#[tauri::command]
fn side_width(app: AppHandle, state: tauri::State<Shared>, width: f64, done: bool) {
    let mut cfg = state.get();
    cfg.sidebar_width = width;
    cfg.sidebar_width = chrome::side_width(&cfg);
    if done {
        let _ = store(&app, &cfg);
    }
    *state.0.lock().unwrap() = cfg;
    chrome::layout(&app);
    if done {
        push_sidebar(&app);
    }
}

/// `monitor:/path` or `manager:/path`, a path of that server only: never another site.
fn server_path(to: &str) -> Option<(&str, &str)> {
    let (which, path) = to.split_once(':')?;
    (matches!(which, "monitor" | "manager") && path.starts_with('/') && !path.starts_with("//") && !path.contains('\\')).then_some((which, path))
}

/// The home page's data: both servers read with the window's session. A server not set up is
/// `null`; one that fails carries `error`: `signed_out` (no account saved) or a message.
/// A GET on a server for the home page, signed in with the saved account. Only the API, and
/// only reads: the page's cards show, they never change anything on the servers.
#[tauri::command]
async fn server_get(app: AppHandle, which: String, path: String) -> Result<serde_json::Value, serde_json::Value> {
    let cfg = app.state::<Shared>().get();
    let lang = i18n::resolve(&cfg.lang);
    let fail = |error: &str, message: String, address: &str| serde_json::json!({ "error": error, "message": message, "address": address });
    if !path.starts_with("/api/") || path.contains("..") || path.contains('#') {
        return Err(fail("other", "not an API path".into(), ""));
    }
    let base = match which.as_str() {
        "monitor" => cfg.monitor,
        "manager" => cfg.manager,
        _ => String::new(),
    };
    if base.is_empty() {
        return Err(fail("not_set", "not set up".into(), ""));
    }
    blocking(move || {
        account::get(&app, &agent(), &base, &path).map_err(|e| match &e {
            account::Fail::Account(p) => fail(p.code(), p.say(lang), &base),
            account::Fail::Offline(m) => fail("offline", m.clone(), &base),
            account::Fail::Http(code) => fail("http", format!("HTTP {code}"), &base),
            account::Fail::Other(m) => fail("other", m.clone(), &base),
        })
    })
    .await
}

/// Runs `f` on a thread made for blocking work: the keychain may wait for the person.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tauri::async_runtime::spawn_blocking(f).await.expect("a blocking task")
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Login {
    email: String,
    /// Empty: keep the saved one.
    password: String,
}

/// Checks an account before it is saved: the address as it will be saved, or why not.
#[tauri::command]
async fn test_account(app: AppHandle, address: String, email: String, password: String) -> Result<String, String> {
    let lang = lang_of(&app);
    let base = normalize(lang, &address)?;
    if base.is_empty() || password.is_empty() {
        return Ok(base);
    }
    tauri::async_runtime::spawn_blocking(move || account::login(&agent(), &base, email.trim(), &password).map(|_| base).map_err(|e| e.say(lang)))
        .await
        .map_err(|e| e.to_string())?
}

/// The setup assistant's first step: the addresses as they will be saved, or why not.
#[tauri::command]
fn check_servers(state: tauri::State<Shared>, monitor: String, manager: String) -> Result<(String, String), String> {
    let lang = i18n::resolve(&state.get().lang);
    let (monitor, manager) = (normalize(lang, &monitor)?, normalize(lang, &manager)?);
    if monitor.is_empty() && manager.is_empty() {
        return Err(i18n::t(lang, "Enter the address of the monitor, the manager, or both.").into());
    }
    Ok((monitor, manager))
}

/// The settings, plus `ui`: the language the page shows in.
#[tauri::command]
fn get_config(app: AppHandle, state: tauri::State<Shared>) -> serde_json::Value {
    let mut cfg = state.get();
    // The system has the last word: the login item may have been removed by hand.
    cfg.autostart = app.autolaunch().is_enabled().unwrap_or(cfg.autostart);
    let mut out = serde_json::to_value(&cfg).unwrap();
    out["ui"] = i18n::resolve(&cfg.lang).into();
    out["system_ui"] = i18n::resolve("auto").into();
    out["version"] = app.package_info().version.to_string().into();
    // From the config, not the keychain: a read there may ask the person, and this runs on
    // the main thread. An email is kept only with a saved password.
    out["monitor_saved"] = (!cfg.monitor.is_empty() && !cfg.monitor_email.is_empty()).into();
    out["manager_saved"] = (!cfg.manager.is_empty() && !cfg.manager_email.is_empty()).into();
    out
}

#[tauri::command]
async fn save_config(app: AppHandle, webview: Webview, state: tauri::State<'_, Shared>, mut cfg: Config, accounts: std::collections::HashMap<String, Login>) -> Result<(), String> {
    if cfg.lang != "auto" && !i18n::LANGS.contains(&cfg.lang.as_str()) {
        cfg.lang = "auto".into();
    }
    if cfg.update_channel != "beta" {
        cfg.update_channel = "stable".into();
    }
    if cfg.tray_icon != "mono" {
        cfg.tray_icon = "color".into();
    }
    let old = state.get();
    // Set from the View menu, not from the page.
    cfg.zoom = old.zoom;
    cfg.sidebar = old.sidebar;
    cfg.titlebar_color = chrome::color(&cfg.titlebar_color);
    let lang = i18n::resolve(&cfg.lang);
    cfg.monitor = normalize(lang, &cfg.monitor)?;
    cfg.manager = normalize(lang, &cfg.manager)?;
    if home(&cfg).is_none() {
        return Err(i18n::t(lang, "Enter the address of the monitor, the manager, or both.").into());
    }
    // Accounts: a new password is tried before anything is saved, and the session it opens
    // goes to the window at once.
    let mut sessions = Vec::new();
    for (which, base, old_base, old_email) in [
        ("monitor", cfg.monitor.clone(), old.monitor.clone(), old.monitor_email.clone()),
        ("manager", cfg.manager.clone(), old.manager.clone(), old.manager_email.clone()),
    ] {
        let login = accounts.get(which).map(|l| Login { email: l.email.trim().to_string(), password: l.password.clone() }).unwrap_or_default();
        let keychain = |e: account::Problem| format!("{} : {}", i18n::t(lang, if which == "monitor" { "Monitor" } else { "Manager" }), e.say(lang));
        // Only when there was an account: the keychain is not read for nothing.
        if !old_base.is_empty() && old_base != base && !old_email.is_empty() {
            let b = old_base.clone();
            blocking(move || account::forget(&b)).await.map_err(keychain)?;
        }
        // The email is kept only beside a saved password, so it says whether there is one.
        let kept = if old_base == base { old_email } else { String::new() };
        let email = if base.is_empty() {
            String::new()
        } else if !login.password.is_empty() {
            login.email.clone()
        } else if login.email.is_empty() && !kept.is_empty() {
            // Email cleared, no password: the account is removed.
            let b = base.clone();
            blocking(move || account::forget(&b)).await.map_err(keychain)?;
            String::new()
        } else {
            kept
        };
        if which == "monitor" { cfg.monitor_email = email } else { cfg.manager_email = email }
        if base.is_empty() || login.password.is_empty() {
            continue;
        }
        let (b, email, password) = (base.clone(), login.email.clone(), login.password.clone());
        let cookie = blocking(move || account::login(&agent(), &b, &email, &password).map_err(|e| e.say(lang)))
            .await
            .map_err(|e| format!("{} : {e}", i18n::t(lang, if which == "monitor" { "Monitor" } else { "Manager" })))?;
        let (b, email, password) = (base.clone(), login.email.clone(), login.password.clone());
        blocking(move || account::save(&b, &email, &password)).await.map_err(keychain)?;
        sessions.push((base.clone(), cookie));
    }
    let launcher = app.autolaunch();
    if launcher.is_enabled().unwrap_or(false) != cfg.autostart {
        let done = if cfg.autostart { launcher.enable() } else { launcher.disable() };
        done.map_err(|e| i18n::t(lang, "Start at login: {e}").replace("{e}", &e.to_string()))?;
    }
    store(&app, &cfg)?;
    *state.0.lock().unwrap() = cfg.clone();
    // Handed to the window, then both servers looked at again: the sidebar shows them at once.
    let handle = app.clone();
    blocking(move || {
        for (base, cookie) in sessions {
            account::adopt(&handle, &base, cookie);
        }
        status::check(&handle, "monitor");
        status::check(&handle, "manager");
    })
    .await;
    refresh(&app);
    chrome::push(&app);
    chrome::layout(&app);
    push_sidebar(&app);
    if i18n::resolve(&old.lang) != lang {
        // The page on screen takes the new language at once; the other one when it opens.
        if let Some(w) = app.get_webview(chrome::PAGE).filter(|w| w.url().is_ok_and(|u| is_server(&cfg, &u))) {
            let _ = w.eval(lang_sync(lang));
        }
    }
    // The setup assistant ends on the home page; the settings stay on screen, saved.
    let on_setup = webview.url().is_ok_and(|u| is_local(&u) && u.query().is_some_and(|q| q.contains("setup")));
    if on_setup {
        open_home(&app);
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // First: a second launch only brings the open window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| reveal_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_FLAG])))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Size and place of the main window, restored when it is created.
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(KEPT).with_denylist(&["settings"]).build())
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            check_servers,
            about_info,
            server_get,
            nav,
            side_width,
            server_state,
            get_home,
            save_home,
            test_account,
            open_about_link,
            update::check_update,
            update::install_update
        ])
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            // A monochrome tray icon follows the system's light or dark theme.
            if let WindowEvent::ThemeChanged(_) = event {
                refresh(window.app_handle());
            }
            if window.label() == "main" && matches!(event, WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } | WindowEvent::Focused(_)) {
                chrome::layout(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && window.state::<Shared>().get().close_to_tray {
                    api.prevent_close();
                    // Saved now too: the plugin saves on quit, and a logout may not quit cleanly.
                    let _ = window.app_handle().save_window_state(KEPT);
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let handle = app.handle();
            account::init(handle);
            let cfg = load(handle);
            let quiet = std::env::args().any(|a| a == AUTOSTART_FLAG) && cfg.start_hidden && home(&cfg).is_some();
            let lang = i18n::resolve(&cfg.lang);
            app.manage(Shared(Mutex::new(cfg.clone())));
            // Notifications carry the app's name and icon. A binary outside a .app bundle
            // (`cargo run`) has none registered: Terminal's stands in. Left unset, the
            // notification library asks macOS for an app named "use_default", which opens
            // the system's "Choose Application" window.
            #[cfg(target_os = "macos")]
            {
                let bundled = std::env::current_exe().is_ok_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"));
                let _ = notify_rust::set_application(if bundled { &app.config().identifier } else { "com.apple.Terminal" });
            }
            app.set_menu(menu(handle, &cfg, lang)?)?;
            main_window(handle, &cfg, !quiet)?;
            // After the window: a monochrome icon reads the theme from it.
            tray(handle, &cfg, lang)?;
            watch::spawn(handle.clone());
            status::spawn(handle.clone());
            update::spawn(handle.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("cannot start Nyx")
        .run(|app, event| {
            // macOS: a click on the Dock icon brings back a window closed to the tray.
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                reveal_main(app);
            }
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_get_a_scheme_and_lose_the_trailing_slash() {
        assert_eq!(normalize("en", " 192.168.1.10:8081/ ").unwrap(), "http://192.168.1.10:8081");
        assert_eq!(normalize("en", "https://nyx.lan").unwrap(), "https://nyx.lan");
        assert_eq!(normalize("en", "").unwrap(), "");
        assert!(normalize("en", "file:///etc/passwd").is_err());
        assert!(normalize("en", "javascript:alert(1)").is_err());
        assert!(normalize("fr", "ftp://x").unwrap_err().starts_with("Adresse invalide"));
    }

    #[test]
    fn every_menu_page_is_translated() {
        // Same word in both languages.
        let same = ["Services", "DNS", "Planning", "Journal"];
        for (label, _, _) in MONITOR_PAGES.iter().chain(MANAGER_PAGES).filter(|p| !p.0.is_empty()) {
            assert!(same.contains(label) || i18n::t("fr", label) != *label, "no French for {label}");
        }
    }

    #[test]
    fn pages_open_on_their_server_only() {
        assert_eq!(server_path("manager:/hardware/abc"), Some(("manager", "/hardware/abc")));
        assert_eq!(server_path("monitor:/"), Some(("monitor", "/")));
        for bad in ["monitor://evil.com/", "monitor:/\\evil.com", "monitor:https://evil.com", "other:/x", "monitor", "manager:hardware"] {
            assert_eq!(server_path(bad), None, "{bad}");
        }
    }

    #[test]
    fn monitor_first_then_manager() {
        let mut cfg = Config::default();
        assert_eq!(home(&cfg), None);
        cfg.manager = "http://a:8082".into();
        assert_eq!(home(&cfg), Some("manager"));
        cfg.monitor = "http://a:8081".into();
        assert_eq!(home(&cfg), Some("monitor"));
    }

    #[test]
    fn only_the_configured_servers_get_the_language() {
        let cfg = Config { monitor: "http://nas:8081".into(), ..Default::default() };
        assert!(is_server(&cfg, &Url::parse("http://nas:8081/hosts").unwrap()));
        assert!(!is_server(&cfg, &Url::parse("http://nas:8082/").unwrap()));
        assert!(!is_server(&cfg, &Url::parse("https://example.com/").unwrap()));
        assert!(lang_sync("fr").contains(r#"const app = "fr""#));
    }
}
