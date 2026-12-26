# Nyx for iOS

A native SwiftUI client for the monitor and the manager: dashboards, hosts, probes,
storage and SMART, the network sketch, inventory, IPAM and tasks. It is built with
Liquid Glass (iOS 26) over the plain slate background of the web interface, with the
logo's orange as the only accent: no grid, no glow, no gradient. It talks only to your
own instance. There is no CDN, no remote font and no analytics.

For Windows, macOS and Linux, use the [desktop app](../docs/desktop.md): it shows the web
interface itself, with native notifications and a tray icon.

## Requirements

- Xcode 26 or later, with the iOS 26 and watchOS 26 SDKs.
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
- An iPhone on iOS 26 or later, or the simulator.

## Build and run

```sh
cd apple
xcodegen generate
open Nyx.xcodeproj
```

Pick the `Nyx` scheme and your iPhone, then Run. Set your
own team in `project.yml` (`DEVELOPMENT_TEAM`) or in the target's Signing & Capabilities
tab. The bundle identifiers `fr.ngrt.nyx`, `fr.ngrt.nyx.widgets` and `fr.ngrt.nyx.watchkitapp`
are development ones: replace them with yours (also in `WKCompanionAppBundleIdentifier`), and change the
`group.fr.ngrt.nyx` app group in `Nyx/Nyx.entitlements`.

On first launch, enter the monitor's address (`http://192.168.1.10:8081`), your
account, and optionally the manager's address (default port 8082). **Explore in demo
mode** opens the whole interface with invented hosts, alerts, SMART data, probes,
subnets and tasks, without a server.

More than one account on one instance is fine: each server keeps its own cookie, and
signing out clears it.

### Sideload from the command line

Signing must be set up once in Xcode (Settings, Accounts, and the target's team);
the device must also be connected and trusted.

```sh
cd apple
xcodegen generate
xcodebuild -project Nyx.xcodeproj -scheme Nyx \
  -destination 'id=<device-udid>' -allowProvisioningUpdates build
xcrun devicectl device install app --device <device-udid> \
  "$(xcodebuild -project Nyx.xcodeproj -scheme Nyx -showBuildSettings \
     -destination 'id=<device-udid>' | awk '/ BUILT_PRODUCTS_DIR/ {print $3}')/Nyx.app"
```

`xcrun devicectl list devices` shows the UDID. For a free Apple account, the app must
be re-signed every seven days.

### Widgets

The `NyxWidgets` extension offers small, medium and large Home Screen widgets. Each one
can show the overview (hosts, alerts, containers, load), the busiest hosts or the open
alerts; pick the aspect in the widget's settings. The app writes a compact snapshot to
the shared `group.fr.ngrt.nyx` app group after every refresh, so the widgets never hold
the session or call the network themselves. The timeline reloads every fifteen minutes
and reads the latest snapshot.

A free Personal Team accepts the app group and the extension, so widgets install without
a paid developer account. The widget shows the last state the app saw; opening Nyx
refreshes it.

### Apple Watch

The `NyxWatch` app (watchOS 26 or later) is embedded in the iPhone app and installs with it, or
from the **Watch** app on the iPhone. It shows the hosts online, the alerts, the probes down,
the containers, the open alerts and the busiest hosts.

The watch never holds the address or the session. Opening its app, or pulling the list down,
wakes Nyx on the iPhone, which reads the monitor and sends back the same snapshot as the
widgets. When the iPhone is out of reach, the watch says so and keeps the last figures, with
their age. It needs the monitor: with the manager alone it stays empty.

Building needs the watchOS SDK (Xcode, Settings, Components). To install on a watch from
Xcode, turn on Developer Mode on the watch.

## Language

The app is in French and English and follows the device's language. To change it for Nyx
only: **Réglages → Langue → Changer**, which opens iOS Settings on Nyx's page. Strings live
in `Nyx/Localizable.xcstrings` and `NyxWidgets/Localizable.xcstrings`, French being the
source; a string missing from the English column shows in French. The demo data stays in
French.

## Screens

The tabs follow the servers set up. Monitor only: **Aperçu**, **Hôtes**, **Sondes**, **Carte**.
Manager only: **Aperçu**, **Inventaire**, **Réseau**, **Tâches**. Both: **Aperçu**, **Hôtes**,
**Sondes**, **Inventaire**, **Tâches**; the map then opens from the Hôtes toolbar and the
network is a part of Inventaire. A server not set up yet is one row at the bottom of the
overview, which opens the sign-in form in a sheet.

| Tab | What it shows |
| --- | --- |
| **Aperçu** | Fleet health, key figures, open alerts, CPU and memory history, filesystems, hosts to watch; then the manager's figures, the next tasks, IPAM conflicts and deployments. The slider button customizes it: drag cards to reorder them, tap to show or hide them, add notes of your own. Kept on the device |
| **Hôtes** | Hosts as a tree (Proxmox node, then its VMs and LXC), kind filters, search, sort, and the same nesting the web interface uses |
| **Sondes** | Probe state, latency, recent up/down strip, certificate days left, SNMP readings |
| **Carte** | A hand-drawn sketch of the tree: curved dashed links, animated flow, pinch to zoom, tap a node to open its host |
| **Inventaire** | Hardware and virtual records, searchable, each opening its record: identity, location, specifications, purchase and warranty, the guests it runs, and the monitored host when there is one. The QR button scans a label |
| **Réseau** | IPAM subnets with their fill, and the conflicts the manager found |
| **Tâches** | Tasks with a checkbox that writes back, and deployments |

### Labels and QR codes

A label's QR code holds the record's page on the manager (`https://manager/hardware/<id>`).
Scanned with the app's QR button, the record opens straight away. The iOS Camera app opens
such a code in the default browser: the page then shows **Open this record in the Nyx app**,
and once that has been used, later scans from that browser go to the app by themselves.

To have the Camera app open the app directly, tick **Open in the Nyx iPhone app** on the
manager's **Labels** page before printing: the codes then hold `nyx://open?url=<page>`.
Other phones cannot open those. (Opening an `https` code straight in the app would need
universal links, which a free Apple account cannot sign, and a fixed domain.) The app also opens `nyx://item/hardware/<id>` and
`nyx://open?url=<page>`. The app reads the record from the manager set up in it, so a label
from another instance is reported as unknown.

A host page has four figures in rings, CPU and memory history, filesystems with usage,
per-disk SMART health and remaining life, Docker containers, systemd services, pending
updates and its issues.

## Architecture

```
Nyx/
  App/         entry point, root phase switch, tab bar
  Design/      colour tokens, UIKit helpers, Liquid Glass blocks, charts, logo
  Net/         API client, session, decodable models
  State/       NyxStore, the one observable model shared by every tab, and the widget snapshot
  Data/        demo data
  Features/    auth, dashboard, hosts, probes, map, manager, settings
NyxWidgets/    the WidgetKit extension (small, medium, large)
NyxWatch/      the Apple Watch app, fed by the iPhone app
```

- `NyxStore` polls on the interval chosen in Settings (off by default when set to
  *Arrêt*), stops when the app leaves the foreground, and keeps the old data on screen
  when a request fails. Each server has its own session: when one expires, its screens
  show a card to sign in again and the other stays open; the app only returns to the
  login screen when both are gone.
- Sign in with the address of either server. The app recognises which one it is, then
  looks for the other: the monitor linked in the manager's settings, then the
  neighbouring port (8081 and 8082). An address typed in the wrong Settings field is
  moved to the right one.
- The API is the monitor's own (`/api/overview`, `/api/hosts`, `/api/series`,
  `/api/probes`, `/api/map`, `/api/c/alerts`) and the manager's (`/api/overview`,
  `/api/tasks`), plus `/api/system/version` on both for **Settings → About Nyx**, which
  also lists the links, a privacy summary and a button that copies the versions for a
  bug report. Sessions are the signed cookie the web interface uses.
- Requests are plain `URLSession`; `NSAllowsArbitraryLoads` is on so a homelab on
  `http://192.168.x.x` works out of the box. Prefer HTTPS when the instance is
  reachable from outside.
- Charts use Swift Charts. The map is drawn with `Canvas`, and the flow along the links
  stops when Reduce Motion is on.

## Checks

The iOS app and the watch app it embeds compile together:

```sh
xcodebuild -project Nyx.xcodeproj -scheme Nyx -destination 'generic/platform=iOS' build
```

The decoding of every payload the app reads is checked without a server:

```sh
./tools/check-decode.sh
```

## Limits

- Read-only except pausing a host's alerts and ticking a task.
- Passkey sign-in, updates and log streaming are not in the app yet; the web
  interface remains the place for them.
- Widgets show the state of the last refresh, not a live stream: iOS wakes them on their
  own schedule and they read the shared snapshot.
- The bundled bundle identifier and team belong to the maintainer: set your own in
  `project.yml` before installing.
