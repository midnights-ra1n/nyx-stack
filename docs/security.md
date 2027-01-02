# Security

## Trust model

**The monitor does not hold root on your hosts.** It can ask their agents for a fixed list of
actions, never for a command of its own, and those that change the system take a sudo password the
monitor never sees. Without one, whoever controls the monitor can read what agents report, logs
included, stop and start Docker containers, and shut a host down.

It still deserves care: it serves the page you type those passwords in. Someone who controls it
could change that page and wait for you. Keep it off the public internet where you can, or behind a
VPN or an authenticating proxy.

Agents in Docker, on Home Assistant OS, or older than 1.6.0 run as root and ask for no password: for
those hosts, the monitor can do all that is on the list.

## The agent on its host

Two processes, so that a flaw in the one the network reaches gives nothing of the host:

- **`nyx-agent`** belongs to a user of its own, without a password, a shell, a capability or a way
  to gain any (`NoNewPrivileges`). systemd shows it a read-only system, hides the processes of
  others, and refuses it the system calls and the devices it has no use for.
- **`nyx-agent-helper`** is root. It opens no connection and listens on no port: its only door is a
  Unix socket for the user above. It knows a fixed list of requests, and checks each value as if it
  came from an attacker. The agent cannot change where it reports, nor its keys.

What changes the system ([the list](agent.md#rights-on-the-host)) goes through a gate in the helper:

1. At its first start, the helper makes a key pair (P-256) in `/etc/nyx/agent-sudo.key`. The private
   half never leaves the host.
2. The browser seals the user name, the password, the time and **the action itself** for that key:
   ECDH with a key drawn for this box alone, HKDF-SHA256, AES-256-GCM.
3. The monitor keeps the box in memory until the next report, and only for a host that is online. It
   is in no database, log or backup, and the audit log only tells the action.
4. The helper opens it and runs the action found **inside**, so changing what comes along changes
   nothing. A box serves once, within 15 minutes.
5. `su`, started without rights, has the host's PAM check the password. Then sudo itself says whether
   that person may run the agent as root. After five wrong passwords nobody passes for 15 minutes,
   even if the helper starts again.

| If someone takes over | They get | They do not get |
| --- | --- | --- |
| `nyx-agent` on a host | What the agent reads there, logs included. Docker containers started and stopped, the host shut down, false reports for that host and for containers it says it has, its LXC containers moved to agents it can speak for, the gate closed to everyone for 15 minutes | Root, the sudo passwords, the other hosts |
| The monitor | The same on every host, and a page to lie with | Root, as long as nobody types a password in that page |
| The network between them | Nothing with HTTPS | |

**You compare the key of a host once.** The first time a password is asked for it, the interface shows
the key its agent gives. Compare it with `sudo nyx-agent sudo-key` on the host, then **It is the same:
trust it**. No password can be typed before, and an API token cannot do it. If the agent gives another
key later, the interface shows both and asks again, which is expected after a new install only.

A host you do not know in that dialog is not one to trust: an agent someone broke into can say it has
a container, which the monitor then adds.

Limits to know:

- After someone broke into an agent, delete the host and add it again once the machine is clean: they
  have the key it signs its reports with, and may have named a stand-in monitor of their own.
- The Docker socket is only ever reached by the helper, which passes on a few requests. Someone in
  the `docker` group is root; `nyx-agent` is not in it.
- `nyx-agent allow` removes the password for an action: whoever takes over the agent or the monitor
  then has that action.

## Agent traffic

- Each request is signed with HMAC-SHA256 using the host's key, and timestamped.
  Requests older than five minutes are refused. The key itself is never sent.
- The monitor signs its answers with the same key, over the request they answer. Over plain
  HTTP an agent takes no command from an answer without that signature, and refuses one
  whose signature is wrong.
- A UPS can shut hosts down, when an administrator asks for it: see
  [what starts it](integrations.md#shut-down-hosts-before-the-battery-is-empty). Readings in clear
  text can be faked by someone on the network, so prefer an encrypted UPS for that.
- Agent updates are signed the same way, and verified before replacing the binary. A signature
  made more than five minutes from the request is refused, so an old agent cannot be sent again.
  The helper also wants the signature of a [Nyx release](#checking-a-release), and refuses to go back
  to an older version.
- **Use HTTPS.** Signing protects integrity both ways, but over plain HTTP metrics and the
  install line's token and key can be read on the network.

## Cloudflare relay

With the [relay](cloudflare.md), every request between agents, browsers, `nyx-mcp` or
the manager and the server is sealed with AES-256-GCM under a key Cloudflare never
receives. Public status pages are the exception: they go in clear, being public. Replays and swapped
answers are refused. Cloudflare still sees metadata, serves the public code and runs the
edge probes. The full list of what it can and cannot see, and the limits, are in
[cloudflare.md](cloudflare.md#what-cloudflare-can-and-cannot-see).

## Sessions and passwords

- Accounts are PocketBase users, with hashed passwords and login rate limiting.
- Sessions are signed `HttpOnly`, `SameSite=Strict` cookies, marked `Secure` with an
  HTTPS public URL.
- A change sent by another site, or by another app of the same domain, is refused even with
  the cookie. Browsers only say where a request comes from on HTTPS pages.
- The UI sends a strict Content Security Policy and loads nothing from third parties.
  Fonts, icons and scripts are all served by Nyx.

## Accounts

The first account is an administrator. Add others in **Settings, Security, Accounts**:

| Role | Sees | Changes |
| --- | --- | --- |
| Administrator | Everything | Everything |
| Read only | Every page, the thresholds and the layout | Nothing but their own password, passkeys and API tokens |

- Read-only accounts are refused by the server, on every route, not only by the interface:
  buttons they cannot use may still show.
- They never receive integrations, notification channels, agent keys, backups, the accounts,
  the audit log, an SNMP community or a heartbeat's address, and cannot search on such
  fields either.
- SNMP passwords and communities are stored encrypted with a key kept out of the database,
  `secret.key` in the data folder, and never sent back to a browser. See
  [SNMP](monitoring.md#signing-in).
- A change of role or a deletion applies within 30 seconds, sessions included.
- Nobody can change or delete their own account, so there is always an administrator left.
- With a [shared database](database.md), an account has the same role on both servers.

## Code at sign-in

**Settings, Security, Code at sign-in** asks, after the password, for the six digits of an
authenticator app (TOTP). It works without HTTPS, unlike [passkeys](integrations.md#passkeys), which
remain the stronger choice: a code can be typed into a fake page.

- Turning it on asks for your password. Scan the QR code, enter a first code, then keep the eight
  **recovery codes**: each signs in once without the phone. Other browsers of the account are
  signed out.
- A code serves once. Codes count as attempts: five wrong ones lock the account for a minute. After
  twenty without a good one, every five more refuse the digits for an hour: a recovery code or a
  passkey still signs in.
- The secret is stored encrypted with `secret.key`. On a [shared database](database.md) it is not,
  as both servers must read it.
- Passkeys and API tokens ask for no code. The desktop app signs in on its own, so it needs an
  account without one, such as a read-only account.
- Phone lost? Use a recovery code, or ask another administrator: **Accounts** has a button for it.
  Alone, start the server once with `NYX_RESET_CODES=you@example.org`, then remove the variable.

## Audit log

**Settings, Security, Audit log** lists every change made by an account or an API token, and
every sign-in: when, who, what, on what. Reads, and what agents report, are not recorded. It
never holds a password, a key or the content of a setting. Lines are kept 180 days.

It tells a homelab's people what happened; it is no proof against an administrator, who can
reach the database.

## API tokens

Scripts and other apps call the API with a personal token, `Authorization: Bearer nyx_…`,
made in **Settings → Security** ([api.md](api.md#from-another-app)):

- 192 random bits, stored only as a SHA-256, with the first and last characters kept to tell
  tokens apart. Revoking deletes the hash, so it stops at once.
- **Read only** tokens are refused anything but `GET` and `HEAD`, by the same code that
  checks every request.
- No token reaches what hands out secrets or credentials: settings, backups, install lines
  and agent keys, the Proxmox console, the password, passkeys, and the MCP, link, metrics,
  Home Assistant and API tokens, also through `/api/c/`. A leaked token cannot make itself
  a new one, nor outlive its revocation.
- An expiry date is suggested (90 days); a token without one lasts until revoked.
- No CORS headers are sent, so a page on another site cannot use a token stored in a browser.
- Over plain HTTP a token travels in clear: the settings say so.

## Copies of a server

A [read-only copy of the manager](deployment.md#a-read-only-copy-of-the-manager) gets its records,
files and integration passwords with a token made by an administrator. Only its SHA-256 is kept;
a new one, or **Turn off**, stops the copy at once, and leaves there what was copied. The copy
only calls an HTTPS or private address, and its calls are sealed: see below.

## Stand-in monitors

A [stand-in](monitoring.md#a-stand-in) holds all the primary holds: agent keys, notification
channels, SNMP, UPS and app passwords. Whoever controls it controls your hosts as the primary does.

- Nothing is given until an administrator makes a stand-in token, on the primary. The node token
  only brings the probes to run, and cannot take the name or the address of a stand-in.
- The copy is set up for an HTTPS or private address only. Its calls and their answers are also
  sealed with AES-256-GCM, under a key made from the token, which never travels: over plain HTTP,
  someone who listens on the local network learns nothing and cannot ask again. The passwords
  sealed on the primary are opened for it and sealed again with the stand-in's key.
- Agents learn the address of a stand-in only from an answer signed with their own key, and take
  nothing from a stand-in that does not sign, HTTPS or not.
- Turning it off stops the copies, and agents forget the address at their next report. What was
  copied stays there: leave the cluster on the node, then change the secrets if you no
  longer trust it.

## HTTPS gating

MCP checks the public URL and that the request really came over TLS, either directly
or through `X-Forwarded-Proto`. That header can be forged by anyone who reaches the app
directly, so when you use a reverse proxy, bind Nyx to localhost.

## Public pages

Status pages and wall displays are served without an account, so:

- Their answers are built from a list of allowed fields. A test checks that addresses,
  hostnames, targets, disk paths and identifiers cannot appear.
- Status pages expose only what was ticked. Open alerts never appear there, not even as
  a count, because their texts can name hosts and paths.
- Wall displays need a 128-bit key. A wall without a key cannot be opened. The key is
  in the link's `#` fragment, which browsers do not send, and travels in a request
  header, so it stays out of proxy logs. It is still in the browser's history, so
  replace the link if it leaks.
- Framing is refused everywhere, except for a status page whose owner ticked the
  option. That page is anonymous and read-only, so a frame cannot trick a visitor into
  doing anything. Walls can never be framed.
- A wall's key also opens the pages of its rotation, which the wall's owner chose. It
  opens nothing else: the only thing the address can name is a position in that list.
  Status pages have no rotation, so they cannot be used to reach a wall.
- A live map on a status page holds names, states, types and links between nodes, for
  ticked items only. Its **Show every host and probe** option is the one exception to
  ticking, and says so next to the box, because it publishes real names.
- Drafts and unknown addresses give the same 404.
- Texts are shown as text, never as HTML. Logos must be embedded images.

## First start

Until a database is chosen, the choice is open to anyone who can reach the port, as the
first account already is. Open a new server's port to yourself only, or skip the screen
with [variables](configuration.md#servers).

## Shared database

`nyx-db` is PocketBase with its superuser login exposed, and that login reads everything.
Keep its port on a private network or behind an HTTPS reverse proxy. The first-start
screen refuses plain HTTP to a public address, because the password and the token travel
with every request. Packages generate a long password, and with Docker you set it.

## Changing a password

**Settings, Security, Account** asks for the current password, and failures are rate
limited like logins. Every other browser of the account is signed out, at once on this server
and within 30 seconds on the other one of a shared database. The same goes for an account whose
password an administrator replaces. API tokens stay until they are revoked.

## Secrets at rest

- `database.json`, mode 0600, holds the database password.
- PocketBase holds channel URLs and integration passwords in clear, in collections only
  the superuser can read. Protect `/var/lib/nyx` and its backups.
- Settings pages return integration passwords to administrators.
- The manager link token reads the monitor, and can only write the titles and links of runbooks, which
  end in notifications: links other than `http` and `https` are dropped.
- MCP tokens and the manager link token are stored as hashes on the side that checks
  them. The manager keeps the link token in clear to use it.

## External connections

Nyx contacts other parties only when you configure it to:

| Destination | When |
| --- | --- |
| Your notification services | When a rule sends |
| RTE | Tempo enabled |
| Your Nextcloud, Proxmox, Meross plugs, UPSes | When configured |
| Docker Hub and the other registries of your images | Once a day, with **Look for newer container images** on. They learn which images you run |
| GitHub API and releases | When you press **Check on GitHub** or **Update**, and once an hour with **Use beta agents** on |

## Checking a release

Each release carries `SHA256SUMS`, the checksum of its files, and `SHA256SUMS.sig`, its
signature by a key that only the release workflow holds (ECDSA P-256). `install-server.sh`,
the updater of the packages and **Use beta agents** hold the public key, and refuse a
release that is not signed by it. So a file replaced on GitHub is refused by the servers
already installed. Whoever controls the repository's workflow can still sign.

To check a file yourself:

```sh
cat > nyx-release.pem <<'EOF'
-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENC7LZSlEK6hw+P4YV0+TEgu4VNTZ
+PWKCIEQhEpZDPi8aEByZ9uiv8xxeeJQcRvAgoYh3k8fsY5BXbrldrI0yQ==
-----END PUBLIC KEY-----
EOF
openssl dgst -sha256 -verify nyx-release.pem -signature SHA256SUMS.sig SHA256SUMS   # Verified OK
sha256sum --ignore-missing -c SHA256SUMS                                            # each file: OK
```

Releases up to 1.4.2 have checksums but no signature. The desktop app's updates are signed
separately, see [desktop.md](desktop.md#updates). Docker images are not signed.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting rather than a public issue:
[report a vulnerability](https://github.com/midnights-ra1n/nyx-stack/security/advisories/new).
