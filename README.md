<p align="center"><img src="nyx-mark.svg" width="72" alt=""></p>

# Nyx

Self-hosted homelab management and monitoring. Written in Rust and Go, light on CPU, RAM
and disk, with no third-party requests from the browser.

![The monitor's overview](docs/images/overview.png)

**[Install](#install-the-server)** ·
**[Getting started](docs/getting-started.md)** ·
**[Features](#features)** ·
**[Screenshots](#screenshots)** ·
**[Documentation](#documentation)**

Nyx has three parts. Each one works without the others.

| Part | What it does | Port |
| --- | --- | --- |
| **Monitor** | What is happening: hosts, containers, disks, probes, alerts, logs, updates, reports, status pages and wall displays | 8081 |
| **Manager** | What you own and what is left to do: inventory, IP addresses, network map, costs, backups, tasks and deployments | 8082 |
| **Agent** | One small static binary on each host. It opens no port and only calls the monitor | none |

Run the manager alone, the monitor with its agents alone, or
[link them](docs/deployment.md#linking-manager-and-monitor): the manager then adds the
monitored hosts to its inventory, without touching what you typed, and its overview also shows
the monitor's health, EDF Tempo and pipelines.

## Project status

The [latest release](https://github.com/midnights-ra1n/nyx-stack/releases/latest) is stable,
and [CHANGELOG.md](CHANGELOG.md) says what each one brings. It is a young project: its tests
pass, but it has only seen light use on real systems, so keep backups and report what breaks.
You can also [build it from source](docs/development.md).

This page and the guides follow the `dev` branch. What the latest release does not have yet is
under *Unreleased* in the changelog.

## Install the server

On Debian, Ubuntu, RHEL, Fedora or Alma, x86_64 or arm64, run this on the machine that will
host Nyx:

```sh
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh
```

It asks a few questions, and Enter keeps the answer in brackets:

```
What do you want on this machine?

  1) Monitor    dashboards, hosts, probes, alerts, status pages       port 8081
  2) Manager    inventory, IP addresses, network map, tasks, backups  port 8082
  3) Both
  4) Shared database alone, for servers on other machines (advanced)  port 8090

Your choice [1]: 3
```

1. **What to install:** the monitor, the manager, or both.
2. **Their address:** the machine's own, or your domain if a reverse proxy serves them.
3. **The firewall:** whether to open the ports, when `ufw` or `firewalld` is on.
4. **A confirmation**, with the summary. Nothing is installed before it.

It then downloads the package, checks its
[signature](docs/security.md#checking-a-release), installs it with `apt` or `dnf`, starts the
servers, waits until they answer, and ends with the address to open:

```
------------------------------------------------------------------
 Nyx 1.5.3 is running. Open it in a browser:

   Monitor   http://192.168.1.10:8081
   Manager   http://192.168.1.10:8082
------------------------------------------------------------------
```

Then:

1. Open the address and create your account right away: the first visitor becomes the owner.
2. In the monitor, choose **Add host** and run the line it gives on each machine to watch.

[Getting started](docs/getting-started.md) goes on from there, with pictures: a first probe, a
first notification, and the manager.

Run the same command later to upgrade or to add the other server: it saves the databases
first and keeps your data and settings. For a script, name the servers and it asks nothing:
`… | sudo sh -s -- monitor manager`. Each step, installing without the script, HTTPS and
backups are in the [deployment guide](docs/deployment.md#packages).

## Or with Docker

Save this as `compose.yaml`, put your machine's address in the URL, and run
`docker compose up -d`:

```yaml
services:
  monitor:
    image: ghcr.io/midnights-ra1n/nyx-monitor:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PUBLIC_URL: http://192.168.1.10:8081
    ports:
      - 8081:8081
    volumes:
      - monitor-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647   # ICMP probes without root
volumes:
  monitor-data:
```

The manager and the agent have files as short: see
[minimal compose files](docs/deployment.md#minimal-compose-files).

## Downloads

A [release](https://github.com/midnights-ra1n/nyx-stack/releases/latest) holds four things:

| You want | File |
| --- | --- |
| The server, monitor and manager | `nyx-server` (`.deb`, `.rpm`), which the command above installs |
| The agent, on each machine to watch | `nyx-agent` (`.deb`, `.rpm`), or the line that **Add host** gives |
| The desktop app | `nyx-desktop` (`.dmg`, `-setup.exe`, `.deb`, `.rpm`, `.AppImage`) |
| The Home Assistant integration | `nyx-home-assistant.zip` |

## Features

### Hosts and agent

- **What it reads:** uptime, CPU, RAM, swap, network, disks, temperature, fans, Docker
  containers, systemd services (state, uptime, memory, CPU, restarts, logs and unit file),
  system updates, and light log collection. On physical hosts, SMART health with remaining
  life, ZFS, RAID and Btrfs pools, UPS through NUT, NVIDIA, AMD and Intel cards.
- **No root on the network:** the part that talks to the monitor is a user without rights. System
  updates, services and the firewall ask for a sudo password, encrypted in your browser for that
  host alone. See [Rights on the host](docs/agent.md#rights-on-the-host).
- **Host types:** VM, physical, Proxmox and VPS. Change the type live, without
  reinstalling. On Proxmox, the agent can install itself in new containers.
- **Install anywhere:** a generated `curl` line, an Ansible role, `.deb` and `.rpm` packages, or
  Docker images, for x86_64 and arm64. Also [Home Assistant OS](docs/home-assistant.md#the-agent-on-home-assistant-os),
  and a [Windows agent](docs/agent.md#windows-beta) (beta) that holds its configuration but sends
  no metrics yet.
- **Tags and updates:** tag hosts and inventory records, filter and chart by tag, and
  update the packages of a whole tag from one page, security fixes first.
- **VPN links:** agents report Tailscale, NetBird, WireGuard and other tunnels and alert
  when one drops. The manager keeps them on their page and on the network map.

### Monitoring

- **Probes:** ping, website (with a text it must hold), TCP port, DNS, HTTPS certificate
  expiry, heartbeats that a backup or a cron job sends, and SNMP v1, v2c and v3 with
  presets for switches, servers, UPS, printers, Synology and MikroTik.
- **Alerts that stay quiet:** one alert when a server takes its guests down or a switch what is
  behind it, a warning days before a disk is full, and
  [planned maintenance](docs/monitoring.md#planned-maintenance) that raises none.
- **Alerts someone handles:** say you are on it, with a note; another channel is told when
  nobody is.
- **Notifications:** email, Discord, Matrix, Slack, Gotify, Ntfy, Telegram, Teams and
  more through Shoutrrr. Custom templates with emojis, a live preview that looks like
  the app receiving them, and grouping into daily, weekly or monthly digests.
- **Reports:** each week and month, availability, incidents, energy and traffic, next to the
  period before.
- **Your own charts:** pick a measure, some hosts and a look; `$host` and `$tag`
  variables at the top switch every chart at once.
- **Logs you can read:** time, level, service and message, repeats folded, and a live
  view of any host that stores nothing and costs nothing when nobody watches.
- **Status pages:** as many public pages as you like, built from Grafana-style panels,
  with your colours and logo. They show only what you pick, never addresses or targets,
  and each can be embedded in another site if you allow it.
- **Wall displays:** full-screen supervision boards for a screen in a room, up to 4K,
  with a private link and no account. Long lists page by themselves.
- **A stand-in:** a second monitor, at home or on a VPS, that
  [takes over](docs/monitoring.md#a-stand-in) when the main one is out of reach.

### Management

- **Inventory:** hardware, components and spares, virtual machines and containers, with files,
  relations, QR labels, CSV import, discovery from the agents and Proxmox, and read-only links.
- **IPAM:** nested subnets, VLANs, VRFs, address map, scheduled scans, DHCP leases, conflict
  detection, and a simulation that plays a ping hop by hop.
- **Places and network map:** drag devices into racks, onto shelving units or desks,
  side by side, plug cables between ports, and draw your infrastructure (Internet,
  routers, switches, servers, VMs, VPS, cloud) with typed links (Ethernet, fibre, Wi-Fi,
  VLAN, VPN) and coloured zones. Export it as SVG, draw.io, Mermaid, DOT or JSON.
- **Work:** tasks, repeating interventions, deployments and decisions in one table, as a board or
  on a [Gantt](docs/manager.md#gantt), sorted in your own categories, with checklists synced with
  Nextcloud, a calendar, runbooks and a journal.
- **Costs and backups:** what each machine costs in electricity, subscriptions and purchase, and
  which ones have no backup or an untested one.

### Everywhere

- **Your pages, your layout:** nearly every page is made of blocks. Slide them, hide
  them, choose up to six columns, on each device. Arrows do the same from the keyboard. Themes,
  accent colour, text size and menu are [yours too](docs/monitoring.md#look-and-menu).
- **English and French:** the interface follows the browser's language, or the one you pick.
- **Works on a phone:** every page is responsive and installable as a PWA. It refreshes
  when you come back to the tab and stops polling while hidden. A native iOS client, in
  SwiftUI with Liquid Glass, covers the monitor and the manager, with Home Screen
  widgets and an Apple Watch app: see [apple/README.md](apple/README.md).
- **Desktop app:** Windows, macOS and Linux (x86_64 and arm64) get one window for the monitor and the
  manager, the same menu bar on all three, a tray icon, start at login and native
  notifications. It shows the web interface itself: see [desktop.md](docs/desktop.md).
- **Accounts:** administrators and read-only accounts, passkeys, a code at sign-in, and a list of
  who changed what.
- **Integrations:** Nextcloud tasks and calendar, EDF Tempo (RTE), Proxmox noVNC
  console, Meross power plugs, Home Assistant, UPSes (Eaton, APC and others), Prometheus metrics
  for Grafana, and an MCP server for AI assistants.
- **Automatic backups** of each server to a folder, S3 storage or Nextcloud.
- **Update channels:** stable releases by default, or opt in to beta from the settings.

### Light

- **Low memory:** about 10 MB for an idle server, plus 43 MB for PocketBase. With 200
  hosts, the monitor stays near 30 MB. See the
  [measurements](docs/architecture.md#measured-memory), taken on macOS so far. The agent is one
  static binary of about 8 MB.
- **Low disk writes:** live metrics stay in RAM. PocketBase gets one batch every five
  minutes, plus state changes when they happen.
- **Long history, small database:** keep 30 to 365 days. Past a week, history is stored
  hour by hour, so a year takes about 3 MB per host.
- **Built-in or external database:** each server has its own built in, with nothing to
  install. Or pick the optional external `nyx-db` at first start, and the monitor and the
  manager use one set of accounts. See [database.md](docs/database.md).

## Under the hood

What the backend is made of. The [architecture](docs/architecture.md) page says how the parts
work together, and [THIRD-PARTY.md](THIRD-PARTY.md) lists the licences.

| Part | Built with |
| --- | --- |
| **Servers** (`nyx-monitor`, `nyx-manager`) | Rust, [axum](https://github.com/tokio-rs/axum) on a single-threaded [Tokio](https://tokio.rs) runtime. One binary each, with the web interface and the database inside |
| **Agent** | Go, static, without cgo. It talks to systemd over D-Bus ([godbus](https://github.com/godbus/dbus)) and reads the rest from `/proc`, `/sys` and cgroups |
| **Database** | [PocketBase](https://pocketbase.io), which is SQLite. Each server embeds its own, reachable from that machine only, or both share a `nyx-db` |
| **Notifications** | `nyx-notify`, in Go: [Shoutrrr](https://github.com/nicholas-fedor/shoutrrr), and [mautrix](https://github.com/mautrix/go) for encrypted Matrix rooms. Templates use [MiniJinja](https://github.com/mitsuhiko/minijinja) |
| **Agent link** | WebSocket, or HTTPS when a proxy refuses it. Both directions are signed with HMAC-SHA256 |
| **TLS** | [rustls](https://github.com/rustls/rustls). OpenSSL is only there for the encrypted link to NUT, for UPSes |
| **Accounts** | Passwords hashed by PocketBase, passkeys through [webauthn-rs](https://github.com/kanidm/webauthn-rs), signed `HttpOnly` cookies |
| **Secrets at rest** | Device passwords sealed with AES-256-GCM, with a key kept out of the database and its backups |
| **Probes** | ICMP ([surge-ping](https://github.com/kolapapa/surge-ping)), DNS ([hickory](https://github.com/hickory-dns/hickory-dns)), HTTP ([reqwest](https://github.com/seanmonstar/reqwest)), SNMP ([snmp2](https://crates.io/crates/snmp2)), certificates ([x509-parser](https://github.com/rusticata/x509-parser)) |
| **Cloudflare relay**, optional | A Worker in TypeScript that only forwards traffic sealed with AES-256-GCM |
| **Releases** | Static musl binaries for x86_64 and arm64, signed with ECDSA P-256 and checked before any update. The CI looks for known vulnerabilities with `cargo audit`, `govulncheck`, `pnpm audit` and Trivy |

A server in Go is [in the making](docs/development.md#the-server-in-go), to replace the two in Rust
later. Releases do not include it yet.

The interface is React and Tailwind CSS, served by Nyx itself: no CDN, no font or script from
elsewhere.

## Screenshots

These come from a real monitor and manager in version 1.6, filled with simulated agents and
history, and invented hosts. Select an image to see it at full size.

### Wall display

For a large screen in a room. A panel too long for the screen pages through its content by itself.

![A wall display](docs/images/wall.png)

### Monitor

| **Hosts**, nested under their Proxmox node | **Host detail**, made of blocks |
| --- | --- |
| <a href="docs/images/hosts.png"><img src="docs/images/hosts.png" alt="Host list as a tree"></a> | <a href="docs/images/host-detail.png"><img src="docs/images/host-detail.png" alt="Detail page of a storage server"></a> |
| **Containers** | **Network probes** |
| <a href="docs/images/containers.png"><img src="docs/images/containers.png" alt="Docker containers across hosts"></a> | <a href="docs/images/network.png"><img src="docs/images/network.png" alt="Probe list with latency and history"></a> |
| **Storage and disk health** | **Alerts** |
| <a href="docs/images/storage.png"><img src="docs/images/storage.png" alt="File systems and SMART state"></a> | <a href="docs/images/alerts.png"><img src="docs/images/alerts.png" alt="Open and resolved alerts"></a> |
| **Physical disks**, SMART in plain words | **Customize** any page |
| <a href="docs/images/physical-disks.png"><img src="docs/images/physical-disks.png" alt="One card per disk with health, life left and temperature"></a> | <a href="docs/images/customize.png"><img src="docs/images/customize.png" alt="Host page with its blocks being rearranged"></a> |
| **Logs**, readable and folded | **Live logs** of a host |
| <a href="docs/images/logs.png"><img src="docs/images/logs.png" alt="Logs with levels, services and a summary"></a> | <a href="docs/images/logs-live.png"><img src="docs/images/logs-live.png" alt="Lines of a host arriving live"></a> |
| **Updates**, security fixes and restarts first | **Reports** of the week, next to the one before |
| <a href="docs/images/updates.png"><img src="docs/images/updates.png" alt="Updates of the fleet and hosts to restart"></a> | <a href="docs/images/reports.png"><img src="docs/images/reports.png" alt="Weekly report with availability, incidents, energy and traffic"></a> |
| **Map** of the homelab | **Power use**, with its cost |
| <a href="docs/images/map.png"><img src="docs/images/map.png" alt="Hosts and probes drawn around a hub"></a> | <a href="docs/images/power.png"><img src="docs/images/power.png" alt="Draw of the plugs and cost calculator"></a> |
| **Public status page** | **Page editor** |
| <a href="docs/images/status-page.png"><img src="docs/images/status-page.png" alt="Status page with 90 days of uptime"></a> | <a href="docs/images/page-editor.png"><img src="docs/images/page-editor.png" alt="Editor of a wall display"></a> |

### Notification templates

Each channel has its own title and body template, with a live preview. See
[notifications](docs/notifications.md).

![Editing a notification channel next to its preview](docs/images/notifications.png)

### Manager

| **Overview** | **IPAM**, with conflicts and routing simulation |
| --- | --- |
| <a href="docs/images/manager-overview.png"><img src="docs/images/manager-overview.png" alt="Manager overview"></a> | <a href="docs/images/ipam.png"><img src="docs/images/ipam.png" alt="IPAM page"></a> |
| **Network map** | **Hardware inventory** |
| <a href="docs/images/network-map.png"><img src="docs/images/network-map.png" alt="Network map with zones and live traffic"></a> | <a href="docs/images/hardware.png"><img src="docs/images/hardware.png" alt="Hardware inventory"></a> |
| **Gantt** of the work | **Work**, by category |
| <a href="docs/images/gantt.png"><img src="docs/images/gantt.png" alt="Tasks, interventions and deployments along a week"></a> | <a href="docs/images/work.png"><img src="docs/images/work.png" alt="Everything to do in one table"></a> |
| **Places**: racks, shelves and desks | **Cost per machine** |
| <a href="docs/images/places.png"><img src="docs/images/places.png" alt="A desk, a rack and a shelving unit side by side"></a> | <a href="docs/images/costs.png"><img src="docs/images/costs.png" alt="Electricity, subscriptions and purchase of each machine"></a> |

### On a phone

Both interfaces work as installable web apps.

<p>
  <img src="docs/images/phone-overview.png" width="240" alt="Overview on a phone">
  <img src="docs/images/phone-host.png" width="240" alt="Host detail on a phone">
  <img src="docs/images/phone-alerts.png" width="240" alt="Alerts on a phone">
</p>

## Documentation

**Start here**

- [Getting started](docs/getting-started.md): from nothing to your first alert
- [Deployment](docs/deployment.md): Docker, packages, HTTPS, linking, backups, upgrades
- [Agent](docs/agent.md): install methods, host types, rights, Ansible, Windows (beta), what is collected
- [Troubleshooting](docs/troubleshooting.md)

**Use it**

- [Monitoring](docs/monitoring.md): hosts, probes, SNMP, alerts, updates, reports
- [Notifications](docs/notifications.md): channels, rules, templates
- [Status pages](docs/status-pages.md): public pages and wall displays
- [Manager](docs/manager.md): inventory, IPAM, map, work
- [Desktop app](docs/desktop.md): Windows, macOS and Linux, with native notifications
- [iOS app](apple/README.md): iPhone, widgets and Apple Watch

**Connect it**

- [Integrations](docs/integrations.md): Nextcloud, Tempo, Proxmox, Meross, UPS, Home Assistant, MCP, passkeys
- [Home Assistant](docs/home-assistant.md): its power plugs in Nyx, and the agent on Home Assistant OS
- [Grafana](docs/grafana.md): dashboards in five minutes, and every metric Nyx exposes
- [Cloudflare relay](docs/cloudflare.md): reach Nyx from anywhere through a Worker that only sees ciphertext, with uptime checks from the edge

**Reference**

- [Security](docs/security.md): trust model and hardening
- [Configuration](docs/configuration.md): every environment variable
- [Database](docs/database.md): the built-in one, and the optional external `nyx-db`
- [Architecture](docs/architecture.md): how the parts fit, and why it stays light
- [HTTP API](docs/api.md) and [data model](docs/data-model.md)
- [Development](docs/development.md): building and testing
- [Contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md) and [third-party software](THIRD-PARTY.md)

## Licence

Copyright (C) 2026 the Nyx contributors.

This program is free software: you can redistribute it and/or modify it under the terms
of the GNU General Public License as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version. It is distributed
without any warranty. See [LICENSE](LICENSE), and [THIRD-PARTY.md](THIRD-PARTY.md) for
the licences of the components.
