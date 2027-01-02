# Deployment

How to install, run, update and remove Nyx with Docker or with `.deb` and `.rpm`
packages. Agents can use any method: see [agent.md](agent.md).

The commands below install the stable channel. To follow beta instead, see
[release channels](#release-channels). To build from source, see
[development.md](development.md) or `make bins packages`.

## Which method to pick

| | Docker | Packages (`.deb`, `.rpm`) |
| --- | --- | --- |
| Systems | Anything that runs Docker | Debian, Ubuntu, RHEL, Fedora, Alma with systemd |
| Architectures | `linux/amd64`, `linux/arm64` | `amd64`/`x86_64`, `arm64`/`aarch64` |
| Updating | `docker compose pull`, then `up -d` | A button in the UI, or by hand |
| Data | Named volumes | `/var/lib/nyx` |
| Settings | `.env` | `/etc/nyx/*.env` |
| Agent on the same machine | Prefer the package: the container cannot apply system updates | Same package as any other host |

Both give the same servers. You can run the monitor one way and the manager the other.

## Docker

You need Docker Engine with the Compose plugin. Images are published for `linux/amd64`
and `linux/arm64` as `ghcr.io/midnights-ra1n/nyx-{monitor,manager,db,agent}`. Server
containers run as the unprivileged user `nyx` (uid 10001).

### Minimal compose files

One file per role, nothing else to download. Put each in its own folder as
`compose.yaml`, change the URL, then run `docker compose up -d`.

**Monitor**, port 8081:

```yaml
services:
  monitor:
    image: ghcr.io/midnights-ra1n/nyx-monitor:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PUBLIC_URL: http://192.168.1.10:8081   # how users and agents reach it
    ports:
      - 8081:8081
    volumes:
      - monitor-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647    # ICMP probes without root
volumes:
  monitor-data:
```

**Manager**, port 8082:

```yaml
services:
  manager:
    image: ghcr.io/midnights-ra1n/nyx-manager:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PUBLIC_URL: http://192.168.1.10:8082
    ports:
      - 8082:8082
    volumes:
      - manager-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647    # IPAM ping scans
volumes:
  manager-data:
```

To run both on one machine, see [Monitor and manager together](#monitor-and-manager-together).

**Agent**, on a host to monitor. Press **Add host** in the monitor and copy the token and
key it shows:

```yaml
services:
  agent:
    image: ghcr.io/midnights-ra1n/nyx-agent:stable
    restart: unless-stopped
    init: true
    pid: host
    network_mode: host
    privileged: true                             # SMART needs raw disk access
    environment:
      NYX_URL: http://192.168.1.10:8081          # the monitor's URL
      NYX_TOKEN: TOKEN
      NYX_KEY: KEY
      NYX_KIND: vm                               # vm, physical, proxmox or vps
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - /run/log/journal:/run/log/journal:ro
      - /var/log/journal:/var/log/journal:ro
```

Treat this container as root on its host: it lacks the [two processes](security.md#the-agent-on-its-host)
of the systemd agent, and asks for no password. It cannot apply system updates, and its
self-update is lost when it is recreated: where you can, prefer the
[install line or the package](agent.md#installing).

Then check that it runs, and open port 8081 or 8082:

```sh
docker compose ps                            # "running"
docker compose logs -f                       # ends with "listening on"
curl -s http://localhost:8081/api/health     # answers ok
```

The first page asks [where to keep the data](#choosing-a-database): **Local** needs
nothing else. Then create your account. Any other [variable](configuration.md#servers)
goes under `environment:`. Passkeys and MCP need [HTTPS](#https).

### Monitor and manager together

The two services and their volumes in one file. Each keeps its own data and its own
account, and each stays signed in on its own port.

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
      net.ipv4.ping_group_range: 0 2147483647
  manager:
    image: ghcr.io/midnights-ra1n/nyx-manager:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PUBLIC_URL: http://192.168.1.10:8082
    ports:
      - 8082:8082
    volumes:
      - manager-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647
volumes:
  monitor-data:
  manager-data:
```

To have the manager's overview show the monitor's panels, [link them](#linking-manager-and-monitor)
afterwards.

### With a shared database

One account for both servers: they keep their data in `db`. Make the password with
`openssl rand -hex 24` and use the same values in the three services. With these
variables the servers skip the [database choice](#choosing-a-database).

```yaml
x-db: &db
  NYX_PB_URL: http://db:8090
  NYX_PB_EMAIL: nyx@localhost.invalid
  NYX_PB_PASSWORD: CHANGE-ME                     # openssl rand -hex 24
services:
  db:
    image: ghcr.io/midnights-ra1n/nyx-db:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PB_EMAIL: nyx@localhost.invalid
      NYX_PB_PASSWORD: CHANGE-ME
    volumes:
      - db-data:/data                            # no port: only the servers reach it
  monitor:
    image: ghcr.io/midnights-ra1n/nyx-monitor:stable
    restart: unless-stopped
    init: true
    environment:
      <<: *db
      NYX_PUBLIC_URL: http://192.168.1.10:8081
    ports:
      - 8081:8081
    volumes:
      - monitor-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647
    depends_on: [db]
  manager:
    image: ghcr.io/midnights-ra1n/nyx-manager:stable
    restart: unless-stopped
    init: true
    environment:
      <<: *db
      NYX_PUBLIC_URL: http://192.168.1.10:8082
    ports:
      - 8082:8082
    volumes:
      - manager-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647
    depends_on: [db]
volumes:
  db-data:
  monitor-data:
  manager-data:
```

Create the account on the first server you open; the second shows the sign-in page.
Back up `db-data`: it holds the data of both. To update, pull and restart `db` first.

### With HTTPS

Caddy in front gets a Let's Encrypt certificate and renews it. The domain must point to
this machine and ports 80 and 443 must reach it. The monitor publishes no port, so Caddy
is the only way in. For the manager, add it the same way with a second site block.

```yaml
services:
  caddy:
    image: caddy:2.8.4
    restart: unless-stopped
    ports:
      - 80:80
      - 443:443
      - 443:443/udp
    configs:
      - source: caddyfile
        target: /etc/caddy/Caddyfile
    volumes:
      - caddy-data:/data                         # certificates
  monitor:
    image: ghcr.io/midnights-ra1n/nyx-monitor:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PUBLIC_URL: https://monitor.example.com
    volumes:
      - monitor-data:/data
    sysctls:
      net.ipv4.ping_group_range: 0 2147483647
configs:
  caddyfile:
    content: |
      monitor.example.com {
          reverse_proxy monitor:8081
      }
volumes:
  caddy-data:
  monitor-data:
```

Inline `configs` need Compose 2.23 or later. For a proxy already running on the host,
see [HTTPS behind a proxy](#https-behind-a-proxy-on-the-same-machine).

### Through the Cloudflare relay

Add the three relay lines from [Cloudflare relay](cloudflare.md#3-link-the-server) to the
server's `environment:`, and set its public URL to the Worker's address:

```yaml
    environment:
      NYX_PUBLIC_URL: https://nyx-relay.you.workers.dev
      NYX_RELAY_URL: https://nyx-relay.you.workers.dev
      NYX_RELAY_SECRET: RELAY-SECRET
      NYX_RELAY_KEY: RELAY-KEY                   # openssl rand -hex 32
```

The relay needs no inbound port: you may publish `8081` on your LAN only
(`192.168.1.10:8081:8081`). Agents add `NYX_RELAY_KEY` with the same key.

### Grafana

Grafana comes with the full file below: its `grafana` profile adds VictoriaMetrics and
the Nyx dashboard, see [Grafana](grafana.md).

### The full compose file

`packaging/docker/compose.yaml` has every service behind a profile, with its settings in
`.env`: the monitor, the manager, the shared database (`db`), the agent and Grafana. It
does what the files above do, with every setting in one `.env`.

```sh
mkdir nyx && cd nyx
curl -fsSLO https://raw.githubusercontent.com/midnights-ra1n/nyx-stack/stable/packaging/docker/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/midnights-ra1n/nyx-stack/stable/packaging/docker/.env.example
# Set NYX_MONITOR_URL and NYX_MANAGER_URL in .env, then pick the profiles:
docker compose --profile monitor --profile manager up -d
```

| Profile | Starts | Needs in `.env` |
| --- | --- | --- |
| `monitor` | The monitor | `NYX_MONITOR_URL` |
| `manager` | The manager | `NYX_MANAGER_URL` |
| `db` | The shared database, at `http://db:8090` for the servers | `NYX_DB_PASSWORD`: `openssl rand -hex 24` |
| `agent` | An agent on this machine | `NYX_AGENT_URL`, `NYX_AGENT_TOKEN`, `NYX_AGENT_KEY`, `NYX_AGENT_KIND` |
| `grafana` | Grafana with the Nyx dashboard | See [Grafana](grafana.md) |

Keep both URL lines even for a single role: Compose reads the whole file and stops on an
unset one. `COMPOSE_PROFILES=monitor,manager` in `.env` saves repeating the profiles. The
folder name prefixes the volumes (`nyx_monitor-data`), so keep it.

### HTTPS behind a proxy on the same machine

Publish the ports on localhost only, set the `https://` URLs and follow [HTTPS](#https):

```yaml
    ports:
      - 127.0.0.1:8081:8081
```

With the full file, put this in a `compose.override.yaml` under each service, with
`ports: !override`.

### ICMP probes

The `sysctls` line lets probes and IPAM scans ping without root. If your platform forbids
it, add `cap_add: [NET_RAW]` and `user: root` instead.

### Data and backups

Volumes are prefixed with the folder name, `nyx_` below: `docker volume ls` shows yours.

| Volume | Contents |
| --- | --- |
| `nyx_monitor-data` | The monitor's database, its choice of database, its local accounts, and `secret.key`, which the saved SNMP passwords are encrypted with |
| `nyx_manager-data` | The same for the manager |
| `nyx_db-data` | The shared database, with the `db` profile |

Stop the server so that the copy is consistent, then archive the volume:

```sh
docker compose stop monitor
docker run --rm -v nyx_monitor-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/monitor-$(date +%F).tar.gz -C /data .
docker compose start monitor
```

To restore, stop the server and unpack it into the volume, as the same uid:

```sh
docker compose stop monitor
docker run --rm -v nyx_monitor-data:/data -v "$PWD":/backup alpine \
  sh -c 'tar xzf /backup/monitor-2026-11-06.tar.gz -C /data && chown -R 10001 /data'
docker compose start monitor
```

### Updating

```sh
docker compose pull
docker compose up -d
```

The image tag picks the [channel](#release-channels): `stable`, `beta` or a fixed version
such as `1.5.3` (`NYX_VERSION` in `.env` with the full file). To go back after a bad update, set the previous version and run the same two
commands. Restore a backup too if the new version changed the database.

With a shared database, update `db` first. **Check on GitHub** in the UI still tells you
when a version is out, but only packages update from there.

Agents come from the monitor image, so they follow once the monitor is updated.

### Removing

```sh
docker compose down    # with the full file, add the profiles you started
```

Volumes stay. Add `--volumes` to delete them, and all your data with them.

## Choosing a database

The first time you open a server, it asks where to keep its data:

| Choice | Data | Accounts | Needs |
| --- | --- | --- | --- |
| **Local** | Inside this server | Its own | Nothing |
| **Remote** | On a `nyx-db` server | Shared with the other server, if it connects too | `nyx-db`, reachable from the server |

**Local** is the default and needs nothing: each server embeds its own database. The
external database is optional: [database.md](database.md) explains how to install
`nyx-db`, keep it private, connect the servers, move data to it, update and back it up.
In short, install `nyx-db` where the data should live, then enter its URL, email and
password on both servers: `/etc/nyx/db.env` holds the last two with packages. The second
server finds the accounts already there and shows the sign-in page. Passkeys stay bound
to the address they were created on.

Upgrade `nyx-db` first: it applies new schema changes that the servers rely on.

The choice is saved in `database.json` in the data directory. To skip the screen, as with
Ansible, set [variables](configuration.md#servers). Changing it later does not move any
data, see [troubleshooting](troubleshooting.md#a-server-does-not-start-after-a-database-was-chosen).

## Monitor and manager on separate machines

The monitor and the manager are two programs with two web interfaces, and they do not
have to be in the same place. With local databases nothing is shared, including
accounts: each interface has its own login. With a shared database they have one login.

[Linking them](#linking-manager-and-monitor) is optional.

Only the manager needs to reach the monitor. The monitor never calls the manager, so
a manager behind a home connection works with a monitor on a VPS. Use an HTTPS URL
when the link leaves your network, because the token travels with every request.

The link never copies the monitor's hosts into the manager: the manager's inventory is
kept by hand. The link only reads, for the overview's EDF Tempo, Pipelines and Monitoring
panels.

If the link goes down, each side keeps working: those panels say the monitor cannot be
reached. The monitor does not depend on the manager at all.

## Packages

Debian, Ubuntu, RHEL, Fedora and Alma, on x86_64 and arm64, with systemd. Download from
the [releases page](https://github.com/midnights-ra1n/nyx-stack/releases).

### Which packages

| Package | Contents | Install it on |
| --- | --- | --- |
| `nyx-server` | The monitor, the manager and the optional [shared database](database.md), their notifier and updater, and the agent binaries that the monitor hands out | The machine that runs Nyx |
| `nyx-agent` | The agent alone | Each host to monitor, see [agent.md](agent.md#installing) |

`nyx-server` holds the three servers, and only those you enable run: the others cost their
disk space and nothing else.

| | x86_64 | arm64 |
| --- | --- | --- |
| Debian, Ubuntu | `nyx-server_1.5.3-1_amd64.deb` | `nyx-server_1.5.3-1_arm64.deb` |
| RHEL, Fedora, Alma | `nyx-server-1.5.3-1.x86_64.rpm` | `nyx-server-1.5.3-1.aarch64.rpm` |

### 1. Install

One command, which asks what to install:

```sh
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh
```

| It asks | Enter keeps |
| --- | --- |
| What you want: the monitor, the manager, both, or the shared database alone | The monitor, or what is installed already |
| With both, whether they share one database and one set of accounts | No: each has its own |
| The address of each server, for people and agents: your domain if a reverse proxy serves it | `http://<this machine>:8081` or `:8082` |
| Whether to open the ports, when `ufw` or `firewalld` is on | Yes |
| A last confirmation, with the summary | Yes |

Then it:

1. downloads `nyx-server` for this system and architecture, and checks it against the
   release's [signed checksums](security.md#checking-a-release);
2. on an upgrade, stops the servers and saves their databases to `/var/backups/nyx`;
3. installs the package with `apt` or `dnf`, which also install what it needs (`curl`, `tar`,
   `gzip`, `openssl`, and `procps` and `iproute` when available);
4. writes the address to `/etc/nyx/<server>.env` as `NYX_PUBLIC_URL`, for a new server only;
5. starts the servers, waits until they answer, and shows the address to open:

```
------------------------------------------------------------------
 Nyx 1.5.3 is running. Open it in a browser:

   Monitor   http://192.168.1.10:8081
   Manager   http://192.168.1.10:8082
------------------------------------------------------------------
```

Nothing is installed if a check fails, and the servers it stopped are started again if the
package manager fails. Run it again at any time: to upgrade, or to add the other server.

**Without questions**, for a script or cloud-init, name the servers, among `monitor`,
`manager` and `db`. The addresses are the machine's own, and the firewall is left alone:

```sh
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh -s -- monitor manager
```

`latest` is the stable channel. For a beta, take `install-server.sh` from that release's
page instead. To read the script first, download it, then run `sudo sh install-server.sh`.

#### Without the installer

For a machine without internet access, or to see each step. Take the latest version from
the releases page. On Debian or Ubuntu:

```sh
VERSION=1.5.3 ARCH=amd64    # or arm64
BASE=https://github.com/midnights-ra1n/nyx-stack/releases/download/v$VERSION
curl -fsSLO "$BASE/nyx-server_$VERSION-1_$ARCH.deb" -O "$BASE/SHA256SUMS" -O "$BASE/SHA256SUMS.sig"
```

On RHEL, Fedora or Alma:

```sh
VERSION=1.5.3 ARCH=x86_64   # or aarch64
BASE=https://github.com/midnights-ra1n/nyx-stack/releases/download/v$VERSION
curl -fsSLO "$BASE/nyx-server-$VERSION-1.$ARCH.rpm" -O "$BASE/SHA256SUMS" -O "$BASE/SHA256SUMS.sig"
```

Check the signature and the checksum as in [Checking a release](security.md#checking-a-release),
then install, and enable the servers you want:

```sh
sudo apt install ./nyx-server_*.deb                  # Debian, Ubuntu
sudo dnf install ./nyx-server-*.rpm                  # RHEL, Fedora, Alma
sudo systemctl enable --now nyx-monitor nyx-manager  # one of them, or both
```

Keep the `./`: without it the package manager looks for the name in its repositories. The
install creates the `nyx` user and `/var/lib/nyx`.

#### Coming from 1.4.2 or older

Up to 1.4.2, each server was a package of its own, with `nyx-base`. Those versions look for
packages that no longer exist, so their **Update** button stops at the download, before
anything is changed. Run the [installer](#1-install) once instead, on each machine with a
server: press Enter to upgrade what it finds. It saves the databases, replaces the old
packages with `nyx-server`, and starts the same servers again, with their data and settings.
The **Update** button works from then on. Docker installs and agents have nothing to do.

### 2. Change the public URL

The installer asks for it. To change it later, edit the file and restart:

```sh
sudoedit /etc/nyx/monitor.env              # NYX_PUBLIC_URL=https://monitor.example.com
sudo systemctl restart nyx-monitor
```

Use `/etc/nyx/manager.env` and `nyx-manager` for the manager. Every option is in
[configuration.md](configuration.md#servers), and these files are read at each start.

### 3. Check it, then open it

```sh
systemctl status nyx-monitor               # active (running)
journalctl -u nyx-monitor -n 20            # ends with "listening on"
curl -s http://localhost:8081/api/health   # answers ok
```

Open port 8081 or 8082. The first page asks [where to keep the data](#choosing-a-database),
then you create your account. With `nyx-db`, its email and password are in
`/etc/nyx/db.env`:

```sh
sudo cat /etc/nyx/db.env
```

### 4. Open the firewall

Only what users and agents need, see [Ports](#ports). With a reverse proxy on the same
machine, open 443 instead and [bind Nyx to localhost](#https).

```sh
sudo ufw allow 8081/tcp                                        # Debian, Ubuntu
sudo firewall-cmd --permanent --add-port=8081/tcp && sudo firewall-cmd --reload   # RHEL
```

### Where things are

| Path | Contents |
| --- | --- |
| `/etc/nyx/monitor.env`, `manager.env` | Your settings. Upgrades leave them alone |
| `/etc/nyx/db.env` | Generated credentials of `nyx-db` |
| `/var/lib/nyx/monitor`, `manager`, `db` | Data. This is what you back up |
| `/usr/share/nyx/agents` | Agent binaries the monitor hands out, with their signature |
| `/usr/libexec/nyx` | `nyx-notify` and the updater |
| `/var/backups/nyx` | Databases saved by the updater, the last three per server, root only |
| `/var/log/nyx/update.log` | Steps of the last update |

| Service | Role |
| --- | --- |
| `nyx-monitor`, `nyx-manager`, `nyx-db` | The servers, as the `nyx` user |
| `nyx-update.path`, `nyx-update.service` | Root helper that installs updates |
| `nyx-agent` | The agent, as the `nyx-agent` user |
| `nyx-agent-helper` | What the agent needs root for, see [Rights on the host](agent.md#rights-on-the-host) |

### Updating

In **Settings, Updates**, press **Check on GitHub**, then **Update**. Tick **Include beta
versions** to be offered betas as well, on each server you want them on. See
[Release channels](#release-channels).

The server is unprivileged, so it only leaves a request file. A root systemd unit,
`nyx-update.path`, then runs the update. GitHub is contacted only when you press the
button. Nothing changes on the machine until every check has passed:

| Step | What happens | If it fails |
| --- | --- | --- |
| Request | The server checks that its database answers and that no earlier request is stuck | Nothing is requested, the reason shows next to the button |
| Disk space | Room to save the databases, plus 300 MB for the packages | Stops, nothing changed |
| Download | The release's [signature](security.md#checking-a-release) is checked, then each package against its `SHA256SUMS` | Stops, nothing changed |
| Snapshot | The servers on this machine stop, and each database is saved to `/var/backups/nyx` | The servers start again on the version they had |
| Install | The packages are installed, which starts the servers again | The servers start again, on whatever version is installed |
| Restart | Each server must open its port within 3 minutes: it only does once its database has migrated and answers | Marked as failed, see below |

The page shows each step as it happens, and keeps the last update under **Last update**.
On the machine, the same steps are in `/var/log/nyx/update.log`, and the details in
`journalctl -u nyx-update`. Updaters before 1.1.0 write no steps: the first update to
1.1.0 or later still runs the old one.

#### Going back after a failed update

The snapshot is named after the server and the version it was taken from, for example
`nyx-monitor-1.5.0-1-20261227-100000.tar.gz`. To put it back, install that version's
package again as in [Without the installer](#without-the-installer), then:

```sh
sudo systemctl stop nyx-monitor
sudo mv /var/lib/nyx/monitor/pb_data /var/lib/nyx/monitor/pb_data.failed
sudo tar -xzf /var/backups/nyx/nyx-monitor-1.5.0-1-20261227-100000.tar.gz -C /var/lib/nyx/monitor
sudo systemctl start nyx-monitor
```

The same goes for `nyx-manager` and `nyx-db`, with their own directory. Remove
`pb_data.failed` once everything works.

To update by hand, run the [installer](#1-install) of the new release again, or download
the new files and install them as above. Services restart by themselves, and your settings and data stay. With
`nyx-db` on a machine of its own, upgrade that one first.

Agents update themselves from the monitor, once a day at the hour set in **Settings,
Monitoring**, when **Update agents automatically** is on. You can also force one from
the host page. They take the version their monitor ships, so a monitor on beta moves its
agents to beta too. **Use beta agents** does this for the agents alone, see
[agent updates](agent.md#updates).

### Removing

```sh
sudo apt remove nyx-server      # Debian, Ubuntu
sudo dnf remove nyx-server      # RHEL, Fedora, Alma
```

To stop only one of them, `sudo systemctl disable --now nyx-manager` is enough.

Removing stops the servers and leaves your data and settings in place, so reinstalling
picks up where you stopped. To delete them too, once no Nyx package is left on the
machine, and after a backup:

```sh
sudo rm -rf /var/lib/nyx /etc/nyx
sudo userdel nyx
```

## Release channels

| Channel | From branch | Release | Images |
| --- | --- | --- | --- |
| Stable | `stable` | Normal release, `v1.2.3` | `:stable`, `:latest`, `:1.2.3` |
| Beta | `beta` | Pre-release, `v1.2.3-beta.4` | `:beta`, `:1.2.3-beta.4` |

With Docker, use the `:beta` tag (`NYX_VERSION=beta` with the full file), then pull.

A beta leads up to the stable version of the same number, so a stable release is offered
once it is out. Unticking **Include beta versions** does not go back: the server stays on
its beta until a newer stable version exists.

## HTTPS

HTTPS is required for MCP and passkeys, and strongly recommended for agents.

**Reverse proxy.** Bind Nyx to localhost so the proxy is the only way in, set
`NYX_BIND=127.0.0.1:8081` and an `https://` `NYX_PUBLIC_URL`. The proxy must send
`X-Forwarded-Proto: https`. Caddy does this by default:

```
monitor.example.com {
    reverse_proxy 127.0.0.1:8081
}
```

**Native TLS.** Set `NYX_TLS_CERT` and `NYX_TLS_KEY`. Reload by restarting the service.

## Linking manager and monitor

1. In the monitor: **Settings, Integrations, Manager link, Create link token**.
2. In the manager: **Settings, Integrations, Nyx Monitor**, enter the URL and token.
   When that URL is the monitor's [Cloudflare relay](cloudflare.md#6-the-managers-link-to-the-monitor),
   add the monitor's relay key too.

Creating a new token replaces the old one. Once the link is saved, the manager imports the
monitor's hosts into its inventory: a first sync runs at once, then every five minutes.
Bare metal and Proxmox hosts become hardware, VMs, VPS and containers virtual assets, and
only the fields still empty are filled, so nothing typed by hand is overwritten.

The manager changes nothing in the monitor. It only gives it the title, link and machines of each
[runbook](manager.md#runbooks), so that an alert can say what to do.

## Backups

### From the web interface

**Settings, Backup, Download backup** saves one JSON file with every record of the
server's database: hosts with their agent tokens and keys, probes, integrations,
notification channels and rules, status pages, IPAM, inventory, work and settings.
Tick **Include metrics history** to keep charts, uptime and past events too; it makes
the file much larger. On a [shared database](#choosing-a-database) the file holds the
data of both servers.

To restore, install a new server and pick the file under **Restore from a backup** when
creating the first account. Records keep their ids, so agents reconnect with the tokens
they already have and nothing needs reinstalling. Keep the same `NYX_PUBLIC_URL`: agents
send their reports there, and passkeys only work on the address they were made for.
Restored passkeys move to the new account.

After restoring, the server stops so that its service manager starts it again with the
restored data. systemd and Docker do this on their own; a server started by hand has to
be started again.

Files attached to records in the manager are not in it: [copy the data
directory](#copying-the-data-directory) for those, or keep [a read-only
copy](#a-read-only-copy-of-the-manager).

Accounts are not in the file, as PocketBase never hands out password hashes, and neither
is the secret that signs sessions. Restoring is only offered while the server has no
account: to restore over an install in use, start from an empty data directory.

The file holds secrets in clear: agent keys, integration and
notification passwords. Store it like a password vault export.

### Automatic backups

The same page makes that file on its own, **every day, week or month** at the hour you pick, and
keeps the last ones, 14 by default. Each server has its own setting. **Save and back up now** tries
it at once.

| Destination | To fill in |
| --- | --- |
| A folder of this server | A full path, or nothing for `backups` in the data folder. Files are readable by the server only |
| S3 storage | The address of the service without the bucket, the bucket, both keys, and the region if it has one. Works with AWS, MinIO, Garage, Backblaze, Scaleway and others |
| Nextcloud or WebDAV | The address of a folder, such as `https://cloud.example.org/remote.php/dav/files/me/nyx`, and an app password |

Files are named `nyx-backup-monitor-20270102-0300.json`, in UTC. Only files of that name and of the
same server are deleted, so others can share the place. Two monitors, as in a cluster, need a folder
each. The keys to the destination are [sealed](security.md) in the database.

The file holds agent keys and passwords in clear, so an address outside your network needs HTTPS.

A failure sends one `state` [notification](notifications.md), then another when it works again. It
is tried again every hour. Keys that may write but not delete work too: the backup counts, and the
page says that older ones stay. A backup made this way holds no passkey nor API token, as they
belong to an account.

A folder outside the data folder must be opened to the server first. With Docker, mount it and let
user 10001 write in it. With the packages, for the monitor:

```sh
sudo systemctl edit nyx-monitor      # add the two lines below
# [Service]
# ReadWritePaths=/mnt/nas/nyx
sudo chown nyx /mnt/nas/nyx && sudo systemctl restart nyx-monitor
```

### A read-only copy of the manager

Another manager, on another machine, can keep itself a copy of yours: inventory, addresses, map,
work, attached files, notification rules and settings. If the first machine is lost, everything can
still be read there. It has nothing to do with the monitor's
[cluster](monitoring.md#cluster-beta): nothing switches over by itself.

1. On your manager, **Settings, Backup**, **Create copy token**.
2. On the other one, same page, **Copy of another manager**: the address and the token. It needs a
   database of its own, not one [shared with a monitor](#choosing-a-database). One that already
   holds records asks you to agree to lose them.

It asks every 15 minutes, and only receives the collections that changed. While it copies, it
refuses changes, sends no reminder, and syncs with neither Nextcloud nor the monitor: your manager
does. It has accounts of its own. The history of changes of each record, the audit log and sent
notifications are not copied.

**Stop copying** turns it into a manager like any other, with all it holds. Do it once the first one
is off, or both will send reminders and sync the same calendar. A first manager found empty,
as after it was installed again, deletes nothing from the copy.

What is deleted on your manager is deleted from the copy at the next turn, so it does not replace
a backup. The copy holds the same secrets: see [Security](security.md#copies-of-a-server).

### Copying the data directory

Everything durable is in each server's data directory: back up `/var/lib/nyx/monitor`
and `/var/lib/nyx/manager`, or `/var/lib/nyx/db` on the `nyx-db` host, or the matching
volumes, as shown [for Docker](#data-and-backups). Stop the server first, or use a tool
that can copy a live SQLite database.

The manager can also export its inventory as JSON from **Settings, Data**, for reading or
for another tool. It is not a backup: nothing restores it.

## Upgrading from a release with a separate database

Before embedding, one PocketBase served both roles. Each server now starts from a full
copy of that database, as a local one, so accounts and settings carry over and then
evolve separately. The existing `NYX_PB_*` credentials keep it that way, with no choice
to make.

With packages this is automatic, and `/var/lib/nyx/pb` stays until you delete it.

With Docker, copy the old volume before the first start. The `nyx` prefix is your compose
project name:

```sh
docker compose stop
for role in monitor manager; do
  docker volume create nyx_$role-data
  docker run --rm -v nyx_pb-data:/from -v nyx_$role-data:/to alpine \
    sh -c 'cp -a /from /to/pb_data && chown -R 10001 /to'
done
docker compose up -d --remove-orphans
```

## Ports

| Port | Service | Reachable from |
| --- | --- | --- |
| 8081 | Monitor | Users and agents |
| 8082 | Manager | Users |
| Random, loopback only | Local database | Its own server |
| 8090 | `nyx-db` | The servers only. Private network or HTTPS |
| 3000 | Grafana (`grafana` profile) | Users |
