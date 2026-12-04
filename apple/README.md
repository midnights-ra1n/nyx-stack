# Nyx for iOS

A native SwiftUI client for the monitor and the manager: dashboards, hosts, probes,
storage and SMART, the network sketch, inventory, IPAM and tasks. It is built with
Liquid Glass (iOS 26), the logo's orange as accent and slate surfaces, and it talks
only to your own instance. There is no CDN, no remote font and no analytics.

## Requirements

- Xcode 26 or later, with the iOS 26 SDK.
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
- An iPhone on iOS 26 or later, or a Mac on macOS 26 or later. The simulator runs the
  iOS target too.

## Build and run

```sh
cd apple
xcodegen generate
open Nyx.xcodeproj
```

Pick the `Nyx` scheme and your iPhone, then Run. For the Mac, pick `NyxMac`. Set your
own team in `project.yml` (`DEVELOPMENT_TEAM`) or in the target's Signing & Capabilities
tab. The bundle identifiers `fr.ngrt.nyx`, `fr.ngrt.nyx.mac` and
`fr.ngrt.nyx.widgets` are development ones: replace them with yours, and change the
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

### macOS

The `NyxMac` target compiles the same screens for macOS 26: a sidebar with the five
sections, the same Liquid Glass panels, charts and host pages in the detail pane. It
shares the SwiftUI sources with the iOS target through `Design/Platform.swift`, which
holds the few platform differences (title display mode, toolbar placement, clipboard,
opening a browser, sheet sizes).

```sh
xcodebuild -project Nyx.xcodeproj -scheme NyxMac -destination 'generic/platform=macOS' build
```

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

## Screens

| Tab | What it shows |
| --- | --- |
| **Aperçu** | Fleet health, four key figures, CPU and memory history with a scrubbable chart, type breakdown, open alerts, filesystems, hosts to watch |
| **Hôtes** | Hosts as a tree (Proxmox node, then its VMs and LXC), kind filters, search, sort, and the same nesting the web interface uses |
| **Sondes** | Probe state, latency, recent up/down strip, certificate days left, SNMP readings |
| **Carte** | A hand-drawn sketch of the tree: curved dashed links, animated flow, pinch to zoom, tap a node to open its host |
| **Manager** | Inventory figures, categories, deployments, IPAM subnets and conflicts, tasks with a checkbox that writes back |

A host page has four figures in rings, CPU and memory history, filesystems with usage,
per-disk SMART health and remaining life, Docker containers, systemd services, pending
updates and its issues.

## Architecture

```
Nyx/
  App/         entry point, root phase switch, tab bar
  Design/      colour tokens, platform helpers, Liquid Glass blocks, charts, logo
  Net/         API client, session, decodable models
  State/       NyxStore, the one observable model shared by every tab, and the widget snapshot
  Data/        demo data
  Features/    auth, dashboard, hosts, probes, map, manager, settings
NyxWidgets/    the WidgetKit extension (small, medium, large)
```

- `NyxStore` polls on the interval chosen in Settings (off by default when set to
  *Arrêt*), stops when the app leaves the foreground, and keeps the old data on screen
  when a request fails. An expired session drops back to the login screen once.
- The API is the monitor's own (`/api/overview`, `/api/hosts`, `/api/series`,
  `/api/probes`, `/api/map`, `/api/c/alerts`) and the manager's (`/api/overview`,
  `/api/tasks`). Sessions are the signed cookie the web interface uses.
- Requests are plain `URLSession`; `NSAllowsArbitraryLoads` is on so a homelab on
  `http://192.168.x.x` works out of the box. Prefer HTTPS when the instance is
  reachable from outside.
- Charts use Swift Charts. The map and the backdrop are drawn with `Canvas`, and the
  flow along the links stops when Reduce Motion is on.

## Checks

The iOS target compiles with the iOS SDK:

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
