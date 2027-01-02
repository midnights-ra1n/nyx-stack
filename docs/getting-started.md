# Getting started

From nothing to a monitored host and an alert on your phone. You need one machine that stays
on, for Nyx, and root on each machine to watch.

| Step | Where |
| --- | --- |
| [1. Start the monitor](#1-start-the-monitor) | On the machine that hosts Nyx |
| [2. Create your account](#2-create-your-account) | In the browser |
| [3. Add a host](#3-add-a-host) | In the browser, then on the host |
| [4. Add a probe](#4-add-a-probe) | In the browser |
| [5. Get notified](#5-get-notified) | In the browser |
| [6. Add the manager](#6-add-the-manager), optional | On the machine that hosts Nyx |
| [7. Install it on your phone](#7-install-it-on-your-phone), optional | On the phone |

## 1. Start the monitor

Pick one of the two.

**With packages**, on Debian, Ubuntu, RHEL, Fedora or Alma. The installer asks a few questions
and ends with the address to open:

```sh
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh
```

**With Docker**, create a folder with this `compose.yaml`, and put the address of the machine in
the URL:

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
volumes:
  monitor-data:
```

```sh
docker compose up -d
```

## 2. Create your account

Open the monitor on port 8081, such as `http://192.168.1.10:8081`, right away: the first visitor
becomes the administrator.

1. When asked where to keep the data, choose **Local**. The other choice is for
   [a database shared by both servers](database.md).
2. Enter an email and a password, then **Create account**.

## 3. Add a host

1. Open **Hosts**, then **Add host**.
2. Enter a name. Leave **Type** on **Automatic**: the agent finds out whether it is a VM,
   an LXC container, a physical server or Proxmox. Pick **VPS** by hand, as nothing on the
   machine shows it.
3. Choose **Get the install command**, copy the line and run it on the host, as root.

![The install command, and the page waiting for the agent](images/add-host.png)

The page says when the host is online, usually within 15 seconds. If the host reaches the monitor
at another address, change **Monitor URL** first: the line follows. The other tabs are for Home
Assistant OS, Ansible and Windows; see [agent.md](agent.md#installing) for these and for Docker.

Start with your Proxmox server if you have one: its VMs and containers then show under it.

![Hosts as a tree, under their Proxmox server](images/hosts.png)

> From version 1.6, the agent runs without root rights. Updating the system or restarting a service
> from Nyx asks for a sudo password of the host, and needs [HTTPS](deployment.md#https). Watching
> needs neither. See [Rights on the host](agent.md#rights-on-the-host).

## 4. Add a probe

A probe checks something from outside, without an agent. Open **Hosts**, the **Network** tab, then
**Add probe**: a website, for example. Ping, DNS, TCP ports, certificates and SNMP work the same
way, with presets for common equipment; see [monitoring.md](monitoring.md#probes).

![Probes, and the details of one](images/network.png)

## 5. Get notified

In **Settings, Notifications**:

1. **Add channel**: pick the service, such as Ntfy, Discord or email, and fill in its fields. The
   preview shows the message as the app will.
2. Save it, then **Test** to receive a sample.
3. **Add rule**: what to send, to which channel, and when. Two to start with:

| Rule | What | Delivery |
| --- | --- | --- |
| Problems | State, SMART, Temperature | As it happens, grouped |
| Updates | Updates | Monthly digest |

![A channel next to the preview of its messages](images/notifications.png)

Without a rule, nothing is sent. See [notifications.md](notifications.md).

## 6. Add the manager

The manager holds the inventory, the IP addresses, the network map and the work to do.

1. Install it: run the installer of step 1 again and choose the manager, or take its
   [compose file](deployment.md#minimal-compose-files). It opens on port 8082, and asks for a
   database and an account as in step 2.
2. In the monitor, **Settings, Integrations, Manager link, Create link token**.
3. In the manager, **Settings, Integrations, Nyx Monitor**: enter the monitor's URL and the token.

Your hosts then join the inventory on their own. See
[Linking manager and monitor](deployment.md#linking-manager-and-monitor).

![The manager's overview](images/manager-overview.png)

## 7. Install it on your phone

Open Nyx in your phone's browser and add it to the home screen. It behaves like an app
and refreshes each time you come back to it.

<img src="images/phone-overview.png" width="240" alt="Overview on a phone">

## Next

- Turn on [HTTPS](deployment.md#https): passkeys, the MCP server and sudo passwords need it, and it
  protects your agents' traffic.
- Turn on [automatic backups](deployment.md#automatic-backups).
- Publish a [status page](status-pages.md), or put a [wall display](status-pages.md) in a room.
- Read [security.md](security.md) before exposing anything to the internet.
- Something does not work? See [troubleshooting.md](troubleshooting.md).
