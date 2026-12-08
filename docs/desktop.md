# Desktop app

Nyx for Windows, macOS and Linux puts the monitor and the manager in one window and ties
them to the system: native notifications, a tray icon, start at login, and the same menu
bar everywhere. It is built with [Tauri](https://tauri.app) and lives in `desktop/`.

The window shows the web interface your servers already serve. The app therefore looks
exactly like the browser version, follows your server's version without an app update, and
keeps your layout, language and passkeys. Only its small settings page is bundled. Nothing
is fetched from a CDN, and the app talks to your own servers only.

The iOS app is the native one, with Liquid Glass. See [apple/README.md](../apple/README.md).

## Install

Every release attaches the installers:

| System | File |
| --- | --- |
| Windows 10 and 11, x86_64 | `_x64-setup.exe` (per user), or `_x64_en-US.msi` |
| Windows 11, arm64 | `_arm64-setup.exe` |
| macOS, Apple silicon and Intel | `_aarch64.dmg`, `_x64.dmg` |
| Debian, Ubuntu (x86_64, arm64) | `_amd64.deb`, `_arm64.deb` |
| Fedora, RHEL, Alma (x86_64, aarch64) | `.x86_64.rpm`, `.aarch64.rpm` |
| Arch Linux, Manjaro (x86_64, aarch64) | `-x86_64.pkg.tar.zst`, `-aarch64.pkg.tar.zst` |
| NixOS (x86_64, aarch64) | `nyx-desktop.nix` |
| Any Linux | `.AppImage` |

**Arch Linux:** `sudo pacman -U nyx-desktop-*.pkg.tar.zst`.

**NixOS:** download `nyx-desktop.nix` from the release, next to your `configuration.nix`, and
add it to the system packages; it fetches the release's `.deb` and checks its checksum:

```nix
environment.systemPackages = [ (pkgs.callPackage ./nyx-desktop.nix { }) ];
```

`nix-build nyx-desktop.nix && ./result/bin/nyx-desktop` tries it without installing.

The installers are not signed yet. Windows SmartScreen asks once (**More info**, **Run
anyway**). On macOS, open the app once with a right click, **Open**; or run
`xattr -dr com.apple.quarantine /Applications/Nyx.app`.

Linux needs WebKitGTK 4.1, which the `.deb` and `.rpm` pull in. The tray icon uses
AppIndicator: on GNOME, install the *AppIndicator and KStatusNotifierItem Support*
extension to see it.

## First start

The app opens its setup assistant: four steps, **Servers**, **Notifications**, **System**
and **Updates**, with **Next** and **Previous** (or `Return` for Next). The numbered
stepper at the top also goes back to a step already seen.

1. **Servers.** The monitor's address (`http://192.168.1.10:8081`), the manager's
   (`http://192.168.1.10:8082`), or both, each with the email and password of its account.
   A bare `host:port` gets `http://`. Addresses and accounts are checked before the next
   step, so a typo or a wrong password shows on this step rather than at the end.
2. **Notifications.** On or off, and which severities.
3. **System.** Language (the assistant switches at once), the tray icon, start at login.
4. **Updates.** Channel and daily check. **Finish** saves and opens the home page.

The logo assembles and the page settles in once, when the assistant opens, and each step
slides in from the side it comes from; nothing moves after that. With *Reduce motion* on in
the system, nothing moves at all. **Nyx → Setup assistant…** runs it again at any time,
with your current settings filled in.

## One window for both servers

### Home page

The window opens on **Home**: both servers on one page, read by the app itself. It is the
dashboard of the web interface (`web/src/ui/dashboard.tsx`), so it works the same way:

- **Add a card** opens the same editor: a title, then **Type** (columns, bars, histogram,
  waterfall, lines, areas, steps, scatter, pie, doughnut, half doughnut, treemap, funnel,
  radar, number, numbers, gauge, progress bars, pivot table, list of rows, and the note,
  links and clock cards), **Data** (any data set of the monitor and of the manager set up,
  with filters, grouping and measures) and **Look**, beside a live preview.
- **Customize** moves and hides cards; each card's menu edits, duplicates, shows the data,
  downloads it as CSV, moves it to another tab or removes it.
- **Add a tab** starts empty or from the web's ready-made tabs (Capacity, Availability,
  Hardware fleet, Work…).
- The period and the refresh interval at the top apply to every card. A row of a list opens
  its page in the window.
- The cards and tabs are saved on this computer, in `home.json` beside the configuration
  (at most 1 MiB); their places, in the page's own storage. Before anything is saved, the
  page shows open alerts, hosts and probes by state, the fullest file systems, late tasks,
  tasks due within 14 days, hardware by category and a clock.
- The app reads the servers for the page (`server_get`): GET requests to `/api/…` only,
  signed in with the saved accounts. A card never changes anything on a server.
- A server without an account, or not answering, says so at the top, with a button to the
  settings or to try again. The page works with one server as with both.

### Sidebar

On the left: **Home**, then the pages of each server set up (monitoring, then manager), and
**Settings** at the bottom, which open in the window like any page (no separate window;
**Save** keeps you there and says "Saved"). The page on screen is highlighted, also when it
was reached by a link inside the web interface. The switch in the title bar, or **View → Show or hide the
sidebar** (`Ctrl+Shift+S`), hides it; the choice is kept.

- **Width.** Drag its right edge (180 to 420 points), or focus the edge with `Tab` and use the
  arrow keys; a double click, or `Home`, gives the default width back. It is kept, and the
  page always keeps at least 320 points. Long names end in "…": the list never scrolls sideways.
- **State of each server**, beside its name, looked at every 20 seconds:
  - **Online**: it answers and the window is signed in;
  - **Signed out**: it answers, but without a session. A click signs in again with the saved
    account and reloads its page; without a usable account, the settings open;
  - **Offline**: it does not answer. A click looks again.
- The web interface leaves out its own sidebar inside the app (it sees the `nyx-desktop` class
  the app puts on its pages), so there is one menu, not two. Its search bar stays.

### Server offline

A page of a server that does not answer opens the **offline page** instead of a blank window:
the server, its address, and **Try again**. It looks again every 5 seconds while on screen and
opens the page that was asked for as soon as the server answers. A server already known to be
offline shows it at once, with no wait for a time-out. A page already on screen is never
replaced when its server stops answering, so nothing typed in it is lost.

### Accounts

The email and password of each server are entered in the settings (or the assistant). The
app signs in with them, so the home page reads both servers and every page opens signed in:
no sign-in form in the window, and the session comes back by itself when it expires.

- The password is kept in the system's keychain: **Keychain** on macOS, **Credential
  Manager** on Windows, **Secret Service** (GNOME Keyring, KWallet) on Linux. One item,
  service `fr.ngrt.nyx.desktop`, account `accounts`, holds every server's account (keyed by
  server address), so the system asks at most once, not once per server. The config file
  holds the email only. The keychain encrypts it at rest; on Linux the app talks to the
  Secret Service over an encrypted session.
- A new password is tried before it is saved: a wrong one is refused with the reason.
- Leave the password empty to keep the saved one. Clear the email and the password to remove
  the account. Changing a server's address removes the account of the old one: the settings
  then ask for the password again.
- At start, the app signs in once with each saved account, as soon as the server answers.
  After that it does not sign in by itself: signing out in a page keeps you signed out until
  **Signed out** is clicked in the sidebar, or a page is opened from it.
- Without an account, the web pages still work: you then sign in inside the window, as in a
  browser.

#### When the keychain says no

The app reads the keychain once per launch, never while the window waits for it, and one read
at a time, so two prompts never show together. What can happen, and what the app does:

| Case | What you see | What to do |
| --- | --- | --- |
| macOS asks "nyx-desktop wants to use your confidential information" | The prompt, once | **Always Allow**. **Allow** works until the app quits |
| You chose **Deny** | Home: "Access to the keychain was refused", with **Try again**. No new prompt until you ask | **Try again** (home page or sidebar), or **Save** in the settings |
| The session is locked (screen locked, start before login) | Nothing: the app tries again later by itself | — |
| Linux without GNOME Keyring or KWallet | "No keychain on this system", in the settings when saving | Install one, or sign in inside the window |
| The item was deleted by hand, or the config came from another computer | Home: "The password is no longer in the keychain" | Enter it again in the settings |
| The server refuses the saved password (changed elsewhere) | Home: "The saved password is refused". Not tried again, so the server's rate limit never locks the account | Enter the new one in the settings |

**macOS and updates.** macOS lets an app read its keychain item without asking only while the
app's signature matches the one that saved it. The release workflow signs the macOS app with
the project's own certificate, from the `MACOS_SIGNING_P12` secret (see [Build](#build)): the
signature stays the same from one version to the next, and the keychain keeps trusting the app
after an update once **Always Allow** was clicked. The release stops when the secret is missing,
and checks the built app before shipping it. An ad-hoc signature (`--no-sign`, or no
identity) changes with every build, and macOS then asks again after each one.
Windows and Linux do not tie the item to the app's signature and never ask.

### Title bar

The main window has the app's own title bar instead of the system's: the Nyx mark, the
title of the page on screen, and room to drag the window (a double click maximizes it). Its
colour is set under **Settings, System, Title bar colour**; dark text replaces light text on
a light colour. On macOS the red, yellow and green buttons are the system's own, drawn and
placed by macOS as in any native window (same size, glyphs on hover, full screen on the
green one); the bar is 28 points high, the height of a standard macOS title bar, so they sit
centred in it, and the sidebar switch comes right after them. The title is centred. On Windows and Linux it ends with minimize, maximize and close buttons in
the Windows 11 style. The window keeps the system's shadow on all three: on Linux, GTK draws
the frame itself (shadow and resize edges) with a title bar of zero height. The bar hides in
full screen.

The bar is a bundled page of its own (`ui/titlebar.html`), above the server's page in the
same window: the server's page is not changed, and gets no IPC.

| Menu | Items | Shortcuts |
| --- | --- | --- |
| Nyx | About Nyx, Check for updates…, Settings…, Setup assistant…, Quit Nyx (plus Services and Hide on macOS) | `Ctrl+,`, `Ctrl+Q` |
| Edit | Undo, Redo, Cut, Copy, Paste, Select all | the usual ones |
| View | Home, Show or hide the sidebar, Back, Forward, Reload, Zoom in, Zoom out, Actual size, Open in the browser, Full screen | `Ctrl+Shift+D`, `Ctrl+Shift+S`, `Ctrl+[`, `Ctrl+]`, `Ctrl+R`, `Ctrl+=`, `Ctrl+-`, `Ctrl+0`, `Ctrl+Shift+O`, `F11` |
| Monitoring | Overview, Hosts, Add a host…, Charts, Map, Services, Power use, Alerts, Updates, Logs, Monitoring settings | `Ctrl+1`, `Ctrl+Shift+H`, `Ctrl+Shift+A`, `Ctrl+Shift+U` |
| Manager | Overview, Inventory, Costs, Backups, IP addresses, Network map, Work, Calendar, Runbooks, Manager settings | `Ctrl+2`, `Ctrl+Shift+I`, `Ctrl+Shift+T` |
| Window | Minimize, Maximize, Always on top, Close window | `Ctrl+M`, `Ctrl+W` |
| Help | Nyx documentation, What's new, Nyx on GitHub, Report a problem, Show the settings folder | |

The menus follow the web interface's own navigation: pages that are a tab of another (Containers,
Storage and Network under Hosts, Status pages under Services, Virtual, Places and DNS under
Inventory or IP addresses, Journal under Runbooks) are reached from that page, and the sidebar
lights its parent while you are on one.

A server's menu is greyed out until its address is set. The zoom applies to every page and
is kept between launches.

The tray icon offers Open Nyx, the monitor's overview, alerts and updates, the manager's
overview and tasks, a **Notifications** switch to pause them, Settings…, Check for
updates…, About Nyx and Quit Nyx. A left click opens the window. Menus and tray follow the
app's language (see below).

**The tray icon** is in colour (the orange mark) or monochrome, in **Settings → System**.
Monochrome is the default on macOS, where it is drawn by the system in the menu bar's own
colour, light or dark; on Windows and Linux it is white on a dark panel and black on a
light one, following the system theme. Colour is the default on Windows and Linux. The
icons come from `desktop/tools/make-tray.swift`.

**About Nyx** shows the app's version and update channel, each server's address and
version (or *Not set*, *Signed out*, *Unreachable*), a warning when a server runs another
version than the app, the system, Tauri and WebView versions, a **Copy the details** button
for bug reports, an update check, and links to the source, documentation, release notes,
issues, licence and third-party notices.

On macOS `Ctrl` is `⌘`, and full screen is `⌃⌘F`. The menus are the same on all three
systems: on macOS they sit in the menu bar at the top of the screen, on Windows and Linux
at the top of the window.

The window comes back at the size and place it had, on the same screen.

Links that open a new tab in a browser (documentation, a Proxmox console, a vendor page)
open in your default browser. CSV exports and network map exports go to the Downloads
folder.

## System integration

All in **Nyx → Settings** (`Ctrl+,`):

- **Language.** English or French, or the system's (default). See [Language](#language).
- **Notifications.** Native notifications for the events of both servers, filtered by
  severity: every event, warnings and critical alerts (default), or critical alerts only.
- **Start at login.** A login item (a LaunchAgent on macOS, the registry `Run` key on
  Windows, an XDG autostart entry on Linux).
- **Stay in the background when started at login.** Only the tray icon shows; a click on
  it, or on the Dock icon on macOS, opens the window.
- **Closing the window keeps Nyx running** in the tray, so notifications keep coming.
  Turn it off to quit when the window closes. **Quit** in the menu or the tray always quits.

Launching Nyx a second time brings the open window forward instead of starting a copy.

The settings are stored in `config.json` in the app's configuration folder, next to
`.window-state.json` (the window's size and place):
`~/Library/Application Support/fr.ngrt.nyx.desktop` on macOS,
`%APPDATA%\fr.ngrt.nyx.desktop` on Windows, `~/.config/fr.ngrt.nyx.desktop` on Linux.

## Language

The app has one language for everything: menus, tray, its settings page, notifications and
the web interface. It is the same set as the web interface (English and French).

- Choosing it in **Settings** applies it to the menus at once and to the web page on screen;
  the other server's page takes it when it opens.
- Choosing it in the web interface's own language menu changes the app too: menus, tray and
  notifications follow.
- **Same as the system** follows the system's language, as a browser does.

How: after each page of your servers loads, the app compares the language it last gave
that page with the page's own. A page whose language was changed from its menu asks the app
to take it by navigating to `nyx-lang:<code>`, a navigation the app cancels. Pages of other
sites are never touched.

## How notifications work

Every event the [notification engine](notifications.md) records (a host down or back,
updates found, SMART warnings, high temperature, task and deployment reminders) lands in
`notif_events`. The app reads `GET /api/c/notif_events` on each server every 30 seconds,
with the session cookie of its own window, so there is no token to create and nothing to
configure on the server.

- The first read after launch only marks where the list stands: starting the app does not
  replay the past.
- Up to three new events show one notification each; more show one summary.
- A click on a notification opens its page in the window: **Work** on the manager for task,
  deployment, intervention and decision reminders, **Updates** on the monitor for updates,
  **Alerts** on the monitor for every other event. A Tempo notification only brings the
  window forward. A summary opens the page of the newest event.
- With the monitor and the manager on one `nyx-db`, they read the same events; each is
  shown once.
- Your channels and rules (mail, Discord, Ntfy and the others) are unchanged: the app is an
  extra destination, not a replacement, and it does not follow the rules' grouping or
  quiet hours.
- Signed out, or server unreachable: the app retries quietly and loses nothing it can see
  in the last 20 events.

Texts are shown in the app's language. The server records events in English; the app
translates them with the server's own table (`crates/nyx-srv/src/lang.rs`, compiled into the
app), so a notification reads exactly like the same event sent by mail or to Discord.

Notifications use each system's own service (Notification Center on macOS, toasts on
Windows, the freedesktop notification service on Linux) through
[notify-rust](https://github.com/hoodie/notify-rust).

## Updates

The app updates itself from the project's GitHub releases. **Nyx > Check for updates…** (or
the tray menu) opens the **Updates** section of the settings, which looks for a new version
and offers **Install and restart**. With *Look for a new version once a day* on (the
default), the app also looks a minute after it starts and then daily, and a new version
shows a notification; a click on it opens the same section. Nothing is installed without
that click.

The **Channel** follows the servers' rule: *Stable* takes the release GitHub marks as
latest, *Beta* the highest tag, beta or not. Each release carries a `latest.json` that
points to one signed installer per system: the `.app.tar.gz` on macOS, the `-setup.exe`
(or `.msi`) on Windows, and on Linux the same kind of package you installed, `.AppImage`,
`.deb` or `.rpm`. The Arch package and the NixOS expression are updated by pacman and
Nix instead: there the app says so and installs nothing (a newer `.pkg.tar.zst`, or a newer
`nyx-desktop.nix`). The app refuses a file whose signature does not match the public key it
was built with, and the signature also binds the version number, so an older signed
installer cannot pass for a newer one. Installing a `.deb` or `.rpm` asks for the
administrator password, through `pkexec`.

The only request that leaves your network is the one to GitHub, with a generic
`User-Agent` and nothing about you; turn the daily check off to keep the app silent.

## Security

- Passwords live in the system keychain only, never in the config file or the logs; they
  reach no page but the settings page, where they are typed. The app keeps them in memory
  while it runs, to sign in again without asking the keychain each time.
- The app gives the window its own copy of each session with `SameSite=Lax` (the servers set
  `Strict`), so a page opened from the home page arrives signed in; Lax still keeps the
  cookie off cross-site form posts.
- Pages served by the monitor and the manager have no access to the app's commands:
  `src-tauri/capabilities/default.json` covers the bundled pages only, and
  `capabilities/titlebar.json` lets the title bar, alone, move, minimize, maximize and
  close the window.
  The one thing a server page can ask is a language, through `nyx-lang:`, and only a known
  code is accepted.
- Links only open in the browser when they are `http`, `https` or `mailto`.
- Addresses are checked: only `http` and `https`, with a host.
- Prefer HTTPS when a server is reachable from outside your network. A certificate from
  your own CA works once the CA is in the system's trust store.

## Build

You need Rust, the [Tauri CLI](https://tauri.app/start/) (`cargo install tauri-cli
--version "^2"`), on macOS Xcode 26 or newer, and, on Linux, the WebKitGTK headers.

macOS draws its Liquid Glass window buttons and rounder corners only for an app built with
the macOS 26 SDK or newer; built with an older one, the same window gets the old buttons.
`xcrun --show-sdk-version` tells which one a build uses, and `otool -l` on the app's binary
shows it under `LC_BUILD_VERSION` (`sdk`). Releases are built on GitHub's `macos-26`
runners, and the workflow stops when the SDK is older. The app still runs on macOS 11 and
newer.

On Linux:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
```

The home page is the web dashboard: build it once, and again after changing `web/`
(it needs Node.js and pnpm, as the web interface does):

```sh
make desktop-ui        # web/src/desktop → desktop/ui/home
```

```sh
cd desktop/src-tauri
cargo run              # a debug build, with the settings page on first start
cargo test             # addresses, languages, the notification relay and its pages
cargo tauri build      # the installers of the current system, in target/release/bundle
python3 ../manifest.py --self-test   # the latest.json writer of the release workflow
```

**macOS signature.** `tools/macos-signing-cert.sh` makes a self-signed code-signing
certificate (`CN=Nyx Desktop`, 20 years). Add what it writes as two repository secrets,
`MACOS_SIGNING_P12` and `MACOS_SIGNING_P12_PASSWORD`, and keep the files offline. The release
workflow then imports it into a temporary keychain and signs the app with it
(`APPLE_SIGNING_IDENTITY=Nyx Desktop`); the designated requirement becomes
`identifier "fr.ngrt.nyx.desktop" and certificate leaf = H"…"`, the same for every release.
Keep the same certificate: a new one makes macOS ask once more, after the update that brings
it. It is not an Apple Developer ID: Gatekeeper still asks before the first launch.

**Local builds on a Mac.** Sign them too, or macOS asks for the keychain after every rebuild.
Any code-signing identity of your keychain will do (`security find-identity -v -p codesigning`
lists them; an Apple Development one from Xcode works); give its hash, which is unambiguous:

```sh
APPLE_SIGNING_IDENTITY=<hash> cargo tauri build --debug --bundles app \
  --config '{"identifier":"fr.ngrt.nyx.desktop.lab","bundle":{"createUpdaterArtifacts":false}}'
```

The `identifier` override keeps a test build apart from the installed app: its own settings
folder and its own keychain item (the item is named after the identifier). With the lab of
[development.md](development.md) running, it opens on the local servers once set up.

Release builds are signed for the updater. The key pair was made with `cargo tauri signer
generate`; the public key is in `tauri.conf.json` (`plugins.updater.pubkey`), and the release
workflow reads the private key from the `TAURI_SIGNING_PRIVATE_KEY` secret (and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, empty when it has none). A local `cargo tauri build`
makes no update files and needs no key. Lose the private key and the installed apps can no
longer update: they need a manual install of a version with the new public key.

The crate has its own Cargo workspace, so the GUI libraries never slow the server builds.
Icons come from `nyx-app-icon.svg`: `cargo tauri icon ../../nyx-app-icon.svg -o icons`.
The source sits on Apple's 1024 grid (an 824 px tile, a 100 px margin with its shadow), and the same
artwork feeds the `.icns`, the `.ico` and the Linux PNGs, so the icon has one size on all three systems.
Keep only the files `tauri.conf.json` lists; the command also writes Android, iOS and Store icons.

```
desktop/
  ui/                 the bundled settings page: HTML, CSS with the web tokens, fonts, logo
  src-tauri/
    src/main.rs       window, menus, tray, settings, start at login, language sync
    src/chrome.rs     the main window's title bar: frame, shadow, layout of bar, sidebar and page
    src/account.rs    the accounts: keychain, sign-in, the session given to the window
    src/status.rs     each server's state (online, signed out, offline), looked at every 20 s
    src/i18n.rs       the app's texts, and the server's table for notifications
    src/watch.rs      the notification relay, and the page a click opens
    src/update.rs     the channel, the daily check, download and install
  ui/common.js        translation, update check and intro, shared by the bundled pages
  ui/app.js           the settings page and the setup assistant (`index.html?setup`)
  ui/about.js         the about window
  ui/titlebar.*       the main window's title bar
  ui/sidebar.*        the main window's sidebar
  ui/home/            the home page, built from web/src/desktop (`make desktop-ui`, not in git)
  ui/offline.*        shown instead of a page of a server that does not answer
  ui/icons.js         the icons of the sidebar and the offline page (Heroicons, MIT)
  tools/make-tray.swift  the tray icons, in colour and monochrome
  tools/macos-signing-cert.sh  the certificate the macOS app is signed with, made once
    capabilities/     IPC for the bundled page only
    tauri.conf.json   bundle and security settings
packaging/nfpm/desktop-arch.yaml  the Arch package, made from the .deb by the release workflow
packaging/nix/nyx-desktop.nix     the NixOS expression, filled in by the release workflow
```

## Limits

- The `.dmg` itself is not an update: on macOS the updater replaces the `.app` in place,
  so it needs write access to where the app lives (`/Applications` for an admin user).

- On Windows and Linux, a notification clicked after it has moved to the notification
  centre brings Nyx forward but may not open its page: the click is only followed while the
  notification is on screen.
