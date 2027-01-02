# Data model

All durable data lives in PocketBase. By default each server embeds its own, and with
a [shared database](deployment.md#choosing-a-database) both use the one in `nyx-db`. The schema is in `pb/pb_migrations`, and new changes go
in a new migration file, applied when the server starts. Every collection is reachable by the superuser
only: browsers talk to Nyx, never to PocketBase.

Live metrics, logs, open alert texts, daily uptime and the fleet-wide chart are in RAM,
and are rebuilt from agents and rollups after a restart.

## Shared

| Collection | Purpose | Kept |
| --- | --- | --- |
| `users` | Accounts (PocketBase built-in), with their `role`: `viewer`, or anything else for an administrator, and `totp`, the [code at sign-in](security.md#code-at-sign-in): sealed secret, last code used, hashed recovery codes | Always |
| `audit` | The [audit log](security.md#audit-log): `who`, `via` (`web` or `token`), `action`, `target`, `detail` | 180 days |
| `settings` | Key and JSON value: thresholds, integrations, update channel, link token hash, map places, and the monitor's daily `history` snapshot | Always |
| `passkeys` | WebAuthn credentials per user | Until removed |
| `mcp_tokens` | Hashed MCP tokens | Until revoked |
| `notif_channels` | Shoutrrr URL, templates, language, and the layout of the visual editor (`design`, empty when the templates are written by hand) | Always |
| `notif_rules` | Events, severities, hosts, channel, schedule, wait, quiet hours, for the schedule `unacked` the minutes an alert waits for someone (`after_min`) and between two reminders (`repeat_min`), last send and last error | Always |
| `notif_events` | Everything that could be notified | 40 days |
| `notif_claims` | On a shared database, which server sends a digest | 10 minutes |

## Monitor

| Collection | Purpose | Kept |
| --- | --- | --- |
| `hosts` | Enrolled hosts, with their token and key, whether they are kept out of alerts (`muted`, until `muted_until` when it is set) or out of the MCP server's answers (`mcp_hidden`), what they alert on (`alerting`, JSON), their `tags`, comma-separated, and the public key sudo passwords are sealed with (`sudo_key`). The passwords are never stored | Until deleted |
| `rollups` | Host averages, every five minutes then every hour. `values` holds the rest by name: load, disk traffic, each temperature, and each container for the first 7 days | Chosen retention |
| `alerts` | Open and resolved alerts, with who takes care of one (`acked_by`, `acked_at`, `ack_note`), and when each rule told that nobody does (`escalated`, by rule id). `started_at` is when one opened if it came from another monitor of the cluster, else `created` says it. Status pages show the last 90 days as incidents | Chosen retention once resolved, and at least 90 days |
| `probes` | Probe definitions, with SNMP items as JSON, the id of their `category` (empty for none), and whether they are paused (`enabled` false), kept out of alerts (`muted`, `muted_until`) or out of the MCP server's answers (`mcp_hidden`). `keyword` is the text a website must hold, `push_token` the secret of a heartbeat's address, `last_push` its last call. `run_from` says where it runs in a [cluster](monitoring.md#where-a-probe-runs), in order and comma-separated: `primary` or the name of a node, empty for the primary confirmed by every node. `depends_on` is [what it is reached through](monitoring.md#when-the-network-takes-its-services-down): the id of a probe, or `host:` and the id of a host | Until deleted |
| `maintenance_windows` | [Planned maintenance](monitoring.md#planned-maintenance): `start` in the server's local time, `minutes`, `repeat` (`daily`, `weekly`, `monthly` or empty), and what it covers: `everything`, or `hosts`, `tags` and `probes` | Until deleted |
| `probe_categories` | Categories of the probe list: `name` and `position` | Until deleted |
| `pipelines` | CI/CD pipelines followed: forge, address, repository, branch, token | Until deleted |
| `probe_rollups` | Probe results and SNMP values, every five minutes then every hour. Rows with `probe = _monitor` are the monitor's heartbeat | Chosen retention |
| `power_samples` | Mean draw of each plug (Meross or Home Assistant) over five minutes, then every hour | Chosen retention |
| `pages` | Status pages and wall displays | Until deleted |
| `reports` | Weekly and monthly [reports](monitoring.md#reports): `kind` (`week` or `month`), `start` (the first day) and `data`, the figures as they were when the period ended | Three years |

The retention is set from 30 to 365 days in **Settings, Monitoring**. In those three
time series, `n = 0` marks a five-minute row, and any other `n` is the number of rows
merged into an hourly one. Rows become hourly once they are 7 days old.

A page holds `name`, `slug`, `kind`, `published`, `access_key`, and `config`, which
contains the texts, theme, panels and the `embed` option. Each item a panel lists has a
`kind`, an `id`, a public `label` and a `group`, the category it is listed under.

## Manager

| Collection | Purpose |
| --- | --- |
| `hardware` | Physical inventory, warranty dates, and specifications by category (`cpu`, `ram`, `storage`, `ports`, `wifi`, `battery_at`, `firmware`, `mgmt_ip`). `plug`, the metered plug it draws from, by its name in the monitor. Purchase details: `supplier`, `order_number`, `invoice_number`, `price`, `purchased_at`, `in_service_at`. Place: `rack` (the id of a rack, shelving unit or desk), `rack_u` (lowest unit or level, 1 at the bottom), `rack_units` (height in a rack), `rack_x` and `rack_w` (first column and width out of 12; 0 is the whole width). Phones: `phone_kind` (`SIP` or `Mobile`; empty reads as SIP), `phone_number` and `imei`, kept out of shared links, `sip_extension`, `sip_server`, and `pbx`, the phone system a desk phone belongs to: `hardware:<id>` for an appliance of category `Phone system`, `virtual:<id>` for a VM or container running one. `power_w` is left from earlier versions, no longer read. `tags`, comma-separated |
| `racks` | Places: name, location, `kind` (`rack`, `shelf` or `desk`; empty reads as a rack), `units` (height in U, or levels of a shelf), `width_cm` and `color` (`wood`, `white`, `black`, `grey`) of furniture, notes |
| `ports` | Network ports of a hardware record (`device` holds its id): name, speed, MAC, VLAN, note. `peer` holds the id of the port at the other end of the cable, on one of the two ports only. The cable: `cable_label`, `cable_color`, `cable_length` |
| `virtual_assets` | VMs, containers and Docker services, typed by hand. `parent` holds the name of what it runs on, `image` the image of a Docker container. `tags`, comma-separated. `source` and `external_id` are left from the monitor sync of 1.0 |
| `subnets` | CIDR, gateway, VLAN number, section, VRF name, location, usage threshold, DHCP pool (`dhcp_start`, `dhcp_end`), hours between two scans (`scan_every`, 0 for none) and the last one (`scanned_at`) |
| `ip_finds` | Devices that answered a scan and that nothing records: `address`, `mac`, `subnet`, `last_seen`, and `dismissed` for those set aside. `key` is the MAC address, or the address without one |
| `ip_addresses` | Address, state, device, hostname, MAC, owner, last time a scan saw it, and `shared` for an address held by several machines on purpose (VRRP, CARP, anycast) |
| `components` | Parts inside the hardware: `name`, `type`, `manufacturer`, `model`, `serial`, `capacity`, `device` (the id of the hardware it is fitted in, empty in stock), `slot`, `stock_place` (the id of the stock place it is kept in while not fitted), `quantity` (identical parts in this record, 1 when empty), `min_quantity` (low stock under this many, 0: never), `status` (`In service`, `Spare` or `Decommissioned`), `decommissioned_at`, `purchased_at`, `warranty_until`, `tags`, `notes` |
| `stock_places` | Where spare parts are kept, such as a drawer or a box: `name`, `location`, `notes` |
| `vlans` | Number, name, domain |
| `vrfs` | Name, route distinguisher |
| `routes` | Device, destination, next hop, metric, for the simulation |
| `work_categories` | Categories of the work: `name`, `color` (`s1` to `s8`) and `position`. `tasks`, `interventions`, `deployments` and `decisions` each hold the id of theirs in `category`, empty for none. All four also hold their [Gantt](manager.md#gantt) phases in `phases`, a JSON list of `{kind, start, end, note}` with `kind` among `prepare`, `study`, `execute`, `test`, `review` and `wait` |
| `deployments` | Deployment log, due dates and tags. The Node.js sites of 1.0 became deployments tagged `nodejs` |
| `interventions` | Work on a device: `title`, `type` (`Maintenance`, `Repair`, `Upgrade`, `Installation` or `Check`), `asset` (the name of a hardware or virtual record), `status` (`todo`, `doing`, `done` or `cancelled`), `scheduled_at`, `done_at`, `owner`, `tags`, `notes` (the report), `reminded_at`. Repeating: `every` and `every_unit` (`days`, `weeks`, `months` or `years`), `checklist` (Markdown `- [ ]` lines), `next_made` once the next one is planned |
| `decisions` | Decision records: `title`, `status` (`proposed`, `accepted`, `rejected` or `superseded`), `scope` (what it is about), `scheduled_at` (decide by), `done_at`, `owner`, `tags`, `context`, `options`, `notes` (the decision and its consequences), `reminded_at`. Changes are kept in `history` |
| `attachments` | A file kept with a record: `coll` and `record` say which, `name`, `file` (a PocketBase file field, 50 MB at most), `size`, `mime`. Removed an hour after its record |
| `subscriptions` | Licences, subscriptions, domains, VPS, certificates: `name`, `kind`, `vendor`, `asset`, `license_key` (never sent through MCP, shares or the JSON export), `seats`, `cost`, `period` (`monthly`, `yearly` or `once`), `starts_at`, `expires_at`, `auto_renew`, `tags`, `notes`, `reminded_at` |
| `relations` | A link between two records, by name: `source`, `kind` (`depends_on`, `runs_on`, `powered_by`, `uses`, `backs_up` or `connected_to`), `target`, `note` |
| `backups` | `asset`, `target`, `tool`, `schedule`, `retention`, `last_backup_at`, `last_test_at` (last restore test), `heartbeat` (the name of a heartbeat probe of the linked monitor), `reminded_at`, `notes` |
| `dns_records` | `name`, `type`, `value`, `zone`, `ttl`, `source` (the server that holds it), `note`. `proxy` and `backend` are left from the reverse proxy sync of earlier versions, no longer read |
| `runbooks` | `title`, `assets` (the record names it applies to, comma separated), `tags`, `body` (Markdown) |
| `shares` | Read-only links: `token_hash` (SHA-256 of the token, never returned), `coll` (`hardware`, `virtual_assets` or `map`), `record`, `label`, `expires_at` |
| `map_nodes`, `map_links` | Network map. A link's `kind` is `ethernet`, `fiber`, `wifi`, `vlan`, `vpn` or `virtual`; empty reads as Ethernet |
| `map_zones` | Zones of the network map: name, `color` (`blue`, `green`, `yellow`, `red`, `orange`, `grey`), `x`, `y`, `w`, `h` |
| `vpn_links` | VPN links kept by hand |
| `tasks` | Tasks and calendar events, with state, tags and CalDAV `uid`, `etag` and `href`. The checklist lives in `description` as Markdown `- [ ]` lines |
| `history` | Changes saved from the web interface to `hardware` and `virtual_assets`: `coll`, `record` id, `name`, `action` (`create` or `update`) and `changes`, a list of `{field, from, to}` |

A task with an empty `etag` is a local change that still has to reach Nextcloud.
