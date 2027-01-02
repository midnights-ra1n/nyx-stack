# Monitoring

## Navigation

The sidebar keeps few entries: **Overview**, **Hosts** (with tabs for **Containers**,
**Storage** and **Network**), **Charts**, **Map**, **Services**, **Status pages**,
**Power use** (with **Electricity prices**), then **Alerts** (with **Planned maintenance**),
**Reports**, **Updates** (with **Pipelines**) and **Logs**. A row of tabs
on top of each list moves between the pages of an entry. **Go to** and the phone's **More**
menu still list every page. The button at the left of the top bar hides the sidebar, and
brings it back; the choice is kept on this device. In the desktop app, the title bar's own
switch does it.

## The state of the lab

![The overview, with its banner](images/overview.png)

Under the overview's title and buttons, a full-width banner says how the lab is: green **All systems
operational** when no alert is open, orange **Ongoing issues** when one is, red **Critical
issues ongoing** when a critical one is. Its dot holds still when green, blinks on and off when orange
and twice as fast when red; with reduced motion asked for by the system, it stays still.
Except when green, it opens **Alerts**. It says the
same as the [Home Assistant card](home-assistant.md#the-nyx-card) and the `status` of the
summary that Home Assistant reads.

## Look and menu

**Settings, General** sets the interface, the same way in the monitor and in the manager:

| Setting | Choices |
| --- | --- |
| Theme | Nyx dark, Graphite, Black (for OLED screens), Light, or the device's own light or dark mode |
| Accent colour | The theme's own, blue, teal, green, violet or pink. Charts keep their colours |
| Size of text and controls | 90, 100, 110 or 125 % |
| Page shown when opening | Any page. The logo still leads to the overview, and a reload stays where it is |
| Compact tables and menu | More rows on the screen; phones keep theirs |
| No animations | Also when the system does not ask for it |
| Menu | The order of the entries in each group, and those to leave out. **Go to** still finds a hidden page |
| Phone tabs | One to four pages for the bar at the bottom |
| Name of this install | Shown under the logo and in the browser's tab, for everyone. Administrators only |

Each choice is kept on the device at once. **Use on every device** makes an administrator's
look and menu the default of this server; a device that chose something keeps its choice, until
**Back to the shared look**. The monitor and the manager each have their own. Status pages and wall
displays have [a theme of their own](status-pages.md#appearance). The desktop app keeps its own menu
and opens on its own home; the rest applies to the pages it shows.

## Customizing the pages

![A host page being arranged](images/customize.png)

Every page made of blocks has a **Customize** button, in the **More** menu on a phone:
the overview, hosts, host detail, containers, network, storage, alerts and logs in the
monitor, and the overview, IPAM, network map and work in the manager.

- Slide a block where you want it, by its handle on a phone, or use the arrows from the
  keyboard.
- Close a block to hide it. Hidden blocks stay listed at the top, ready to come back.
- Choose from one to six columns. When the window is too narrow for them, each under
  380 pixels, the last ones go under the others.
- **Reset this page** goes back to the default layout. To reset every page, use
  **Settings, General**.

Until you arrange a page yourself, its blocks are dealt between the columns by their
height, each to the shortest column so far, so that the columns end level whatever a host
has to show. A wide screen gets more columns, one per 720 pixels: four on 3440 x 1440. Moving a block keeps what is on screen as your layout; **Reset this page**
brings the automatic one back.

The overview shows the state of the fleet, the busiest hosts, network traffic, storage, disk
health, recent alerts and logs, and pending updates. Probes, stopped containers, pipelines, power
and EDF Tempo join them once there is something to show. NextDNS is hidden by default.

A block with an ⓘ in its header explains itself there: press it to read how the block
is filled and how often. Tables follow the width of their block rather than the
window: tighter cells in a narrow block, one labelled line per field in a very narrow
one. Numbers, sizes and dates follow the language of the interface, so French shows
`12,5 Gio` and `3,2 %`.

The overview is a dashboard with tabs, like the manager's: **Add a card** builds
charts, numbers, gauges and tables from the monitor's rows, the way
[the manager's cards](manager.md#cards-and-charts) work, and **Add a tab** adds a tab,
empty or [ready-made](manager.md#tabs): *Performance* (CPU, memory and temperature per
host, fleet load), *Capacity* (storage used, fullest disks, memory, fullest file systems),
*Availability* (probes by state, 90-day probe uptime, alerts per day, hosts with the most
alerts, time to recover), *Containers and services*, *Updates* (pending and security
updates, restarts required, systems and agent versions) and *Energy* (power of the plugs
over time, now and by plug). Charts of rows over time follow
the period at the top of the page unless they set their own.

| Rows | Holds |
| --- | --- |
| Hosts | Type, state, system, kernel, architecture, address, the host it runs on, CPU, memory, swap, fullest disk, temperature, uptime, network, updates, containers, services, Proxmox guests, problems, agent version and whether it is outdated, restart required, tags |
| Host metrics over time | CPU, memory, fullest disk, temperature and network of each host point by point, with its type and tags; the first 24 hosts |
| Fleet load over time | Average CPU and memory of the hosts reporting |
| Host problems | What each host has wrong now (full disk, high load, failed service…), its severity and the type of host |
| Proxmox guests | Every VM and container of the Proxmox hosts, agent or not: VMID, type, state, node, system, address, CPU, memory, disk, uptime, network |
| Pending updates | One row per package waiting on a host: package, new version, security fix or not |
| Containers | Docker containers: host, image, state, CPU, memory and its limit |
| Services | systemd services: state, detail, last result, start at boot, kind, in this state since, CPU, memory, restarts |
| File systems | Mount point, host, file system, device, used, free, size, whether the host is online |
| Physical disks | What SMART says: model, health, life left, temperature, hours powered on, bad sectors, power cycles, bytes written, size, serial |
| Listening ports | Port, protocol, address, program, and whether Docker publishes it |
| Firewall rules | Action, port, protocol, source, interface, IP version, chain, comment and the firewall holding them |
| VPN tunnels | Interface, kind of VPN, address, up or not, traffic, last time up |
| Probes | Type, state, category, target, message, response time, recent and 90-day uptime, certificate days left |
| Probe response time over time | Response time of each probe, point by point; at most 24 probes at once |
| Probe uptime per day | Share of successful checks of each probe, day by day over 90 days |
| SNMP readings | Latest value of each reading of the SNMP probes, its unit and state |
| Alerts | Message, host, severity, type, open, when opened and resolved, how long it lasted |
| Notifications sent | Title, message, host, subject and severity of each notification, over the period |
| Log lines | Time, level, service, host and message of the warnings and errors kept in memory |
| Pipelines, pipeline runs | Forge, repository, branch, state of the latest run and counts of successes and failures; or one row per recent run |
| Power plugs | What each plug, from Meross or Home Assistant, draws now, with its voltage and current |
| Power over time | What each plug drew, in watts, point by point over the period |
| EDF Tempo days left | Days left, used and in the season for each colour |

Pending updates, listening ports and firewall rules ask each host for its full record,
one request per host that has something to show, on each refresh.

Host metrics over time come two ways, both under **Add a card**:

- **Simple**: the **Metrics over time** card, built like [a chart of the Charts
  page](#charts) from your groups of hosts, or hosts picked one by one, and the metrics you
  add.
- **Advanced**: any chart type on the rows *Host metrics over time* or *Fleet load over
  time*, with everything the full editor has: filters on type, tags or values, functions,
  formulas, series, stacking, thresholds.

A simple card opens in the full editor as it is: on its **Type** step, pick a chart type
and its groups become a filter on tags, its metrics measures, and one line per host a
series per host. Picking **Metrics over time** again on a chart of these rows brings back
its metrics, how it folds hosts, its look and its period; its filters are dropped. Both
follow the period of the page unless they have their own. **One series per** offers no
dates: they named every series after its year.

The **Probes** card lists every probe with its state and response time, or only the probes
picked in its form, one by one.

### Groups and averages

**Show**, at the top of the overview, picks which hosts its blocks cover: every host, a
type of host (VM, LXC container, physical server, Proxmox server, VPS), a group, or a
single host. The choice is remembered by the browser. **Average usage** then shows the
average CPU and memory of the online hosts shown, and their average temperature when
some of them have a sensor. VMs and containers report none, so with a group holding VMs
and physical servers the temperature is the average of the physical ones only; the
footer of the block says how many hosts each figure comes from. **Load** draws the
average of the hosts shown (at most 24) over the period, **Hosts** and **Storage** list
only them.

**Groups**, beside **Show**, creates, renames and deletes groups: give a name, then tick
hosts, or a whole type at once with the buttons above the list. A group is a
[tag](#tags) on its hosts, so it also filters the host list, the charts and the updates;
deleting a group leaves its hosts alone. Types make groups by themselves.

The **By group** block has one line per type and per group with its number of online
hosts and their average CPU, memory and temperature, a dash where no host has a sensor.
Click a line to show only that group, again to show every host. On a layout you arranged
before, it starts among the hidden blocks of **Customize**.

Layouts are stored in your browser, separately for desktop and phone. All host pages
share one layout. A block a host cannot show, such as SMART on a VM, is skipped there
and comes back on the hosts that have it.

## Hosts

![Hosts as a tree, under their Proxmox server](images/hosts.png)

Each type has its own icon in the host list: VM, LXC container, physical server, Proxmox
server and VPS. The agent checks the type against the machine, see
[host types](agent.md#host-types). **Add host** only offers **Runs on** for a VM, a
container or an automatic type, and only lists your physical and Proxmox servers. A name can only be used once.

**Add host** opens a page, `/hosts/new`: a name, a type (**Automatic** by default) and what
it runs on, then the install command in a tab per way to install (Linux, Home Assistant OS, Ansible, Windows).
The page waits for the agent's first report and says when the host is online. **Open**
leads to the new host, **Add another** starts over with the same type.

On the host page, the **Agent** panel changes the type live and, for a VM or a VPS, **Runs
on**: it moves the host under another server in the tree, or to the top level. A
container stays under its Proxmox host. See [host types](agent.md#host-types) to change
the type from the machine itself.

The host list has a search field (name, hostname, address, OS or tag) and filters per
type, state (healthy, warning or critical, offline) and tag. Each Proxmox or physical
server that runs other hosts gets a block of its own, the server on top and its VMs and
containers below it; hosts that run nothing share the last block. A row shows the type's
icon with a dot for the state, the name, and under it the type, the system and the
hostname when it differs from the name. CPU, memory and the fullest disk show as bars
coloured by your thresholds, and the temperature turns amber or red past its own. On a
narrow screen the address, then the temperature and disk, then CPU and memory make way
for the name. The last column holds what needs a look: the state's issues, failed
services, pending updates (red when they hold security fixes, a click opens
[Updates](#updates)) and a needed restart. Click a row to open the host. Agent-less
Proxmox guests show what Proxmox knows of them, and only while no filter is set.

The agent counts as `top`, `free` and `df` do, so its figures match what you read on the
host:

- **CPU** is the busy share of the time the CPUs were given. On a VM, the time the
  hypervisor kept for others (*steal*) is left out, so an idle VM reads near 0 %.
- **Memory** is what programs hold: the page cache and the part of the ZFS ARC the kernel
  can take back are left out, as they are given back on demand. In an LXC container, it is
  the container's own cgroup without its file cache, out of its limit, as Proxmox counts it.
- **Disks** are counted as `df` counts them: the blocks reserved for root are neither used
  nor free, so the percentage is the one `df -h` shows.

The pencil beside a name, on the list or on the host's page, renames the host in Nyx
only: the machine's hostname, its agent and its history stay as they are. Enter or
leaving the field saves, Escape cancels. A name can only be used once.

A VM with an agent is tied to its Proxmox guest once, by name, hostname or the address
Proxmox reports, and keeps that tie by VMID: renamed, or named differently in Proxmox, it
is still listed once, with its agent, and its **Console** button opens the VM's noVNC
console.

Each host shows the logo of its Linux distribution beside its name: Debian, Ubuntu, Fedora,
Red Hat, AlmaLinux, Rocky, CentOS, Arch, Alpine, openSUSE, NixOS and some twenty more,
read from the name the agent reports or, for a guest without an agent, the OS type
Proxmox gives. Other Linux systems get Tux. The logos come from
[Simple Icons](https://simpleicons.org) (CC0) and are bundled: nothing is fetched.

**Cards**, beside **List** above the list, shows one card per host in the manner of
Beszel: a state dot, CPU, memory and disk bars, traffic, temperature, uptime, tags, and
badges for failed services and pending updates. The choice is remembered.

![The page of a Proxmox server](images/host-detail.png)

A host's page opens on a line of facts under its name: uptime, address, hostname,
system, kernel and architecture, agent version, and its services, in red with the number
failed. **Details**, first on the page, says who the host is (hostname, address, type, the
host it runs on, uptime, last report, system), then gives its figures as small tiles: swap,
temperature, containers, traffic received and sent, and the agent version, in amber when a
newer agent exists. Then come the history charts, each a panel of its own with a line on
what it shows: **CPU**, **Memory**, the fullest **Disk**, **Bandwidth** (received and sent)
and **Temperature** (each sensor), over the period picked at the top. Depending on what the
host reports, there are also its **Load average**, **Disk traffic**, **CPU waiting** (for the
disks, or taken by the hypervisor), **Graphics card load** and **Battery**, its **TCP
connections** under *Network*, and the **CPU** and **Memory per container** under *Services*,
stacked (see [the charts of a host](images/host-charts.png)). Containers go back 7 days, the rest as far as the history you keep. As separate
panels they fill both columns, and each can be moved or hidden on its own; on a page you have
arranged, new ones wait among the hidden panels of **Customize**. Hosts without a sensor say
so instead of drawing a flat line. Sensors and TCP connections need an agent newer than 1.5.3.

Point at a chart to read every value at that instant: the other charts of the host show the
same one. The arrow keys move it, dragging zooms on a period, and a double-click or **Reset
zoom** comes back. Dashed lines are the levels that alert, and a gap is a time without a
report.

### Services

The agent lists every loaded systemd service once a minute. A host's page has a
**Services** panel, and **Services** in the menu lists them across hosts, filtered by
host or tag; `/services?host=<id>` opens it on one host.

- Counts at the top: running, failed, enabled but not running (set to start at boot,
  yet stopped), and loaded.
- The table shows the state in words (running, done for a one-shot that ended well,
  failed, stopped, restarting), the name and description, how long it has been in that
  state, memory, CPU as a share of one core, restarts and whether it starts at boot.
  Failed ones come first; click a header to sort, or search names and descriptions.
- Click a service for its page: state and since when, memory, CPU, restarts, type, last
  result, main PID and unit file, with **Start**, **Restart** and **Stop**. Its
  **Logs** (the last 300 journal lines), **Status** (`systemctl status`) and **Unit
  file** (`systemctl cat`, drop-ins included) are read from the agent when the tab
  opens, within seconds while the page is open. The agent refuses to stop itself.

A failed service turns its host amber and opens an alert, which closes once it runs
again or is reset with `systemctl reset-failed`.

### Tags

Tags are free labels, such as `lab`, `prod` or `rack-A`, to group hosts as you see them.
Add them on a host's page: type one and press Enter, or a comma; Backspace takes the last
one off. Up to 20 per host, 32 characters each. A tag keeps its colour everywhere.

- The host list filters by tag, and its summary has one button per tag with its number of
  hosts and their worst state. Click one to show only those hosts; a tag in the table
  does the same. `/hosts?tag=prod` opens the list filtered.
- The [Updates](#updates) page acts on the hosts of a tag.
- [Charts](#charts) draw the hosts of a tag, fixed or picked at the top of the page.
- The overview shows only the hosts of a tag, with their averages: see
  [groups and averages](#groups-and-averages), which also adds and removes a tag on many
  hosts at once.

The manager has tags too, on hardware, virtual assets, tasks and deployments: see
[inventory](manager.md#inventory).

## Updates

![Security fixes and restarts first](images/updates.png)

**Updates** starts with one sentence that says where the fleet stands, the most urgent
first: security fixes, then restarts, then pending packages, then old agents, or
**Everything is up to date**. Only security fixes (red) and restarts (amber) are problems:
other updates and old agents show as information, in blue, here, in the hosts summary and
in the Apple app, so they never look like a warning. Under it, when the daily check runs and whether agents update
themselves, with a link to change both (**Settings, Monitoring, Daily maintenance**). The
menu shows how many hosts have updates.

- **Check all** asks every agent for a fresh list; it arrives with their next report.
  **Update N hosts** upgrades the packages of every host that has some, or an old agent,
  and brings its agent up to date. Nyx never restarts a host on its own. Pick a **tag** at
  the top to act on its hosts only.
- The filters under the sentence keep the hosts **to do** (the default), those with
  **security fixes**, **packages**, a **restart** or an **old agent**, those **up to date**,
  or **all**, each with its count.
- **By host** lists one row per host: its system and agent version, what waits on it, and
  its own **Update** button and magnifier to check it. Open a row with its arrow for its
  packages, security fixes first, each with the version it goes to. While a host updates,
  its row shows the step and a bar.
- **By package** lists each pending package once, with the versions it goes to, every
  host waiting for it, its severity and the CVEs it fixes: which hosts still need that
  `openssl` fix, at a glance.
- **By CVE** lists each CVE the pending updates fix once, the most severe first, with the
  packages that fix it and the hosts that wait for them.
- The search box finds a host by its name or system, or by a package it waits for; in
  **By package**, a package or a CVE; in **By CVE**, a CVE, a package or a host.
- While an update runs, a panel shows its progress, host by host. It runs on the server
  and the agents, not in the page: leave the page or close the browser and it goes on. Every
  page then says **N hosts updating** at the top, a link back here, until it ends. Once
  every host has finished, the panel closes by itself after a few seconds; a failure stays
  on that host's row, with its message.
- Hosts waiting for a restart are listed under **To restart**, one per line, the most
  urgent first, with what the restart waits for (`kernel`, `libc6`…), their system, how
  urgent it is, and the CVEs whose fix only applies once restarted. See
  [Restart urgency](#restart-urgency).

### CVEs

A package update shows the CVEs it fixes as chips under its name, with its severity. The
agent reads them at its daily check, from the system's own sources, without any other
service:

- **Debian and Ubuntu**: for each security update, the changelog of its source package
  (`apt-get changelog`), from the entries newer than the installed version. Their
  `urgency=` gives the severity. Up to 40 changelogs per check, as each is a download from
  the distribution's mirror; a library and its tools (`libssl3`, `openssl`) share one.
- **RHEL, Fedora, Alma, Rocky**: `dnf updateinfo list --with-cve`, which names the CVEs of
  each advisory and its severity (Critical, Important, Moderate, Low). A package with an
  advisory counts as a security fix even when its repository does not say so.

Each CVE chip carries its severity: a coloured dot and, when the NVD scored it, its CVSS
score (`CVE-2024-6387 ● 8.1`); otherwise the severity of the update that fixes it, as the
distribution rates it. **By CVE** says which one it shows (**NVD** or **distribution**) and
sorts on it. The CVSS score is the CVE's own: the distribution's rating is that of the
whole update, and Debian and Ubuntu often leave it at *medium*.

The NVD score is known once the CVE was opened, or for all of them with **Settings,
Monitoring, Daily maintenance, Look up the severity of CVEs at the NVD**. Off by default:
when on, the monitor asks the NVD for one CVE every 7 seconds, which keeps under its limit
of 5 requests in 30 seconds without a key, until each CVE of the pending updates is known.
Only CVE ids are sent. Scores are kept in memory for a day; a CVE the NVD did not answer
for is asked again after an hour.

Click a CVE for its card: the affected component, the description, the CVSS score, **how
it is exploited** in plain words (from where, with what account, whether someone must open
a file, and what the attacker gains: read data, change it or run code, stop the service),
whether CISA lists it as **exploited in the wild**, its weakness (CWE), its references, and
the packages and hosts that fix it here. Links open it at the NVD, Debian, Ubuntu and
Red Hat.

The card is fetched by the monitor from the NVD (`services.nvd.nist.gov`), or from the CVE
Program (`cveawg.mitre.org`) when the NVD has not scored it yet, only when you open it. Only
the CVE id is sent. The answer is kept in memory for a day. A monitor without Internet
access still lists the CVEs; only the card says it could not reach them.

### Restart urgency

A host that needs a restart says how soon, from what waits for it:

| Level | When | Colour |
| --- | --- | --- |
| **Urgent restart** | It activates the fix of a flaw rated critical or high | Red |
| **Restart soon** | A new kernel, or a library every process loads (glibc, OpenSSL, systemd, D-Bus, OpenSSH, microcode), whose fixes only apply after a restart | Amber |
| **Restart recommended** | Anything else: restart when it suits you | Blue |

The agent says what waits for the restart: `/run/reboot-required.pkgs` on Debian and
Ubuntu, `dnf needs-restarting -r` on RHEL and Fedora, and `kernel` when a newer kernel is
installed than the one running. The monitor matches it with the CVEs and severity of the
updates it saw. It keeps them in memory until the host no longer needs a restart, so after
a monitor restart an urgent restart reads as soon or recommended until the next check. An
older agent says nothing of the kind: its hosts read **Restart needed**, as before.

The **restart required** alert follows the level: critical for an urgent restart, warning
otherwise. The sentence at the top of the page counts urgent restarts right after security
fixes.
- Tick hosts to act on them only: a bar at the bottom then offers **Check** and **Update**
  for the selection. Hosts offline, and containers watched from Proxmox without an agent,
  cannot be ticked.

**Update all**, on the Hosts page, still upgrades every online host at once. See
[agent updates](agent.md#updates).

## Charts

**Charts** is a page of graphs you build yourself, saved on the monitor so every browser
sees the same ones. It starts with four examples; **Bring back the examples** restores
them.

**Add chart** opens the same editor as the cards of the overview, with a live preview, and
its **Type** step chooses between two ways:

- **Metrics over time**, the simple way: groups of hosts and metrics, described below.
- Any chart type, the advanced way: the full editor on [every row of the
  monitor](#customizing-the-pages), host metrics over time included, with filters,
  functions, formulas, series and thresholds. A simple chart switched to a chart type
  keeps what it shows.

A simple chart is built from **groups** of hosts you make yourself and **metrics** you add
by hand:

| Field | Choices |
| --- | --- |
| Groups | **All hosts** and each group you made; **New group** makes one without leaving the form |
| Hosts | Any host, picked one by one, beside or instead of groups: each is a line of its own. In the full editor, picked hosts become a filter on host names, with the hosts of the groups |
| Metrics | CPU, memory, fullest disk, temperature, network in, network out, as many as you like |
| Combine | Average of each group, highest of each group, or one line per host |
| Look | Lines or areas |
| Period | The page's period, or one of the chart's own |

A group is a [tag](#tags) on its hosts: make it in **Groups**, on the overview or from
the chart form, by naming it and ticking its hosts (a whole type at once if you like).
A chart draws one line per group and metric, named by what tells the lines apart: the
group when there are several, the metric when several share the chart. Metrics of
different units are not mixed on one axis: percentages (CPU, memory, disk), the
temperature and the network each get a chart of their own, one under the other, in the
same block. A line with no data, such as the temperature of a group of VMs, which have
no sensor, is left out and named below the chart.

The period sits at the top of the page and is remembered by the browser. Charts saved
before groups existed are read as simple charts: a chart of one tag becomes a chart of
that group, any other one a chart of all hosts.

The legend under a chart filters it, as in Grafana: click a series to keep only that
one, click it again to bring them all back, and Ctrl-click (⌘ or Shift too) to hide or
show one series without touching the others. Every line chart of the interface does
the same, and the filter lasts until the page is left.

A chart reads at most 24 hosts. Each one's menu edits, duplicates, moves or deletes it,
and **Full width** gives a chart the whole row (**Half width** gives it back). Dashboards
offer the same two ways: see [customizing the pages](#customizing-the-pages).

The host list is a tree: guests appear under their Proxmox host. LXC containers only
appear when that host watches them, with figures from Proxmox and no agent inside: see
[Proxmox containers](agent.md#proxmox-containers). Deleting a Proxmox host deletes its
containers too.

## Map

![Hosts and probes around one hub](images/map.png)

**Map** draws the whole homelab as cards around one hub, updated at the refresh rate of
the interface. Top-level hosts and probes are shared between the left and the right of
the hub so that both columns stay short; a Proxmox or physical server has its VMs and
containers in the next column out. More than four siblings without guests take two staggered
columns, which keeps the map short enough to read. Each card shows the icon of its type, tinted
by kind as on the manager's map (servers, guests, VPS and the Internet, probes), its name, its
address in a monospace font (or a probe's target) and a dot in the colour of its state. Below,
a host has bars for its CPU, memory and fullest disk, coloured past your thresholds, and a probe
its latest checks and response time. A card in trouble says what is wrong in place of its
address, the most serious first; an offline host says when it was last seen. A host that
runs others sits in a frame with everything it runs, so a Proxmox server and its guests, or
the Internet and the hosts outside, read as one block. Public pages show no figures.

Hosts outside the homelab do not hang from the hub: every **VPS**, and every host whose
address is public (a dedicated server or anything else rented from a provider), hangs from
an **Internet** card instead, in the worst state of those hosts. Private, link-local and
mesh VPN (100.64.0.0/10) addresses stay in the homelab. The Internet card only appears
while at least one host is outside.

Cards are tied to their parent by connectors: a cable that leaves the side of one card
facing the other, with a port at each end. While a host is up, dots run along its
connector from the parent to the child, in the colour of its state and faster on a
warning, faster still on a critical state; an offline host has a dashed connector with
nothing running. The hub, which takes the worst state (a stopped guest counting as a warning),
breathes in its colour. On load, the cards come in ring after ring from the hub, each
connector drawing itself first. With reduced motion set in the system, nothing moves.

**Blink on trouble**, at the top of the page and on by default, makes cards blink: slowly on a
warning or an offline host, twice as fast on a critical state. The state of the same hosts blinks
in the list of hosts and on the overview. Muted hosts and hosts whose agent never reported do not
blink. The choice is kept in this browser; wall displays have [their own](status-pages.md).

Three views switch at the top right of the map: the **map** itself, a **tree** (each Proxmox host
with its VMs and containers under it) and **by type**, one card per kind of device with the
worst state in its header. Status pages show the same switch to their visitors; a wall
display stays on the map. On a phone, the page opens on the tree.

- Scroll or pinch to zoom, and drag the background to move around. The buttons at the
  top left zoom in, zoom out, fit the whole map and go full screen; with the map
  focused, `+`, `-` and `0` do the same. On a status page, the wheel keeps scrolling the
  page: zoom there with the buttons or two fingers.
- **Find on the map** outlines the nodes whose name or details hold every word typed
  and fades the rest; Enter centres the first one.
- Hover or focus a card for everything known of it: what is wrong, address, CPU, memory, disk,
  temperature, network, containers, uptime, pending updates and system, or the target, latency,
  90-day uptime and certificate of a probe. Its hosts above it and its guests
  below it stay lit, their connectors turn orange and run twice as fast, and the rest
  fades.
- Click a node, or press Enter on it, to open its page. Guests that are watched from
  Proxmox without a host of their own have no page.
- Drag a card to place it. Places are saved on the monitor, so every browser sees the
  same map. The view holds still while you drag; **Fit to view** frames everything again. New cards find a free row beside the hub, and **Reset layout** forgets all
  places. Places saved on the earlier round map are kept: press **Reset layout** once
  to put every card in its column.

Live maps can also be placed on [status pages and wall displays](status-pages.md#live-map).

## VPN links

Agents report their tunnels: Tailscale, NetBird, WireGuard, OpenVPN, ZeroTier and IPsec,
recognised by interface name, and any interface holding a 100.64.0.0/10 address. The
**Network** page lists them for the fleet, and each host for itself, with traffic.

A tunnel is down when its interface has no address, or disappears. That opens a warning
alert, sent like any state change. A tunnel gone for a day counts as removed on purpose:
it leaves the list and its alert closes.

Tunnel traffic is not counted in a host's network figures, as it would count twice, and
a tunnel address is never used as the address of a host. Tailscale in userspace
networking mode, common in unprivileged containers, has no interface and is not seen.

## Probes

![Probes, and the details of one](images/network.png)

Add them in **Network**. The page works like Uptime Kuma: on the left, every probe with
its uptime over the recent checks and a bar per check, down ones first; on the right,
the selected probe with its last 60 checks, current and average response time, uptime
over the recent checks and over 90 days, one bar per day, the response time chart and
its SNMP readings. **Pause** stops a probe without deleting it. **Keep out of alerts**, in
its settings, leaves it running and charted but never alerting: its open alerts close
without a notice. It can end by itself, after an hour or a week for example. **Hide from the MCP server** leaves it out of what assistants see. Search and the **Show**
filter narrow the list.

Each line of the list holds a probe's state, name, target, last response time, uptime
and its last checks, so a few dozen probes fit on one screen. Sort them into
**categories**, such as Infrastructure, Services or DNS:

- **New category**, the folder button above the list, adds one. Hover a category to add
  a probe to it, rename it, move it up or down, or delete it. Deleting a category keeps
  its probes, out of any category.
- Drag a probe onto a category to move it there, or choose the category in the probe's
  settings. Probes in no category are listed last.
- A category's header counts its probes and its down and warning ones. Press it to fold
  it; folded categories are remembered in your browser.

A website probe on an `https://` address also follows its
certificate: the probe's **Certificate** figure shows the days left, and it alerts
like a certificate probe, without a second probe for the same site. Choose how many days
ahead to warn in the probe's settings. Its check always reads the certificate, even one
Nyx would not trust. A site whose certificate has expired is reported as down, because
the website check itself fails.

| Type | Checks |
| --- | --- |
| Ping | ICMP reachability and latency; the host name can resolve through a chosen server, so pings stay out of a local NextDNS or Pi-hole log |
| Website | HTTP status and response time, and that the page holds a text you expect, if you give one (read in its first megabyte, upper and lower case matter) |
| TCP port | That a port accepts connections, as `host:port`, for a service that is not a website: SSH, a database, a game server |
| DNS | That a name resolves, through a chosen server |
| Certificate | Days until an HTTPS certificate expires |
| SNMP | Any OID, on any device that speaks SNMP |
| Heartbeat | That a job ran: it calls Nyx when it is done, see [Heartbeats](#heartbeats) |

**DNS for probes** (Settings → Monitoring) sets the DNS servers every probe resolves names through, for example `1.1.1.1, 9.9.9.9` when this server's own resolver fails or logs every check. A probe's own server still wins. Empty uses the system resolver.

**Probe DNS** at the top of the Network page shows the DNS server of every ping and website probe and changes it for one probe or for all the ticked ones at once. Empty goes back to the DNS for probes.

An alert opens after two failures in a row, so a single lost packet stays quiet. A missed
heartbeat alerts at once, as it already had its delay.

### Cluster (beta)

A probe run from one place says nothing about the place itself. With the monitor on a VPS and
the lab at home, a cut of the home internet turns every probe of the lab red and sends one
alert per service. A **node** fixes that: another Nyx monitor, at home, that runs the
probes of the VPS and says what it sees.

1. On the primary (the VPS), **Settings, Cluster (beta)**, **Create node token**.
2. On the node (a monitor at home, Docker or package as usual), same page, **Node of
   another monitor**: the primary's address, the token, and a name such as `home`.
3. On the primary, tag the hosts of that site with the node's name, `home`.

The node calls the primary every 30 seconds with its results, and the answer brings the
probes to run: every enabled probe but heartbeats, which jobs call on the primary. Nothing
needs to reach the node, which can stay behind NAT. On the primary:

| The node | A probe that fails here | A host tagged with its name that goes silent |
| --- | --- | --- |
| Calls, and sees the probe up | Does not alert: only the way from the VPS fails | Alerts as usual |
| Calls, and sees it down too | Alerts as usual | Alerts as usual |
| Has not called for 90 s | Does not alert if the node last saw it up | Does not alert |

#### Where a probe runs

A ping from the VPS to the lab measures the way there, not the lab. Once a node has called,
each probe has a **Checked from** choice, SNMP included:

| Checked from | State | Response times |
| --- | --- | --- |
| **This monitor, confirmed by every node** (default) | The primary's. A failure a node does not see is held back | The primary's |
| **Only this monitor**, or **Only home** | That place's alone. The others do not run the probe | That place's |
| **First home, then this monitor** | Home's while it calls and sees the target up, else the primary's | Home's only |
| **First this monitor, then home** | The primary's while it sees the target up, else home's | The primary's only |

- The chart of response times, and its averages, only hold those of the first place. When the
  second one answers, the probe stays up and the chart has a gap, not a jump. The probe's page
  says where its last result came from, and the response time each node sees.
- A probe no place can tell about, such as **Only home** while home is silent, is neither up
  nor down: nothing is recorded, and an open alert stays as it was.
- A node sends its latest results every 30 seconds: under that interval, the checks in between
  are not recorded on the primary. SNMP passwords reach a node over its call, and stay in memory.

A silent node raises one critical alert, *Cluster node home is not calling*, and it closes when
the node calls again. The probes and hosts it held back then alert on their own if they are
still down. Each probe's page shows what every node sees.

The primary remembers its nodes across restarts. **Forget** takes one out; a new token shuts
out the nodes that use the old one.

#### A stand-in

A plain node only runs probes. A **stand-in** also takes over when the primary is out of reach:
the VPS is down, or the internet of the site is cut. The agents then report to it, it records,
and it alerts.

1. On the primary, **Settings, Cluster (beta)**, **Create stand-in token**. It is not the node
   token: a stand-in receives every password and agent key, which no other node can ask for.
2. On a fresh monitor at home, without hosts or probes of its own, and with a database of its own,
   not one shared with a manager, join the primary with that token and
   **Stand in when the primary is out of reach**, and the address agents reach it at, such as
   `http://192.168.1.10:8081`. A node that joined without it leaves the cluster first.
3. Tag the hosts of that site with the node's name, as for any node.

Agents need nothing: the primary tells them the address in its answers, signed, and they keep
it. Agents older than this version have to be updated first. Behind plain HTTP on a local
network, an agent still refuses orders from a monitor it cannot authenticate.

| | The primary answers | The primary is out of reach |
| --- | --- | --- |
| The stand-in | Copies it every 5 minutes, runs the probes for it, refuses agents, sends nothing | After 90 s, takes agents, records, runs every task of a monitor and alerts |
| An agent | Reports to the primary | After 1 minute, tries the stand-ins, and asks the primary again every minute |
| Once it answers again | Receives what the stand-in recorded, and fills its gaps with it | Stands by again within 30 s |

- **What is copied**: hosts with their keys, probes, pipelines, status pages, notification
  channels and rules, MCP tokens, settings, reports, and the history: charts, availability,
  power and alerts. Not accounts, sessions, passkeys and the audit log: create an account on the
  stand-in, which you need when the primary is gone.
- **Both can work at once**, when only the link between them is cut: each records the hosts and
  probes it reaches. When they meet again the primary keeps its own rows and only takes those
  for times it had none.
- **Alerts of a stand-in**: one says that it took over. Otherwise it only alerts on a host or
  a probe it saw working since then, as the rest may be fine on the other side. So something
  that broke at the very moment of the takeover is only told by the primary.
- **Changes are made on the primary.** The stand-in refuses them, even while it works, as the
  next copy would undo them. Commands to hosts work while it stands in.
- **The primary is gone for good?** On the stand-in, **Leave and keep the copy**: it becomes a
  monitor of its own. Agents keep reporting to it, and try the old address once a minute until
  they are [installed again](agent.md#installing) or their `NYX_URL` is changed. **Leave and
  delete the copy** removes the copied hosts and probes instead.
- **A primary that answers is not always back.** The stand-in only stands by for one that knows
  it and still has its hosts. It goes on, or takes over, when what answers is a Nyx installed
  again without its data, a proxy's error page, or an empty database, and nothing is deleted
  from the copy. Restore a backup of the primary, and the stand-in hands over by itself.
- **A backup older than your last hosts** brings a primary without them, and the copy follows it.
  Before hosts go from it, the stand-in keeps what it held, without the history, in
  `backups/nyx-backup-standin-….json` of its data folder, the last five times. It is a
  [backup](deployment.md#backups) like any other.
- A primary that refuses the stand-in, as after **Replace stand-in token**, neither starts nor stops
  a takeover, and agents forget the address. Leave, then join again with the new token; until then
  the page shows the refusal.
- New Proxmox guests and weekly reports wait for the primary. Up to 5 minutes of history, the
  time between two writes, are lost when a monitor dies.
- The primary needs HTTPS or a private address, and the [Cloudflare relay](cloudflare.md) does
  not carry the copy: give the node an address that reaches the primary directly. The calls are
  sealed on top of that, and need the clocks of both within five minutes.

### Heartbeats

The other probes ask; a heartbeat waits. It is for what nobody can query: a backup, a cron
job, a script. Add a probe of type **Heartbeat** and say how often the job runs. The probe
then shows a secret address to call at the end of the job:

```sh
my-backup && curl -fsS -m 10 https://monitor.example.com/api/push/<token>
```

`&&` is what makes it useful: the call only leaves when the backup worked. To alert at once
instead of waiting for the missed call, say that it failed:

```sh
my-backup && curl -fsS -m 10 $URL || curl -fsS -m 10 $URL/fail
```

- The probe alerts when the call is late by more than a tenth of the period, and by at
  least a minute: a daily job may take up to 2 h 24 more than the day before.
- A new heartbeat counts from its creation, so an address never called alerts too.
- Whoever knows the address can call it, and nothing more. It is not shown to read-only
  accounts.
- The [Cloudflare relay](cloudflare.md) does not carry these calls: use an address that
  reaches the monitor directly.

In the manager, a backup can name a heartbeat: each call then fills its date of last
backup, see [Backups](manager.md#backups).

## Docker containers

![Docker containers across hosts](images/containers.png)

**Containers** lists the Docker containers of every host, from the agent: CPU (one core is
100 %, averaged over the minute), memory, and the share of the memory limit.
Three views: a table, cards and a list by host, with a search and a filter on running or not.

- **Start, stop, restart** a container and read its **last 200 log lines** from the row. The
  agent talks to the Docker socket, so no port is opened. Stopping asks for confirmation.
- **Biggest consumers** ranks the top containers by CPU and by memory.
- **Alerts**: a container that keeps restarting (critical), an unhealthy one, one that
  stopped with an error in the last day (warning), and one close to an explicit memory
  limit, with the thresholds of the host. A container stopped cleanly raises nothing.
- **Newer images**: with **Look for newer container images** on (Settings, Monitoring), the
  monitor asks each registry once a day whether the tag a container runs points to another
  image, and marks the container. It sends one notification per host and image, as an
  update. Nothing is pulled or restarted. It is off by default, because Docker Hub and the
  other registries then learn which images you use. Images that need an account, or pinned
  by digest, are left out. An image you already pulled, whose container still runs the old
  one, is not marked: recreate the container.

## CI/CD pipelines

**Pipelines** follows the latest run of a branch on GitHub, GitLab, Forgejo or Gitea.
Add one with the forge, the repository (`owner/name`, or the full path on GitLab), the
branch and, for a private repository, an access token with read access. Forgejo and Gitea
also need the address of your server, and their Actions turned on. GitHub and GitLab
default to github.com and gitlab.com; fill the address in for GitHub Enterprise or a
self-hosted GitLab.

The monitor asks each forge every two minutes, from the server and not from your browser.
A run is *Passed*, *Failed*, *Running*, or grey (cancelled, skipped). A **failed run opens a
critical alert** and a notification of the `pipeline` type, and a later **passing run closes
it**. A run in progress or a cancelled one changes nothing, as neither proves the fix.
If the forge cannot be reached, the pipeline shows *Unreachable* and keeps its open alert.

The **Pipelines** page keeps the last 12 runs of each pipeline and shows them as **cards**,
a **timeline** (one strip of runs per pipeline, newest on the right), a **board** (failed,
running, passed) and a **list**, with **Manage** to add and edit them. Status pages and wall
displays pick one of these views in the panel's settings.

The overview has a **Pipelines** block (hidden by default, see **Customize**), and
[status pages and wall displays](status-pages.md) have a **CI/CD pipelines** panel. The
[manager](manager.md) can show the same list through its link. The token is stored with the
pipeline and shown to signed-in users only; use a read-only one.

## SNMP

SNMP v1, v2c and v3 (authentication and privacy) are supported. A probe is a list of
items, so it adapts to any equipment. Start from a preset and adjust:

Generic, Switch or router, Server, UPS (standard), UPS (APC), Printer, Synology,
MikroTik, or Custom.

Each item has:

| Field | Meaning |
| --- | --- |
| OID | The value to read, or a table with **walk** |
| Label, unit | How it is shown |
| Aggregate | For a table: `sum`, `avg`, `max`, `min` or `count` |
| Match | Count only rows equal to this value, for example ports up |
| Rate | Show the change per second, for counters such as traffic |
| Scale | Multiply the value, for example bytes to MB |
| Warn, crit | Thresholds. **Low** means lower values are worse, such as battery charge |
| Expect | Alert when the value differs, for status codes |

Reads are grouped into batches of 20 OIDs per request, and table walks use GETBULK up
to 2000 rows, to spare small devices. Each request is retried once with a 3 s timeout.

Choosing **v3** with authentication and privacy is recommended. v1 and v2c send the
community in clear text.

### Signing in

- **v3** asks for a user and a password, plus an encryption password if the device has
  one (`authPriv`). Left empty, the probe uses `authNoPriv`.
- **Advanced** holds the algorithms. **Automatic**, the default, tries SHA, MD5, SHA-256
  then SHA-512 on the first poll and keeps the one the device takes, until it stops
  answering. Pick one to skip the guessing. With an encryption password, AES-128 is used
  unless you pick another cipher.
- The passwords and the community are stored encrypted (AES-256-GCM), for probes and UPS
  cards alike. The key is `secret.key` in the server's data folder, never in the database.
  The interface shows a saved password as `********`; leave it as is to keep it.
- Keep `secret.key` with your backups of the data folder. On a server without it, saved
  SNMP passwords can no longer be read: the device refuses the sign-in until you type them
  again.

## Alerts and thresholds

**Settings, Monitoring, Alerts of all hosts** lists everything a host can alert on. Each line
has a switch and, for a measure, a warning level, a critical level and the minutes it is
averaged over (1 to 60): *CPU from 85 %, on average over 5 minutes*. At 1, the last report
is enough.

| Alert | On | Warning | Critical | Average over |
| --- | --- | --- | --- | --- |
| Not responding | Yes | | | After two missed reports, or the minutes you set |
| CPU | | 85 % | 95 % | 5 min |
| CPU waiting for disks (I/O wait) | | 30 % | 60 % | 10 min |
| CPU taken by the hypervisor (steal) | | 10 % | 30 % | 10 min |
| Memory | Yes | 85 % | 95 % | 5 min; past the critical level, at once |
| Swap | | 60 % | 85 % | 1 min |
| Disk space, each file system | Yes | 80 % | 90 % | 1 min |
| Inodes, each file system | | 80 % | 90 % | 1 min |
| Network, received and sent together | | 100 MB/s | 200 MB/s | 10 min |
| GPU, the busiest | | 90 % | 98 % | 10 min |
| Temperature, hottest sensor | Yes | 80 °C | 90 °C | 1 min |
| Load over 1, 5 and 15 minutes | | 10 | 20 | 10 min |
| Battery of the machine or of its UPS | | under 20 % | under 10 % | 1 min |
| Disk health, UPS, failed services, containers, VPN tunnels, updates | Yes | | | |
| Restart required | | | | |

These are the defaults. I/O wait, steal, inodes and the machine's battery come from agents
newer than 1.5.3-beta.1: older ones never alert on them. A load counts processes, so compare
it to the number of cores. An LXC container shows no I/O wait, steal, temperature or battery,
which belong to its host.

An average needs its minutes first: after a restart of the monitor or a silence of the host,
nothing new opens until then, and an alert already open waits for the answer.

The levels of CPU, memory, swap, disks and temperature also colour the pages, alert on or
off; the other measures count in the state of a host only with their alert on. Up to 1.5 one
pair covered CPU, memory, swap and disks: if you had changed it, it still applies to the
four until you save new levels.

**Overwrite what hosts set for themselves**, ticked when saving, makes every host follow this
list again. The names each one ignores stay.

An alert closes once the value is three points under the level (5 % of it for a low one, such
as a load), or has stayed under it for
five minutes, even by a hair: this prevents flapping.

**Alerts** lists the open ones and those resolved over the last 90 days. Resolved alerts
are kept at least 90 days, whatever the history setting, as status pages show them as
incidents.

### Taking care of an alert

![Open alerts, one of them taken care of](images/alerts.png)

**Take care of it**, on an open alert, tells everyone that you are on it, with a note if you like:
"new disk ordered, here on Friday". Your name and the note show under the alert, and the count
beside **Alerts** in the menu leaves it out. The alert stays open until the problem is over, and
closes by itself. Should it turn critical meanwhile, it counts again as an alert nobody looks at.

Notification rules that let *information* through send it too, so the others know.

### What a host alerts on

Open a host and press **Alert settings**:

| Setting | Effect |
| --- | --- |
| Alert on | The same list as in the settings, for this host: switches, levels and minutes. Empty fields keep those of the settings, shown in grey, and so do the switches until one differs |
| Not responding, for | Minutes of silence before it opens, for a host that sleeps or reboots often. Empty or 0 follows the settings |
| Never alert on | Mount points, disks, services, containers or VPN interfaces to leave out, one per line, as Nyx names them |

Turning a check off, here or in the settings,
closes its open alert without a notice. The host's own thresholds and ignored names also
decide the colour of its state badge; a check turned off is still measured and shown.

### When a server takes its guests down

When a host does not answer and the server it runs on does not either, only the server
alerts, and its alert names the guests it runs. The guests still show as offline. Guests
that stay silent five minutes after their server is back alert for themselves. This needs
the server to alert on *not responding*: exclude it, and its guests alert again.

The tree of the **Hosts** page is what counts, so file a virtual machine under its server.

### When the network takes its services down

A switch that fails silences everything behind it. Say what is reached through what, and only the
switch alerts, naming what is behind it:

- in a probe's form, **Reached through** takes another probe, or the host it runs on;
- in a host's **Alert settings**, it takes the probe of a switch or a router.

Links follow one another: a service behind a switch behind the router waits for both. The service is
often seen down first, so Nyx then checks the switch at once, and alerts for the service at its next
check if the way is clear. What is still down two minutes after the switch is back alerts for itself.
An alert already open stays. Keep the first link out of this: a router reached through nothing always
alerts, and so does a probe whose link is paused or deleted.

### A disk that will be full

Four times a day, the monitor draws the line through the last week of the fullest file
system of each host. When it reaches 100 % within 7 days, a warning says in how many, long
before the threshold. The host page shows the figure up to 90 days ahead. Nothing is said
under two days of history, or when the use goes up and down without a trend. **Disk space**
turns it off with the rest.

### Excluding a host

A test machine or a host you switch off at night can stay out of alerts. Open the host
and press **Exclude from alerts**, for an hour, two, eight, a day, a week, or until you turn it
back on: it is still measured and shown, but nothing about it
opens an alert or sends a notification, whether it stops answering, fills up, runs hot,
has a failing disk or has updates waiting. Its open alerts close without a notice. The
host list marks it with a muted bell. **Alert again** brings it back from its next report,
and so does the end of the chosen time, by itself.

Excluding is not pausing: a paused probe is no longer checked, an excluded host or probe
still is, and its charts and uptime keep filling. A probe paused or deleted has its open alerts closed
without a notice, as no check would ever close them.

Excluding a Proxmox node does not exclude its containers: each host has its own switch.

### Planned maintenance

**Alerts, Planned maintenance** keeps hosts and probes out of alerts at set times: the nightly reboot
of a server, the first Sunday you update everything, the evening you move the switch. Pick when it
starts, how long it lasts, and whether it comes back every day, week or month. Times are those of the
server, and keep their hour when the clocks change. A monthly one on the 31st falls on the last day
of shorter months.

It covers everything, or the hosts, tags and probes you choose. A server covers the guests that run
on it. What is covered shows a muted bell.

It works as [excluding a host](#excluding-a-host), on its own: nothing stops being measured, open
alerts close without a notice at the start, and what is still wrong at the end alerts then. An outage
during maintenance still counts in the uptime.

### Hiding from the MCP server

**Hide from the MCP server**, in a host's alert settings or a probe's settings, is a
separate switch: assistants linked through [MCP](integrations.md) no longer see that host
or probe, nor its alerts, and the totals of `infrastructure_status` leave it out. It still
alerts, unless you exclude it too. The host and probe lists mark it with a crossed eye.

## Storage

![File systems by server](images/storage.png)

The **Storage** page lists every file system under the server it is on: one group per
server with its guests, then the machines that stand alone. Each group says how much it
holds and whether something in it fills up, even closed. A line gives the mount point, its
type and device, how full it is, and what is free; a state shows only when there is
something to say. An offline host keeps its last known figures, greyed out.

Search by host, mount point or device, keep only what is **filling up** (from the warning
level on), and sort by fullest, least free, largest or name. Boot partitions (`/boot`,
`/efi`) are folded under their host, unless they fill up. The sort and the closed groups
are saved on this device.

The page has two bands. On top, side by side, **Capacity** (used and free space, healthy
disks, the hottest disk) and **Needs attention**; below, across the page, the file
systems and the physical disks. **Customize** arranges each band on its own: the number
of columns, the order and the hidden blocks, such as **Usage per host** in the top band.

The **Storage** block of the overview is a tree: hosts under their Proxmox server, and
mount points under each host. A host with one mount point is one row, and a collapsed
host shows its fullest mount point, so closing it hides no problem. The list scrolls
when it gets long. Its menu, **Choose mount points**, picks what to show, per mount point
or per host. The choice is saved on this device, and new mount points show until you
hide them. Alerts and the **Storage** page always cover every file system.

## Power use

![Draw of the plugs and cost calculator](images/power.png)

**Power use** shows the plugs: Meross plugs the monitor reads itself, and those
[Home Assistant](home-assistant.md) sends. It is the same page as the manager's
[Electricity costs](manager.md#costs), with the same figures priced the same way:

- Four big figures: what the plugs draw **now**, refreshed every 5 seconds, and the kWh
  drawn **today** (since midnight), **this week** (since Monday) and **this month** (since
  the 1st), each with what it cost once the prices are set.
- The **EDF Tempo** days, as big tiles: today's colour, tomorrow's, and the blue, white and
  red days left this season, once the RTE keys are set in **Settings**, **Integrations**.
- **Power over time**: a line for all the plugs together and one for each of the seven that
  draw the most, over the period picked at the top of the page, from an hour to a year.
- **Today, hour by hour**, and **Last 31 days**: hover or focus a bar for its kWh, the price
  of a kWh then and what it cost. Days take their Tempo colour; a day runs from 06:00 to
  06:00, as Tempo counts it. Under the days, each month's kWh and cost.
- **Cost calculator**: type a power in watts and read what it costs per hour, day, week,
  month and year, with a live cost that counts from the moment you type. Until then it takes
  what the plugs draw, or 100 W without a plug. With EDF Tempo, the hour takes the price
  now, the day the colour of today, and the longer periods the average of a year; a table then
  gives the cost of the same power on a blue, a white and a red day, in peak and off-peak
  hours, with today and tomorrow marked. The colours come from RTE and the prices from the CRE,
  each on its own once [set up](manager.md#electricity-prices). It needs the prices, not a plug.
- One row per plug: its draw, voltage and current now, and its kWh and cost today, this
  week and this month, then a **Total** row for all of them. A plug that could not be read
  is named on top, with the reason.
- **Daily history**: each day of the last month, its colour, its kWh in peak and off-peak
  hours, its total and its cost.

The prices of a kWh are set under **Power use**, **Electricity prices** (`/power/prices`),
as in the [manager](manager.md#electricity-prices), CRE updates included. On a shared
database both servers read the same prices.

The monitor asks every Meross plug at once every 5 seconds, over the local network only,
so one slow plug never holds back the others. It keeps one sample per plug every 5 minutes
and counts what each plug drew since the last one, so the figures follow the plugs. The
**Power use** card of the overview shows the same big figures.

## SMART

![A card per disk, one to keep an eye on](images/physical-disks.png)

Each physical disk has a card, on the host page and on **Storage**, with a simple state
(healthy, attention or critical) and, in plain words, what smartctl knows about it:

| Field | Notes |
| --- | --- |
| Model, device, type, capacity | NVMe, SSD or HDD |
| Life left | When the drive reports wear. Attention from 20 %, critical from 10 %. Also shown as time left, projected from the hours powered on and the wear so far |
| Temperature, powered on, power cycles | |
| Bad sectors | Reallocated, pending and uncorrectable together. Any of them means attention |
| Written | Lifetime writes, when the drive counts them |
| Serial | To find the drive and for warranty claims |

### Pools, UPS and graphics cards

The agent also reads, where there is one:

| What | How | Alerts |
| --- | --- | --- |
| **Pools**: ZFS, Linux RAID (mdadm), Btrfs | `zpool status` and `zpool list` (size, space in use, fragmentation, disk errors), `/proc/mdstat`, `/sys/fs/btrfs`, every 5 minutes | Critical when a pool is degraded or worse, warning on errors it repaired or counted. With **Disk health**, as `smart` |
| **UPS** | The [NUT](https://networkupstools.org) server or the apcupsd daemon of the host itself, on ports 3493 and 3551, every minute | On battery or battery to replace: warning. Battery low: critical. With **UPS** |
| **Graphics cards**: NVIDIA and AMD | `nvidia-smi`, or sysfs, every minute | None |
| **ZFS**: ARC and datasets | `/proc/spl/kstat/zfs/arcstats` and `zfs list`, every 5 minutes | None |
| **TrueNAS SCALE**: alerts and data protection tasks | Its middleware, every 5 minutes. See [TrueNAS SCALE](agent.md#truenas-scale) | Its warnings and errors, and a failed run of an enabled task |

They show on the host page, and pools on **Storage** too. The host page has a **Storage**
tab for ZFS (ARC, then each dataset with its space and compression) and the activity of
each disk, a **TrueNAS** panel on its overview, and the traffic of each interface under
**Network**. Its details give the load average over 1, 5 and 15 minutes, amber past one
per CPU and red past two. Nothing is to configure: for a
UPS, install NUT (with its server on, `upsd`) or apcupsd on the machine it is plugged into. One
without an agent beside it, on a NAS or with its own network card, is
[added in the settings](integrations.md#ups-eaton-apc-and-others). Intel graphics cards are not read. An
LXC container reports neither pools nor cards, which are its server's.

Agents older than this version only send the state, life left, temperature and powered
on time, and the rest shows a dash. SMART data is read every 30 minutes, without waking
sleeping disks. Changes raise `smart` notifications.

## Status pages and wall displays

Public pages and full-screen boards have their own guide:
[status-pages.md](status-pages.md).

## History

Charts offer periods from the last hour to the last year. Choose how long history is
kept in **Settings, Monitoring**, from 30 to 365 days. The default is 30.

| Age | Detail |
| --- | --- |
| Last hour | One point per report, in RAM: every 15 seconds (every 60 while the monitor is unused, with the eco pace on) |
| Up to 7 days | One point every 5 minutes |
| Beyond | One point per hour |

Lowering the retention deletes the older data at the next daily run, or when the
monitor restarts. Raising it only takes effect going forward: what was already deleted
does not come back. A year takes about 3 MB per host, see the
[measurements](architecture.md#measured-memory).

## Reports

![The report of a week](images/reports.png)

**Reports** tells what happened in a week or a month, next to the one before: how available
the services (probes) and the hosts were, the incidents and the time spent in trouble, the
energy of the plugs and the traffic, each with how it moved. Under the figures come the
longest incidents, those that came back, then every host and probe, the least available first.

- A report is written when its period is over, on Monday and on the 1st, at the hour set in
  **Settings, Monitoring, Reports** (8:00 by default), then kept three years. Each kind can
  be turned off there.
- **This week so far** and **This month so far** tell the period under way, compared with as
  many days of the one before.
- To get them by mail or chat, add **Weekly and monthly reports** to a
  [notification rule](notifications.md). The message holds the figures of both periods and the
  longest incident.
- Two incidents at once count once in the time in trouble. Updates and restarts that wait are
  no incidents.
- Comparing months takes up to two months of history. With history kept 30 days, the month
  under way is compared on availability and incidents only, which are kept 90 days; finished
  months are compared with what their own report said.

## Logs

![Logs with their summary](images/logs.png)

The agent sends warnings and above once a minute. The monitor keeps the last 500 lines
per host in RAM, so they are gone after a restart. This is deliberate: Nyx is not a log
archive.

The **Logs** page lists the lines under the day they were written, each with its level, host,
service and message. Identical messages are folded into their latest occurrence with the
number of repeats, and a long message is cut at three lines until you click it.

Filter by host, level or text at the top, or click what you see: a host or a service in a line,
**Errors** or **Warnings** in the summary, a name under **Noisiest services**. The filters in
use sit above the lines, each with a cross to remove it. **Over time** counts the lines shown.
The host page has the same journal as a block.

The summary, the chart and **Noisiest services** sit side by side on top, the journal across the
page below. As on **Storage**, **Customize** arranges each band on its own; **Noisiest hosts**
waits among the hidden blocks of the top band.

### Ignoring lines

The crossed-out eye of a line, or of a service under **Noisiest services**, hides what you do not
want to read: everything from that service, or only its messages that contain a text, on every
host or on one. The lines leave the Logs page, the live view, the host page, the overview and
your own charts of log lines.

- Alerts do not change: a failed service still raises its own.
- **Show the ignored lines**, above the journal, brings them back greyed for a moment.
- **Ignored lines**, at the top of the page, lists the rules and removes them. They are kept on
  the monitor, so every browser sees the same logs.
- Ignored lines still count among the 500 kept per host.

### Live logs

![Lines of a host arriving live](images/logs-live.png)

Pick a host and press **Go live** to follow everything from info up as it happens. The
same button is on the Logs block of a host page.

- The agent never opens a port, so it learns that someone is watching from the answer
  to its next report. The first lines take up to a minute, then arrive every 2
  seconds.
- Nothing is stored. Live lines stay in RAM, up to 1000 per host, and are dropped once
  nobody watches.
- The agent stops about 15 seconds after the last browser request, which also happens
  when you hide the tab.
- Reading the journal costs a little CPU and I/O every 2 seconds on that host, only
  while someone watches.

A live view follows one host at a time. An agent too old to know about live logs never
answers, and the page says so: update it first.
