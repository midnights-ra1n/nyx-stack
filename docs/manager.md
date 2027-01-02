# Manager

## Navigation and language

The menu follows GLPI's, kept short: related pages share one entry, with a row of tabs on
top of each of them to move between them.

| Group | Entry | Its tabs |
| --- | --- | --- |
| Assets | Overview | |
| | Inventory | Inventory, Virtual, Components, Places, [Discovery](#discovery), [Labels](#labels) |
| | [Costs](#costs) | Electricity costs, [Cost per machine](#cost-per-machine), [Electricity prices](#electricity-prices), [Licences and subscriptions](#licences-and-subscriptions) |
| | [Backups](#backups) | |
| Network | IPAM | IPAM, [DNS](#dns) |
| | Network map | Network map, [Cabling](#cabling), VPN links |
| Work | [Work](#work) | |
| | [Gantt](#gantt) | |
| | [Calendar](#calendar) | |
| | [Runbooks](#runbooks) | Runbooks, Journal |

The tabs show on the lists; a record's own page keeps its own tabs. **Go to** and the
phone's **More** menu still list every page. A line under the logo and one over
**Settings** set the menu apart. Click a group's heading to fold it; the group of the open
page always stays open, and the choice is kept on this device. Every page starts with its
path, such as *Home › Assets › Hardware*.

The order of the entries, those to hide, the theme, the size of the text and the first page are
yours to choose: see [Look and menu](monitoring.md#look-and-menu).

### Go to

**Ctrl K** (**⌘K** on a Mac), or **Go to** in the top bar, opens a box to jump anywhere:
type part of a page's name, or of a record's (a device, a serial number, an address, a
MAC, a DNS name, a task, a decision, a runbook, a licence…). Arrows move, Enter opens,
Esc closes. Records are searched on the server, five per kind; the **Search** page lists
up to fifty per kind.

The interface is in English and French. It follows the browser's language at first;
the language menu at the right of the top bar, under **More** on a phone, or on the
sign-in screen changes it. The choice is kept on this device. The button at the left of the top bar hides the sidebar, and
brings it back; the choice is kept on this device. In the desktop app, the title bar's own
switch does it.

## Inventory

![Hardware inventory](images/hardware.png)

The manager keeps an inventory of its own: what you own, where it stands and what runs on it.
You type it in, and the hosts of a [linked monitor](deployment.md#linking-manager-and-monitor)
[join it on their own](#discovery), without overwriting what you typed. It also holds what the
monitor does not know: a spare server, a switch with no agent or a VM you plan.

**Inventory** tracks physical equipment, with serial numbers, locations and warranty
dates. The overview flags warranties ending within 60 days. The add form starts from
the category, and offers the manufacturers, models and locations already in use.

It opens on the **table**, with a tile per category on top, a search, filters, the
columns you choose and bulk edits. **Tree** shows the whole inventory as one table,
grouped by [place](#places), by category, by status or not at all: each device is followed by the
virtual assets whose **Runs on** names it, indented, and those by what runs inside them,
such as the Docker services of a VM. Virtual assets that run on nothing of the inventory
come last, under **Not on a device**. The search keeps a device when it or one of its
guests matches, and also looks in CPUs and firmware. The choice between table and tree is
remembered on this device.

The tree is meant to be worked in, not only read:

- A tile per status on top counts the devices and, clicked, keeps only that status.
- Click a group heading to fold it; it also counts the devices of the group that are
  spare, broken or retired. Folded groups are remembered on this device.
- Click a column header to sort the devices of each group on it; guests stay under their host.
- The chevron before a name unfolds the row onto every other field recorded: specifications,
  serial number, purchase, warranty, notes. **Unfold every row** opens them all at once.
- Change the status from the row itself; click anywhere else on the row to open the device.
- Click a tag to search for it.

### Components

**Components** lists the parts inside the hardware, after GLPI's components: hard disks,
SSDs, CPUs, memory, GPUs and network cards. Each has a manufacturer, model,
capacity (such as `8 TB` or `32 GB DDR4-3200 ECC`), serial number, the device it is
**fitted in** and its slot, or the stock place it is **stored in**, a **quantity**,
purchase and warranty dates, and a status:

| Status | Meaning |
| --- | --- |
| In service | Used, in the device it is fitted in |
| Spare | Kept for later: on a shelf when it is fitted in nothing, a hot spare when it is |
| Decommissioned | No longer used, with the date it was taken out; kept for the record |

The tiles on top count each type; filter by device or status, or select several rows to
change them at once, for example to decommission them. A device's page lists its parts
under **Components**, where you add one already fitted in it, take one from the stock
with **Fit from stock**, or put one back in stock.

#### Stock

The **Stock** tab of **Components** shows the spare parts, by **stock place**: a drawer, a
box or a cupboard, each with its location. **Add stock place** makes one; **Add to stock**
adds a part kept there. A part in stock is fitted in nothing and not decommissioned.

- **Quantity** counts identical parts in one record, such as four sticks of memory.
- **Warn below** marks the part as **low stock** when the quantity falls under it; the low
  ones are listed on top of the tab.
- **Fit in a machine** takes one out of stock into a device: the last one moves, else one is
  split off into a record of its own and the quantity drops by one.
- Deleting a stock place keeps its parts in stock, under **In stock, no place**.

#### Phones

Phones are a category of their own in the inventory. **Kind of phone** picks between two:

| Kind | Its fields |
| --- | --- |
| **SIP desk phone** (the default), such as an Alcatel-Lucent, Mitel, Yealink, Snom, Grandstream or Poly | Phone number, **extension**, **phone system** (the PABX or IPBX it belongs to, see below), **SIP server** (the address it registers to: a provider, or the phone system's), management address (its web page), firmware |
| **Mobile phone** | Phone number, **IMEI** (dial `*#06#` to show it), RAM, storage, OS |

The phone number and the IMEI are left out of [shared links](#shared-links), as the price
and the notes are. A phone saved before the choice existed reads as a SIP phone.

**Phone systems.** A PABX or IPBX is either an appliance, saved in the inventory with the
category **Phone system** (an Alcatel-Lucent OXO Connect or OmniPCX, a Mitel MiVoice, a
Panasonic KX…), or software in a VM or container (FreePBX, 3CX, Asterisk, Wazo), saved in
the virtual inventory. A desk phone's **Phone system** field lists both, appliances first.
The phone system's own page then lists its phones under **Links**, with their extension,
model and status. A phone system has a management address like a server or a switch.

### Filling in faster

Fields such as the manufacturer, the model, the place, the supplier, the specifications,
a part's capacity and slot or a port's speed offer, while typing, the values already in
the inventory and a list of common ones (usual homelab makers, CPUs, RAM sizes, operating
systems and so on). The **Name** field offers the next name of each numbered series, such
as `pve-03` after `pve-01` and `pve-02`. Picking a **Model** that another device already
has fills its manufacturer, category and specifications, and a component's model fills
its maker, type and capacity; only empty fields are filled, so nothing typed is lost.

Hardware, virtual assets, tasks, interventions, deployments and decisions take **tags**: type one and press Enter,
or a comma, and the tags already in use are offered. Lists show them as coloured chips,
the same colour for the same tag everywhere, and a **Tag** filter appears once one is in
use. The monitor has its own tags on hosts, see [tags](monitoring.md#tags).

The category decides which specifications the form asks for:

| Category | Specifications |
| --- | --- |
| Server | CPU, RAM, storage, network ports, power, OS or firmware, management address (IPMI, iDRAC) |
| NAS | CPU, RAM, storage, network ports, power, OS or firmware, management address |
| Switch | Network ports, power, firmware, management address |
| Router, Firewall | CPU, network ports, firmware, management address; Wi-Fi on routers, RAM on firewalls |
| Access point | Network ports, Wi-Fi, firmware, management address |
| UPS | Power rating, battery replacement date, firmware, management address |
| Printer | Storage, firmware, management address |

Each one is free text, so "64 GB DDR4 ECC" is kept as typed. Changing the category hides
the other details without erasing them, and the search field finds them too.

Above the list, one tile per category gives the count and filters on a click; click it
again, or **All**, to clear. A search field and a filter per status sit below. Click a
column header to sort on it, again to reverse; the order is remembered on this device.
On a phone, use **Sort by**. The status and the warranty are coloured: expired in red,
ending within 60 days in amber.

**Columns** picks the columns of the list among every field, specifications and purchase
details included; the first one, the name, always stays. The choice is remembered on
this device, per list. Tick rows, or the box in the header for every row shown, to act
on them together: **Set** one field to one value on all of them (status, location,
supplier…), or **Delete** them. Fields unique to a record, such as the name or the serial
number, cannot be set in bulk. Lists of the monitor work the same way. The chevron
beside the box unfolds a row onto the fields that are not shown as columns, and a status
(of hardware, components or VPN links) changes right from its cell.

Each device has a page of its own, `/hardware/<id>`, opened by clicking its row, with
tabs on the left as in GLPI:

| Tab | Holds |
| --- | --- |
| General | Identity, specifications, location and status, notes. A summary beside them shows the status, the warranty, the age since purchase and a link to the management address |
| Management | Supplier, order and invoice numbers, price, purchase date, date in service and end of warranty |
| Network ports | One row per port: name, speed, MAC address, VLAN and the port of another device it is cabled to |
| Links | The **Network addresses** of the IPAM whose device or hostname matches the name, and the virtual assets that **run here** (their **Runs on** field holds the device's name) |
| History | Every change saved from this interface: when, which field, before and after |

| Relations | What it depends on, runs on, backs up, uses or is powered by, both ways, and what would stop with it. See [relations](#relations) |
| Backups | Where it is backed up and when a restore was last tested. See [backups](#backups) |
| Runbooks | The [runbooks](#runbooks) that name it, to read in place |
| Files | Invoices, photos, manuals and exported configurations. See [files](#files) |

The address keeps the tab, such as `/hardware/<id>#Management`, to share or bookmark it.
Global search leads straight to these pages. **Label** prints its [QR label](#labels) and
**Share** makes a [read-only link](#shared-links).

### Network ports

**Add port** on the **Network ports** tab records a port, and under **Cable** the label,
colour and length of its cable, also shown on the [Cabling](#cabling) page. **Cabled to** lists the ports
of other devices that are free, as `device · port`; pick one to record the cable. A port
holds one cable: cabling it elsewhere frees the former far end. Both devices show the
cable, and the far end links to the other device's page. Cables between two devices of
the [network map](#network-map) are drawn there.

### Importing a CSV

**Import CSV** on the hardware table, components, virtual assets, IPAM addresses, VLANs,
licences, backups and DNS records reads a CSV from a spreadsheet, NetBox, phpIPAM or GLPI.
The first line names the columns; the separator (comma, semicolon or tab) is guessed.
Each column is matched to a field by its name, in English or French, ignoring case and
accents; change a match, or leave a column out, in the menu above it. A preview shows the
first five rows.

- Dates may be written `2025-04-03` or `03/04/2025`, numbers with a comma or a dot.
- Choices such as a category match by value or label, in either language.
- Yes/No fields take `yes`, `oui`, `true`, `1` or `x`.
- Tags may be separated by commas, semicolons or `|`.

With **Update the records … already there** ticked (the default), a row whose name (or
first required field) matches a record updates it instead of adding a second one, so the
same file can be imported again after changes. Rows that fail are listed with their line.

### Files

The **Files** tab of a device, guest or runbook keeps any file: drop it there or click to
pick it, up to 50 MB each. Images and PDFs open in a new tab; other files download. Files
stay in the manager's database directory, never leave the server, and are deleted with
the record they belong to (an hourly sweep catches any left behind). Through the
Cloudflare relay, files up to 20 MB can be added, and images, PDFs and QR codes show as
on the LAN: each travels sealed in one WebSocket message, held whole in memory on the way.
Larger files need the server's own address.

A file is never shown as a page of the manager: anything other than an image or a PDF is
sent as a download, so an uploaded HTML or SVG file cannot run there.

### Relations

The **Relations** tab says how a record leans on others, read from it: **depends on**,
**runs on**, **is powered by**, **uses**, **backs up** or **is connected to** another
device or guest, by name. The other record shows the same link reversed (needed by,
hosts, powers…). **Impact if it stops** follows every chain of depends on, runs on,
powered by and uses, and the guests whose **Runs on** names it, and lists everything that
would stop with it, with the path that leads there.

Planning an [intervention](#interventions) shows the same list under the device picked:
what will be down while it is worked on.

### History

Each save on a hardware or virtual page, and each change made in bulk, adds one line per
field that actually changed, with its value before and after. Long text is cut to 200
characters. A save that changes nothing writes nothing, and nothing is written in the
background: imports are not recorded. The
history of a deleted record stays in the database, without a page to read it.

**Virtual** tracks VMs, containers and Docker services, typed by hand or
[discovered](#discovery) like the hardware.
**Runs on** holds the name of the device or VM it runs on, which builds the tree of the
inventory and the guests of the [network map](#network-map).

Virtual assets have the same tiles, per type, and pages of their own at
`/virtual/<id>`, with their resources and the console, an **Interventions** tab, a
**Links** tab with their addresses, and a **History** tab. **Runs on** links to the hardware page of that name.

With a Proxmox URL in the settings, assets with a VMID and node get a noVNC **Console**
button. You sign in to Proxmox itself.

Virtual assets have the same **Relations**, **Backups**, **Runbooks** and **Files** tabs
as hardware, and the same **Label** and **Share** buttons.

### Docker containers

A VM, an LXC container or a server that runs Docker has a **Containers** tab: the virtual
assets of type Docker whose **Runs on** names it, with their image. With a
[linked monitor](deployment.md#linking-manager-and-monitor), the containers its agent sees
are listed too, with their live state; **Record** adds one to the inventory (name, image,
state, runs on this machine), and **Record N seen by the agent** adds them all. **Add
container** types one in by hand. In the inventory's tree, containers sit under their
machine.

## Discovery

**Discovery** lists the machines that two sources know, to add them to the inventory or
complete their records:

- the agents of the [linked monitor](#overview): bare metal and Proxmox hosts become
  hardware (OS, memory, disks summed up from SMART, management address); VMs, VPS and
  containers become virtual assets (hostname, address, memory, disk, what they run on,
  VMID and node).
- the Proxmox cluster set in **Settings, Integrations**: nodes become hardware, VMs and
  containers virtual assets with their vCPU, memory, disk, node, state and tags.

A machine is matched to a record by its name or hostname. **Add** creates the record;
**Complete** fills only the fields still empty, so nothing typed by hand is overwritten.
**Add N disks** records the disks SMART reports on a device as components, once each (by
serial number). **Add and complete all** does it for every row.

The monitor's hosts also enter the inventory on their own: saving the link imports them
at once, and a sync every five minutes creates the new ones and completes the empty
fields of the known ones. Nothing typed by hand is overwritten. Discovery stays the place
to sweep the Proxmox cluster by hand and to record the disks SMART reports.

## Licences and subscriptions

What the homelab pays for: licences, subscriptions, domains, VPS, certificates and
support contracts, with the vendor, the device it covers, the licence key, the seats, the
cost and how often it is paid (monthly, yearly or once), and the dates it started and
ends. The tiles on top give the cost per month and per year (yearly costs spread over
twelve months, one-off purchases left out), how many end within 30 days and how many have
ended.

A reminder (a notification of type `task`) goes out ahead of the end date, 30 days by
default (**Settings, General, Reminders**), and again for the new end date once it is
renewed. Licence keys stay on the server: the MCP tool and shared links leave them out,
and so does the JSON export of **Settings, Data**.

## Backups

Where each device or guest is backed up: the target, the tool (Proxmox Backup Server,
Borg, restic, Kopia…), how often, what is kept, the last backup and the **last restore
test**. Each backup shows **Never tested**, **Test due** (the last test is older than 6
months by default) or **Tested**, and the tiles count them, along with the records that
have no backup at all.

A backup never tested, or tested too long ago, sends a reminder at most once a month
until a newer test date is entered. Set the delay under **Settings, General, Reminders**.
Each device and guest has a **Backups** tab with its own.

**Heartbeat in Nyx Monitor** fills the date of the last backup by itself. With a [linked
monitor](deployment.md#linking-manager-and-monitor), create a
[heartbeat probe](monitoring.md#heartbeats) there, have the backup job call it, and write
the probe's name here. The date follows within five minutes of each call, and never goes
back.

## Costs

What the homelab costs, counted live from what the Meross plugs of the
[linked monitor](deployment.md#linking-manager-and-monitor) measure. It is the same page as
the monitor's [Power use](monitoring.md#power-use): the big figures **Now**, **Today**,
**This week** and **This month** in kWh and in money, the Tempo tiles, the power over time,
a **cost calculator** (type watts, read the cost live and per hour, day, week, month and
year), today hour by hour and the last 31 days (hover a bar for its detail), one row per plug with
a **Total** row, and the daily history. Each hour is priced at the rate it was drawn at:
with **EDF Tempo**, its day's colour and whether it falls in peak or off-peak hours. What
the plugs drew since their last sample counts too, so the figures move as the page
refreshes, and the day history is read again every 5 minutes, so a page left open keeps
counting new days.

Subscriptions are counted on their own tab, [Licences and subscriptions](#licences-and-subscriptions).

The monitor keeps one sample per plug every 5 minutes; the manager reads them per hour
(`/api/monitor/power_hours`), for the last 32 days.

### Cost per machine

**Costs, Cost per machine** adds up what each device and guest costs in a month and in a year:

![Electricity, subscriptions and purchase of each machine](images/costs.png)

| Column | Where it comes from |
| --- | --- |
| Electricity | The **Metered plug** of the device (**Management** tab of its form), by its name in the monitor. What it drew over the last 30 days, or since it is measured, each hour at its own price, brought to an average month. Devices on one plug share it equally |
| Subscriptions | The [licences and subscriptions](#licences-and-subscriptions) whose **Machine** names it, yearly ones spread over twelve months |
| Purchase | The price of the device, and one-off licences, spread over the years chosen at the top, 5 by default. Nothing once they are over. Without a date, a purchase counts as recent |

Plugs and subscriptions tied to no machine are listed after them, so the total is that of the whole
homelab. A guest only counts its own subscriptions: the electricity stays with the server it runs on.
Retired devices are left out.

### Electricity prices

Enter the price of a kWh on the **Electricity prices** tab (`/costs/prices`), and the currency. With **EDF
Tempo** ticked, enter the peak and off-peak price of each colour. RTE publishes the colour
of each day, not the prices. To keep the prices current without typing them:

- Tick **Keep the prices up to date from the CRE** and give your **subscribed power** in
  kVA (on your bill or your Linky). Twice a day, Nyx reads the regulated tariffs,
  EDF's *Tarif Bleu* taxes included, that the CRE (the French energy regulator) publishes as
  open data: `Option_Tempo.csv` with Tempo ticked, else `Option_Base.csv`, from
  [its dataset on data.gouv.fr](https://www.data.gouv.fr/datasets/5d31900f8b4c41338237ac8f).
  It takes the row with no end date for your power and fills the prices, writing only when
  they changed. **Update now** reads them at once; the page tells since when they are in
  force.
- This is the only request the costs make outside your network, and it is off by default.
  It sends nothing about you: it downloads a public file.
- With a market offer, whose prices are not regulated, leave it unticked and type yours.
  Unticking it keeps the last prices, ready to edit. The CRE lists Tempo from 9 kVA.
Off-peak hours run from 22:00 to 06:00, and a Tempo day from 06:00 to 06:00, as EDF counts
them, in the browser's time zone. A colour's single price from an older version stands for
both. An hour whose colour is not known takes the average of a year of 300 blue, 43 white
and 22 red days. The page also tells today's colour and prices, and tomorrow's colour once
RTE has published it.

**Last 31 days**, on the **Electricity costs** tab, prices what the Meross plugs measured, day
by day: one thin bar per day over a fixed 31 days, a short grey mark for a day not
measured, coloured by its Tempo colour with a legend, then one line per month (the last 6)
with its kWh and its cost. Hover a bar for the day's kWh and cost. Each day costs
its own colour's peak and off-peak prices. RTE gives the colours of the current season
only (from 1 September), so earlier days take the yearly average; without Tempo, every
day takes the single price.

The plugs themselves, their draw now and their kWh, are on the monitor's
[Power use](monitoring.md#power-use) page. The **Energy costs** card, under **Add a card**
on the [overview](#overview), shows today, this week and this month in big figures, and the
draw and price of a kWh now.

## Labels

**Labels** prints labels to stick on devices: each holds a QR code that opens the record's
page in Nyx, and its name, model, serial number and address. Pick the records, choose
small or large labels, then **Print**: only the sheet prints. **Label** on a record's page
opens this page with that record picked. QR codes are made by the manager itself.

On an iPhone with the [Nyx app](../apple/README.md#labels-and-qr-codes), the app's QR button
opens the record directly; a scan with the Camera app opens the page, which offers to hand
the record to the app. Tick **Open in the Nyx iPhone app** before printing to have the Camera
app open the app itself: the codes then hold a `nyx://` link, which other phones cannot read.

Only the labels print, from the top of the first page, without the browser's header and
footer.

## Shared links

**Share** on a hardware or virtual page, and on the network map, makes a
read-only link for someone without an account, valid for 7 days, 30 days, a year or with
no end. The link opens a page with the record's details, components, ports and what runs
on it, or the network map as an image. Prices, supplier, order and invoice numbers, notes,
management address and plug are always left out. The link is shown once; only a hash of
it is kept. **Settings, Security, Shared links** lists them and revokes them at once.

## Overview

![The manager's overview](images/manager-overview.png)

The overview sums up the inventory: every figure opens its page. Its header says when
it was last refreshed, like the monitor's. Panels show the
progress of the [work](#work), hardware per category, the fullest subnets,
addressing conflicts, tasks due within seven days, recent deployments and warranties
ending soon. **Customize** moves and hides them;
the layout is kept per device.

With a [linked monitor](deployment.md#linking-manager-and-monitor), the header also shows the
[state of the lab](monitoring.md#the-state-of-the-lab), the same banner as on the monitor's
overview: all systems operational, ongoing issues or critical issues ongoing. Without a link,
or while the monitor cannot be reached, there is no banner.

The overview adds cards as the data comes: monitoring, energy costs, EDF Tempo and pipelines once
a monitor that has them is linked, and charts of the devices, virtual assets and addresses.

### Cards and charts

**Add a card** puts your own cards next to the built-in panels, as GLPI's dashboards do.
Cards are kept on the server, so every browser sees the same ones. A card's menu edits,
duplicates, moves it to another tab, shows the figures behind a chart, downloads them as
CSV or removes it.

**Add a card** opens a gallery. Type what you want to see, such as `temperature` or `warranty`:

- **Ready to use** lists finished cards, added with a click and editable afterwards.
- **From a data source** lists everything Nyx can read. Picking one opens the editor on a first
  chart of it.
- **Build my own** starts from an empty chart.

A chart is built in three steps, with a live preview beside them:

1. **Type**: columns, bars, histogram, waterfall, columns and line, lines, areas, steps,
   scatter, pie, doughnut, half doughnut, treemap, funnel, radar, big number, several
   numbers, gauge, progress bars, summary table or a list of rows.
2. **Data**: the rows to read, filters on them, what to group by (a field, or a date by
   minute, hour, day, week, month, quarter, year, day of the week or month of the year,
   or a number cut into ranges), one series per value of another field, and the
   measures: count, count distinct, sum, average, minimum, maximum, median or last
   value, each with its own filters, as Excel's `COUNTIF` and `SUMIF`. A formula
   combines measures by their letter, such as `B / A * 100` or `round(A / 1024, 1)`,
   with `+ - * / % ^`, parentheses, `round`, `abs`, `min`, `max`, `sqrt`, `floor` and
   `ceil`. Results can show as values, shares of the total, a running total or the change
   from the previous one; keep the first few and gather the rest as **Other**.
3. **Look**: stacking, legend, labels, palette (or the colour of each state, so that
   *failed* is red), number format, decimals, prefix and suffix, scale, a reference line,
   warning and critical levels, smoothing, points, grid lines and height.

Filters take `is`, `is not`, `contains`, comparisons, `in the last … days`, `in the next …
days`, `is past`, `is empty` and more; several values are separated by commas. Points,
bars and list rows open the record they come from.

| Rows | Holds |
| --- | --- |
| Hardware | Category, status, place, rack, maker, model, supplier, price, height, dates, tags |
| Virtual assets | Type, status, host, Proxmox node, vCPU, memory, disk, address, tags |
| Components | Type, status, device, maker, model, capacity, dates, tags |
| IP addresses | State, device, hostname, owner, shared, last seen |
| Subnets | Network, section, place, VRF, VLAN, size, addresses in use, use in percent, threshold |
| Tasks, interventions, deployments | State, type, owner, target, version, dates, tags |
| Racks and shelves | Kind, place, height, devices |

The other cards need no rows:

| Card | Shows |
| --- | --- |
| EDF Tempo | Today's and tomorrow's colour and the days left. Read from the linked monitor, where the RTE keys are set |
| Pipelines | State of the latest CI/CD run of each repository followed by the monitor |
| Monitoring | Hosts online, open alerts, containers and average load, from the linked monitor |
| Note | Free text |
| Links | Bookmarks, one `Label \| https://address` per line. Only `http` and `https` addresses are kept |
| Clock | Time and date, in the browser's time zone or one you name, such as `Europe/Paris` |
| Web page | A page of your own in a frame, such as a Grafana panel. Your browser loads it directly, and the page must allow being framed |

Tempo, Pipelines and Monitoring need a [linked monitor](deployment.md#linking-manager-and-monitor). Without one, they say so.

### Tabs

**Add a tab**, after the tabs, splits a large dashboard: capacity on one, warranty and
purchases on another. Start from an empty tab or from a ready-made one, whose cards are
ordinary charts you can then edit, move or remove:

| Ready-made tab | Cards |
| --- | --- |
| Hardware fleet | Devices, value of the fleet, devices by category, status and place, purchases per year |
| Warranty and lifecycle | Warranties ending within 90 days, warranties over, the list of those ending soon, endings per year, components out of warranty |
| Virtualization | Virtual assets, vCPU allocated, assets by type and status, memory and vCPU each host gives |
| IP addressing | Use of each subnet, addresses by state, addresses in use per place, subnets per section |
| Work | Late tasks, tasks by state, tasks due within 14 days, deployments per month and by state, interventions by type |

Its names are saved in the language of whoever adds it. Double-click a tab, or use the
arrow next to the open tab, to rename it, move it or delete it with its cards. The first
tab holds the built-in panels; the others hold only your cards. Each tab keeps its own
layout.

Widgets made before tabs existed stay on the first tab.

## Forms

Hardware and virtual assets are added and edited on a page of their own (**Add hardware**
leads to `/hardware/new`), never in a window. Each heading of the form is a panel, and
**Save** stays at the bottom of the screen on long forms.

Adding goes **one step at a time**: the steps are listed on the left, **Next** checks
the fields of the step before moving on, **Previous** goes back, and the last step has
**Finish**. A section of fewer than three fields joins the step before it, so adding
hardware takes four steps at most: identity, specifications, where it is, purchase. Enter moves to the next step too. Any step can be picked in the list; a
required field left empty brings back its step when finishing. Every form opened above a
list (components, IPAM, work, tasks…) does the same when it has more than one section.
Editing a record shows every section at once, to change one field fast.

Choice fields open a list drawn by Nyx rather than the system's: it shows the choice made
with a tick, groups options under headings, and works by keyboard (arrows, Home, End,
Enter, Escape, and typing the start of an option). The form keeps what you typed
when you switch tabs, and **Save** saves every tab at once; a required field left empty
on another tab opens that tab. Saving stays on the page; adding a record opens its new
page, where the other tabs appear. **Escape** or **Back** goes back to the list.

Other records (work, IPAM, VPN links) open a form at the top of their page,
above the list. **Escape** or **Cancel** closes it without saving.

## IPAM

![IPAM overview with a conflict to resolve](images/ipam.png)

IPAM keeps the address plan: subnets, the addresses in them, VLANs, VRFs and routes.
IPv4 and IPv6 both work. Its tabs:

| Tab | Contents |
| --- | --- |
| Overview | Counts, conflicts with the ways to resolve them, the fullest subnets and the IP calculator |
| Subnets | Every subnet as a tree, one table per section, with its VLAN, VRF, gateway and usage |
| Addresses | Every address with its state (Active, Reserved, DHCP, Offline), device, hostname, MAC, owner and when a scan last saw it |
| VLANs | Numbers, names and the domain they belong to, with the subnets that use them |
| VRFs | Routing tables, with an optional route distinguisher |
| Routes | Routes per device, for the simulation |
| Simulator | The network drawn from the records, and pings played hop by hop |

### Subnets

A subnet inside another one nests under it: add the large ranges first, then cut them
up. A **section** groups subnets, for example per site. The same prefix may be recorded
once per **VRF**. With an **Alert above** threshold, a subnet that fills up past it is
listed among the conflicts.

Open a subnet to see:

- the calculator figures: network, netmask, wildcard, broadcast, first and last host, size
- an **address map** for IPv4 subnets up to /22, one square per address, coloured by state.
  Press a free square to record it, a used one to edit it
- its addresses, its free ranges and its nested subnets
- **Not recorded**: addresses the virtual inventory or the network map give inside this
  subnet, and those that answered the last scan, each with a **Record** button

### Scanning

**Scan** pings every address of an IPv4 subnet of /22 or smaller once, from the manager.
Recorded addresses that answer get their **Last seen** date; the others are listed under
**Not recorded**.

**Scan every (hours)**, in a subnet's form, does it on its own. Nothing scans until you set it.

Devices that answer and that neither the IPAM, the inventory nor the map knows are kept under
**Unknown devices**, on the IPAM's overview. **Record** adds one to the IPAM, **Ignore** sets it
aside for good. A new one sends a `state` [notification](notifications.md), once; those of the first
scan of a subnet do not, as they are all new.

A device is recognised by its MAC address when the manager is on the same network, so one that
changes address is not unknown again. In Docker without host networking, and across a router, only
its address is known. Phones may change MAC address by themselves, one per Wi-Fi network: turn that
off on yours, or record their DHCP leases.

The manager needs to send ICMP: the package grants it `CAP_NET_RAW` and the Docker
service sets `net.ipv4.ping_group_range`, as the monitor does. See
[ICMP probes](deployment.md#icmp-probes). A host that blocks ping looks free.

### Conflicts

- The same prefix twice in one VRF
- The same address on two devices
- An address outside every subnet
- A network or broadcast address assigned to a device, judged against the smallest subnet that holds it
- A gateway outside its subnet
- A MAC address on several IP addresses
- A subnet past its threshold
- A fixed address inside the subnet's **DHCP pool** (set its first and last address in the
  subnet's form). Addresses in state DHCP or Offline, and those the monitor found, are
  leases, not conflicts. A pool outside its subnet is listed too.
- Invalid CIDRs and addresses

One machine recorded twice is not a conflict. Records are the same machine when they
share a name, a hostname or a MAC address, ignoring case: a host renamed in the monitor,
or recorded by hand under another name with its hostname, is recognised. Addresses
belong to the subnets that contain them, whatever their VRF, so the same address
recorded twice in two VRFs reads as a conflict.

For an address held by several machines, **Resolve** offers the ways out:

- **Keep** one record when they are the same machine. The record kept takes the
  hostname, MAC, owner and state that only the others had, and the others are deleted.
- **Change the address** of one of them, in its form.
- **Shared on purpose** marks every record of the address as shared, for VRRP, CARP or
  anycast. Shared records are no conflict between themselves, only with another machine.
  The same box is in each address's form.

### Inventory checks

Beside the conflicts, **Inventory checks** compares the IPAM with the inventory: the
management address of a device or the address of a guest that the IPAM does not list
(**Add to the IPAM** records it), and IPAM addresses whose device names nothing in the
inventory. They are hints, not conflicts, and the IPAM badge does not count them.

### IP calculator

Type an address with its prefix length or mask: `192.168.1.37/26`,
`192.168.1.37 26` or `10.0.0.1 255.255.255.0`. Without either, /24 is assumed. It
works as you type and gives the kind of address (private, public, CGNAT, link-local,
loopback, multicast, documentation), the address in binary with the network bits
coloured, the network, netmask, wildcard, broadcast, the range of hosts and their
number, and the recorded subnet it falls in. **Split into** lists the subnets of a longer
prefix, the first 64 of them. IPv6 prefixes are worked out by the server.

### Simulator

The **Simulator** tab draws the network from the IPAM, after Cisco Packet Tracer:

- each subnet is a segment, with its VLAN, gateway and machines on a bus, the way a
  switch connects them;
- a machine with addresses in two segments, or holding a segment's gateway, is a
  **router**, drawn above them with a cable to each, labelled with its address there;
- machines outside every subnet are grouped apart;
- machines sharing an address with another are in red, and a gateway no machine holds is
  marked ⚠.

Choose the machine to send from and the machine or address to ping, or click one machine
then another, and press **Send a ping**. The envelope goes there in orange and comes back
in green, one hop at a time: play, pause, step back and forth, or start again. The
**Event list** gives each step: the machine, the address it sends from and what it
decides. The result is one of:

| Result | When |
| --- | --- |
| Reached | The request got there and the reply came back |
| Conflict | It got there, but two machines answer at that address |
| Leaves the network | It reached a router with no route further: an address on the internet, for example |
| Unreachable | Nothing is recorded at the address, a gateway is not recorded, or there is no way |
| Loop | Routes send it round in circles |

At each machine, a destination in one of its segments is reached directly. Otherwise
the longest matching **route** of that machine wins, then the lowest metric; without
one, the packet goes to the **gateway** of the segment it sends from. So most home
networks need no routes at all: record the router's address in each subnet, the
subnets' gateways, and the machines. The reply is traced back the same way.

It reads your records, not your network, so firewalls and NAT are not considered. The
conflicts are listed beside the event list, with the same ways to resolve them.

## Places

![A desk, a rack and a shelving unit side by side](images/places.png)

**Places** are what devices stand in or on, drawn from the front side by side on one
floor, so that a homelab without a rack is drawn too. **Add place** picks a kind:

| Kind | Drawn as | Height |
| --- | --- | --- |
| Rack | A 19" cabinet with its rails and unit numbers, 1 at the bottom | Units (42 by default) |
| Shelving unit | Posts and boards; the top board counts as a level | Levels |
| Desk or box | A top with a box under it, devices set on top | One level |

Shelving units and desks also take a width in centimetres, which makes them wider or
narrower beside the others, and a finish: wood, white, black or grey.

Across a rack unit or a shelf there are 12 columns. A device takes the whole width by
default; **Width** makes it a half, a third, a quarter and so on, so two half-width mini
PCs share one unit, or several devices one shelf. In a rack a device is as tall as its
**Height (U)**; on a shelf or a desk it takes one level.

- Drag a device from **Not placed** onto a place, or press **Put in place** to put it in
  the first free spot: highest first, then leftmost, as racks and shelves fill.
- Drag a device inside a place or from one to another. A spot it would overlap shows red
  and the move is refused. Focused with the keyboard, the arrows move it one unit or
  level up and down, one column left and right.
- Click a device for its width, its height in a rack, its record, **Take out**, and its
  **Cables**: its ports and what each one is plugged into. **Plug into** picks another
  device and the port on each side by name; a port that does not exist yet is created. A
  port holds one cable, so plugging it elsewhere unplugs it first. These are the same
  [network ports](#network-ports) as on the hardware page, and they are drawn on the
  [network map](#network-map) too.
- A spare, broken or retired device shows its status on its left edge; one in service
  needs no mark.

Switches and patch panels show their ports, servers and NAS their bays, a UPS its screen,
so that a front reads at a glance. The hardware form shows the place under **Where it
is**: **Place** and **Position (U or level)**. Deleting a place keeps its devices, out of
any place. **Patch panel** and **PDU** are hardware categories of their own.

## Network map

![Network map with zones and live traffic](images/network-map.png)

The map is laid out like a drawing tool: a toolbar on top, the **Devices** to add on the
left, the canvas in the middle, and the selection on the right. Switch between the
**diagram**, a **tree** (guests under their host), **by type** and **DNS** in the toolbar.
**DNS** shows the [DNS topology](#dns): each server, the names it keeps and the machines they
point to.

Cards never cover one another: a card placed on top of another, by hand or by an older
version, is drawn a row lower, without changing its saved place. **DNS names**, under the
map, writes on each card the first DNS name of its address (`+2` when there are more;
hover for all), CNAMEs included.

The map follows the hierarchy of your machines. A VM, container or other device linked
to a Proxmox, physical or server node is its guest: it is listed under that host, inside
a frame, joined to it by a tree line. Links between two hosts, or to network gear, are
drawn as curves that bend around the cards.

**Arrange** places every device again: the network gear on top, from the Internet and the
firewall down to the switches and access points, then one column per host with its guests
in name order (`PVE-2` before `PVE-10`), then the devices that stand alone, such as a VPS.
It replaces the places you set by hand, so it asks first.

**Import the inventory** adds the hardware and the VMs and containers of the inventory,
each guest linked to the device its **Runs on** names. Spare and retired devices, patch
panels, PDUs and Docker services are left out, as they are on no network. A device already
on the map, by name, is not added twice. The first import arranges the map; later ones put
new devices in free spots and leave the rest alone, so press **Arrange** when you want
them tidied.

### Live traffic

With a [linked monitor](deployment.md#linking-manager-and-monitor), **Live traffic**, under
the map, shows what flows through the network, refreshed with the page:

- Each device the monitor knows, by name, host name or address, gets a dot in the colour of
  its state, and its card shows what it receives (↓) and sends (↑), in bits per second. An
  offline device has a dashed border.
- Dots run along the links, blue toward the device for what it receives and green away from
  it for what it sends, thicker and faster as the traffic grows. Links between network gear
  show the rate in the middle; any other link shows it when you hover one of its ends or
  select it, so that the figures do not pile up.
- A link to a switch, a router or the Internet carries the sum of the devices behind it,
  further from the Internet. Nothing measures the gear itself, so traffic between two
  devices behind the same switch is counted on the links above it too: read those rates as
  an upper bound.
- Select a device or a link for its figures in the side panel.
- **Add the monitored hosts missing from the map** creates a device for each host or
  Proxmox guest the monitor knows and the map does not show, linked to its Proxmox host
  when that is on the map. Press **Arrange** afterwards to place them.

A link is **cut** when the monitor says one of its ends is offline: it turns red and dashed,
with a red cross in its middle, and no traffic runs along it. Its tooltip says **Link
down**. Tick **Blink on trouble** to make the crosses blink, with a red frame blinking
around each device offline or critical, as on a network operations screen. It is off by
default, kept on this device, and the system's *reduce motion* setting stops it.

The tree and by-type views take the states too. Untick **Live traffic** for a still map;
the choice is kept on this device.

### Devices and links

Drag a type from **Devices** onto the canvas, or click it to add one in the middle: Internet,
router, firewall, switch, access point, server, Proxmox, NAS, VM, LXC container, Docker,
VPS, cloud service or IoT device. It is named after its type, selected, and ready to be
renamed. Each card shows the type's icon on a tile coloured by family (network gear,
machines, storage, guests, things outside), the name and the address. The arrow at the top of the list folds it to icons.

Click a device to select it. The side panel edits its name, address and type in place,
lists its connections (click one
to select that link), links it to another device from **Link to**, and opens the hardware
or virtual record of the same name. Drag a device to move it; its place is saved when you
let go. Delete, or the Delete key once the map has focus, removes the selection.

To link two devices, drag from the dot on the right edge of one onto the other; the dot
shows on hover and on the selected device. **New links**, under the map, sets the kind of
the links you draw, and each kind has its own line:

| Kind | Line |
| --- | --- |
| Ethernet | Solid blue |
| Fibre | Thick solid green |
| Wi-Fi | Dotted amber |
| VLAN | Dash-dot blue |
| VPN | Dashed orange |
| Virtual | Faint dotted grey |

Click a link to select it: the side panel changes its kind and its label, or deletes it.

### Zones

**Add zone** draws a coloured frame in the middle of the view, behind the devices, to
group them: a room, a VLAN, a site, the cloud. Drag its label to move it, with every
device whose middle lies inside; drag its bottom right corner to resize it. Selected, it
takes a name and a colour (blue, green, yellow, red, orange or grey) in the side panel,
which also counts the devices inside. Deleting a zone keeps its devices.

### Moving around

The map is a canvas: drag its dotted background to move around, scroll or pinch to zoom,
or use the buttons of the toolbar to zoom, fit everything and go full screen (`+`, `-`
and `0` from the keyboard once the map has focus). Cards snap to an 8 px grid as you drag
them, so they line up. **Find on the map** outlines the devices whose name, address or
type holds every word typed, fades the others, and Enter centres and selects the first
one. Hovering a device keeps it, what it is linked to and their links lit, and fades the
rest. **Devices and links as a list**, under the map, gives the same data as tables.

A VPN link whose **From** and **To** are both device names of the map is drawn there as
a dashed orange line, and exported the same way.

A cable between [network ports](#network-ports) of two hardware devices whose names are
on the map is drawn as a grey line labelled with both ports, and exported too. Two
devices get one line, however many cables join them, and a link you drew between them
wins over the cable.

**Export** gives PNG, JPEG and an animated GIF of the diagram as it is drawn, live traffic
and states included, then SVG, draw.io, Mermaid, Graphviz DOT and JSON. The images and the
SVG are made in the browser, from the whole map whatever the zoom, with the Ubuntu font
embedded and nothing sent anywhere:

- **SVG**: the map exactly as drawn, cards, icons, zones and curved links, that opens alone
  anywhere. In a browser its traffic dashes keep running along the links.
- **PNG** and **JPEG** at twice the map's size (at most about 8000 px wide), on the panel's
  background.
- **GIF**: a 2-second loop at 15 frames a second where the traffic dashes run along the links,
  each a whole number of dashes so that it loops without a jump. It is made as large as fits
  in 4 MB, at most 2400 px wide, and smaller for a big map. Making it takes a few seconds.

PNG, JPEG and GIF need the **Diagram** view open. On another view, and from the API
(`/api/map/export/svg`), the server draws the SVG from the saved places: the same card size,
Ubuntu embedded, curved links with their labels, VPN tunnels dashed in orange, and cards
that overlap moved down a row. draw.io draws the zones behind the devices, and JSON lists
them; Mermaid and Graphviz leave them out.

On the map, the traffic of a link runs as short dashes: blue for what the device at its
end receives, green for what it sends, half a dash apart so the two ways never sit on one
another. They run faster, and a little thicker, as the traffic grows.

## DNS

**DNS** keeps the local DNS records: name, type (A, AAAA, CNAME, PTR, TXT, MX, SRV, NS),
value, zone and the server that holds them (Pi-hole, AdGuard Home, Unbound, the router…).

- **Topology**, across the page, draws the records in three columns: the server that keeps
  them, their names (with their type), and what they point to. An address shows the machine
  that holds it, from the IPAM, then the devices' management addresses and the guests'; a
  CNAME points to the name it leads to. A target shared by several names is drawn once. The
  same view is on the [network map](#network-map), under **DNS**.
- **Paste a hosts file**, beside **Import a CSV**, reads a hosts file or Pi-hole's `custom.list`
  (`10.0.0.5 nas.lan`), dnsmasq or AdGuard Home lines (`address=/nas.lan/10.0.0.5`) and
  AdGuard rewrites written `nas.lan 10.0.0.5`, lists what it found in a table, and adds one
  record per name.
- **Check the records**, under **Sync and check**, resolves every A, AAAA and CNAME record with the manager's own
  resolver and lists those that do not resolve, resolve to another address, point to an
  address the IPAM lacks, or to one the IPAM gives to another machine.

### NextDNS

The DNS records can be kept in step, both ways, with the rewrites of a NextDNS profile:
tick **Sync the local DNS entries with the rewrites** under NextDNS, in **Settings**,
**Integrations**. Every A, AAAA and CNAME record whose **Kept in** is NextDNS is a rewrite
of the profile, and every rewrite is a record here. The sync runs every 5 minutes, after
each change on the **DNS** page, and with **Sync now**.

Each side keeps what it changed. Nyx remembers what both sides held at the last sync, so a
record changed here goes to NextDNS, a rewrite changed there comes here, and a deletion on
one side is made on the other. When both sides changed the same name, Nyx wins. When a
name is on both sides the first time, NextDNS wins, so linking it never overwrites it. A
profile that suddenly lists nothing deletes nothing here. A changed rewrite is deleted and
made again, as NextDNS cannot edit one.

Local domain names belong to the inventory: record them here, beside the virtual assets
that answer them. Nyx no longer drives reverse proxies (Nginx Proxy Manager, Caddy,
Zoraxy); the records they brought stay, as plain DNS records.

## Cabling

**Cabling** lists every cable once, from the ports of the devices: both ends, its label,
colour, length and speed. Click a cable to set its label, colour and length. Each device
of category **Patch panel** gets a view of its ports, each with the device and port at
the other end of its cable, edged in the cable's colour. **CSV** downloads the list;
**Cable labels** prints one label per cable with both ends.

## VPN links

**VPN links** records tunnels by hand: type, both ends, tunnel subnet and public
endpoint. Leave **To** empty for a mesh such as Tailscale or NetBird.

The tunnels agents report, and their state, are on the monitor: see
[VPN links](monitoring.md#vpn-links).

## Work

![Everything to do in one table, by category](images/work.png)

The sidebar's **Work** group has four entries: **Work**, **Gantt**, **Calendar** and
**Runbooks**, which holds the **Journal** too.

**Work** holds everything to do on the homelab in one table: **tasks**, **interventions**
on the devices of the inventory, **deployments** and **decisions**. The tabs on top switch
between the kinds and count what is still to do in each. Above the table, four figures sum
up the page: what is to do, what is late, what is due within 7 days and what was finished in
the last 30 days. Calendar events are never counted here: they live in the
[calendar](#calendar).

- The four figures are filters too: click **Late**, for example, to list only what is
  late, and click it again to go back. A row late gets a red mark on its left edge.
- The table lists the title, its target (the device of an intervention, where a
  deployment goes), the state, the due date, who does it and the tags. Click a header to
  sort on it. On **All**, an icon before the title tells the kind.
- **Show** keeps what is **To do** (the default), what is **Finished**, or all of it.
  The search looks in titles, targets and tags; click a tag to show only that tag.
- **Group by** puts the rows under headings: by category, kind, state, target, or due period
  (late, today, next 7 days, next 30 days, later, earlier, no date). Click a heading to fold it.
- The chevron before a row unfolds it: its notes or report, its other fields and dates,
  and its checklist, whose steps tick right there, for tasks (synced to Nextcloud as
  usual) and interventions.
- Tick rows to act on them together: **Move to** a state when they are all of one kind,
  **Set category**, **Mark finished** (done, succeeded or accepted), or **Delete**.
- Change the state from the menu on each row, which also works from the keyboard and on
  a phone. A past due date on something still open shows as late.
- Type a title in the field above the table and press Enter to add one at once, of the
  kind of the tab (a task on **All**); open it later for the rest. **Add** opens the full
  form.
- On one kind, **Board** shows one column per state; drag a card to change its state.

An intervention or a deployment moved to a closing state (done or cancelled, succeeded or
failed) gets today as its done date, unless it has one.

#### Categories

**Categories**, at the top of the page, sorts the work by area: network, storage, backups, or
whatever fits the lab. Each has a name, a colour and a place in the list; **Add the usual
ones** starts with six. An item is in one category at most, where it can have many tags.

Once there is a category, the page shows a tile for each, with what is left, what is late and
how much is done. Click a tile to keep only that category: what you add meanwhile goes in it.
The category is also in each form, on the board's cards, in the search and in **Group by**, and
can be set on many ticked rows at once. Deleting a category keeps its work, without a category.
Categories stay in Nyx: Nextcloud gets the tags of a task, not its category.

### Tasks

Tasks can stand alone or sync with Nextcloud: see
[integrations.md](integrations.md#nextcloud). **Sync** fetches the changes at once. A task
is to do, in progress, done or cancelled; a cancelled task gets no reminder. A reminder goes out a day
before a task is due. Change the delay, and how early ending warranties appear on the
overview, in **Settings, General, Reminders**.

A task can hold a **Checklist** of steps: tick them as you go, and its row shows a bar with
the steps done. Press Enter in a step to add the next one. The steps are kept in the
description as a Markdown checklist (`- [ ] step`, `- [x] step`), so Nextcloud shows them
too and ticks made there come back. Nyx also sends the share of steps done to Nextcloud as
the task's percent complete.

### Interventions

An intervention is work on a device, after GLPI's: a **repair**, a part replaced, an
**upgrade**, a **maintenance** such as a UPS battery, an **installation** or a **check**.
It names a device or virtual asset of the inventory, is planned for a day, then moves to
in progress and done, with who did it and a **report**: what was found and done, the parts
used, the time spent. A reminder goes out ahead of the planned day, as for tasks. Under
the device, the form lists what its [relations](#relations) say will be down meanwhile.

An intervention can **repeat**: every so many days, weeks, months or years, such as a UPS
battery every 3 years or the dust filters every 6 months. Once it is done, the next one
is planned that long after its done date, with the same title, type, device, owner,
category, tags and checklist. Its **checklist** holds the steps to tick, as for tasks; the next one gets
them unticked, so the checklist serves as a template.

Each hardware and virtual page has an **Interventions** tab: the history of that device,
newest first, where **Add intervention** plans one already aimed at it.

### Deployments

A log of what was deployed where, with its version and due date. Planned deployments
trigger a reminder ahead of time, a day by default. Node.js sites deployed by Nyx 1.0
appear here tagged `nodejs`, with how each one runs: see
[sites deployed by Nyx 1.0](agent.md#sites-deployed-by-nyx-10).

### Decisions

A record of why the homelab is the way it is, as an architecture decision record: the
choice of a file system, a VLAN plan, a hypervisor. A decision is **proposed**, then
**accepted** or **rejected**, and later **superseded** when another one replaces it. It
says what it is about, by when to decide, the **context**, the **options considered** and
the **decision and its consequences**. A proposed decision with a date to decide by gets a
reminder ahead of it, as tasks do.

### Gantt

![A week of work, with its phases](images/gantt.png)

Every task, intervention, deployment and decision along time: one row each, and one bar per
**phase**. Phases are yours to set; nothing moves them on its own. Each is one of:

| Phase | For |
| --- | --- |
| Preparation | Planning, backups, ordering parts |
| Analysis | Reading up, finding a cause |
| Execution | The work itself |
| Testing | Checking that it works |
| Review | Watching it for a while, or a second look |
| Waiting | A delivery, an answer, a maintenance window |

- **Day**, **Week**, **Month** and **Quarter** set the period shown; the arrows and **Today**
  move through time. The red line is now. The scale is kept on this device.
- Click an empty spot of a row, or the **+** beside its title, to add a phase. Click a bar to
  change its kind, its dates or its note, to delete it, or to **End now** one under way.
- With a mouse, drag a bar to move it, or one of its ends to stretch it. It moves by 15 minutes
  in a day, an hour in a week, 6 hours in a month and a day in a quarter. On a phone, tap a bar
  and set its dates.
- Phases at the same time are drawn under each other.
- Work with a date but no phase shows its state in a dashed box on that day. What is finished shows
  how it ended after its last phase. A diamond marks the due date. Late work stays in view while the
  period holds today.
- Open work with neither a date nor a phase is listed under the chart: **Plan** gives it its
  first phase.

Four figures sum up the chart: what is in progress, what is in a **Waiting** phase now, what is
late, and what was finished in the period shown. Phases change neither the state nor the due date
of the work, so reminders still follow the due date. They stay in Nyx: Nextcloud does not get them.

### Calendar

A month calendar, Monday first: the events of the [Nextcloud](integrations.md#nextcloud)
calendar, those made here, and every task, intervention, deployment and decision on its due
day, each with its icon. Late items are red, finished ones struck through. **Today** and the
arrows move between months.

Click a day to open its agenda beside the month: everything on that day, and **Event** and
**Task** to add one on it. **Add** adds any other kind of work on the day picked.

An **event** has a title, a day, a time (empty for all day) and a description. Events made
here are sent to Nextcloud as calendar events (`VEVENT`), all day or one hour long, and can
be edited and deleted here. Events made in another calendar app are only shown: change them
there, and Nyx follows at the next sync. Events are not tasks: they are not counted in
**Work**, in the sidebar's badge, in the progress or in the reminders. The API lists them
apart, under `GET /api/events`; `GET /api/tasks` returns tasks only.

### Journal

The logbook: what was finished, newest first, grouped by month, with the day each item
was closed (its done date, else its last change).

### Runbooks

Step-by-step procedures, written in Markdown: `#` headings, `- [ ]` checklists, `1.`
numbered steps, `` `commands` `` and ``` blocks of code, quotes and links. The editor
shows the result beside it as you type. **Applies to** names the devices and guests a
runbook is about: it then shows on their **Runbooks** tab, ready to read where you need
it. A runbook keeps the history of its changes and can hold files.

With a [linked monitor](deployment.md#linking-manager-and-monitor), its alerts about a machine name
the runbooks that apply to it, in the **Alerts** page and in notifications, with a link that opens
here. Machines are matched by name, without regard to case, and guests by host name too; a probe
counts as the machine its target points to. A new runbook reaches the monitor within five minutes.
Set `NYX_PUBLIC_URL` on the manager, or the links lead nowhere.

### Progress

The **Progress** panel of the [overview](#overview) sums up where everything stands:

- the overall share of tasks done. A closed task counts whole, an open one by its ticked
  steps, and one in progress without steps counts half. Cancelled tasks and calendar
  events do not count.
- tasks done out of the total, those in progress and those late
- one bar per tag, so a tag such as `rack-2026` reads as a project
- deployments that succeeded out of all of them, with those running or failed
