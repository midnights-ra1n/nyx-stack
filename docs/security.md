# Security

## Trust model

**The monitor can run commands as root on every enrolled host.** Agents run as root,
because SMART and system updates need it, and they accept update and deploy commands
from the monitor. Whoever controls the monitor, or its database, controls the fleet.
Protect it accordingly: keep it off the public internet where you can, or behind a
VPN or an authenticating proxy.

Limits on that: the agent runs only a fixed list of actions, not arbitrary commands.
Deploy steps are the exception by design, since they run the commands set for a site,
as that site's user.

## Agent traffic

- Each request is signed with HMAC-SHA256 using the host's key, and timestamped.
  Requests older than five minutes are refused. The key itself is never sent.
- Agent updates are signed the same way, and verified before replacing the binary.
- **Use HTTPS.** Signing protects integrity, but over plain HTTP metrics and the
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
- The UI sends a strict Content Security Policy and loads nothing from third parties.
  Fonts, icons and scripts are all served by Nyx.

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
limited like logins. Sessions are signed cookies with no list on the server, so other
browsers stay signed in until their cookie expires, at most 7 days later.

## Secrets at rest

- `database.json`, mode 0600, holds the database password.
- PocketBase holds channel URLs and integration passwords in clear, in collections only
  the superuser can read. Protect `/var/lib/nyx` and its backups.
- Settings pages return integration passwords to signed-in users, and every account is
  an administrator.
- MCP tokens and the manager link token are stored as hashes on the side that checks
  them. The manager keeps the link token in clear to use it.

## External connections

Nyx contacts other parties only when you configure it to:

| Destination | When |
| --- | --- |
| Your notification services | When a rule sends |
| RTE | Tempo enabled |
| Your Nextcloud, Proxmox, Meross plugs | When configured |
| GitHub API and releases | When you press **Check on GitHub** or **Update**, and once an hour with **Use beta agents** on |

Release packages and beta agents are checked against `SHA256SUMS` from the same release. This catches
corruption, not a compromised GitHub account, as releases are not signed yet.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository rather than a
public issue.
