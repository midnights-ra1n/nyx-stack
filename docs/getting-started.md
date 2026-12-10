# Getting started

This guide takes you from nothing to a monitored host with an alert on your phone. It
uses Docker. Without it, the [installer](deployment.md#1-install) does step 1 with a few
questions.

## 1. Start the monitor

Create a folder with this `compose.yaml`, and put the address of the machine in the URL:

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

The manager and the agent have files as short, in
[minimal compose files](deployment.md#minimal-compose-files).

## 2. Create your account

Open the monitor on port 8081. The first visit asks for an email and a password. If both
servers share a database, the same account works on the manager, on port 8082.
Choose **Local** when asked where to keep the data.

## 3. Add a host

1. In the monitor, open **Hosts**, then **Add host**.
2. Enter a name. Leave **Type** on **Automatic**: the agent finds out whether it is a VM,
   an LXC container, a physical server or Proxmox. Pick **VPS** by hand, as nothing on the
   machine shows it.
3. Choose **Get the install command**, copy the line and run it on the host, as root.

The page says when the host is online, usually within 15 seconds. Ansible and Docker work too, see
[agent.md](agent.md#installing).

## 4. Add a probe

In **Network**, add a probe: a website to watch, for example. SNMP presets cover
common equipment, see [monitoring.md](monitoring.md#snmp).

## 5. Get notified

In **Settings, Notifications**:

1. Add a channel, and use **Test** to check it.
2. Add a rule: for example, state changes grouped at most every 10 minutes, and
   updates in a monthly digest.

See [notifications.md](notifications.md).

## 6. Link the manager

To fill the inventory from your agents, follow
[Linking manager and monitor](deployment.md#linking-manager-and-monitor).

## 7. Install it on your phone

Open Nyx in your phone's browser and add it to the home screen. It behaves like an app
and refreshes each time you come back to it.

## Next

- Publish a [status page](status-pages.md), or put a [wall display](status-pages.md) in a room.
- Turn on HTTPS: it is needed for [MCP and passkeys](integrations.md), and protects your
  agents' traffic.
- Read [security.md](security.md) before exposing anything to the internet.
