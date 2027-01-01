<p align="center"><img src="nyx-mark.svg" width="72" alt=""></p>

# Nyx

Self-hosted homelab management and monitoring. Written in Rust and Go, light on CPU, RAM
and disk, with no third-party requests from the browser.

![The monitor's overview](docs/images/overview.png)

Nyx has three parts. Each one works without the others.

| Part | What it does | Port |
| --- | --- | --- |
| **Monitor** | Dashboards, hosts, containers, SMART, alerts, logs, status pages, wall displays, and ICMP, HTTP, TCP, DNS, certificate, SNMP and heartbeat probes | 8081 |
| **Manager** | Hardware and virtual inventory, IPAM (nested subnets, VLANs, VRFs, address map, ping scan, conflict detection), routing simulation, dashboard widgets, network map, cabling, local DNS, licences, backups, costs, QR labels, CSV import, discovery from the agents and Proxmox, relations and impact, files, read-only share links, and the work to do: tasks, repeating interventions, deployments, decisions, runbooks, planning and journal | 8082 |
| **Agent** | One small static binary on each host. It opens no port and only calls the monitor | none |

Run the manager alone, the monitor with its agents alone, or link them. The manager keeps
an inventory of its own, typed by you; when linked, its overview also shows the monitor's
health, EDF Tempo and pipelines.

## Project status

The [latest release](https://github.com/midnights-ra1n/nyx-stack/releases/latest) is stable,
and [CHANGELOG.md](CHANGELOG.md) says what each one brings. It is a young project: its tests
pass, but it has only seen light use on real systems, so keep backups and report what breaks.
You can also [build it from source](docs/development.md).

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

- **Agent:** uptime, CPU, RAM, swap, network, disks, temperature, Docker containers,
  systemd services (state, uptime, memory, CPU, restarts, logs and unit file),
  system updates (and applying them), and light log collection. SMART health with
  remaining life on physical hosts, ZFS, RAID and Btrfs pools, UPS through NUT, NVIDIA and
  AMD cards. One static binary of about 8 MB.
- **Host types:** VM, physical, Proxmox and VPS. Change the type live, without
  reinstalling. On Proxmox, the agent can install itself in new containers.
- **Install anywhere:** a generated `curl` line, an Ansible role, `.deb` and `.rpm`
  packages, or Docker images, for x86_64 and arm64.
- **Tags and updates:** tag hosts and inventory records, filter and chart by tag, and
  update the packages of a whole tag from one page, security fixes first.
- **Your own charts:** pick a measure, some hosts and a look; `$host` and `$tag`
  variables at the top switch every chart at once.
- **Probes:** ping, website (with a text it must hold), TCP port, DNS, HTTPS certificate
  expiry, heartbeats that a backup or a cron job sends, and SNMP v1, v2c and v3 with
  presets for switches, servers, UPS, printers, Synology and MikroTik.
- **Alerts that stay quiet:** one alert when a server takes its guests down, a warning days
  before a disk is full, and hosts or probes kept out of alerts for an hour or a week.
- **Accounts and audit log:** administrators and read-only accounts, and a list of who
  changed what.
- **Status pages:** as many public pages as you like, built from Grafana-style panels,
  with your colours and logo. They show only what you pick, never addresses or targets,
  and each can be embedded in another site if you allow it.
- **Wall displays:** full-screen supervision boards for a screen in a room, up to 4K,
  with a private link and no account. Long lists page by themselves.
- **Notifications:** email, Discord, Matrix, Slack, Gotify, Ntfy, Telegram, Teams and
  more through Shoutrrr. Custom templates with emojis, a live preview that looks like
  the app receiving them, and grouping into daily, weekly or monthly digests.
- **VPN links:** agents report Tailscale, NetBird, WireGuard and other tunnels and alert
  when one drops. The manager keeps them on their page and on the network map.
- **Work:** tasks, interventions on devices, deployments and decision records, each with
  its page, in one table or as a board, a planning of what is due and a journal of what was done, with states, tags, due dates, checklists synced with Nextcloud, and progress
  overall and per tag.
- **Places and network map:** drag devices into racks, onto shelving units or desks,
  side by side, plug cables between ports, and draw your infrastructure (Internet,
  routers, switches, servers, VMs, VPS, cloud) with typed links (Ethernet, fibre, Wi-Fi,
  VLAN, VPN) and coloured zones.
- **English and French:** the interface follows the browser's language, or the one you pick.
- **Integrations:** Nextcloud tasks and calendar, EDF Tempo (RTE), Proxmox noVNC
  console, Meross power plugs, UPSes (Eaton, APC and others), Prometheus metrics for Grafana, an MCP server for AI
  assistants, and passkeys.
- **Update channels:** stable releases by default, or opt in to beta from the settings.
- **Your pages, your layout:** nearly every page is made of blocks. Slide them, hide
  them, choose up to four columns, on each device. Arrows do the same from the keyboard.
- **Logs you can read:** time, level, service and message, repeats folded, and a live
  view of any host that stores nothing and costs nothing when nobody watches.
- **Works on a phone:** every page is responsive and installable as a PWA. It refreshes
  when you come back to the tab and stops polling while hidden. A native iOS client, in
  SwiftUI with Liquid Glass, covers the monitor and the manager, with Home Screen
  widgets and an Apple Watch app: see [apple/README.md](apple/README.md).
- **Windows agent (beta):** a tray app that holds the agent's configuration and type,
  set from its menu. Metrics come in a later beta: see
  [agent.md](docs/agent.md#windows-beta).
- **Desktop app:** Windows, macOS and Linux (x86_64 and arm64) get one window for the monitor and the
  manager, the same menu bar on all three, a tray icon, start at login and native
  notifications. It shows the web interface itself: see [desktop.md](docs/desktop.md).
- **Long history, small database:** keep 30 to 365 days. Past a week, history is stored
  hour by hour, so a year takes about 3 MB per host.
- **Built-in or external database:** each server has its own built in, with nothing to
  install. Or pick the optional external `nyx-db` at first start, and the monitor and the
  manager use one set of accounts. See [database.md](docs/database.md).
- **Low disk writes:** live metrics stay in RAM. PocketBase gets one batch every five
  minutes, plus state changes when they happen.
- **Low memory:** about 10 MB for an idle server, plus 43 MB for PocketBase. With 200
  hosts, the monitor stays near 30 MB. See the
  [measurements](docs/architecture.md#measured-memory), taken on macOS so far.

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

These come from a real monitor and manager, filled with simulated agents and invented
hosts. Select an image to see it at full size.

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
| **Public status page** | **Page editor** |
| <a href="docs/images/status-page.png"><img src="docs/images/status-page.png" alt="Status page with 30 days of uptime"></a> | <a href="docs/images/page-editor.png"><img src="docs/images/page-editor.png" alt="Editor of a wall display"></a> |

### Notification templates

Each channel has its own title and body template, with a live preview. See
[notifications](docs/notifications.md).

![Editing a notification channel next to its preview](docs/images/notifications.png)

### Manager

| **Overview** | **IPAM**, with conflicts and routing simulation |
| --- | --- |
| <a href="docs/images/manager-overview.png"><img src="docs/images/manager-overview.png" alt="Manager overview"></a> | <a href="docs/images/ipam.png"><img src="docs/images/ipam.png" alt="IPAM page"></a> |
| **Network map** | **Hardware inventory** |
| <a href="docs/images/network-map.png"><img src="docs/images/network-map.png" alt="Network map and export formats"></a> | <a href="docs/images/hardware.png"><img src="docs/images/hardware.png" alt="Hardware inventory"></a> |

### On a phone

Both interfaces work as installable web apps.

<p>
  <img src="docs/images/phone-overview.png" width="240" alt="Overview on a phone">
  <img src="docs/images/phone-host.png" width="240" alt="Host detail on a phone">
  <img src="docs/images/phone-alerts.png" width="240" alt="Alerts on a phone">
</p>

## Documentation

- [Getting started](docs/getting-started.md): from nothing to your first alert
- [Architecture](docs/architecture.md): how the parts fit, and why it stays light
- [Deployment](docs/deployment.md): Docker, packages, HTTPS, linking, upgrades
- [Cloudflare relay](docs/cloudflare.md): reach Nyx from anywhere through a Worker that only sees ciphertext, with uptime checks from the edge
- [Configuration](docs/configuration.md): every environment variable
- [Database](docs/database.md): the built-in one, and the optional external `nyx-db`
- [Agent](docs/agent.md): install methods, host types, Ansible, Windows (beta), what is collected
- [Monitoring](docs/monitoring.md): probes, SNMP, alerts
- [Status pages](docs/status-pages.md): public pages and wall displays
- [Manager](docs/manager.md): inventory, IPAM, map, work
- [Notifications](docs/notifications.md): channels, rules, templates
- [Desktop app](docs/desktop.md): Windows, macOS and Linux, with native notifications
- [Integrations](docs/integrations.md): Nextcloud, Tempo, Proxmox, Meross, UPS, Home Assistant, MCP, passkeys
- [Home Assistant](docs/home-assistant.md): send any power plug Home Assistant knows to Nyx
- [Grafana](docs/grafana.md): dashboards in five minutes, and every metric Nyx exposes
- [Security](docs/security.md): trust model and hardening
- [Troubleshooting](docs/troubleshooting.md)
- [HTTP API](docs/api.md) and [data model](docs/data-model.md): reference
- [Development](docs/development.md): building and testing
- [Contributing](CONTRIBUTING.md) and [changelog](CHANGELOG.md)
- [Third-party software](THIRD-PARTY.md)

## Licence

Copyright (C) 2026 the Nyx contributors.

This program is free software: you can redistribute it and/or modify it under the terms
of the GNU General Public License as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version. It is distributed
without any warranty. See [LICENSE](LICENSE), and [THIRD-PARTY.md](THIRD-PARTY.md) for
the licences of the components.
