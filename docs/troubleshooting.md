# Troubleshooting

Read the logs first:

```sh
journalctl -u nyx-monitor -n 50     # or nyx-manager, nyx-agent
docker compose logs monitor         # with Docker
```

## A server says "cannot reach PocketBase"

The server unpacks its database program into `NYX_DATA_DIR` and runs it from there, so
that directory must be writable and must not be mounted `noexec`. The reason is in the
same log, on the lines just before.

## A server does not start after a database was chosen

To choose again, stop the server, delete `database.json` from its data directory and
start it. No data is deleted or moved. With a shared database, also check that `nyx-db`
is reachable and not older than the server.

## The EDF Tempo panel shows an error

The panel and **Test the connection**, in **Settings, Integrations**, give RTE's reason.

| Message | What to do |
| --- | --- |
| RTE refused the client ID or secret | Copy both again from your application on the RTE portal |
| Not subscribed to the Tempo Like Supply Contract API | Subscribe your application to it, on the portal. Valid keys are not enough |
| RTE is limiting requests | Wait a few minutes |
| Cannot reach RTE | The monitor cannot get out: check its DNS, firewall or proxy |

## A host stays offline

- `systemctl status nyx-agent` on the host.
- From the host, `curl -I https://monitor/api/health` must succeed.
- `clock skew` or 401 in the agent logs: signed requests allow five minutes of drift.
  Sync the clock with NTP.

## A sudo password is refused

- **"wrong user name or password, or an account that may not log in"**: try it on the host with
  `su - NAME`. An account without a password, or whose shell is `nologin`, cannot be used.
- **"may not use sudo for this"**: `sudo -l -U NAME` on the host tells what it may do. It must be able
  to run `nyx-agent` as root.
- **"the clocks of this host and of your browser differ"**: by more than 15 minutes. Check NTP on both.
- **"not sealed for this host"** or a changed key: see [the key of a host](security.md#the-agent-on-its-host).
- **No sudo on the host**, as on Proxmox: use `root` and its password.
- **The dialog wants HTTPS**: open Nyx over HTTPS, or run `sudo nyx-agent allow` with the action it
  names on the host.

## The agent does not update itself

- **"the monitor sends no signature"**: the monitor is older than 1.6.0. Update it, then the agents.
- **"not signed"** with a monitor you built: `sudo nyx-agent allow unsigned_agent` on the host.

## The agent misses SMART, Docker or the firewall

These come from its root part: `systemctl status nyx-agent-helper`. When it is missing,
`sudo nyx-agent setup` puts both services back.

## A deleted host's agent keeps failing to report

Deleting a host does not touch the machine. Remove the agent there, see
[agent.md](agent.md#removing).

## Ping probes fail with "ICMP socket unavailable"

With Docker, the `ping_group_range` sysctl is missing, see
[deployment.md](deployment.md#docker). With packages, the unit grants `CAP_NET_RAW`,
so check it was not overridden.

## A UPS, a pool or a graphics card does not show

- **UPS of a host:** the agent asks the NUT server or the apcupsd daemon of its own host.
  `upsc -l` or `apcaccess` there must show it.
- **UPS of the network:** its state, or why it does not answer, is under it in **Settings,
  Integrations, UPS**. *Connection refused*: the server only listens on itself, see
  [what to set](integrations.md#ups-eaton-apc-and-others). *no reply*: SNMP is off, the
  community is wrong, or a firewall is in the way. *ACCESS-DENIED* from a Synology: add the
  monitor to its permitted devices. *The certificate of this server changed* or *stopped
  encrypting*: if you did it, use **Forget the certificate**, then **Save**.
- **A host did not shut down with its UPS:** its agent must be 1.5.0 or later and online at that
  moment. The monitor's log says which hosts it told.
- **Pool:** `zpool status`, `cat /proc/mdstat` or `ls /sys/fs/btrfs` on the host must show it.
- **Graphics card:** `nvidia-smi` must work for NVIDIA. Intel cards are not read. With the
  agent in Docker, none is.
- In an LXC container, pools and cards belong to its server.

## "This account can only read"

The account is [read only](security.md#accounts). Another administrator can change its role
in **Settings, Security, Accounts**.

## SMART data is missing

Check `smartctl --version` on the host, and that the type is `physical` or `proxmox`.
Disks behind a RAID controller or some USB bridges do not expose SMART.

## Signing in shows the sign-in page again, with no error

The browser refused the session cookie. Versions after 1.1.0 name it after each install
and mark it `Secure` only on HTTPS pages, which covers the usual causes: a server
reinstalled on the same machine, a monitor and a manager on one address, or an
`https://` public URL opened over plain `http://`. On 1.1.0 and older, clear this site's
cookies in the browser, or open the address set in `NYX_PUBLIC_URL`.

Updating signs everyone out once, since the cookie changes name.

## "Passkeys need HTTPS" or MCP answers 403

`NYX_PUBLIC_URL` must start with `https://`. Behind a proxy, it must also send
`X-Forwarded-Proto: https`.

## Notifications do not arrive

The rule shows **Failing** with the error. Use **Test** on the channel. With packages
`NYX_NOTIFIER_BIN` is set for you; elsewhere `nyx-notify` must be on the `PATH`.

## Nextcloud does not sync

Press **Sync** on the **Work** page to see the error at once. The calendar field is the
name in the calendar's link, not its display name.

## A status page or wall display says it does not exist

The page is a draft, its address changed, or, for a wall, the key in the link is wrong
or was replaced. Copy the link again from the **Sharing** tab.

## A site cannot show a status page in a frame

Tick **Let other sites show this page in a frame** in the **Sharing** tab and save. If
it still fails, a reverse proxy may be adding its own `X-Frame-Options` or
`Content-Security-Policy` header. Wall displays can never be framed.

## A wall link with `?key=` stopped working

The key now goes after a `#`: `/wall/name#key=...`. Copy the link again from the
**Sharing** tab.

## A chart says "Not enough data yet"

Live series are in RAM and start empty after a monitor restart. Wait 30 seconds. On a
status page, also check that the panel has items ticked.

## A wall display sleeps or stays on a warning

Keeping the screen on needs HTTPS and a browser with the Wake Lock API. Otherwise,
turn off sleep on the device. A "Connection lost" banner clears by itself when the
monitor answers again.

## No update or beta is offered

**Check on GitHub** reaches the repository anonymously, so it only works once the
repository is public, and it reports an error until a stable release exists. **Include
beta versions** only appears on package installs, as Docker installs pick their channel
with `NYX_VERSION`.

## An update failed or does not start

Open **Settings, Updates, Last update**: the last step says where it stopped, and the
same steps are in `/var/log/nyx/update.log`. Then:

| Last step | What to do |
| --- | --- |
| The last update request was never picked up | `sudo systemctl enable --now nyx-update.path`, then try again |
| Not enough free space | Free some, often old snapshots in `/var/backups/nyx`, then try again |
| Downloading and verifying `nyx-base…` | This server is 1.4.2 or older, and the server packages became one since: run the [installer](deployment.md#coming-from-142-or-older) once. Nothing was changed |
| Downloading and verifying | `journalctl -u nyx-update` shows the download error. Nothing was changed |
| Is not signed by the Nyx release key | The release was not made by the project's workflow, or was changed since. Do not install it, and [report it](security.md#reporting-a-vulnerability). Nothing was changed |
| Installing the packages | `journalctl -u nyx-update` shows the package manager's error. The servers were started again |
| Did not answer within 3 minutes | `journalctl -u nyx-monitor` (or the server named) shows why. To go back, see [Going back after a failed update](deployment.md#going-back-after-a-failed-update) |

## The UI shows an old version

The service worker caches assets. Reload twice, or clear the site's data.

## A panel stays grey and says a part of Nyx is older

The agents, the monitor and the manager can run different versions, beta or not, for
instance while you update them one by one. Collection goes on: each side ignores what it
does not know, and what it lacks is shown in grey with the reason, never as a zero.

- **"The linked monitor runs an older version than this manager"**: the manager asked the
  monitor for something added later, such as the hourly electricity behind **Costs**.
  Update the monitor. Monitors up to 1.4.0 answered such a request with their web page,
  which the manager used to show as `expected value at line 1 column 1`.
- **"Agents up to 1.4.0 do not say…"**: CVEs of pending updates and what waits for a
  restart come from newer agents. Update the agent from the host page or **Updates**.
- **"This agent is older than the monitor and cannot do this"** in a host's command
  results: the monitor sent an action the agent does not know. The agent skips it and keeps
  reporting; update it to use the action.
