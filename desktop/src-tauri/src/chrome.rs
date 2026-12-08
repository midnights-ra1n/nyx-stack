//! The main window's own title bar: a bundled page above the server's page, in one window.
//!
//! The bar is a webview of its own, so the server's page stays untouched and keeps no IPC:
//! only the bar may move, shrink, grow or close the window. macOS keeps its own traffic lights,
//! at their own place, over the bar; Windows and Linux get the bar's own buttons, in the Windows style.
//! The window keeps its system shadow on all three.

use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect};

/// The bar's height, in points. Gone in full screen. On macOS, that of the system's own title
/// bar, so its buttons sit where macOS draws them in every other window.
#[cfg(target_os = "macos")]
pub const BAR: f64 = 28.0;
#[cfg(not(target_os = "macos"))]
pub const BAR: f64 = 38.0;
pub const TITLEBAR: &str = "titlebar";
pub const SIDEBAR: &str = "sidebar";
/// The sidebar's width, in points, by default and at the least and most the grip allows; none
/// until a server is set up.
pub const SIDE: f64 = 232.0;
const SIDE_MIN: f64 = 180.0;
const SIDE_MAX: f64 = 420.0;

pub fn side_width(cfg: &crate::Config) -> f64 {
    if cfg.sidebar_width.is_finite() { cfg.sidebar_width.clamp(SIDE_MIN, SIDE_MAX) } else { SIDE }
}
/// The server's page: the same label as the window, as before the bar.
pub const PAGE: &str = "main";

/// The main window, without its webviews.
pub fn config(title: &str, visible: bool) -> WindowConfig {
    #[allow(unused_mut)]
    let mut c = WindowConfig {
        label: PAGE.into(),
        title: title.into(),
        width: 1280.0,
        height: 820.0,
        min_width: Some(720.0),
        min_height: Some(520.0),
        visible,
        shadow: true,
        ..Default::default()
    };
    #[cfg(target_os = "macos")]
    {
        c.title_bar_style = tauri::TitleBarStyle::Overlay;
        c.hidden_title = true;
        // The traffic lights stay where macOS puts them, drawn by macOS: moving them made them
        // look unlike those of other windows. The bar takes the system title bar's height instead.
    }
    // Windows: no system frame; `shadow` keeps the shadow and the resize edges.
    #[cfg(target_os = "windows")]
    {
        c.decorations = false;
    }
    c
}

/// Linux has no shadow for a window without a frame. A GTK title bar of zero height makes GTK
/// draw the frame itself: its shadow and resize edges stay, its title bar is gone.
#[cfg(target_os = "linux")]
pub fn linux_frame(window: &tauri::Window) {
    use gtk::prelude::*;
    if let Ok(gtk_window) = window.gtk_window() {
        let empty = gtk::Box::new(gtk::Orientation::Horizontal, 0);
        gtk_window.set_titlebar(Some(&empty));
    }
}

/// The bar on top; under it the sidebar, then the page.
pub fn layout(app: &AppHandle) {
    let Some(window) = app.get_window(PAGE) else { return };
    let scale = window.scale_factor().unwrap_or(1.0);
    let Ok(size) = window.inner_size().map(|s| s.to_logical::<f64>(scale)) else { return };
    let bar = if window.is_fullscreen().unwrap_or(false) { 0.0 } else { BAR };
    let cfg = app.state::<crate::Shared>().get();
    // The page keeps 320 points at least, the sidebar giving way first.
    let side = if cfg.sidebar && !(cfg.monitor.is_empty() && cfg.manager.is_empty()) { side_width(&cfg).min(size.width - 320.0).max(0.0) } else { 0.0 };
    let place = |label: &str, x: f64, y: f64, width: f64, height: f64| {
        if let Some(view) = app.get_webview(label) {
            let _ = view.set_bounds(Rect { position: LogicalPosition::new(x, y).into(), size: LogicalSize::new(width.max(0.0), height.max(0.0)).into() });
        }
    };
    place(TITLEBAR, 0.0, 0.0, size.width, bar);
    place(SIDEBAR, 0.0, bar, side, size.height - bar);
    place(PAGE, side, bar, size.width - side, size.height - bar);
    push(app);
}

/// Tells the bar what to show: the page's title, its colour and the window's state.
pub fn push(app: &AppHandle) {
    let (Some(window), Some(bar)) = (app.get_window(PAGE), app.get_webview(TITLEBAR)) else { return };
    let cfg = app.state::<crate::Shared>().get();
    let state = serde_json::json!({
        "lang": crate::i18n::resolve(&cfg.lang),
        "title": window.title().unwrap_or_default(),
        "color": color(&cfg.titlebar_color),
        "maximized": window.is_maximized().unwrap_or(false),
        "focused": window.is_focused().unwrap_or(true),
        "sidebar": cfg.sidebar,
        "servers": !(cfg.monitor.is_empty() && cfg.manager.is_empty()),
    });
    let _ = bar.eval(format!("window.nyxBar && nyxBar({state})"));
}

/// `#rrggbb`, or the default: the web interface's background.
pub fn color(raw: &str) -> String {
    let ok = raw.len() == 7 && raw.starts_with('#') && raw[1..].chars().all(|c| c.is_ascii_hexdigit());
    if ok { raw.to_ascii_lowercase() } else { DEFAULT_COLOR.into() }
}

pub const DEFAULT_COLOR: &str = "#141a22";

#[cfg(test)]
mod tests {
    #[test]
    fn colours_are_checked() {
        assert_eq!(super::color("#A0B1C2"), "#a0b1c2");
        assert_eq!(super::color("red"), super::DEFAULT_COLOR);
        assert_eq!(super::color("#12345"), super::DEFAULT_COLOR);
        assert_eq!(super::color("#12345g"), super::DEFAULT_COLOR);
        assert_eq!(super::color("\"});alert(1)//"), super::DEFAULT_COLOR);
    }
}
