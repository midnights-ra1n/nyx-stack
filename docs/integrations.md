# Integrations

All integrations are off until configured.

## Nextcloud

Manager, **Settings, Integrations**. Tasks and calendar sync over CalDAV.

| Field | Value |
| --- | --- |
| URL | `https://cloud.example.com` |
| User | Your Nextcloud user |
| App password | From **Personal settings, Security**. Do not use your main password |
| Calendar | The name in the calendar's link, for example `personal` |

- Changes made in Nyx are sent right away. If Nextcloud is unreachable, they are
  retried at the next sync.
- CalDAV cannot push to clients, so Nyx polls every 30 seconds. It only downloads data
  when the calendar's change tag moved, so an idle poll is one small request.
- Calendar events show in the manager's **Calendar**, never among the tasks. Those made
  in Nyx are sent as events (`VEVENT`) and can be edited in Nyx; those made in another
  calendar app are shown read-only: edit them there.
- Task states and tags sync too: to do, in progress, done and cancelled are the
  `STATUS` values of a task, and tags are its `CATEGORIES`. A comma cannot be part of a
  tag: Nyx turns it into a space.
- A checklist is kept in the task's description as Markdown `- [ ]` lines, so it syncs
  as written. Nyx sends the share of ticked steps as `PERCENT-COMPLETE` (100 when done).
- When a task changes on both sides between two syncs, the Nextcloud version wins.
- Times with a time zone (`TZID`) are read as UTC for now, so a due time can be off by
  your UTC offset.

## EDF Tempo

1. Create an application on the [RTE data portal](https://data.rte-france.com).
2. Subscribe that application to the *Tempo Like Supply Contract* API. Keys alone are
   not enough: without the subscription RTE refuses the calendar.
3. In the monitor, **Settings, Integrations**, paste the client ID and secret, then
   **Save**.
4. Press **Test the connection**. It asks RTE at once and shows its answer.
5. On the overview, press **Customize** and add the **EDF Tempo** panel, hidden by
   default. It shows today, tomorrow and the days left.

The monitor calls RTE itself, over HTTPS, so your browser's connection does not matter:
Tempo works with Nyx on plain HTTP. The monitor needs outbound access to
`digital.iservices.rte-france.com`. Answers are kept for an hour, and saving new keys
drops them.

Display pages have an **EDF Tempo** panel with the same tiles: the colours of today and
tomorrow, and the days left. It refreshes on its own, once an hour.

To be told tomorrow's colour, tick **EDF Tempo colour of tomorrow** in a notification
rule. The event comes once a day, within the hour after RTE publishes it, around 11:00.
A red day has the severity `warn`, the others `info`.

### Tempo days in a Nextcloud calendar

The monitor can copy each Tempo day into a Nextcloud calendar, as an all-day event
named `🔵 Bleu`, `⚪️ Blanc` or `🔴 Rouge`, in the matching colour. Events leave the day
free, so they do not count as busy time.

1. In Nextcloud, create a calendar for it, and an app password under **Personal
   settings, Security**.
2. In the monitor, **Settings, Integrations, EDF Tempo in Nextcloud**, enter the
   Nextcloud URL, your user, the app password and the calendar's name, as it appears in
   its link. Then **Save**.
3. Press **Sync now**. It sends every day of the season so far and tells you what went
   wrong, if anything.

From then on the monitor checks every hour and sends new days. RTE publishes tomorrow's
colour around 11:00, so it appears within the following hour. Once tomorrow is in the
calendar, the monitor leaves RTE alone until the next day. **Sync now** also brings back
events you deleted.

This is separate from the manager's Nextcloud settings, because a monitor can run
without a manager. The two can point at the same calendar or at different ones. If the
hourly check fails, the reason goes to the monitor's log.

## Proxmox console

In either server's **Settings**, fill in **Proxmox console**: the URL (for example
`https://pve.lan:8006`) and either a **user with its realm and password** (`root@pam`) or an
**API token** (`user@realm!name=secret`). **Test the connection** checks them. Tick
**Accept a self-signed certificate** while Proxmox still uses the one it made itself; it only
applies to the calls Nyx makes.

A **Console** button then opens noVNC for a guest, or the shell of a node, in a new tab. The
button goes through Nyx, which asks Proxmox for a login ticket and passes it to your browser
as the `PVEAuthCookie` Proxmox itself would set:

- with a **password**, the console opens already signed in **when Nyx and Proxmox share a
  domain** (`nyx.home.lan` and `pve.home.lan`, or the same host on two ports), as a browser
  only sends a cookie to hosts of the domain that set it. Elsewhere, such as two IP
  addresses, Proxmox shows its sign-in page, as before
- an **API token** checks the connection but cannot sign a browser in: Proxmox does not
  accept tokens in its interface

The password and token are stored in Nyx's database and shown to signed-in users in the
settings, like the other keys. Prefer a dedicated Proxmox user with the `PVEVMConsole` role
to `root@pam`.

## Meross plugs

Monitor, **Settings, Integrations, Meross plugs**.

1. **Sign in** with your Meross account (e-mail and password). Nyx calls the Meross cloud
   once to get the key that signs requests to your plugs, then forgets the password. It
   follows the regional server your account lives on. Sign in again if the key stops working.
2. **Add each plug** with a name, its **IP address** and its **MAC address**.

With [Home Assistant](#home-assistant), there is nothing to set here: it sends its plugs
itself.

After that, plugs are read over the local network only, never through the Meross cloud. On
every reading Nyx asks the plug for its MAC address and compares: if the address now belongs
to another device, the plug is reported in the settings and skipped, rather than showing the
wrong device's power. Give your plugs a fixed address in your router. A plug saved without a
MAC, by an earlier version, is read without that check until you add it.

The sign-in follows the protocol documented by the community
[meross-iot](https://github.com/albertogeniola/MerossIot) project, and is not tested against a
physical plug or account.

### How precise the readings are

Nyx reads each plug every 5 seconds and keeps the energy used between two readings, from
the change in draw. The history stores, every five minutes, the mean draw over those five
minutes: what was used, not a draw seen at that moment. Each plug's voltage and current are
read too, and shown in the **Power plugs** dataset and in [Grafana](grafana.md).

## UPS (Eaton, APC and others)

A UPS is read in one of two ways.

**Plugged by USB into a monitored host:** nothing to set in Nyx. Install
[NUT](https://networkupstools.org) (any brand) or [apcupsd](http://www.apcupsd.org) (APC) on
that host, and its agent finds it within a minute. Use one of the two, not both, or the same UPS
shows twice.

**Anywhere else on the network:** Monitor, **Settings, Integrations, UPS**, then **Add a UPS**.

| Read through | For | Address | On the other side |
| --- | --- | --- | --- |
| NUT server | Any brand, shared by a Synology or another NAS, Proxmox, a Raspberry Pi | `192.168.1.20`, port 3493 unless given | The server must listen on the network and allow the monitor's address (below) |
| apcupsd server | APC | `192.168.1.20`, port 3551 unless given | `NETSERVER on` and `NISIP 0.0.0.0` in `apcupsd.conf` |
| Network card, by SNMP | Eaton (Network-M2 and older), APC (Network Management Card), and any card with the standard UPS-MIB | `192.168.1.30`, port 161 unless given | SNMP turned on, with a read-only community or, better, a v3 user |

On a NUT server, add `LISTEN 0.0.0.0 3493` to `upsd.conf` and `MODE=netserver` to `nut.conf`,
and restart it. On a Synology, tick **Enable network UPS server** in **Control Panel, Hardware &
Power, UPS**, and add the monitor's address to the permitted devices. Let only the monitor reach
these ports in your firewall. Nyx reads without a user or a password, and never sends a command
to a UPS.

**Save** asks every UPS at once and says under each one whether it answers. A NUT server with
several UPSes shows them as `name / UPS`.

After that the monitor asks every 15 seconds, and writes nothing to disk but alerts:

| Alert | Severity |
| --- | --- |
| Runs on battery, with the charge and the minutes left | Warning |
| Needs a new battery | Warning |
| Has a low battery | Critical |
| Does not answer, four times in a row (about a minute) | Warning |

A UPS that goes silent during a power cut keeps its battery alert: silence is no recovery. Alerts
are of the `state` type in [notification rules](notifications.md). A rule that waits before
sending also delays the news of a power cut: give these their own rule, without a wait.

Every UPS shows on **Power use**, with those the agents read. They are also in
[Grafana](grafana.md) and in the MCP server (`list_ups`).

### Encryption

What each UPS uses shows under it in the settings, **Encrypted** or **Not encrypted**.

| Read through | Encryption |
| --- | --- |
| The agent of its host | Nothing to encrypt: it is read on the machine itself, then sent like any report, over HTTPS when the monitor has it |
| NUT server | TLS, as soon as the server offers it. Nyx remembers its certificate the first time, then refuses any other, and refuses to go back to clear text |
| Network card | With SNMP **v3** and an **Encryption** other than *None* |
| apcupsd server | None: its protocol has no encryption. To keep it off the network, install the agent on that machine |

Turning TLS on depends on how your NUT server was built: `ldd "$(command -v upsd || echo /usr/sbin/upsd)"`
names `libssl` for OpenSSL, or `libnss3` for NSS, which takes other settings (see
[the NUT manual](https://networkupstools.org/docs/user-manual.chunked/NUT_Security.html#_configuring_ssl)).
With OpenSSL:

```sh
cd /etc/nut
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=$(hostname)" -keyout key.pem -out cert.pem
sudo sh -c 'cat cert.pem key.pem > upsd.pem && rm cert.pem key.pem'
sudo chown root:nut upsd.pem && sudo chmod 640 upsd.pem
echo 'CERTFILE /etc/nut/upsd.pem' | sudo tee -a upsd.conf
sudo systemctl restart nut-server
```

After renewing that certificate, use **Forget the certificate** then **Save**, or the UPS stays
*Not reachable*. Like the first connection of SSH, the very first reading trusts the server it
finds: make it on a network you trust. A server without TLS, as on many NAS, is read in clear text:
its battery level can be seen and faked by someone already on your network.

### Shut down hosts before the battery is empty

Nyx shuts nothing down until you ask. **Leave this off when something else does it**, such as NUT's
own `upsmon`, apcupsd or the software of your UPS.

In **Settings, Integrations, UPS**, use **Add a shutdown**:

1. Pick the UPS, one of the network or one read by an agent.
2. Set the **charge** and the **minutes left** that start it, 20 % and 5 minutes to begin with.
   Either is enough, and so is the UPS saying its battery is low. 0 leaves a value out.
3. Add the hosts plugged into it, and what to shut down **last**: the machine that runs Nyx, the
   network, the storage of the others. For a Proxmox server, add the server alone: it stops its
   guests itself.

What then happens in a power cut:

- While such a UPS is on battery, agents report every 15 seconds, to be told in time.
- Two readings in a row must be under the limit. A battery calibration is not a power cut.
- The first hosts get the order, and a critical notification names them. The last ones get it once
  the others are down, or after 3 minutes.
- If the mains comes back, orders not yet taken are cancelled. A host already stopping goes on.
- A UPS that does not answer starts no shutdown. One already started goes on.

Good to know:

- **Nyx does not start them again.** Set the BIOS to power on when the mains returns, and remember
  that it only does so after a real loss of power: if the mains returns before the battery is
  empty, start them by hand or with Wake-on-LAN.
- The network between the monitor and the hosts has to be on the UPS too, and the monitor itself.
- The agent must be version 1.5.0 or later, and run on the machine, not on Windows. It runs
  `systemctl poweroff`, without waiting for a system update to end, nor for a password, unless
  someone ran `nyx-agent deny power_off` on it.
- Leave time: Proxmox gives each guest up to 3 minutes to stop. Old batteries announce more than
  they hold, so prefer a limit that is too early.
- Try it once for real, with a host that can stop: unplug the UPS with the charge set to 90 %.

The network cards are read by their published tables and were not tested against a physical Eaton
or APC card. If one shows nothing, an [SNMP probe](monitoring.md#snmp) reads any value by its OID.

## Home Assistant

Home Assistant can send Nyx every plug it knows, whatever the brand: Meross (through
meross_lan), Shelly, TP-Link Tapo, Zigbee plugs. It sends their draw, energy counter, voltage
and current as soon as they change, and Nyx counts energy from the plug's own counter when
there is one. In return, Home Assistant reads a summary of the lab every five minutes and
shows it in a few sensors and a dashboard card. Install the Nyx integration by copying one folder into `custom_components`,
then add it with the monitor's address and a token from **Settings, Integrations, Home
Assistant**.

Everything, from install to troubleshooting, is in [Home Assistant](home-assistant.md).

## NextDNS

Both the manager and the monitor can show the DNS queries of a [NextDNS](https://nextdns.io) profile: the number of queries, how many were blocked, the blocked share, a curve of both and the ten most blocked domains, over 24 hours, 7, 30 or 90 days (picked on the panel).

1. On [my.nextdns.io](https://my.nextdns.io), open **Account** and copy the **API key**.
2. Copy the **profile ID**: the code in the address of the profile, such as `abc123` in `my.nextdns.io/abc123/setup`.
3. In Nyx, open **Settings → Integrations → NextDNS**, paste both and save.
4. Add the panel: on the monitor, **Customize** the overview and show **NextDNS**; on the manager, **Add widget → NextDNS**. On a wall or a status page, add a **NextDNS** panel (see [status pages](status-pages.md)).

Each server keeps its own key, so the manager works without a monitor. The calls go from the server to `api.nextdns.io`, never from your browser. The panel follows the refresh of the page, and the server keeps each answer in memory for 5 minutes, so NextDNS sees at most two calls per period every 5 minutes, however many screens are open. Nothing is written to disk.

Once the monitor has the key, its `/metrics` also serves the last 24 hours to [Grafana](grafana.md): `nyx_nextdns_queries_24h`, `nyx_nextdns_blocked_24h` and `nyx_nextdns_blocked_domain_24h{domain}` for the ten most blocked domains.

## DHCP leases

The manager can keep the leases of your DHCP server in the [IPAM](manager.md): each device with its
address, MAC address and name. Add the server in the manager's **Settings, Integrations, DHCP leases**:

| Server | What to give |
| --- | --- |
| OPNsense | Its address, and the key and secret of an API user (**System, Access, Users**). Give that user the lease pages of the DHCP server you use, nothing more. Kea, Dnsmasq and ISC are all tried |
| Pi-hole 6 | Its address and an app password (**Settings, Web interface / API**) |
| Kea | The address of its control API, such as `http://192.168.1.2:8000`, with the `lease_cmds` hook loaded, and the user and password if it has any |

Leases are read every 5 minutes and nothing is ever changed on the server.

- Only leases inside a **subnet recorded in the IPAM** are kept. Add the subnet first.
- They come in state **DHCP** with the note **From DHCP**, and follow their device: a new address
  moves its row, a new name renames it. A device without a lease for 14 days leaves the IPAM.
- An address typed by hand keeps what it says. It only takes the name or the MAC address it lacks.
- Change the note or the state of a row, and it is yours: Nyx no longer follows nor deletes it.
- A device never seen before sends an information `state`
  [notification](notifications.md). Those of the first import do not.

The password is stored [encrypted](security.md#accounts).

## Apps

The monitor reads the apps of your lab through their own API, once a minute, and serves
what it reads at `/metrics`, so that [Grafana](grafana.md) shows them beside the hosts.
In **Settings → Integrations → Apps**, click **Add an app**, pick its kind, give its
address and its key, and save. The panel then shows what Nyx read, or why it could not.

| Kind | What you give | Figures |
| --- | --- | --- |
| AdGuard Home | Address, user, password | `nyx_app_dns_queries`, `nyx_app_dns_blocked`, `nyx_app_dns_processing_seconds` |
| Pi-hole 6 | Address, web or app password | `nyx_app_dns_queries`, `_blocked`, `_cached`, `_clients`, `_blocklist_domains` |
| Technitium DNS | Address, API token | `nyx_app_dns_queries`, `_blocked`, `_cached`, `_clients` |
| Sonarr, Radarr, Lidarr | Address, API key | `nyx_app_queue_items`, `nyx_app_missing_items`, `nyx_app_health_issues` |
| Prowlarr | Address, API key | `nyx_app_indexers`, `nyx_app_health_issues` |
| Jellyfin | Address, API key | `nyx_app_streams`, `nyx_app_sessions`, `nyx_app_library_items{type}` |
| Plex | Address, X-Plex-Token | `nyx_app_streams`, `nyx_app_libraries` |
| Immich | Address, administrator's API key | `nyx_app_library_items{type}`, `nyx_app_storage_used_bytes` |
| Nextcloud | Address, administrator, app password | `nyx_app_users`, `nyx_app_active_users{period}`, `nyx_app_files`, `nyx_app_shares`, `nyx_app_storage_free_bytes` |
| Paperless-ngx | Address, API token | `nyx_app_documents`, `nyx_app_documents_inbox` |
| Proxmox Backup Server | Address, API token `user@pbs!name:secret` (Audit role) | `nyx_app_storage_used_bytes{store}`, `nyx_app_storage_total_bytes{store}` |
| Healthchecks | Address (empty for healthchecks.io), read-only API key | `nyx_app_checks`, `nyx_app_checks_down` |
| Tailscale | API access token | `nyx_app_devices`, `nyx_app_devices_update_available` |
| Any Prometheus exporter | Address of its `/metrics`, a token or a user and password if it wants one | Every series of the exporter, with an `nyx_app` label |
| Any JSON API | Address, a token or a user and password, and lines `name = /json/pointer` | `nyx_app_value{field}` |

Every app also gives `nyx_app_up` (1 when it answered) and `nyx_app_read_milliseconds`,
and every figure carries `app` (the name you gave) and `kind` labels. Figures are named by
what they count, not by app: the DNS queries of AdGuard, Pi-hole and Technitium are all
`nyx_app_dns_queries`, so one panel shows them together.

**Any Prometheus exporter** brings in the many apps that already speak Prometheus:
Uptime Kuma (`/metrics`, user empty and an API key as password), Traefik, Caddy, CrowdSec,
Home Assistant (`/api/prometheus` with a long-lived token), Gitea and Forgejo, Authentik,
node_exporter, cAdvisor, Netdata (`/api/v1/allmetrics?format=prometheus`)... Nyx drops
their comments so that two exporters of the same kind cannot clash, and caps a page at 4 MB.

Good to know:

- Tokens and passwords are encrypted in the database and never sent back to the browser.
- An app on a self-signed certificate, such as Proxmox Backup Server, needs **Accept a self-signed certificate**.
- Figures an older version of an app does not give are left out, without an error.
- Reads stay in memory until the next one: nothing is written to disk, and Grafana keeps the history.

## Grafana

The monitor exposes all its metrics in the Prometheus format, and a ready-made kit
runs Grafana with a dashboard in one command. See the [Grafana guide](grafana.md).

## MCP server

Lets AI assistants read your infrastructure. All tools are read-only.

Available only over HTTPS, or sealed through the [relay](#through-the-cloudflare-relay):
plain HTTP gets a 403. Create a token in **Settings, Security**. It is shown once and
only its hash is stored.

The endpoint is `https://your-server/mcp`, using Streamable HTTP.

```sh
claude mcp add --transport http nyx https://monitor.example.com/mcp \
  --header "Authorization: Bearer TOKEN"
```

For clients that cannot set headers, put the token in the URL:
`https://monitor.example.com/mcp/TOKEN`. Treat that URL as a password. Hosted
connectors, on claude.ai for instance, must be able to reach your server from the
internet and may insist on OAuth, which Nyx does not implement.

| Server | Tools |
| --- | --- |
| Monitor | `infrastructure_status`, `list_hosts` (by state, type or tag), `get_host`, `host_history`, `list_alerts`, `alert_history`, `list_probes`, `probe_history`, `list_containers`, `list_updates`, `storage_report`, `search_logs`, `get_report`, `list_pipelines`, `list_ups`, `power_use` |
| Manager | `lab_overview`, `search`, `get_asset` (a device with its parts, addresses, guests, backups and work), `list_work` (by kind, state, category or tag), `list_hardware`, `list_virtual`, `ipam_report`, `list_vpn_links`, `list_subscriptions` (without licence keys), `list_backups`, `list_relations`, `list_runbooks`, `list_dns_records`, `trace_route` |

`list_work` replaces the `list_tasks`, `list_interventions`, `list_deployments` and
`list_decisions` of 1.5. Lists are short, without empty fields; `get_host` names the long
lists it left out (services, packages, firewall, logs…), which the assistant asks for by name.
A wrong argument is answered with what the tool expects, so the assistant corrects itself.

Example prompt: *"Give me the overall state of my infrastructure."*

Clients that show prompts, such as Claude, also offer ready-made ones:

| Server | Prompts |
| --- | --- |
| Monitor | `health_check`, `triage_alerts`, `weekly_review`, `capacity_review`, `patch_plan` |
| Manager | `plan_week`, `audit_documentation`, `prepare_intervention` |

### Through the Cloudflare relay

When a server is reached through the [Cloudflare relay](cloudflare.md), MCP clients
cannot talk to it directly: the relay only carries sealed requests. `nyx-mcp` is a small
program for your computer that clients start as a local MCP server. It seals each
message with the relay key, so Cloudflare forwards your questions and the answers about
your infrastructure without reading them. Read-only, like the server's tools.

It comes with the [desktop app](desktop.md#install):

| System | `nyx-mcp` is |
| --- | --- |
| Linux, `.deb` or `.rpm` | In the `PATH` already |
| macOS | `/Applications/Nyx.app/Contents/MacOS/nyx-mcp` |
| Windows | `nyx-mcp.exe`, in the folder where Nyx is installed |

Where the command below says `nyx-mcp`, give that whole path on macOS and Windows. Without
the desktop app, or with the AppImage, build it with Rust:
`cargo install --git https://github.com/midnights-ra1n/nyx-stack nyx-mcp`.

Create a token in **Settings, Security**. With the relay linked, the panel then shows the
two configurations below, filled in.

Claude Code:

```sh
claude mcp add nyx -e NYX_URL=https://nyx-relay.you.workers.dev \
  -e NYX_RELAY_KEY=<relay key> -e NYX_MCP_TOKEN=<token> -- nyx-mcp
```

Claude Desktop (`claude_desktop_config.json`) and most other clients:

```json
{
  "mcpServers": {
    "nyx": {
      "command": "nyx-mcp",
      "env": {
        "NYX_URL": "https://nyx-relay.you.workers.dev",
        "NYX_RELAY_KEY": "<relay key>",
        "NYX_MCP_TOKEN": "<token>"
      }
    }
  }
}
```

| Variable | Meaning |
| --- | --- |
| `NYX_URL` | The Worker's address, or the server's own `https://` address |
| `NYX_RELAY_KEY` | The relay key, the part after `#relay=` of the link in **Settings, This server**. Without it, `nyx-mcp` calls `NYX_URL/mcp` directly, over HTTPS only |
| `NYX_MCP_TOKEN` | The MCP token |

Use one entry per server, `nyx-monitor` and `nyx-manager` for instance, each with its
Worker and key. Errors show in the client's MCP log: `nyx-mcp` writes them to stderr.
Hosted connectors, such as claude.ai's or ChatGPT's on the web, run on their provider's
servers and cannot start `nyx-mcp`: they need the server's own HTTPS address.

## Passkeys

Add them in **Settings, Security**. They need an `https://` `NYX_PUBLIC_URL`, and a
passkey is bound to that domain: changing the domain means registering a new one.

On the sign-in page, **Use a passkey** works with both fields empty: a server has a
single account, so Nyx asks for its passkeys.
