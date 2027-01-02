# Development

You need Rust stable, Go, Node.js 22 or later with pnpm, Perl (a test builds OpenSSL) and a
PocketBase binary.

```sh
make web        # build the UI, needed once: binaries embed it
make test       # Rust, Go and web tests (Go with -tags goolm, see below)
```

Run a stack locally:

```sh
pocketbase serve --http 127.0.0.1:8090 --dir ./pb_data --migrationsDir pb/pb_migrations &
export NYX_PB_URL=http://127.0.0.1:8090 NYX_PB_EMAIL=admin@nyx.local NYX_PB_PASSWORD=dev-password-123
cargo run -p nyx-monitor &
cd web && pnpm dev:monitor             # hot reload, proxies the API to :8081
```

Use `pnpm dev:manager` and `-p nyx-manager` for the manager, on port 8082.

### A simulated homelab

`sh dev/lab.sh start` does all of this in one go, on this computer only (127.0.0.1):
PocketBase on 8090, the monitor on 8081 and the manager on 8082, sharing one database, the
simulated agents below and the manager's sample records. Its data and logs are in
`dev/.lab/`, ignored by git. `stop`, `status` and `reset` (which erases the data) do what
they say. It needs a PocketBase binary in `dev/.lab/pocketbase` or the `PATH`.

With a monitor running, and the manager if you want it linked, this creates about twenty
hosts, two Proxmox servers with their guests among them, and sends signed reports for
them as agents would:

```sh
node dev/fake-agents.mjs                      # http://127.0.0.1:8081 and :8082 by default
```

It signs in as `admin@nyx.local` / `dev-password-123` (or `NYX_SIM_EMAIL` and
`NYX_SIM_PASSWORD`), creating the account on a fresh database. Their tokens are kept in
`dev/.sim-hosts.json`, so running it again feeds the same hosts. One host stops after its
first report and one never reports, to show both states. It also adds a few probes in
three categories: pings to this machine, which stay up, and simulated HTTP probes the
[simulator page](#the-simulator-page) sets, the PDU down to begin with; one is paused.

#### The simulator page

While it runs, `dev/fake-agents.mjs` also serves a control API on `127.0.0.1:8089`
(`NYX_SIM_PORT`), and `pnpm dev:monitor` adds a **Development, Simulator** entry to the
monitor's menu, at `/dev`. Vite proxies `/sim` to the simulator (`NYX_SIM` to aim
elsewhere). The page exists in the Vite dev server only: in a build, `import.meta.env.DEV`
is false and the page goes away with it, so neither the binaries nor the packages hold it.
It is in English only, and left out of the French dictionary check.

On it:

- **Add a host**: a name, a type and the server it runs on. The simulator creates it on the
  monitor and reports for it at once; it is kept in `dev/.sim-hosts.json` with its values.
- **Hosts**: CPU, memory, disk, temperature, updates and offline, set in place for every
  simulated host. **More** sets the rest: swap, memory size, security updates, SMART (none,
  healthy, worn for a warning, failing for a critical disk), a failed service, Docker
  containers and the stopped one, OS, address, reboot required, VPN tunnel. Values set by
  hand are sent as they are; untick **Exact values** to let them wander. There is no Apply
  button: a change is sent once typing pauses, and the host reports it at once. The values of the built-in fleet go back
  to their defaults when the simulator restarts.
- **Simulated probes**: HTTP probes aimed at the simulator, checked every 10 seconds (the
  monitor's shortest interval), so a change shows at the next check. Up,
  they answer with the HTTP status and after the delay set; down, with a 503.
- **All healthy**, **Warnings** and **Critical** set the whole lab at once, to see the
  state banners, badges, alerts and notifications move. They play on what alerts by
  default: disks, memory, a failed service, SMART and probes (CPU does not alert unless a
  host asks for it). All healthy closes every alert within one probe check. The page's
  header shows the monitor's state of the lab, read every 2 seconds, and when the last
  preset was sent, so its effect shows where it was clicked.
- Every change the simulator receives is written to its log (`dev/.lab/agents.log` with
  `dev/lab.sh`), as `sim PATCH /sim/hosts/<name> {…}`.

Then `node dev/seed-manager.mjs` fills the manager with a sample homelab: hardware in a
rack, on a shelving unit and on a desk, a few cables, and a network map of the monitored
hosts behind their network gear, in zones, subnets and VLANs, the router's address in
each subnet and one address held by two machines, the parts of the NAS and of a server,
tasks in each state and a few deployments. Records are found by name, so running it again adds nothing twice.

### The notifier

`nyx-notify` is built and tested with `-tags goolm`, which picks mautrix's Olm written in
Go: without it, mautrix wants libolm and cgo. Point the servers at your build with
`NYX_NOTIFIER_BIN`:

```sh
cd notifier && CGO_ENABLED=0 go build -tags goolm -o nyx-notify . && cd ..
NYX_NOTIFIER_BIN=$PWD/notifier/nyx-notify cargo run -p nyx-monitor
```

Encrypted Matrix has an end-to-end test that needs a homeserver with open registration.
A throwaway Synapse does it:

```sh
uv venv -p 3.12 /tmp/syn && uv pip install -p /tmp/syn matrix-synapse
/tmp/syn/bin/python -m synapse.app.homeserver --server-name localhost \
  --config-path /tmp/hs.yaml --generate-config --report-stats=no
# in /tmp/hs.yaml: enable_registration: true, enable_registration_without_verification: true
/tmp/syn/bin/python -m synapse.app.homeserver --config-path /tmp/hs.yaml &
cd notifier && NYX_TEST_MATRIX=http://127.0.0.1:8008 go test -tags goolm -run E2EE -v .
```

It registers a sender and a reader, sends two messages through Nyx and checks that the
reader decrypts both, from one Nyx device.

Development builds use the PocketBase you started above. To embed it as release builds
do, point `NYX_PB_BIN` at the executable when building, for the platform you build for:

```sh
unset NYX_PB_URL NYX_PB_EMAIL NYX_PB_PASSWORD   # to see the first-start choice
NYX_PB_BIN=$(command -v pocketbase) cargo run -p nyx-monitor   # data in ./nyx-data
```

`make pocketbase bins` does this for Linux, with the version set in the `Makefile`. The download
must match the checksums written there. To change version, take the new ones from the
`checksums.txt` of that release, and set the same version in `server/go.mod`.

SNMP has a test that reads a real agent in v1, v2c and v3. With net-snmp's `snmpd` installed:
`sh dev/snmpd.sh cargo test -p nyx-monitor snmp -- --ignored`.

The agent is a Go module of its own, in `agent/`. `make agent ARCH=amd64` builds it for Linux
from any system, and `go test ./...` there runs its tests; the ones that read a real kernel and
systemd run on Linux only. After a change to what it reports, `UPDATE=1 go test -run Contract .`
rewrites `agent/testdata/report.json`, which the tests of `nyx-proto` read back.

## The server in Go

`server/` is the start of a server in Go, meant to replace the ones in Rust once it does all
they do. **No release ships it yet.** PocketBase runs inside its process and listens on nothing,
so there is no second program and no database port.

| Done | Still only in Rust |
| --- | --- |
| Accounts, roles, sessions, passkeys, API tokens, audit log | The whole monitor |
| The manager's records (`/api/c/…`) and their history, IPAM, routing simulation, network map, overview | Reminders, imports of hosts, DNS sync |
| Tasks and events with Nextcloud, files attached to records, shares, QR codes, DNS checks, repeating interventions | The link to a monitor can be read, not set |
| Asking for the code at sign-in | Turning it on and off |
| First-start database choice, sealed passwords, TLS, the web interface, reading a linked monitor | Notifications, MCP, backups, updates, integrations, the Cloudflare relay |

Settings of what is not there yet are refused with a 501, rather than saved without effect.

It opens the data folder of a Rust server as it is: same accounts, sessions, passkeys and sealed
passwords, and the Rust server can take it back. Never run both on one data folder at once.

```sh
make web server            # dist/linux-<arch>/nyx-server
cd server && NYX_BIND=127.0.0.1:8183 NYX_DATA_DIR=/tmp/nyx-go go run . manager
```

`node dev/compare-servers.mjs <Rust URL> <Go URL>` plays the same requests on two managers started
on empty data and prints every difference. A route moved to Go gets its requests there.
In Go, each route names who may call it (`anyone`, `signedIn`, `person`, `me`), and the server
does not start if one forgets to.

## Where things are

| Path | Contents |
| --- | --- |
| `crates/nyx-monitor/src/state.rs` | The in-memory fleet, rollups, alerts |
| `crates/nyx-monitor/src/ingest.rs` | Agent reports |
| `crates/nyx-monitor/src/probes.rs`, `snmp.rs` | Active checks |
| `crates/nyx-monitor/src/ups.rs`, `nut.rs`, `crates/nyx-proto/src/ups.rs` | UPSes of the network and the shutdowns they start, TLS to NUT servers, and the NUT and apcupsd protocols, shared with the agent |
| `crates/nyx-monitor/src/pages.rs` | Status pages and wall displays |
| `crates/nyx-manager/src/ipam.rs`, `map.rs` | Pure logic, with most of the tests |
| `crates/nyx-manager/src/nextcloud.rs` | CalDAV |
| `crates/nyx-monitor/src/assistant.rs`, `crates/nyx-manager/src/assistant.rs` | The MCP tools and prompts of each server |
| `crates/nyx-srv/src/` | Auth, CRUD, notifications, MCP, updates, database choice |
| `crates/nyx-db/src/` | PocketBase embedding, and the `nyx-db` program |
| `web/src/ui/` | Shared components, shell, settings |
| `web/src/monitor/display/` | Page model, panels, viewer, editor |
| `crates/nyx-monitor/src/power.rs` | Plugs from any source, energy between readings, the Home Assistant push |
| `homeassistant/custom_components/nyx/` | The Home Assistant integration. `make test` runs its unit check; for the full tests, `pip install pytest-homeassistant-custom-component`, then `python -m pytest` in `homeassistant/` |

## Layout rules

- UI code shared by both servers goes in `web/src/ui`.
- Styling follows the tokens in `web/src/ui/tokens.css`: the colours of
  `Nyx-DA-guide.pdf`, midnight-blue surfaces and the logo's orange as accent. Use
  `rounded-control` for buttons and fields, `rounded-box` for anything that wraps text and
  `rounded-panel` for cards. Panels have a header strip; tables have no header band.
- Names typed by the user, such as a host's, never go through `t()`: pass them to
  `PageHeader`, `Check` and crumbs as an element so they show as typed.
  Tags are names too: give `Variable` options `raw: true`, as `tagOptions` does.
- Text built by the server or an agent, such as an alert, goes through `tn()`. Its
  English pattern, `{host}: memory at {p}%`, is a key of `fr.ts`; `{msg}`, `{reason}`,
  `{what}` and `{color}` parts are translated in turn, and `{n}`, `{p}`, `{t}` and
  `{days}` only match numbers. Notifications use the same patterns in
  `crates/nyx-srv/src/lang.rs`: a new message needs both.
- Nothing may load from a third party at runtime: fonts come from `@fontsource`.
- Anything added to a public page must be listed in `build` in `pages.rs`, and covered
  by the test that looks for leaks.
- New writes to PocketBase should go through the five-minute batch unless they record
  a state change.

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md).

## Branches and releases

| Branch | Purpose |
| --- | --- |
| `dev` | Daily work. Pushing runs the tests only |
| `beta` | Each push publishes a pre-release |
| `stable` | Each push publishes a release |

Work lands on `dev`, moves to `beta` to be tried, then to `stable`.

A push to `beta` or `stable` runs `.github/workflows/release.yml`: it runs the tests,
computes the version, builds static binaries on native x86_64 and arm64 runners, makes
the packages and multi-arch images, and publishes everything. The release creates the
tag, so nobody tags by hand.

A release holds four things, and nothing else: keep it so when you change the workflow.

| Thing | Files |
| --- | --- |
| Server | `nyx-server` as `.deb` and `.rpm`, for two architectures, and `install-server.sh` |
| Agent | `nyx-agent` as `.deb` and `.rpm`, for two architectures, and the two bare binaries that **Use beta agents** takes |
| Desktop app | `nyx-desktop`: a `.dmg` and its update `.app.tar.gz`, two `-setup.exe`, and `.deb`, `.rpm` and `.AppImage` for two architectures. `latest.json` for its updater |
| Home Assistant | `nyx-home-assistant.zip` |

With them, `SHA256SUMS` and its signature, `SHA256SUMS.sig`. The signing key is the
repository secret `RELEASE_SIGNING_KEY`, made once by `packaging/release-key.sh`; its public
half is in `packaging/install-server.sh`, `packaging/update.sh` and
`crates/nyx-monitor/src/ingest.rs`, and a test checks that the three are the same. Lose the
key and every server needs one update by hand, with the installer.

The `install` job of the CI installs the packages on a real Ubuntu, over those of 1.4.2, runs
the updater and the agent, then removes them (`packaging/install.ci.sh`). The `audit` job looks for known
vulnerabilities in the Rust, Go and npm dependencies, also every Monday. Its last steps
(`packaging/docker/audit.sh`) scan with [Trivy](https://trivy.dev) the Alpine packages of the
agent's image and the PocketBase executable, where a high or critical flaw fails the job, and the
images named in `compose.yaml`, where only a critical one does. Flaws without a fix are left out.

The `desktop-others` job compiles and tests the desktop app and the AI bridge on macOS and
Windows, and the Windows agent, with the passwords of a real keychain.

GitHub Actions are named by commit, with their version in a comment: a tag can be moved to other
code, a commit cannot. Dependabot updates both.

`packaging/next-version.sh` computes the version. Stable takes `version` from the root
`Cargo.toml`, or one patch above the last release once that one is taken. Beta numbers
its way up to that same version, as `0.2.1-beta.1`, `0.2.1-beta.2` and so on. To start a
new minor or major version, change `version` in `Cargo.toml`. The Home Assistant app carries
the same version in `homeassistant/nyx_agent/config.yaml`, as Home Assistant pulls the image
of that tag: a test fails until both agree.

`make bins` expects a musl toolchain: CI runs it in `rust:1-alpine`, as the Docker
images and packages need static binaries.
