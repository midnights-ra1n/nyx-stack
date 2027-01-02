# Changelog

What users notice in each stable release. Files and betas are on the
[releases page](https://github.com/midnights-ra1n/nyx-stack/releases).

## Unreleased

### Security

- **The agent no longer runs as root.** What talks to the network now has a user of its own without any
  right; a small second service does what needs root, and never touches the network. Agents move by
  themselves with their update. See [Rights on the host](docs/agent.md#rights-on-the-host).
- **A sudo password for what matters**: system updates, clean-up, firewall, package sources and
  services ask for an account of the host that may use sudo. It is encrypted in your browser for that
  host alone; Nyx cannot read it and stores it nowhere. The first time, you compare the key of the
  host. Update the monitor before the agents. It takes HTTPS. Without it, or for
  **Install system updates automatically**, run `sudo nyx-agent allow update_system` on the host.
- **Agent updates** must be signed by a Nyx release, and never go back to an older version. If you build
  Nyx yourself, run `sudo nyx-agent allow unsigned_agent` on your hosts.
- **Shared database**: anyone who could reach the port of `nyx-db` could make an account there,
  an administrator of Nyx. Only the servers can now. If you use a shared database, update, then check
  **Settings, Security, Accounts** for accounts you do not know. The database inside each server was
  never reachable.
- **Read-only accounts and API tokens** could work out the keys of agents, the addresses of
  heartbeats and the tokens of pipelines, one letter at a time, with a comment in the filter of a
  list. If you gave any to someone you do not trust, delete your hosts and add them again, which
  gives them new keys, and replace those tokens.
- **First start**: a request held back until after you made your account could add a second
  administrator. Check your accounts if the port was open to others at that moment.
- **Notifications**: a mail showed the HTML a host put in the name of a service. The error of a failed
  delivery no longer holds the address of the webhook, and read-only accounts no longer see it.
- **MCP server**: guests kept from assistants no longer show in the details of their Proxmox host.
- **PocketBase** 0.44, which fixes a security issue in how it handles files.
- **Grafana profile** of the Docker setup: Grafana 13.4.1 and VictoriaMetrics 1.159, as the versions
  it named had known flaws. Download `compose.yaml` again to get them, and back up the `grafana-data`
  volume first: Grafana cannot go back to an older version.

### Changed

- **Icons**: the monitor, the manager and the desktop app now use the rounded icons of Hugeicons.
- **Digests and automatic backups** set at an hour the clocks skip in spring now go out an hour later
  that day, instead of not at all.
- **Probes** take less memory while they check: each one, of any kind, carried the buffers of SNMP.
- **Storage**: file systems are grouped by server, guests under their Proxmox host, with a
  search, a sort and a filter for those filling up. Boot partitions are folded, and a state
  shows only when something is wrong.

### Added

- **Fans**, the wear of soldered flash (eMMC) and Intel's discrete graphics cards on the page of a
  host, from Beszel's agent.
- **Gantt** in the manager: tasks, interventions, deployments and decisions along time, by day,
  week, month or quarter, with the phases you give them. Drag a bar to move or stretch it.
- **Agent for Home Assistant OS**, as an app (add-on): the machine, its apps with what they
  use, the updates on offer, and the warnings and errors of Home Assistant. **Add host** has
  a tab with the repository and the settings to paste.
- **Categories for the work** in the manager: sort tasks, interventions, deployments and
  decisions into categories of your own, with a colour. The page shows what is left and late in
  each, and filters, groups and changes many at once.
- **Where each probe runs**, in a monitoring cluster: from the VPS, from a node at home, or from
  one then the other. Response times only come from the first, so the chart never mixes two
  sites. Works for ping, websites, DNS, ports, certificates and SNMP.
- **A monitor that takes over**, in a monitoring cluster: with the main one on a VPS and a
  stand-in at home, the one at home keeps a copy, and takes agents, history and alerts over
  when the other is out of reach. What it recorded goes back once the main one answers. Update the
  agents first; see [A stand-in](docs/monitoring.md#a-stand-in).
- **Look and menu**, in the monitor and the manager: light, black and other themes, accent colour,
  size of the text, compact tables, first page, order of the menu, hidden entries, phone tabs, and a
  name for your install. Kept on each device, or shared with all of them.
- **A read-only copy of the manager** on another machine, brought up to date every 15 minutes, which
  can take its place by hand. See [the docs](docs/deployment.md#a-read-only-copy-of-the-manager).
- **A code at sign-in** from an authenticator app, with recovery codes. It works without HTTPS,
  unlike passkeys. See [the docs](docs/security.md#code-at-sign-in).
- **Take care of an alert**: say you are on it, with a note. The others see it, and the alert leaves
  the count in the menu.
- **A second call when nobody reacts**: a notification rule can tell another channel of the alerts
  nobody took care of after some minutes, and say it again until someone does.
- **Planned maintenance**: hosts, tags and probes that raise no alert at set times, once or every
  day, week or month.
- **What is reached through what**: when a switch or a router fails, it alerts alone, and names the
  probes and hosts behind it.
- **Scheduled scans** of your subnets in the IPAM, with a notification when a device nobody recorded
  shows up.
- **DHCP leases in the IPAM**, from OPNsense, Pi-hole or Kea: addresses, MAC addresses and names kept
  up to date, and a word when a new device joins.
- **Runbooks in alerts**: with a linked manager, an alert names the runbooks of its machine, in the
  page and in notifications.
- **Cost per machine** in the manager: electricity of its plug, subscriptions, and its price spread
  over the years, per month and per year.
- **Automatic backups** of each server to a folder, S3 storage or Nextcloud, at the hour you choose,
  with a notification when one fails.
- **Weekly and monthly reports** on the monitor: availability, incidents, energy, traffic and
  every host and probe, next to the period before. A notification rule can send them.
- **MCP server**: twice as many tools on the monitor (history of hosts and probes, past alerts,
  containers, updates, storage, logs, power) and, on the manager, a search, everything known of
  one device and all the work in one list. Answers are shorter, and ready-made prompts such as
  a health check show in the assistant's menu.

## 1.5.3 (2026-12-19)

### Changed

- **Alert settings like Beszel's**: one list for all hosts, and one per host, where each alert
  has a switch, its levels and the minutes it is averaged over. New alerts: CPU waiting for
  disks, CPU taken by the hypervisor, inodes, network, GPU, load over 1, 5 and 15 minutes, and
  battery. They are off until you turn them on, and your settings stay.
- **Electricity cost calculator**, on the power and costs pages: type watts and read the cost
  live, per hour, day, week, month and year, at your contract's prices. With EDF Tempo, it
  gives the cost on each colour of day, in peak and off-peak hours.
- **More detailed charts**: point at one to read every value at that instant, on all the charts
  of the host at once; drag to zoom. Axes fit the values, times fall on round hours, silences
  stay gaps, and alert levels are drawn.
- **More history per host**, as in Beszel: load average, swap, disk traffic, CPU waiting, each
  temperature sensor, TCP connections, graphics cards, battery, and the CPU and memory of each
  container. The host's page also names its processor.
- **Alert thresholds**: CPU, memory, swap, disk space and temperature each have their own
  warning and critical level, for all hosts and for one host, in a single table. New defaults
  raise fewer needless alerts (85/95 % for CPU and memory, 80/90 % for disks, instead of
  75/90 % for all); a pair you had changed still applies. Memory warns on its five-minute
  average, and a busy moment of the CPU no longer turns a host amber. Impossible pairs, such
  as a warning above its critical level, are refused.
- **A calmer, more classic interface** in both apps: tighter corners, one style for buttons
  and pickers, table headers that stand out, slimmer status banner, and figures coloured only
  when they need a look. The settings menu looks like the main one.
- **Pages load about three times lighter**: the servers send their code compressed (350 KB
  instead of 1.1 MB), compressed once at build time, so at no CPU cost.
- **The agent is rewritten in Go** and no longer makes systemd work every minute: it used to
  ask for the full details of every service, which showed as CPU use of `systemd` and of the
  agent on hosts with many services. It now asks only about services that changed, and reads
  CPU and memory from the kernel. Docker containers and watched Proxmox containers are read the
  same light way, without one request per container or a `pvesh` every 30 seconds. Settings,
  commands and the monitor stay the same, and agents update by themselves. On a
  test server with 195 services, the agent and systemd together went from 930 to 316 ms of
  CPU per minute. The agent takes about 7 MB of memory instead of 1, and 8 MB on disk
  instead of 1.4. Agents in Rust move to it by themselves, with the same service and settings.

### Added

- **Apps**: the monitor reads AdGuard Home, Pi-hole 6, Technitium DNS, Sonarr, Radarr,
  Lidarr, Prowlarr, Jellyfin, Plex, Immich, Nextcloud, Paperless-ngx, Proxmox Backup
  Server, Healthchecks and Tailscale through their API, plus any Prometheus exporter
  (Uptime Kuma, Traefik, Caddy, CrowdSec, Home Assistant...) and any JSON API. Set up in
  Settings → Integrations → Apps, served at `/metrics` with a new **DNS and apps** section
  of the Grafana dashboard.
- **NextDNS in Grafana**: queries, blocked queries and the most blocked domains of the
  last 24 hours.

### Fixed

- A database that did not answer during the hourly cleanup could make the manager delete files
  attached to records that still exist. It now deletes a file only when its record is gone.
- Cards of the overviews say why they could not load, instead of "No host yet." or grey bars
  that never end.
- **Overviews**: figures that are still loading or cannot be read show a dash, not a green
  state or a zero. The summary, alerts, probes, containers, pipelines and power cards say
  why when their data cannot be read.
- The "Open" button of the manager's iPhone banner is readable (dark text on orange).

### Security

- **A read-only account or API token could read records outside its role**, credentials
  included, by shaping a record's address. If you gave one to somebody you do not fully trust,
  update, then change the passwords and tokens kept in Nyx and reinstall the agents' keys.
- **The monitor signs its answers to agents.** Over plain HTTP, someone on the network could
  have slipped a command into one. An agent now takes none without the signature.
- Changing a password signs out the account's other browsers at once, instead of 7 days later
  at most.
- **A shared link gives only what its page shows.** Its answer also held fields the page left
  out, such as the IP address of a VM or the SIP server of a phone.
- An agent refuses an update signed more than five minutes away from its request: over plain
  HTTP, an older agent could have been sent in place of the new one.
- The agent's installer is no longer copied to `/tmp` of a Proxmox container, where one of the
  container's users could have prepared a file of that name.
- The agent is built with Go 1.27.5, and the Go programs with it, for the flaws fixed there.
- Many sign-in attempts sent at the same moment no longer get past the limit of five.
- A change sent by another app of the same domain is refused, even with the session cookie.
- The monitor, manager and database **Docker images no longer contain BusyBox** (they
  start from `scratch`), so CVE-2026-38753, -38754 and -38755 do not apply to them.

## 1.5.2 (2026-12-15)

### Added

- **Grafana**: many more metrics (load, interfaces, disk activity, pools, ZFS, TrueNAS,
  services, container updates, 7-day availability) and a fuller bundled dashboard. A
  `nyx_power_energy_wh_total` counter per plug gives exact energy with `increase()`.
- **TrueNAS SCALE**: the agent installs there and reports its alerts, replication,
  snapshot and cloud sync tasks, and TrueNAS updates.
- **Proxmox OCI containers** (Proxmox VE 9.1+) can be updated to a newer image from the
  host page, keeping their settings, network and mount points.
- **Monitoring cluster (beta)**: other monitors, at other sites, run the probes too, so a
  probe down from one site only does not alert.
- One **power page** for the monitor and the manager: live draw, kWh and cost per period,
  Tempo, hour and day bars, daily history.

### Changed

- Metrics are live by default: agents report every 15 s and the bundled Grafana scrapes
  every 15 s. The 60 s pace while nobody looks is an option (Settings, Monitoring).
- SNMP passwords and communities are stored encrypted, with a key kept out of the
  database (`secret.key` in the data folder: keep it with your backups). The SNMP form
  asks only for a user and passwords; the algorithm is found automatically.
- RAM and disk space read as `free` and `df` count them: ZFS ARC is free memory, and the
  blocks reserved for root no longer count as used.
- The Grafana dashboard shows rates in binary units (MiB/s), as Nyx and `df -h` do.

### Fixed

- Idle VMs no longer show 2 to 3 % CPU: hypervisor steal is left out.
- The update bar no longer flickers, and the cost history keeps counting on a page left open.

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
