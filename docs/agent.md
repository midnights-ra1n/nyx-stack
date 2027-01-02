# Agent

A single static binary written in Go, run by systemd as two services: `nyx-agent`, which talks to
the monitor as a user without any right, and `nyx-agent-helper`, which is root and never touches the
network. See [Rights on the host](#rights-on-the-host). It opens no port: it calls the
monitor every 15 seconds (every 60 while nobody uses the monitor, with the eco pace on). It is
about 9 MB on disk. The `install` job of the CI measures its memory and CPU on Linux for each commit.

## Rights on the host

| Service | Runs as | Does |
| --- | --- | --- |
| `nyx-agent` | `nyx-agent`, a user of its own, in the `systemd-journal` group to read logs. No capability, no way to gain one, a read-only system | Talks to the monitor, reads `/proc`, `/sys`, the journal and systemd |
| `nyx-agent-helper` | root | Answers `nyx-agent` on a Unix socket only that user can open, for a fixed list of things: SMART, Docker, the firewall, Proxmox, the package index, and the changes below |

Most things ask for nothing. What changes the system asks for the **user name and password of
someone who may use sudo on that host**, or of root where there is no sudo, as on Proxmox:

| Asks for a password | Does not |
| --- | --- |
| Update system, Clean up | Every reading, logs included |
| Firewall rules, package sources | Looking for updates |
| Starting, stopping and restarting a service | Starting, stopping and restarting a Docker container |
| Updating the image of an OCI container | Updating the agent, when a Nyx release signed it |
| | Installing the agent in a new LXC container |
| | The shutdown when a UPS runs out, as nobody may be there to type |

- The browser encrypts the password for that host alone. The monitor carries it to the host without
  being able to read it, and stores it nowhere. How, and against what:
  [Security](security.md#the-agent-on-its-host).
- The first time, you compare the key of the host with what `sudo nyx-agent sudo-key` prints there.
- **Do not ask again for 15 minutes** keeps it in the memory of the page. Reloading forgets it.
- It takes HTTPS, like passkeys: over plain HTTP, someone on the network could change the page.
- The account needs a password: one that only signs in with an SSH key has none to type. The host's
  own PAM checks it, so its delays and lockouts apply. Five wrong ones close the gate for 15 minutes.

### Choosing what asks

Only root decides, on the host itself. Takes effect at once; the interface follows within a minute:

```sh
sudo nyx-agent allow update_system   # no password any more for system updates
sudo nyx-agent deny container        # ask for Docker containers too
sudo nyx-agent sudo-key              # the key of this host, to compare with the interface
```

The names are `update_system`, `clean_system`, `firewall`, `repos`, `service`, `update_oci`,
`container`, `power_off` and `install_in_ct`. They are kept in `/etc/nyx/agent-allow`.

**Install system updates automatically** only works on hosts with `update_system` allowed, as
nobody is there to type a password. The others are checked, and wait for you.

### Agents from before 1.6.0

**Update the monitor first.** An older one cannot ask for a password nor hand out the signature of an
agent: with **Use beta agents** on it, the new agents report but refuse what needs a password, and
their own updates, until the monitor is updated.

They ran as root. The update moves them by itself: the new agent makes its user, writes the two
services and starts again under them, see `journalctl -u nyx-agent-setup`. Should that fail, it
goes on as root and says so in its log; `sudo nyx-agent setup` tries again. An LXC container without
the **nesting** option cannot mount what the read-only system needs: that part is then left out
(`/etc/systemd/system/nyx-agent.service.d/50-nyx-sandbox.conf`), the user without rights stays.
Changes you made in the service file itself are replaced: move them to `systemctl edit nyx-agent` first.

In Docker and on Home Assistant OS there is no systemd to run two services: the agent does it all
in its container, with the rights you gave that container, and asks for no password.

## Installing

### Add host

In the monitor, choose **Add host** and give the host a name. **Type** starts on
**Automatic (detected by the agent)**: the agent finds out whether it runs in a VM, an LXC
container, on bare metal or on Proxmox, see [host types](#host-types). Pick a type only
for a VPS, which nothing on the machine shows, or to set it from the start. **Runs on**
files a VM under one of your physical or Proxmox servers.

![The install command of a new host](images/add-host.png)

**Get the install command** then shows one tab per way to install:

- **Linux**: the line below, run as root
- **Home Assistant OS**: the app's repository and settings, see
  [the agent on Home Assistant OS](home-assistant.md#the-agent-on-home-assistant-os)
- **Ansible**: the role's variables, see [Ansible](#ansible)
- **Windows (beta)**: the lines for the tray agent's configuration, see [Windows](#windows-beta)

Below, the page waits for the agent's first report and says when the host is online.
An automatic host is recorded as `vm` until that report. The Linux line:

```sh
curl -fsSL https://monitor/install.sh | sudo sh -s -- \
  --url https://monitor --token TOKEN --key KEY --kind vm
```

The line uses the monitor's public URL. If the host reaches the monitor at another
address, such as a LAN name or a VPN address, change **Monitor URL** above the command.
Your browser remembers it, and the host page offers the same with **Show install
command**. Without `NYX_PUBLIC_URL`, Nyx suggests the address in your browser.

Add `--ct-autoinstall` on Proxmox to have the agent installed in its containers, see
[Proxmox containers](#proxmox-containers). On `physical` and `proxmox` the script installs smartmontools, because SMART is mandatory there. It does so too for a `vm` that `systemd-detect-virt` finds on bare metal, since the agent will list it as physical.

### DNS servers

By default the agent finds the monitor through the host's resolver. When that resolver
should not be used, say NextDNS runs on the host, give the agent its own servers:
`--dns 1.1.1.1,1.0.0.1` in the install line, `nyx_agent_dns` in Ansible, `NYX_DNS` in
`/etc/nyx/agent.conf`, or **DNS servers** in the **Agent** panel of the host page. The
servers serve only the agent's calls to the monitor, nothing else on the host changes.
From the interface the change is live: the agent keeps the new servers only if the
monitor answers through them, then restarts. The first server that answers is used,
the next ones are fallbacks. The agent asks over plain UDP port 53; TLS still checks
that it reaches the real monitor.

To change many agents at once, **Change DNS** on the **Hosts** page sends the same servers
to the online agents you tick. Each row then shows, live, whether its agent took them or
why it kept its previous servers. With **Hosts added later too** ticked, the servers are also
saved as **DNS for new agents** (Settings → Monitoring): the install command of every new
host carries them, and an agent installed another way, by Ansible without `nyx_agent_dns` or
in a Proxmox container, receives them with its first report.

### Through the Cloudflare relay

When the monitor is reached through the [Cloudflare relay](cloudflare.md), the agent seals
every call with the relay key, so Cloudflare forwards reports it cannot read. Nothing
else changes: the agent still only connects outwards, keeps [one socket](#one-connection),
and still signs each report with its own key. **Add host** adds `--relay-key` to the install line, and
`nyx_agent_relay_key` to the Ansible variables, when the monitor URL you type is the
relay's address. By hand, add `NYX_RELAY_KEY=` to `/etc/nyx/agent.conf` and restart the
agent. Without the key, the same agent talks to the monitor directly, so a host on the
LAN can keep the monitor's local address.

### Ansible

The role in `packaging/ansible/roles/nyx_agent` takes the same four values:

```yaml
- hosts: nyx_hosts
  become: true
  roles:
    - role: nyx_agent
      vars:
        nyx_agent_url: https://monitor.example.com
        nyx_agent_token: "{{ vault_nyx_token }}"
        nyx_agent_key: "{{ vault_nyx_key }}"
        nyx_agent_kind: physical
```

`nyx_agent_kind` takes `vm`, `physical`, `proxmox`, `vps` or `lxc`, like the install
line. On `proxmox`, set `nyx_agent_ct_autoinstall: true` so that the host installs the agent in its LXC
containers. It is the **Manage LXC containers from this host** box of the interface.

Each host needs its own token and key, so create them with **Add host** and keep them
in Ansible Vault. Changing `nyx_agent_kind` and replaying the playbook changes the
host type without reinstalling. Every variable is listed in the role's
[README](../packaging/ansible/README.md).

### Windows (beta)

`nyx-agent-win.exe` lives in the notification area. In this beta it keeps the
configuration and shows whether the monitor answers. It does not report metrics yet, so
the host stays **Waiting for install** in Nyx.

Its configuration is `%APPDATA%\Nyx\agent.conf`, or the path in `NYX_AGENT_CONFIG`:

```ini
NYX_URL=https://monitor
NYX_TOKEN=TOKEN
NYX_KEY=KEY
NYX_KIND=vm
```

The **Windows (beta)** tab of **Add host** gives these lines. In the tray menu,
**Edit configuration...** opens the file in Notepad, **Reload configuration** reads it again
(it is also read every 30 seconds), and **Type** sets `NYX_KIND` to VM, Physical server or VPS,
keeping the other lines. LXC and Proxmox are Linux only.

### Package

```sh
sudo apt install ./nyx-agent_*.deb
sudo nyx-agent configure --url https://monitor --token TOKEN --key KEY --kind vm
sudo systemctl start nyx-agent
```

### Docker

Copy the [minimal agent compose file](deployment.md#minimal-compose-files), or use the
`agent` profile of the full `compose.yaml`. It needs the host's PID namespace and
network, and privileges for SMART. It cannot apply system updates, the
self-update is lost when the container is recreated, and it has all the
[rights](#rights-on-the-host) of root, so prefer systemd where you can.

### TrueNAS SCALE

Use the same **Add host** command, as root in **System, Shell** or over SSH, with the type
**Physical server** (or **VM** for a virtualised TrueNAS). The installer sees TrueNAS and
adapts, as its system is read-only and replaced by each upgrade:

- The binary and its settings go to `.nyx-agent` on the first data pool, such as
  `/mnt/tank/.nyx-agent`. Add `--dir /mnt/POOL/some/dataset` to choose.
- A **Post Init** script, *Nyx agent*, appears under **System, Advanced, Init/Shutdown
  Scripts**: it puts the service back at each boot, so the agent survives upgrades.
- smartmontools is already there; nothing is installed with apt, which TrueNAS turns off.
- The user `nyx-agent` must be able to reach the folder: each folder above it needs the execute
  right for everyone. Otherwise the agent runs as root at the next boot, and its log says so.

With Ansible, set `nyx_agent_dir` for the same choice.

On top of what any host sends, a TrueNAS host reports:

| Data | From | Shown |
| --- | --- | --- |
| Version | `/etc/version` | As the system, `TrueNAS 25.04.2` |
| Alerts not dismissed | `midclt call alert.list` | On the host page; warnings and errors also open alerts in Nyx |
| Replication, periodic snapshot and cloud sync tasks, with their last run | `midclt call replication.query`, `pool.snapshottask.query`, `cloudsync.query` | On the host page; a failed run of an enabled task opens an alert |
| A TrueNAS release on offer | `midclt call update.check_available` | As the one pending update of the host |

The middleware is asked every 5 minutes, four calls in all. Pools, datasets, the ARC, disk
activity and SMART come from `zpool`, `zfs`, `/proc` and `smartctl`, as on any Linux host,
which cost far less. Apps run on Docker since TrueNAS 24.10, and show as containers.

**Update system** and **Clean up** are refused on TrueNAS: it updates as a whole, from its
web interface under **System, Update**. The agent updates itself as anywhere else, in its
folder on the data pool.

To remove it: `sudo /mnt/POOL/.nyx-agent/nyx-agent uninstall` removes the service, the
Post Init script and the folder.

## Host types

| Type | SMART | Proxmox guests | Notes |
| --- | --- | --- | --- |
| `vm` | no | no | Virtual machines |
| `lxc` | no | no | LXC containers. Set by itself when the agent runs in one |
| `vps` | no | no | A rented machine, usually a VM |
| `physical` | yes | no | Bare metal without Proxmox |
| `proxmox` | yes | yes | Lists guests. Can watch its containers without an agent inside |

Change the type from the host page. The monitor sends the change to the agent, which
applies it without restarting anything or losing history. On the host itself:

```sh
sudo nyx-agent set-kind vps          # vm, lxc, physical, proxmox or vps
sudo nyx-agent set-kind proxmox --ct-autoinstall
```

It restarts the agent, whose next report moves the host in Nyx. The host page also sets
what a host runs on (**Runs on**), which files it under that server in the host tree.

The agent checks the choice against the machine, with `systemd-detect-virt`, and reports
what it finds. A machine picked as `vm`, `lxc` or `physical` that turns out to be something
else is listed as what it is, and SMART follows. A VM or physical machine with
`/usr/bin/pveversion` is a Proxmox node and is listed as `proxmox`. `proxmox` and `vps` stay as picked, since
a VPS shows nothing on the machine and a Proxmox node can be nested: a VPS is usually a VM, sometimes a container, and a
provider can hide its hypervisor. The inventory of the manager lists a VPS as a VM.

### Proxmox containers

With **Manage LXC containers from this host** (`--ct-autoinstall` in the install command)
the agent installs itself in the containers:

- the monitor keeps a host for each container, under its Proxmox host, and asks the
  Proxmox agent to run `pct push` and `pct exec` to install the agent there as type `lxc`.
  It needs no `curl` in the container, only systemd. New containers get it too. A failed
  installation is tried again every hour
- until the container's own agent reports, the Proxmox agent reads what Proxmox measures,
  so the container shows figures at once. Then the container's agent takes over
- **OCI containers** (created from an image) have no init to run the agent: they are never
  installed, and the Proxmox host measures them for good
- the container reaches the monitor at the address the Proxmox host uses

- every container gets a host of its own, under its Proxmox host, of type `lxc`, including
  new ones. CPU, memory, root disk, network, uptime, OS and address follow every 30 s,
  with history, alerts and status like any host. The address is the static one, or what
  `lxc-info` reports for DHCP
- CPU is a share of the cores given to the container
- a stopped container shows as stopped, and raises the same alert as a host going silent
- a destroyed container leaves Nyx
- logs, updates and Docker state need an agent: OCI containers do not have them

With the option off, the containers that exist when the Proxmox agent first reports are
left alone, and only the ones created after get the agent, the same way. Existing Proxmox
agents do this without being reinstalled. A new container gets a host as soon as Proxmox lists
it, and the agent once it runs; until its own agent reports it shows no figures, since the
node reads containers only every 5 minutes. A new OCI container gets no host. Turning the
option off removes the hosts of watched containers without an agent, and their history. VMs are always listed under their Proxmox host,
and need an agent of their own for metrics.

The figures are read every 30 s with the option on, every 5 minutes with it off, from the two
files Proxmox keeps in memory for its own interface, `/etc/pve/.vmlist` and `/etc/pve/.rrd`. Only
when these cannot be read does the agent start `pvesh`, which is heavier than the rest of the agent.

An agent installed by hand in a container with the type `lxc` is tied to it by name and used
the same way. Remove one with `nyx-agent uninstall` inside the container, and the Proxmox
host takes over a minute later.

### OCI containers

Proxmox VE 9.1 and later can start a container from an OCI image. When such an image
starts anything other than an init, Proxmox writes an `entrypoint` key in
`/etc/pve/lxc/<vmid>.conf`. The container then runs that one application, with no
systemd to start the agent, and often no shell, `curl` or package manager.

The agent on the Proxmox host reads that key and reports the guest as `oci`. It is watched
like any other container, so this does not limit its figures.

An agent started by hand in an OCI container does report CPU, memory, disks and network.
The host page then warns that logs, updates and Docker state stay empty when the image
has no journald, package manager or Docker.

#### Updating the image

Proxmox has no command to move an OCI container to a newer image, and does not record
which image a container came from. Nyx does both, from the **Image** panel of the
container's **Maintenance** tab:

1. Name the image it follows, such as `docker.io/library/nginx:latest`.
2. **Update image** asks the agent of its Proxmox host to:
   - pull the image into the first storage that holds container templates (`local` when it
     does), through `pvesh create /nodes/<node>/storage/<storage>/oci-registry-pull`;
   - stop the container, then make it again under the same VMID from the new template, with a
     new system disk of the same size, on the same storage, privileged or not as before;
   - put back its settings: name, CPU, memory, network with its MAC address, mount points,
     options, notes and environment. What it runs (`entrypoint`, `lxc.init.*`), its system
     and architecture come from the new image;
   - keep the old system disk as an `unusedN` volume, named in the notes, and start the
     container again if it was running.
3. If it does not start, the old settings and disk come back, it starts on its old image,
   and the new disk is deleted. The answer under the button says which happened.

Nothing on a mount point is touched: keep the data of an application there, as with Docker
volumes. What it wrote on its system disk stays on the old disk until the next update, which
deletes it once the container has started on the newer image. Until then, it can be
attached again by hand.

Refused: a container with snapshots (they would point at a disk it no longer uses), locked
by a task, or with its own `lxc.idmap`. The agent keeps a copy of the settings in
`/var/lib/nyx-agent/ct<vmid>.conf` while it works, should it stop halfway.

Once Nyx has made a container from its image, it compares the image with its registry each
day, with **Look for newer container images**, and the panel says **Newer image available**.
The daily notification of container updates names it too.

Application containers are a technology preview of Proxmox VE: try an update on a container
you can lose first.

## Report pace

The monitor sets the pace in each answer:

| When | Every | Reports per host per day |
| --- | --- | --- |
| By default | 15 s | 5,760 |
| With **Slow agents down while nobody looks** on (Settings, Monitoring), nobody used the web interface in the last 2 minutes | 60 s | 1,440 |
| A system or agent update runs | 5 s | while it lasts |

Live is the default so that Grafana and the pages always show the last 15 seconds. With
the eco pace on, when you open the interface, each agent speeds up after its next report, so within a
minute. Commands such as a deploy or an update also start at that next report. Wall
displays, status pages and MCP calls do not speed agents up. A host goes offline after
two missed reports at its pace, plus 30 seconds: 1 minute at full pace, 2.5 minutes idle.

### When the monitor is out of reach

The agent keeps trying, and what it measured meanwhile is not sent later. When the monitor has
a [stand-in](monitoring.md#a-stand-in), the agent knows its address from the monitor's answers
and keeps it in its configuration (`NYX_BACKUP_URLS`). After a minute without the monitor it
reports to the stand-in, with the same token and key, asks the monitor again every minute, and
goes back as soon as it answers. An address is only taken from a signed answer of the monitor
itself, and a stand-in that does not sign its own is not listened to.

### One connection

The agent keeps one WebSocket open to the monitor (`/agent/v1/ws`) or to the
[relay](cloudflare.md) (`/_relay/ws`), and sends its reports and live logs over it. The
monitor's name is looked up once per connection, not once per report, so the agent does
not fill the log of a DNS server such as Pi-hole or AdGuard Home, and through the relay a
report costs no Cloudflare request. Each call is still signed with the host key.

The connection is meant to stay up for days:

- **Kept alive, cheaply.** Reverse proxies close a quiet connection: nginx after 60
  seconds by default, Cloudflare after 100. The agent pings every 25 seconds between two
  reports, a frame of 6 bytes. The monitor only pings agents that stay quiet for 30
  seconds, which keeps older agents connected too. All told, about 1 MB a day per agent,
  and no request in the proxy's log.
- **Few DNS lookups.** The monitor's name is looked up when a connection opens, and its
  addresses are used again for the next minute, so a flapping link does not flood a DNS
  server such as Pi-hole or AdGuard Home.
- **Reconnects by itself.** A connection that dies, closed by a proxy or silent for 80
  seconds although both ends ping, is replaced while the agent waits, before the next
  report. While the monitor stays out of reach (no network, nothing listening, or a proxy
  answering 5xx while the monitor restarts), the agent tries again after 5 seconds, then
  10, 20 and so on up to 5 minutes, and keeps its reports for when it is back. It does not
  fall back to HTTPS then, as HTTPS would fail the same way.
- **Only what changed.** Docker containers, services, SMART and the rest are sent when
  they change. systemd services go out at once when one changes state, and with fresh
  memory and CPU figures every 5 minutes.

When something answers but refuses the WebSocket, because the monitor is older than the
agent or a reverse proxy drops WebSockets, the agent logs
`websocket to … refused, using HTTPS for 10 minutes` and sends each call as an HTTPS
request until it tries again. Behind nginx, let `/agent/v1/ws` upgrade:

```nginx
location /agent/v1/ws {
    proxy_pass http://127.0.0.1:8081;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 15m;
}
```

Caddy and Traefik pass WebSockets on as they are. Agent binary downloads still use HTTPS.

## What is collected

| Data | Frequency | Notes |
| --- | --- | --- |
| Uptime, CPU, RAM, swap, network, disk usage | Each report | In an LXC container, CPU comes from its own cgroup, as a share of the cores it may use: `/proc/stat` there is the host's |
| Load average, CPUs, traffic per interface | Each report | `/proc/loadavg`, and the interfaces the network totals count |
| Disk activity | Each report | Bytes read and written per second, and busy time, of each whole disk, from `/proc/diskstats`. None in an LXC container |
| Temperature | Each report | The highest sensor, and each one with its name, single cores left out. None in an LXC container, which would only see its host's |
| Docker containers | When changed | Through `/var/run/docker.sock`, skipped if absent. CPU and memory come from the containers' cgroups, or from Docker where these cannot be read. With the digest of each image, to tell when it has a newer version |
| systemd services | Once a minute, when changed | Every loaded service: state, since when, main PID, memory, CPU share, restarts, start at boot, type, last result and unit file. At most 400 services. See [Services](#services). Skipped without systemd |
| VPN tunnels | Each report | Interface, type, address and traffic |
| Pending system updates | Daily | At the hour set in the monitor. With the CVEs each fixes and its severity: `dnf updateinfo`, or the Debian and Ubuntu changelogs of security updates (up to 40 per check). See [CVEs](monitoring.md#cves) |
| Pools (ZFS, mdadm, Btrfs) | Every 5 min, when changed | State, and what is wrong; for ZFS also size, space in use, fragmentation and the error counts of its disks. See [Pools, UPS and graphics cards](monitoring.md#pools-ups-and-graphics-cards) |
| ZFS cache and datasets | Every 5 min, when changed | ARC size, its limit, hits and misses from `/proc/spl/kstat/zfs/arcstats`; each file system and volume with `zfs list`: used, available, data alone, compression ratio, quota. The 300 biggest at most |
| TrueNAS | Every 5 min, when changed | Alerts and tasks from its middleware. See [TrueNAS SCALE](#truenas-scale) |
| UPS | Once a minute, when changed | From the NUT server of the host, `127.0.0.1:3493`, and its apcupsd daemon, `127.0.0.1:3551`. Nothing is started where there is none |
| Graphics cards | Once a minute, when changed | NVIDIA through `nvidia-smi`, AMD and Intel's discrete cards through sysfs: load, memory, temperature, power, as far as the driver tells |
| Fans | Each report | The speed of each, from the kernel's hardware sensors. None in an LXC container |
| SMART health and remaining life | Periodically | Physical hosts. Summarised as a simple state. Soldered flash (eMMC) too, whose wear the kernel gives without smartctl |
| Logs | Once a minute, when there are new lines | Warnings and above, through journald |
| Live logs | Every 2 s, only while someone watches this host | Info and above, nothing stored. See [live logs](monitoring.md#live-logs) |

| Restart needed | Each report | `/run/reboot-required`, or a newer kernel in `/lib/modules` than the running one. With what it waits for: `/run/reboot-required.pkgs`, `dnf needs-restarting -r` (run at the daily check), `kernel`. See [Restart urgency](monitoring.md#restart-urgency) |
| Firewall | 5 min, and right after a change | Tool, default policy, incoming rules, ports open to the network. See [Firewall](#firewall) |

Package managers supported for updates are apt and dnf.

### Services

systemd answers every question from one thread, and describing a service in full costs it far
more than it costs the agent. So the agent asks for the list of services once a minute, a
single D-Bus message, and for the details of a service only when it appears, changes state
or restarts. The details of the others are read again in turn, all of them in 30 minutes: a
service enabled or disabled by hand can take that long to show. CPU and memory come from the
kernel, in the service's cgroup, and cost systemd nothing. The method comes from
[Beszel](https://github.com/henrygd/beszel)'s agent.

The agent can also serve these figures to Prometheus itself, on a port of your choice,
for Grafana without the monitor. It is off by default. See
[Grafana](grafana.md#scraping-the-agents-directly).

## Firewall

The **Firewall** block of a host page shows the tool that filters incoming traffic, what
happens to traffic no rule matches, the incoming rules in the order they apply, whether
they come back after a restart, and the ports open to the network with whether anyone can
reach them. Ports bound to loopback are left out, since the network cannot reach them.

| Tool | Read | Rules added and removed |
| --- | --- | --- |
| ufw | `ufw status` | With `ufw`, saved by ufw itself |
| firewalld | Default zone: services, ports and rich rules | Runtime first, then `--permanent` once it held |
| iptables (legacy or nft) | From `INPUT` on, IPv4 and IPv6, following your own chains | In the `NYX-INPUT` chain; see [Saving iptables rules](#saving-iptables-rules) |
| nftables | Chains hooked on `input`, and the full ruleset | No: edit `/etc/nftables.conf` |

The agent picks the tool that is on: ufw, then firewalld, then nftables with its own
`inet` table, then iptables with rules. A host with ufw or firewalld installed but off
shows it as off, and rules can be added once you turn it on from the host.

### Rules already there

Every rule already on the host is listed and can be removed, whoever made it. With
iptables, the agent follows the jumps from `INPUT` into chains of your own, such as the
`FW-INPUT` chain the server-deploy playbook uses, and shows their rules in place, with the
chain name. Chains that other tools build at start are shown as a single jump and never
opened, saved or changed: Docker (`DOCKER*`), fail2ban (`f2b-*`), libvirt, Kubernetes,
CNI, Tailscale (`ts-*`), NetBird and CrowdSec. A rule removed by Nyx is removed with its
exact arguments, only if it is still listed, so a rule that changed meanwhile is left
alone.

### Adding a rule

Pick allow, drop or reject, a protocol, a port or range, and a source: empty, or the word
`anywhere` (also `any`, `all`, `partout`, `tout` or `*`), for everyone. A rule for a source goes first, others last: "allow my LAN" then "drop for
everyone" works in either order of creation. In the list of open ports, **Allow** opens
a blocked port in one click. Rules added by Nyx carry the comment `nyx` unless you give
one.

With iptables, Nyx's rules go in its own chain, `NYX-INPUT`, jumped to first from `INPUT`
for all traffic but loopback. Your rules and your playbook's chains stay as they are, and
a playbook that reloads only its own chains (`iptables-restore --noflush`) leaves Nyx's
rules alone.

### Docker

A port published by Docker never reaches `INPUT`: Docker redirects it before, so ufw,
firewalld and iptables rules on the host do not apply to it. The only place that filters
it is Docker's `DOCKER-USER` chain, whatever tool the host uses.

The list of open ports takes published ports from Docker's API, with the container's
name, also when no `docker-proxy` listens on them. Their reachability comes from
`DOCKER-USER` alone. A rule for such a port goes in `DOCKER-USER` on its own, matching the
port the client asked for (`--ctorigdstport`), since Docker has already rewritten the
destination when the chain sees it. Allowed traffic goes back to Docker (`RETURN`), so
Docker's own isolation still applies.

Docker starts with an empty `DOCKER-USER` after a restart. The agent keeps the rules of
`DOCKER-USER` and `NYX-INPUT` in `/etc/nyx/firewall.rules` and puts them back when it finds
the chain empty, on its first report after a restart, then every 5 minutes. This works
with ufw and firewalld too. Emptying one of these chains by hand brings its rules back:
remove them from Nyx instead.

### Saving iptables rules

On Debian and Ubuntu, `netfilter-persistent` (package `iptables-persistent`) loads
`/etc/iptables/rules.v4` and `rules.v6` at boot. On RHEL, Fedora and Alma,
`iptables-services` loads `/etc/sysconfig/iptables` and `ip6tables`.

- **Neither is installed:** the block says so and offers to install the right package.
  The agent sets it up not to save on its own, installs it without removing anything (on
  Ubuntu it would replace ufw otherwise), then saves the current rules.
- **The live rules differ from the boot file:** shown as **Not saved**, with a **Save
  rules** button. Rules changed by hand or by a script are not lost at the next restart
  this way. Comments and counters do not count as a difference, but a file written by hand
  in another form than `iptables-save` does, until it is saved once.
- **After a change from Nyx:** the boot file is written again, but only if it matched the
  live rules before. Otherwise it is left alone and the result says so, so a change you
  were still testing by hand is not saved by surprise.

Saving writes `iptables-save` without the chains of the tools listed above, which make
their own at start: Docker's, saved, would come back at boot pointing to containers that
are gone. `DOCKER-USER` is kept. The previous file stays next to it as `.nyx-bak`.

A playbook that writes the boot file, such as server-deploy's `rules.v4`, replaces what
Nyx saved there at its next run. Rules in `NYX-INPUT` and `DOCKER-USER` still come back,
from the agent.

### Safety

Before a change, the agent saves the rules: the output of `iptables-save`, the ufw rule
files, or nothing for firewalld, whose change stays runtime until it held. After it, the
agent calls the monitor. If that fails three times in 15 seconds, it puts the rules back
and reports the failure. SSH is not tested this way: Nyx asks for confirmation before a
change that could block port 22, and since the agent does not use SSH, you can still undo
such a rule from Nyx.

## Package sources

The **Package sources** panel of a host, under **Maintenance**, shows its repositories the same
way whatever holds them:

| System | Where its sources are |
| --- | --- |
| Debian 12 and older, Ubuntu 22.04 | One `deb` line each in `/etc/apt/sources.list` and `sources.list.d/*.list` |
| Debian 13, Ubuntu 24.04 | Blocks of fields in `/etc/apt/sources.list.d/*.sources` |
| Debian's cloud images | The same, pointing to mirror lists in `/etc/apt/mirrors/*.list` |
| RHEL, Fedora, Alma | `/etc/yum.repos.d/*.repo` |

**Debian** or **Ubuntu** sets the system's own repositories as a whole: the mirror and its
protocol, stable updates, backports, the components (`contrib`, `non-free`,
`non-free-firmware`, or Ubuntu's) and source packages. Nyx writes the change in the format the
host already uses, and the confirmation lists the files. Security fixes keep their server, as few
mirrors carry them, and only take the protocol. They can be turned on here, not off.

A repository counts as the system's by its signing key, else by its server, else by a mirror's
usual `/debian` address. Docker, Tailscale or Proxmox, which also have `/debian` in theirs, are
under **Other repositories**. There you can:

- Switch one off and on again without losing it, such as Proxmox's enterprise repository.
- Edit its address, suites and components, or remove it.
- **Add a repository** (Debian and Ubuntu): paste the `deb …` line of its documentation in
  **Address** to fill the form, and the text of its signing key in **Signing key**. The key is
  kept inside the source file, so nothing else is needed on the host. This takes apt 2.4 or later
  (Debian 12, Ubuntu 22.04); on an older system, put the key on the host and give its path.

**Edit the files by hand** shows the files themselves, for anything else.

After writing, the agent refreshes the package index (`apt-get update` or
`dnf makecache`). When the refresh fails, for an unknown server or a missing signing
key, every file is put back and the panel shows the error. A source that was
already failing makes every change fail the same way: switch it off or fix it first, in one change.

An agent older than 1.5.0 refuses these changes and does not read mirror lists: update it
first.

## Files

| Path | Purpose |
| --- | --- |
| `/usr/local/bin/nyx-agent` | Binary (`/usr/bin` when installed from a package) |
| `/etc/nyx/agent.conf` | Configuration, written by root and read by the agent (mode 0640, group `nyx-agent`). On TrueNAS, a link to `agent.conf` in the agent's folder on the data pool, where the two files below are too |
| `/etc/nyx/agent-sudo.key` | The private key passwords are encrypted for, root only. Made on the host, it never leaves it |
| `/etc/nyx/agent-allow` | What asks for no password, once `nyx-agent allow` or `deny` changed it |
| `/etc/systemd/system/nyx-agent.service`, `nyx-agent-helper.service` | The services (`/usr/lib/systemd/system` from a package). Put your changes in `systemctl edit` |
| `/run/nyx-agent/` | tmpfs: journal cursors |
| `/run/nyx-agent-helper/sock` | The socket between the two |

## Removing

On the host, as root:

```sh
sudo "$(command -v nyx-agent)" uninstall
```

This stops and disables the two services, and removes the binary, the units, the user, the key and
`/etc/nyx/agent.conf`, or the package if it came from one. `/etc/nyx` goes too, unless a
server on the same host still uses it. It works without the monitor. The dialog behind
**Delete host** shows this line.

Then delete the host in the monitor, where deleting alone only stops accepting the
agent: it would keep running and being refused. Its history ages out with the retention.

With `apt`, `apt purge nyx-agent` removes the settings and the key too; `apt remove` keeps them.

Left in place on purpose: smartmontools, which other tools may use, and the Node.js
sites Nyx 1.0 deployed, as those are your applications (see below).

On a Proxmox host this also removes any agent left inside its running containers. A
stopped container keeps its agent, so start it first or run the command there later. Then
delete the host in the monitor: its LXC containers go with it, while VMs stay as hosts of
their own, each with its own agent to remove. With Docker, use `docker compose --profile agent down`.

### Sites deployed by Nyx 1.0

Nyx 1.0 could deploy Node.js sites; later versions no longer do. Nothing removes the sites
already deployed: they keep running and restart at boot as before. Each one is plain
systemd and files you own:

| What | Where |
| --- | --- |
| The service, unless the site used one of its own | `/etc/systemd/system/nyx-site-<name>.service` |
| Its environment variables | `/etc/nyx/env/<name>.env`, read by systemd |
| The HTTP cache header, if it was set | `/usr/local/lib/nyx-agent/cache.js`, loaded through `NODE_OPTIONS` |
| Settings added to a service of your own | `nyx-env.conf` and `nyx-cache.conf` in `/etc/systemd/system/<service>.d/` |

Keep these files while the site runs: removing `cache.js` or an env file makes its service
fail to start. The monitor's **Services** page still shows each site's state and logs,
alerts when it fails, and starts, stops or restarts it. To ship a new version, update the
folder by hand (`git pull`, then the install and build commands) and restart the service.
The manager keeps a record of each site under **Work**, **Deployments**, tagged `nodejs`.

An agent 1.0 keeps working with a newer monitor, which ignores the Node.js apps it still
reports. It keeps looking for them every 5 minutes until it is updated: the **Updates** page
marks it **Old**, and **Update agents automatically** in Settings updates it overnight.

## Updates

A system update refreshes the package list first, then runs `apt-get upgrade
--with-new-pkgs`, `apt-get dist-upgrade` on Proxmox, as it requires, or `dnf upgrade`.
While it runs the agent reports its progress every 5 s. With apt the percentage comes
from apt itself, with dnf from its package counter. Only one update runs at a time on a
host, and the agent replaces itself last, as that restarts it.

**Clean up** removes the packages nothing depends on any more, then empties the download
cache: `apt-get autoremove --purge` and `apt-get clean`, or `dnf autoremove` and `dnf clean
all`. On Debian, Ubuntu and Proxmox that is how old kernels leave `/boot` before it fills up;
apt always keeps the running kernel and the one before it. dnf already caps installed kernels
with `installonly_limit` in `/etc/dnf/dnf.conf`. It counts as an update, so it waits for none
to run on that host.

Packages can restart services when they are replaced. Upgrading Docker restarts the
containers of that host, including Nyx if it runs there. The run then disappears from
the page, while the updates themselves go on.

The agent never contacts GitHub. It takes the binary its monitor ships, which keeps its
version in step with the server. As part of it is root, the helper only takes one signed by the
Nyx release key, and never an older one than itself: the word of the monitor is not enough. To hand
out agents you built yourself, run `sudo nyx-agent allow unsigned_agent` on each host.

Agents up to 1.5.2 were written in Rust. They move to the one in Go by themselves, with the
same daily update or **Update agent**: same service, same settings, nothing to reinstall. The CI
plays this move on each commit, from the released 1.5.2. The download goes from 1.4 to about
8 MB, and those older agents give it one minute: on a link to the monitor slower than about
1.2 Mbit/s the update fails, the old agent keeps running, and the `curl` line of **Add host**
does the move by hand. Newer agents give it ten minutes, and try a new binary before keeping it.

For beta agents with a stable monitor, tick **Use beta agents** in **Settings, Monitoring**.
This applies to every agent of the monitor. The monitor then checks GitHub once an hour,
fetches the newest release's agents to its data folder, checks them against `SHA256SUMS`,
and hands them out, still signed by itself, with the daily update or **Update agent**.
Releases carry these binaries from the version that added the option. A new install takes
the shipped agent first, then moves to beta with its first update.

Unticking keeps the agents at their beta until the monitor ships a newer version, as they refuse
an older one. To go back at once, run the install line on the host. A
beta agent can need a newer monitor than yours, so try it on a monitor that is not far
behind. To move the servers too, see [Release channels](deployment.md#release-channels).
