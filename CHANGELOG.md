# Changelog

What users notice in each stable release. Files and betas are on the
[releases page](https://github.com/midnights-ra1n/nyx-stack/releases).

## 1.5.1 (2026-12-12)

### Changed

- The cost history details each day.
- The restart panel folds away, and hosts are ordered by VMID, then by name.

### Fixed

- **Save rules** on a host's firewall failed with `JSON.parse: unexpected character`.
- An error the server answers in plain text shows as itself, not as a JSON error.

## 1.5.0 (2026-12-11)

**Coming from 1.4.2 or older, packages only:** the **Update** button of these versions cannot
install this one, as the server packages became one. Run the
[installer](docs/deployment.md#coming-from-142-or-older) once. It saves the databases, and
keeps data and settings. Docker installs and agents have nothing to do.

### Added

- Interactive installer for the servers, which ends with the address to open.
- Read-only accounts, and an audit log of every change and sign-in.
- Probes: TCP port, a text that a website must hold, and heartbeats for backups and cron jobs.
  A heartbeat can fill the date of the last backup in the manager.
- Pools (ZFS, mdadm, Btrfs), and NVIDIA and AMD graphics cards.
- [UPSes](docs/integrations.md#ups-eaton-apc-and-others): Eaton, APC and others, on a host through
  NUT or apcupsd, or on the network through NUT, apcupsd or their SNMP card. NUT is read over TLS
  when the server offers it. Nyx can shut hosts down before the battery is empty, off by default.
- A warning when a disk will be full within 7 days.
- Newer versions of the images that containers run. Off by default.
- Hosts and probes kept out of alerts for a chosen time.
- Releases are signed, and the servers refuse one that is not.
- Power over time: the draw of the plugs as lines, from an hour to a year, on **Power use**, on the
  overview's card and as rows for your own charts.
- More cards on both overviews, each shown once it has something to say. New ones: busiest hosts and
  network traffic.
- **Add a card** opens a searchable gallery: finished cards added with a click, and every data source
  with a first chart of it. Dashboards have an **Energy** tab to add.
- The monitoring map shows more on each card: bars for CPU, memory and disk, the latest checks of a
  probe, and what is wrong. Hovering adds network, containers, uptime, updates and system.
- **Blink on trouble** in the monitoring: cards of the map and the state of hosts in lists blink,
  faster when critical. It can be turned off at the top of the map.
- Ignore log lines: everything a service says, or only the messages that contain a text, on every host
  or on one. The rules are listed on the Logs page, where they can be removed.
- Package sources, on Debian, Ubuntu and RHEL alike: switch a repository off and on, edit it, remove it,
  or add one by pasting the line of its documentation and its key.

### Changed

- A usage or temperature alert closes after five minutes under its threshold. It used to wait
  for three points under it, so 74.6 % kept a 75 % alert open for as long as it lasted.
- One alert, not one per guest, when a server goes down with its guests.
- A release holds about 25 files instead of 50: the server, the agent, the desktop app and the
  Home Assistant integration. `nyx-server` replaces `nyx-base`, `nyx-monitor`, `nyx-manager`
  and `nyx-db`. One macOS app serves Apple silicon and Intel, and `nyx-mcp` comes with the
  desktop app.
- **Package sources** is the same on Debian 12 (`sources.list`) and Debian 13 (`debian.sources`, with or
  without the mirror lists of cloud images): mirror, updates, backports and components as switches.
- The Logs page groups lines by day, charts them over time, and filters on a click.
- Wide screens, on the manager too: record forms, prices, costs, the journal and the settings use
  several columns, and the calendar fills the height.
- Docker images are based on Alpine 3.25.
- Teams channels take the webhook URL of a Power Automate workflow. Microsoft retired the
  `webhook.office.com` addresses, and channels that still use one now report an error.
- From Shoutrrr 0.26: `@everyone` in a Discord template no longer pings anyone, and Gotify needs an
  application token, not a client one.
- A custom template that prints a whole list, such as `{{ hosts }}`, shows it in single quotes.
- The servers no longer contain OpenSSL: passkeys work without it.
- The monitoring map is shorter: many guests or probes side by side take two columns. On a phone it
  opens on the tree.
- Wide screens: pages of cards get more columns, four on 3440 x 1440. A page you arranged keeps your
  columns: **Customize, Reset this page** gives it the new layout.
- More room inside and between cards, tables and lists.

### Fixed

- Dragging a device past the edge of the network map zoomed the map out and threw the device far
  away, sometimes leaving an empty map. The view now holds still, and devices already lost come
  back near the others.
- A chart's highest point could be cut off at the top.
- Searches on maps and in the gallery ignore accents.
- The bottom bar of the manager's network map was cut off by the edge of the screen.
- Changes of package sources never reached the host. Update the agents along with the monitor.
- The Debian mirror could show, and change, the address of a third party such as Tailscale.

### Removed

- The desktop app's `.msi`, Arch package and NixOS expression: see
  [desktop.md](docs/desktop.md#install) for what to take instead.

### Security

- Dependencies with known vulnerabilities updated (`serde_json`, `url`, `cookie`,
  `gorilla/websocket`), and looked for on every change and every week.
- `nyx-notify` was built with a Go release that has known flaws; builds now take the latest fixes.

## 1.4.2 (2026-12-09)

CVEs fixed by pending updates and how urgent a restart is, phone systems, live power, Liquid
Glass on macOS, configurable update checks.

## 1.4.1 (2026-12-06)

Desktop app for Windows, macOS and Linux.

## 1.4.0 (2026-12-04)

Home Assistant integration, live network map, new updates page, EDF Tempo costs, iOS app.

## 1.3.0 (2026-12-03)

A larger manager: cabling, DNS, licences, backups, costs, labels, CSV import, relations, files,
shared links, decisions, runbooks, planning and journal.

## 1.2.0 (2026-11-29)

The agent installs itself in new Proxmox containers.

## 1.1.0 (2026-11-27)

Updates check first, save the databases and show each step. Interventions, tabbed dashboards
and per-host alerting.

## 1.0.0 (2026-11-26)

First stable release.
