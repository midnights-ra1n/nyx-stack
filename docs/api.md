# HTTP API

The web UI uses this API, and so can your scripts and apps, with a personal API token.
It is not versioned yet, so expect changes before 2.0. AI assistants have the read-only
[MCP server](integrations.md#mcp-server).

Answers are JSON. Errors look like `{"error": "message"}`.

A machine-readable description, in OpenAPI 3.1, is served by both servers at
`/api/openapi.json`, with no sign-in. It is built from this page by `node dev/openapi.mjs`:
load it in any OpenAPI viewer or client generator.

## From another app

1. In **Settings → Security → API tokens**, name a token, choose **Read only** or
   **Read and write**, and when it expires. Copy it: it is shown once.
2. Send it with every call:

   ```sh
   curl -H "Authorization: Bearer nyx_…" https://monitor.example.com/api/overview
   ```

A token acts as your account, with these limits:

- **Read only** tokens may only `GET`. Anything else answers `403`.
- A token of a [read-only account](security.md#accounts) can only read, whatever its scope.
- No token reaches what is marked **Browser** below: settings, backups, the agents' install
  lines and keys, the password, passkeys, and the MCP, link, metrics, Home Assistant and
  API tokens. A token cannot make itself another one.
- Each server has its own tokens, unless they share one database.
- Only a SHA-256 of each token is stored. Revoking one takes effect at once. Its last use
  is recorded, at most once an hour, to keep disk writes low.
- Over plain HTTP, anyone on the network can read a token. Use HTTPS (see
  [deployment.md](deployment.md)) before giving one to another app.

A path under `/api/` or `/agent/` that the server does not know answers `404` with
`{"error": "not found"}`, so a client can tell a server too old for a route. Up to 1.4.0
it answered with the web interface's page instead.

The servers send no CORS headers, so a web page from another site cannot call them:
use a token from a server, a script or an app.

| Access | Meaning |
| --- | --- |
| Public | No authentication |
| Session | Signed-in session cookie, or an API token (read-only tokens: `GET` only) |
| Browser | Signed-in session cookie only: API tokens are refused, and read-only accounts too, except for what is their own (password, passkeys, API tokens) and the settings that hold no secret |
| Agent | Signed by the host's key: see [security.md](security.md#agent-traffic) |
| Link | `Authorization: Bearer <link token>` |
| Token | MCP token |
| Key | Published, with an `X-Nyx-Page-Key` header for wall displays |
| …, sealed | Between two Nyx servers only: the call is signed, and it and its answer are encrypted, with a key made from the token. See [security.md](security.md#stand-in-monitors) |

## Both servers

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | Liveness |
| GET | `/api/auth/status` | Public | Session state, signed-in email and `role` (`admin` or `viewer`), whether HTTPS, passkeys and a shared database are on |
| POST | `/api/auth/setup` | Public | Create the first account, once: `{"email", "password", "backup"?}`, where `backup` is a file from `/api/backup` to restore first |
| POST | `/api/auth/login` | Public | Sign in, rate limited: `{"email", "password", "code"?}`. Answers 428 when the password is right and the account asks for a [code](security.md#code-at-sign-in) |
| POST | `/api/auth/logout` | Session | Sign out |
| POST | `/api/auth/password` | Browser | Change the password: `{"current", "password"}`, rate limited |
| POST | `/api/auth/passkey/login/start`, `/finish` | Public | Passkey sign-in |
| POST | `/api/auth/passkey/register/start`, `/finish` | Browser | Add a passkey |
| GET | `/api/auth/totp` | Browser | Your code at sign-in: `on`, and the number of `recovery` codes left |
| POST | `/api/auth/totp/start` | Browser | A new key, asked with your `{"password"}`, rate limited: `secret`, and `svg`, its QR code. Nothing changes until it is confirmed |
| POST | `/api/auth/totp/confirm` | Browser | Turn it on with a first `{"code"}`. Returns the recovery `codes`, shown this once |
| POST | `/api/auth/totp/off` | Browser | Turn it off: `{"password"}`, rate limited |
| GET | `/api/auth/passkeys` | Browser | List passkeys |
| DELETE | `/api/auth/passkeys/{id}` | Browser | Remove a passkey |
| GET | `/api/tokens` | Browser | Your API tokens: `id`, `name`, `hint` (first and last characters), `scope`, `expires`, `last_used`, `created` |
| POST | `/api/tokens` | Browser | Create one: `{"name", "scope": "read"\|"write", "days"}`, `days` from 1 to 3650, or 0 for never. Returns it with `token`, shown this once |
| DELETE | `/api/tokens/{id}` | Browser | Revoke a token |
| GET | `/api/accounts` | Browser | The accounts: `id`, `email`, `role`, `totp` when it asks for a code, and `me` for yours |
| POST | `/api/accounts` | Browser | Add one: `{"email", "password", "role": "admin"\|"viewer"}`, 10 characters at least for the password |
| PATCH | `/api/accounts/{id}` | Browser | Change the `role`, set a new `password` or stop asking for a code (`"totp": false`) for someone else. Refused on your own account |
| DELETE | `/api/accounts/{id}` | Browser | Remove an account, its passkeys and its API tokens. Refused on your own |
| GET | `/api/audit?page=` | Browser | The [audit log](security.md#audit-log), newest first, 100 per page: `{"items": [{"id", "created", "who", "via", "action", "target", "detail"}], "totalItems"}`. `via` is `web` or `token`, `action` the method and route |
| GET | `/api/openapi.json` | Public | This API in OpenAPI 3.1 |
| GET, POST | `/api/c/{coll}` | Session | List or create records |
| GET, PATCH, DELETE | `/api/c/{coll}/{id}` | Session | Read, change or delete a record |
| GET | `/api/c/{coll}/{id}/history` | Session | Changes of a record, newest first (hardware and virtual assets) |
| GET, PUT | `/api/settings/{key}` | Browser | Read or write an allowed setting. The overview's tabs and cards are kept as `{"tabs": [{"id", "name", "icon"}], "widgets": [{"id", "type", "title", "tab", "chart"}]}`, under `dashboard` on the manager and `monitor_dashboard` on the monitor, since both can share one database On the monitor, `log_ignore` is `{"rules": [{"service", "host", "text"}]}`, the log lines to leave out: an empty `host` (an id) or `service` means any, an empty `text` every line |
| POST | `/api/notify/preview` | Session | Render sample events: `{"design"}` (a visual layout) or `{"title_tpl", "body_tpl"}`, with `"html"` and `"lang"` (`en` or `fr`). Returns the `title`, the `head`, `cards` and `tail` of the body, its `plain` text, the HTML `email` when `html` is set, and the `title_tpl` and `body_tpl` used |
| POST | `/api/notify/translate` | Session | Event and alert texts in a language: `{"lang": "fr", "texts": [...]}` (at most 200, of 2000 bytes each). Returns `{"texts"}` in the same order; a text no pattern fits comes back as it is |
| POST | `/api/notify/test/{id}` | Session | Send a test through a channel |
| GET | `/api/system/version` | Session | Version and install type |
| POST | `/api/system/check` | Session | Ask GitHub for the latest release, on the chosen channel |
| POST | `/api/system/update` | Session | Request a package upgrade, once the database answers. Returns `requested`, the server time of the request |
| GET | `/api/system/update` | Session | `version`, and the `steps` of the last upgrade: `time`, `state` (`run`, `ok`, `fail`), `text` |
| GET, PUT | `/api/interface` | Session, Browser to change | The [look](monitoring.md#look-and-menu) shared with every device: `theme`, `accent`, `size`, `compact`, `still`, `start`, `hidden`, `order`, `tabs`, `name`. All are optional |
| GET | `/api/backup?history=true` | Browser | Download a full backup, with the metrics history when asked |
| GET, PUT | `/api/backup/auto` | Browser | [Automatic backups](deployment.md#automatic-backups): `enabled`, `schedule` (`daily`, `weekly`, `monthly`), `hour`, `day`, `keep`, `history`, `target` (`folder`, `s3`, `webdav`) and its fields. GET adds `state`: `last`, `tried`, `file`, `size`, `error`. Secrets read as `********` |
| POST | `/api/backup/auto/run` | Browser | Make one now, and answer once it is put away |
| POST | `/api/mcp/tokens` | Browser | Create an MCP token |
| POST | `/mcp`, `/mcp/{token}` | Token, HTTPS | MCP endpoint |

`/api/c/{coll}` reaches an allow-list of collections per server, and hides secret fields.
API tokens cannot reach `mcp_tokens` through it.
It accepts `sort`, `filter`, `page` and `perPage`.

Settings: `thresholds` (what every host alerts on: `checks`, the list of `PATCH /api/hosts/{id}`; `cpu_warn`, `cpu_crit` and `cpu_min`, the minutes it is averaged over from 1 to 60, and the same for `mem`, `swap`, `disk`, `temp`, `iowait`, `steal`, `inodes`, `net` in MB/s, `load1`, `load5`, `load15`, `gpu` and `battery`, whose critical level is the lower one; `offline_min`; 0 or left out is the default. `"overwrite": true`, not kept, drops what hosts set for themselves), `maintenance` (with `retention_days`, `agent_beta` and `image_updates`), `tempo`, `meross`, `ups` (`{"units": [{"name", "kind": "nut"|"apcupsd"|"snmp", "address", "snmp"?, "cert"?}], "shutdown": [{"ups", "host"?, "charge", "minutes", "hosts": [{"id", "last"?}]}]}`),
`proxmox` and `updates` on the monitor. `link`, `nextcloud`, `proxmox`, `updates` and
`reminders` (`task_days`, `warranty_days`) on the manager. `updates` holds `{"beta": true}` to include beta versions.

## Monitor

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/overview` | Session | Fleet summary: hosts online, alerts, those someone takes care of (`alerts_acked`), `hosts_to_update`, `hosts_updating` (updates still running), containers, average load |
| GET, POST | `/api/hosts` | Session | List hosts, or add one with `name`, `kind` (`vm`, `lxc`, `physical`, `proxmox` or `vps`; send `vm` to let the agent find it), `parent` and `ct_autoinstall`. `parent` must be a physical or Proxmox host, and a name can only be used once. Each host carries its `vpn` tunnels |
| GET, DELETE | `/api/hosts/{id}` | Session | Host details, or delete it. Its LXC containers go with it, other children stay at the top level |
| PATCH | `/api/hosts/{id}` | Session | `{"name": "NAS"}` renames the host in Nyx, not on the machine; names are unique, ignoring case. `{"muted": true}` keeps the host out of alerts and notifications and closes its open alerts quietly, `false` brings it back; with `"muted_until": 1796900000` (epoch seconds), it comes back by itself then. `{"tags": ["lab", "prod"]}` replaces its tags. `{"mcp_hidden": true}` leaves it out of the MCP server's answers. `{"parent": "ID"}` files it under that physical or Proxmox host, `""` at the top level; a container cannot move. `{"oci_image": "docker.io/library/nginx:latest"}` names the image a Proxmox OCI container follows, `""` none. `{"sudo_key": "04…"}` trusts the key the host gives now (`sudo.offered`) for sudo passwords; `sudo.key` is empty until then, and an API token gets 403. `{"alerting": {"checks": ["offline", "cpu", "disk"], "disk_warn": 85, "disk_crit": 95, "offline_min": 10, "ignore": ["/boot/efi"]}}` sets what it alerts on: `checks` among `offline`, `cpu`, `mem`, `swap`, `disk`, `temp`, `iowait`, `steal`, `inodes`, `net`, `load1`, `load5`, `load15`, `gpu`, `battery`, `smart` (disks and pools), `ups`, `services`, `containers`, `vpn`, `updates` and `reboot` (`null` or left out, those of the `thresholds` setting), levels and minutes (`cpu_min`) at 0 keep the global ones, `offline_min` delays the offline alert and `ignore` names mount points, disks, services, containers or VPN interfaces never alerted on. Alerts it no longer wants close quietly. Any field can be left out |
| GET | `/api/hosts/{id}/install` | Browser | Generated install line, Ansible variables, and `token`, `key`, `kind`, `ct_autoinstall`, `dns` and `relay_key` on their own for an agent set up by hand. `?url=` sets the address the host reaches the monitor at, by default `NYX_PUBLIC_URL` |
| POST | `/api/hosts/{id}/command` | Session | Queue a command for the agent. `{"action": "service", "op": "start\|stop\|restart\|logs\|status\|cat", "name": "nginx"}` acts on a systemd service; the agent refuses to stop itself. A host whose JSON lists the action in `sudo.asks` takes a `sudo` field: a name, a password and the action, sealed for `sudo.key` as `web/src/monitor/sudo.ts` does. Without it, 400 |
| GET | `/api/results` | Session | The latest 200 command results of every host |
| GET | `/api/hosts/{id}/logs/live` | Session | Live log lines after `?after=<seq>`, with the new `seq` and whether the agent is `connected`. Each request keeps the live view running for 15 seconds |
| GET | `/api/series` | Session | History of a host with `?host=`: `t`, `cpu`, `mem`, `disk` (fullest), `temp`, `rx`, `tx`. With `?hosts=a,b,c`, up to 24 hosts at once, keyed by id. Without either, the fleet average of CPU and memory. `?range=1h\|24h\|7d\|30d\|90d\|180d\|365d` |
| GET | `/api/hosts/{id}/details` | Session | History of what a host reports besides the measures of `/api/series`, by key, each a list of `[t, value]`: `load1`, `load5`, `load15`, `iowait`, `steal`, `swap`, `read` and `write` (disks, bytes per second), `tcp`, `tcp_closing`, `battery`, `temp:<sensor>`, `gpu:<card>`, `ctcpu:<container>` and `ctmem:<container>` (bytes). The same `?range=`; containers go back 7 days |
| GET | `/api/map` | Session | Nodes of the [map](monitoring.md#map): name, state, type, parent, saved place, details and link. Places are the `map_layout` setting |
| GET | `/api/containers` | Session | Docker containers across hosts |
| GET | `/api/services` | Session | systemd services across hosts, each with `host` and `host_id` |
| GET | `/api/storage` | Session | Disks and SMART across hosts |
| GET | `/api/logs` | Session | Recent log lines, `?host=&q=`, as `{"host", "host_id", "line"}`. A line reads `<epoch> <<priority>> <service>: <message>`. Lines a rule of the `log_ignore` setting hides are left out; `&ignored=true` adds them, marked `"ignored": true` |
| GET | `/api/probes` | Session | Probes and latest results, with `uptime_90d`, `muted` and `mcp_hidden`. `type` is `ping`, `http`, `tcp`, `dns`, `cert`, `snmp` or `push`. A probe record's `muted` keeps it out of alerts while it runs; `mcp_hidden` keeps it out of the MCP server's answers |
| GET, POST | `/api/push/{token}` | Public | Call of a [heartbeat probe](monitoring.md#heartbeats): the job is done. The token in the address is the only key |
| POST, DELETE | `/api/alerts/{id}/ack` | Session | [Take care](monitoring.md#taking-care-of-an-alert) of an open alert, with an optional `{"note"}`, or hand it back. 400 once it is over |
| GET | `/api/alerts/runbooks` | Session | The manager's runbooks for the open alerts, by alert id: `{"ID": [{"title", "url"}]}` |
| GET | `/api/maintenance` | Session | [Planned maintenance](monitoring.md#planned-maintenance), with `until` when one is under way and the `next` start, in Unix seconds. Edit it through `/api/c/maintenance_windows`; a GET here applies a change at once, else it takes up to a minute |
| GET, POST | `/api/push/{token}/fail` | Public | The same job failed: alerts at once |
| POST | `/api/probes/reload` | Session | Apply probe changes now |
| GET | `/api/reports` | Session | [Reports](monitoring.md#reports) written so far, latest first: `[{"kind", "start"}]`, `kind` being `week` or `month` and `start` its first day |
| GET | `/api/reports/{kind}/{start}` | Session | One report: `{"kind", "start", "end", "complete", "now", "before", "before_start", "before_end"}`. `start` may be `current` for the period under way, `null` when nothing was measured in it. `now` and `before` hold `hosts_availability` and `probes_availability` (percent), `incidents` (`count`, `crit`, `seconds`, `longest`, `recurring`), `kwh`, `rx`, `tx` (bytes), and `hosts` and `probes` by id |
| GET | `/api/pipelines` | Session | Followed pipelines and the state of their latest run |
| POST | `/api/pipelines/refresh` | Session | Ask the forges now (after adding or editing a pipeline) |
| GET | `/api/probes/{id}/series` | Session | Latency or SNMP history, `?metric=&range=` |
| GET | `/api/integrations/tempo` | Session | EDF Tempo days |
| POST | `/api/integrations/tempo/calendar` | Session | Send the season's Tempo days to the Nextcloud calendar. Returns `{"sent": n}` |
| GET | `/api/updates` | Session | Pending packages of each host: `[{"id", "name", "packages": [{"name", "version", "security", "cves", "severity"}]}]`. `cves` (the CVE ids the update fixes) and `severity` (`critical`, `high`, `medium` or `low`) are left out when unknown |
| GET | `/api/cves` | Session | The severity and CVSS score of every CVE the monitor has read: `{"CVE-…": {"severity", "score"}}`, `severity` as the NVD writes it (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`). See [CVEs](monitoring.md#cves) |
| GET | `/api/cve/{id}` | Session | What a CVE is, fetched from the NVD (or the CVE Program when the NVD has not scored it) when asked, kept in memory for a day: `{"id", "source", "description", "published", "score", "severity", "vector", "attack": {"vector", "complexity", "privileges", "interaction"}, "impact": {"confidentiality", "integrity", "availability"}, "cwes", "products", "exploited", "references"}`. `exploited` is CISA's entry (`{"added", "due", "action", "name"}`) or null. 400 for an id that is not `CVE-YYYY-NNNN` or that neither source knows |
| GET | `/api/integrations/power` | Session | Plugs drawing now (`name`, `watts`, `volts`, `amps`, `source`), with `problems` for Meross plugs that could not be read |
| GET | `/api/integrations/power/days` | Session | The plugs' kWh per Tempo day over the last year: `[{"day", "hp", "hc"}]`, peak and off-peak |
| GET | `/api/integrations/power/hours` | Session | Each plug's kWh per hour over the last 32 days, `{"hours": [{"plug", "t", "kwh"}], "pending": {plug: Wh}, "now"}`: `t` is the hour's start in Unix seconds, `pending` what each live plug drew since its last sample |
| GET | `/api/integrations/power/series` | Session | What the plugs drew over `?range=` (`1h`, `24h`, `7d`, `30d`, `90d`, `180d`, `365d`), in watts: `{"total": [{"t", "v"}], "plugs": {plug: [{"t", "v"}]}}`. One point every 5 minutes up to a day, 30 minutes up to a week, an hour or more beyond |
| GET | `/api/ups` | Session | UPSes of the network, then those of the hosts: `[{"name", "model", "status", "charge_pct", "runtime_s", "load_pct", "host", "host_id", "encrypted", "error"}]`. `encrypted` is `null` for those read by an agent. `status` holds the words of NUT (`OL`, `OB`, `LB`, `RB`), empty when it does not answer, and `error` says why |
| POST | `/api/integrations/power/push` | Home Assistant token | `{"plugs": [{"name", "watts", "kwh"?, "volts"?, "amps"?}]}`: readings from Home Assistant. `kwh` is a counter that only grows. An empty list checks the token |
| GET | `/api/integrations/ha/summary` | Home Assistant token | The lab in a few figures for Home Assistant's dashboard: `status` (`ok`, `warn` or `crit`, from the open alerts), the counts of `/api/overview`, `hosts_offline` and `probes_total`, `probes_down`, and at most five names in `offline` (hosts, muted ones left out), `down` (services) and `problems` (`[{"severity", "message"}]`, critical then newest) |
| POST | `/api/integrations/power/token` | Browser | Create the Home Assistant token, replacing the old one |
| GET | `/api/integrations/apps` | Session | What the last read of each [app](integrations.md#apps) gave: `[{"name", "kind", "error", "ms", "series", "values": [{"metric", "labels", "value"}]}]`. `series` counts the lines an exporter relays. The apps themselves are the `apps` setting, `{"list": [{"name", "kind", "url", "token", "user", "password", "insecure", "fields"}]}`, whose secrets read as `********` |
| POST | `/api/integrations/meross/login` | Session | `{email, password}`: signs in to Meross, keeps the account key and not the password |
| POST | `/api/proxmox/test` | Session | Checks the Proxmox credentials, returns `{version}` |
| GET | `/api/nextdns?days=7` | Session | NextDNS queries of the last 1–365 days: `{configured, days, total, blocked, times, series_total, series_blocked, top_blocked: [{domain, queries}]}`, cached 5 minutes |
| GET | `/api/proxmox/console` | Browser | `?console=lxc\|kvm\|shell&vmid=&node=&vmname=`: redirects to the noVNC console, signed in when the domain is shared |
| GET, POST | `/api/pages` | Session | List pages, or create one |
| PATCH, DELETE | `/api/pages/{id}` | Session | Change or delete a page |
| POST | `/api/pages/{id}/key` | Browser | Replace a wall's private link |
| POST | `/api/pages/preview` | Session | Render an unsaved page |
| GET | `/api/public/pages/{slug}` | Key | Filtered page data. A wall with a rotation also returns `rotation`: `count` and `seconds` |
| GET | `/api/public/pages/{slug}/{step}` | Key | Page at that position of a wall's rotation, with the first wall's key |
| GET | `/status/{slug}` | Public | The status page itself, framable if the page allows it |
| PUT | `/api/link/runbooks` | Link | The manager's runbooks, all at once: `[{"title", "url", "assets"}]`, `assets` being names of machines |
| POST | `/api/link/token` | Browser | Create the manager link token |
| GET, DELETE | `/api/metrics` | Session | Whether `/metrics` is on, and its URL; turn it off |
| POST | `/api/metrics/token` | Browser | Create the metrics token, replacing the old one |
| GET | `/metrics` | Metrics token | Prometheus metrics for [Grafana](grafana.md) |
| GET, PUT | `/api/cluster` | Session, Browser to change | [Cluster](monitoring.md#cluster-beta): whether a node token exists, the nodes that called (`name`, `last_seen`, `online`, `version`, `address`, `up`, `down`), whether they may stand in (`standins`), and `join`, this monitor's own primary, with the state of its copy in `standin`. PUT `{"primary", "token", "name"}` joins one, with `"takeover": true` and `address` as a [stand-in](monitoring.md#a-stand-in); `{"primary": ""}` leaves, and a stand-in adds `keep` to say whether it keeps its copy |
| PUT | `/api/cluster/standins` | Browser | `{"allow": true}` makes the `token` that lets a node copy this monitor, secrets included, replacing the old one; `false` lets none |
| POST | `/api/cluster/copy` | Stand-in token, sealed | For a stand-in: `{}` answers the configuration, with secrets in clear; `{"coll", "after", "page"}` the rows of a history collection after a date |
| POST | `/api/cluster/back` | Stand-in token, sealed | For a stand-in: `{"coll", "rows"}`, what it recorded in place of this monitor |
| POST | `/api/cluster/token` | Browser | Create the node token, replacing the old one |
| DELETE | `/api/cluster/nodes/{name}` | Browser | Forget a node and close its alert quietly |
| POST | `/api/cluster/report` | Node token, or stand-in token, sealed | A node's `{"name", "version", "address", "results": {probe id: {"up", "latency_ms", "message"}}}`; answers `{"probes": [...], "standins"}`, the probes it is to run and whether it may stand in |
| GET | `/api/link/hosts` | Link | Hosts for the manager |
| GET | `/api/link/overview` | Link | Fleet health for the manager's dashboard |
| GET | `/api/link/heartbeats` | Link | Heartbeat probes and their last call, for the manager's backups: `[{"name", "last_push"}]` |
| GET | `/api/link/tempo` | Link | EDF Tempo summary for the manager's dashboard, with the season's decided days in `days` |
| GET | `/api/link/traffic` | Link | Each host's and agent-less guest's `state`, `rx` and `tx` (bytes per second), with `name`, `hostname`, `ip`, `kind` and `parent` (a name), for the live network map |
| GET | `/api/link/power_hours` | Link | The same as `/api/integrations/power/hours`, for the manager's costs |
| GET | `/api/link/power_days` | Link | Plugs' kWh per Tempo day over the last year: `[{"day", "hp", "hc"}]`, off-peak from 22:00 to 06:00 Paris time |
| GET | `/api/link/power_series/{range}` | Link | The plugs' draw over a range such as `24h` or `7d`, in watts: `{"total": [{"t", "v"}], "plugs": {name: [...]}}` |
| GET | `/api/link/pipelines` | Link | CI/CD pipelines for the manager's dashboard |
| GET | `/api/link/results/{id}` | Link | Result of a command |
| GET | `/install.sh` | Public | Agent installer |
| GET | `/agent/v1/binary/{name}` | Public | Agent binary. Signed for agents |
| POST | `/api/hosts/update-all` | Session | Upgrade every online host and its agent, or only `{"ids": [...]}`. Hosts that ask for a sudo password are left out unless `sudo` holds their box, by host ID. Returns `{"started": n}` |
| POST | `/agent/v1/report` | Agent | Metrics up, commands down |
| POST | `/agent/v1/logs` | Agent | Live log lines, while the last report answer asked for them |
| GET | `/agent/v1/ws` | Agent | WebSocket carrying the two calls above, framed as `id (u32 BE) \|\| 1 \|\| u32 BE header length \|\| {"m","p","h"} JSON \|\| body` both ways (`{"s","h"}` in answers). Each call keeps its own signature headers |

Commands take `{"action": ...}`, one of `check_updates`, `update_system`, `clean_system`, `update_agent`
or `set_kind` with `kind` and `ct_autoinstall`, which installs the agent in LXC containers.
`repos` takes `files`, a list of `{"path", "content"}` package source files to write, an
empty `content` deleting the file. Paths are `/etc/apt/sources.list`, `.list` or `.sources`
files in `/etc/apt/sources.list.d`, or `.repo` files in `/etc/yum.repos.d`.
`set_dns` takes `dns`, a list of IP addresses the agent resolves the monitor with, empty for
the system's resolver. `update_oci`, on a Proxmox OCI container, makes it again from a newer
pull of its `oci_image`; its Proxmox host runs it, see [Updating the image](agent.md#updating-the-image). `update_system`, `clean_system` and `update_agent` are
refused while an update runs on that host.

`firewall` takes `op` and `rule`. To add: `{"action": "firewall", "op": "add", "rule":
{"action": "allow", "proto": "tcp", "port": "443", "source": "192.168.1.0/24"}}`, where
`action` is `allow`, `deny` or `reject`, `proto` is `tcp`, `udp` or empty for both, `port`
a number or a range such as `8000:8100`, and `source` an address or network, empty or
`anywhere` for everyone. To remove: `"op": "delete"` with a rule as listed in the host's `firewall.rules`,
which is found again by its `raw` field. A rule with `"chain": "DOCKER-USER"` filters a port
published by Docker. `"op": "save"` writes the live iptables rules to the boot file, and
`"op": "persist"` installs `iptables-persistent` or `iptables-services` first. See
[Firewall](agent.md#firewall).

Each host in `/api/hosts` carries `reboot_required`, and with it `restart`:
`{"urgency", "for", "cves"}`. `urgency` is `urgent` (it activates a fix rated critical or
high), `soon` (a new kernel or core library), `recommended`, or empty from agents that do
not say what waits for the restart; `for` lists the packages (and `kernel`) it waits for;
`cves` the CVEs it puts to work. It also carries `update` once one was sent:
`{"started", "done", "pct", "step", "error"}`, kept in memory.

## Manager

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/overview` | Session | Inventory summary |
| GET | `/api/ipam/report` | Session | Usage and conflicts |
| GET | `/api/ipam/next/{subnet}` | Session | Next free address |
| POST | `/api/ipam/simulate` | Session | A ping, `{"from", "destination"}`, each a machine name or an address. Returns `status`, `summary`, `destination`, and `request` and `reply` with their `hops` (`device`, `ip`, `detail`, `level`) |
| GET | `/api/ipam/topology` | Session | The recorded machines as a network: `segments` with their `hosts`, `routers` with a link per segment, and machines `outside` every subnet |
| POST | `/api/dns/check` | Session | Resolves every A, AAAA and CNAME record: `[{id, resolved, problems}]` |
| GET | `/api/dns/sync` | Session | The last sync with NextDNS: `{at, report: [{target, label, imported, updated, pushed, removed, errors}]}` |
| POST | `/api/dns/sync` | Session | Runs that sync now and returns the same. It also runs every 5 minutes |
| GET | `/api/ipam/subnet/{id}` | Session | Calculator figures, addresses, nested subnets, free ranges and addresses known elsewhere but not recorded |
| GET | `/api/ipam/finds` | Session | Devices found by scans that nothing here records. Set one aside with `PATCH /api/c/ip_finds/{id}` and `{"dismissed": true}` |
| GET, PUT | `/api/dhcp` | Browser | The DHCP servers whose [leases](integrations.md#dhcp-leases) are kept in the IPAM: `{"list": [{"name", "kind", "url", "user", "password", "insecure"}]}`, `kind` being `opnsense`, `pihole` or `kea`. GET adds `state` to each: `at`, `leases`, `error` |
| POST | `/api/dhcp` | Session | Read the leases now |
| POST | `/api/ipam/scan/{id}` | Session | Ping an IPv4 subnet of /22 or smaller once. Stamps `last_seen` on recorded addresses that answer and returns `alive` |
| GET | `/api/ipam/calc?cidr=` | Session | Subnet calculator for any prefix |
| GET | `/api/monitor/overview`, `/api/monitor/tempo`, `/api/monitor/pipelines`, `/api/monitor/power_days`, `/api/monitor/power_hours`, `/api/monitor/traffic` | Session | Fleet health, EDF Tempo, CI/CD pipelines or the plugs' energy from the linked monitor, `null` without a link. 501 when the monitor is too old to give it |
| GET | `/api/monitor/power_series/{range}` | Session | The plugs' draw over a range from the linked monitor, `null` without a link |
| GET | `/api/map/export/{format}` | Session | `svg`, `drawio`, `mermaid`, `dot` or `json` |
| POST | `/api/map/import` | Session | Add the inventory's devices and guests to the map, guests linked to what they run on |
| POST | `/api/costs/cre` | Session | Monitor and manager: read the regulated prices from the CRE's open data now, for the option and power in the `costs` setting, and return the setting. Fails when **Keep the prices up to date from the CRE** is off |
| GET, POST | `/api/tasks` | Session | List tasks, or create one. With `"kind": "event"`, the new record is a calendar event: `due` is its start, `00:00` for all day |
| GET | `/api/events` | Session | Calendar events, from Nextcloud or made in Nyx, by start: `[{id, title, description, due, uid}]`. Those whose `uid` is empty or starts with `nyx-` are edited and deleted through `/api/tasks/{id}` |
| PATCH, DELETE | `/api/tasks/{id}` | Session | Change or delete a task, or an event made in Nyx. `status` is `todo`, `doing`, `done` or `cancelled`, `tags` is comma separated. `category` and `phases` stay as they are when absent. Syncs to Nextcloud |
| POST | `/api/sync` | Session | Sync Nextcloud now |
| GET, PUT, DELETE | `/api/mirror` | Session, Browser to change | [Copies](deployment.md#a-read-only-copy-of-the-manager): whether a copy token exists (`token`), and `copy`, the manager this one copies: `url`, `copied`, `error`. PUT `{"url", "token", "replace"}` starts copying one, DELETE stops and keeps what was copied |
| POST, DELETE | `/api/mirror/token` | Browser | Create the copy token, replacing the old one, or revoke it |
| POST | `/api/mirror/rows` | Copy token, sealed | `{"coll", "hash"}` answers `{"hash", "rows"}`, without `rows` when they did not change. Secrets are in clear |
| POST | `/api/mirror/file` | Copy token, sealed | `{"id"}` answers the bytes of an attached file |
