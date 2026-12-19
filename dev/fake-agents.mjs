#!/usr/bin/env node
// A simulated homelab for trying the UI: creates hosts on a running monitor, then sends
// signed reports for each, like real agents. Links the manager too when it runs.
//   node dev/fake-agents.mjs [monitor URL] [manager URL]
// Sign-in: NYX_SIM_EMAIL / NYX_SIM_PASSWORD (default admin@nyx.local / dev-password-123).
// Tokens are kept in dev/.sim-hosts.json, so a second run reuses the same hosts.
// It also serves a control API on 127.0.0.1:8089 (NYX_SIM_PORT), for the monitor's /dev page
// in `pnpm dev:monitor`: add hosts and simulated probes, and set every value they report.
import { createHmac } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"

const MONITOR = (process.argv[2] ?? "http://127.0.0.1:8081").replace(/\/$/, "")
const MANAGER = (process.argv[3] ?? "http://127.0.0.1:8082").replace(/\/$/, "")
const EMAIL = process.env.NYX_SIM_EMAIL ?? "admin@nyx.local"
const PASSWORD = process.env.NYX_SIM_PASSWORD ?? "dev-password-123"
const STATE = new URL(".sim-hosts.json", import.meta.url)
const VERSION = process.env.NYX_SIM_AGENT ?? "0.1.0"
const GB = 1024 ** 3
const SIM_PORT = Number(process.env.NYX_SIM_PORT ?? 8089)
const SIM = `http://127.0.0.1:${SIM_PORT}`

// Package sources as Debian 12 keeps them, and as a cloud image of Debian 13 does.
const BOOKWORM = [
  { path: "/etc/apt/sources.list", content: "deb http://deb.debian.org/debian bookworm main contrib\ndeb http://deb.debian.org/debian bookworm-updates main contrib\ndeb http://security.debian.org/debian-security bookworm-security main contrib\n# deb http://deb.debian.org/debian bookworm-backports main contrib\n" },
  { path: "/etc/apt/sources.list.d/docker.list", content: "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable\n" },
]
const DEBIAN_KEY = "Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg\n"
const TRIXIE = [
  { path: "/etc/apt/mirrors/debian-security.list", content: "https://deb.debian.org/debian-security\n" },
  { path: "/etc/apt/mirrors/debian.list", content: "https://deb.debian.org/debian\n" },
  { path: "/etc/apt/sources.list.d/debian.sources", content: `Types: deb deb-src\nURIs: mirror+file:///etc/apt/mirrors/debian.list\nSuites: trixie trixie-updates trixie-backports\nComponents: main\n${DEBIAN_KEY}\nTypes: deb deb-src\nURIs: mirror+file:///etc/apt/mirrors/debian-security.list\nSuites: trixie-security\nComponents: main\n${DEBIAN_KEY}` },
  { path: "/etc/apt/sources.list.d/tailscale.list", content: "# Tailscale packages for debian trixie\ndeb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/debian trixie main\n" },
]

// name, kind, parent, then what the host runs. `pve`: its name in Proxmox, when not the same.
const FLEET = [
  { name: "pve-atlas", kind: "proxmox", ip: "10.0.10.2", cores: 16, mem: 128, temp: 54, smart: true },
  { name: "nextcloud", kind: "vm", parent: "pve-atlas", ip: "10.0.10.20", mem: 8, updates: 4, reboot: true, docker: ["nextcloud", "nextcloud-db", "redis"], os: "Ubuntu 24.04.3 LTS" },
  // Named differently in Proxmox, as happens: the monitor ties them by address.
  { name: "gitea", kind: "vm", parent: "pve-atlas", ip: "10.0.10.21", mem: 4, pve: "forge-vm" },
  { name: "web-portfolio", kind: "vm", parent: "pve-atlas", ip: "10.0.10.22", mem: 2, os: "AlmaLinux 10.1", reboot: true },
  { name: "pihole", kind: "lxc", parent: "pve-atlas", ip: "10.0.10.30", mem: 1, os: "Debian GNU/Linux 12 (bookworm)", repos: BOOKWORM },
  { name: "vaultwarden", kind: "lxc", parent: "pve-atlas", ip: "10.0.10.31", mem: 1, docker: ["vaultwarden"], os: "Alpine Linux v3.22" },
  { name: "home-assistant", kind: "lxc", parent: "pve-atlas", ip: "10.0.10.32", mem: 2, failed: "zigbee2mqtt" },
  { name: "tailscale-exit", kind: "lxc", parent: "pve-atlas", ip: "10.0.10.33", mem: 0.5, vpn: true },
  { name: "media", kind: "lxc", parent: "pve-atlas", ip: "10.0.10.34", mem: 6, cpu: 35, docker: ["jellyfin", "sonarr", "radarr", "prowlarr", "qbittorrent"], stopped: "prowlarr" },
  { name: "pve-orion", kind: "proxmox", ip: "10.0.20.2", cores: 8, mem: 64, temp: 49, smart: true, ct: true },
  { name: "matrix", kind: "vm", parent: "pve-orion", ip: "10.0.20.20", mem: 4, updates: 12, security: 2, os: "Fedora Linux 43 (Server Edition)" },
  { name: "k3s-worker", kind: "vm", parent: "pve-orion", ip: "10.0.20.21", mem: 8, cpu: 22, disk: 81, os: "Rocky Linux 10.0 (Red Quartz)" },
  { name: "forgejo-runner", kind: "lxc", parent: "pve-orion", ip: "10.0.20.30", mem: 4, docker: ["runner"], os: "Arch Linux" },
  { name: "nas-01", kind: "physical", ip: "10.0.10.5", cores: 4, mem: 32, temp: 63, smart: "worn", disk: 87, storage: true },
  { name: "vps-gateway", kind: "vps", ip: "203.0.113.10", mem: 2, updates: 7, security: 3, reboot: true, vpn: true, os: "Ubuntu 22.04.5 LTS" },
  { name: "vps-mail", kind: "vps", ip: "203.0.113.11", mem: 4, docker: ["mailserver", "roundcube"], repos: TRIXIE },
  { name: "backup-01", kind: "vm", ip: "10.0.10.40", mem: 2, dies: true },
  { name: "staging", kind: "vm", ip: "10.0.10.41", mem: 2, never: true },
]
// Proxmox guests without an agent.
const GUESTS = {
  "pve-atlas": [
    { vmid: 120, name: "dockhand", kind: "lxc", status: "running", os: "debian", ip: "10.0.10.35" },
    { vmid: 200, name: "win11-lab", kind: "qemu", status: "stopped", os: "win11" },
    { vmid: 121, name: "test-ct", kind: "lxc", status: "stopped", os: "alpine" },
  ],
  // Watched by pve-orion: the monitor turns these into hosts measured from the node.
  "pve-orion": [
    { vmid: 130, name: "grafana", kind: "lxc", status: "running", os: "debian", ip: "10.0.20.31" },
    { vmid: 131, name: "uptime-kuma", kind: "lxc", status: "running", os: "debian", ip: "10.0.20.32" },
    { vmid: 132, name: "minecraft", kind: "lxc", status: "running", os: "ubuntu", ip: "10.0.20.33" },
  ],
}
// Proxmox lists the guests that run an agent too.
FLEET.filter((s) => FLEET.find((p) => p.name === s.parent)?.kind === "proxmox").forEach((s, i) =>
  GUESTS[s.parent].push({ vmid: 100 + i, name: s.pve ?? s.name, kind: s.kind === "lxc" ? "lxc" : "qemu", status: "running", os: "debian", ip: s.ip }))

// One session per server: the monitor's must outlive signing in to the manager.
const cookies = {}
async function call(base, path, body, method) {
  const res = await fetch(base + path, { method: method ?? (body ? "POST" : "GET"), headers: { "content-type": "application/json", cookie: cookies[base] ?? "" }, body: body && JSON.stringify(body) })
  const set = res.headers.get("set-cookie")
  if (set) cookies[base] = set.split(";")[0]
  const text = await res.text()
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function signIn(base) {
  cookies[base] = ""
  const s = await call(base, "/api/auth/status")
  if (s.database_setup) throw new Error(`${base} waits for its database choice: start it with NYX_PB_URL set`)
  await call(base, s.needs_setup ? "/api/auth/setup" : "/api/auth/login", { email: EMAIL, password: PASSWORD })
  return cookies[base]
}

const rnd = (a, b) => a + Math.random() * (b - a)
const walk = (v, step, lo, hi) => Math.min(hi, Math.max(lo, v + rnd(-step, step)))
const PACKAGES = ["openssl", "libc6", "curl", "linux-image-amd64", "systemd", "nginx", "tzdata", "git", "vim", "python3", "sudo", "bash"]

/** The SMART disks of a physical host: `true`, `"worn"` (a warning) or `"failing"` (critical). */
function smartOf(spec) {
  if (!spec.smart) return null
  const second = {
    worn: { device: "/dev/sdb", model: "WDC WD40EFRX", health: "warn", life_left_pct: null, temp_c: 44, power_on_hours: 51234, reason: "8 bad sectors", kind: "HDD", serial: "WD-WCC4E1", capacity: 4e12, bad_sectors: 8, power_cycles: 64 },
    failing: { device: "/dev/sdb", model: "WDC WD40EFRX", health: "crit", life_left_pct: 3, temp_c: 58, power_on_hours: 71234, reason: "SMART overall-health test failed", kind: "HDD", serial: "WD-WCC4E1", capacity: 4e12, bad_sectors: 412, power_cycles: 64 },
  }[spec.smart] ?? { device: "/dev/sda", model: "Crucial MX500 2TB", health: "ok", life_left_pct: 87, temp_c: 36, power_on_hours: 12001, reason: "", kind: "SSD", serial: "2034E4A1", capacity: 2e12, bad_sectors: 0, power_cycles: 90, written_bytes: 31e12 }
  return [{ device: "/dev/nvme0n1", model: "Samsung SSD 980 PRO 1TB", health: "ok", life_left_pct: 92, temp_c: 41, power_on_hours: 8123, reason: "", kind: "NVMe", serial: "S5GXNF0R1", capacity: 1e12, bad_sectors: 0, power_cycles: 112, written_bytes: 48e12 }, second]
}

/**
 * One simulated agent. It reads `spec` at every report, so the control API changes what it
 * sends: with `spec.exact`, CPU, memory and temperature are sent as set instead of wandering.
 * `agent.resend()` sends the change-only data (SMART, updates, services) again.
 */
function makeAgent(spec, creds) {
  const started = Date.now() / 1000 - rnd(2, 40) * 86400
  let cpu = spec.cpu ?? rnd(1, 8), mem = spec.mem_pct ?? rnd(20, 60), temp = spec.temp ?? null
  let first = true, reports = 0, reposSent
  const results = []
  async function report() {
    const now = Math.floor(Date.now() / 1000)
    const physical = spec.kind === "physical" || spec.kind === "proxmox"
    const memTotal = spec.mem * GB
    if (spec.exact) (cpu = spec.cpu ?? 0), (mem = spec.mem_pct ?? 30), (temp = spec.temp ?? null)
    else {
      cpu = walk(cpu, 3, 0.3, spec.cpu ? spec.cpu + 30 : 25)
      mem = walk(mem, 2, 10, 92)
      if (temp != null) temp = walk(temp, 1.5, spec.temp - 6, spec.temp + 12)
    }
    const disk = spec.disk ?? (spec.disk = Math.round(rnd(15, 45)))
    const disks = [{ mount: "/", used: Math.round(disk / 100 * 64 * GB), total: 64 * GB, fs: "ext4", device: "/dev/sda1" }]
    if (physical) disks.push({ mount: spec.kind === "proxmox" ? "/var/lib/vz" : "/srv/data", used: Math.round(disk / 100 * 3.6e12), total: 3.6e12, fs: "zfs", device: "tank/data" })
    const updates = [...Array(spec.updates ?? 0)].map((_, i) => ({ name: PACKAGES[i % 12], version: `1.${i}.${i + 2}`, security: i < (spec.security ?? 0), ...(i < (spec.security ?? 0) ? { cves: [["CVE-2024-6387", "CVE-2024-6409"], ["CVE-2024-2961"], ["CVE-2024-6197"]][i % 3], severity: ["high", "medium", "low"][i % 3] } : {}) }))
    const units = ["ssh", "cron", "nyx-agent", "systemd-journald", ...(spec.docker?.length ? ["docker", "containerd"] : []), ...(spec.failed ? [spec.failed] : [])]
    const services = units.map((name) => {
      const failed = name === spec.failed
      return { name, description: `${name} service`, active: failed ? "failed" : "active", sub: failed ? "failed" : "running", enabled: "enabled", since: Math.round(started), pid: failed ? 0 : 1000 + name.length * 37, mem: failed ? 0 : (8 + name.length) * 1024 ** 2, cpu_pct: rnd(0, 2), restarts: failed ? 5 : 0, kind: "simple", result: failed ? "exit-code" : "success", path: `/lib/systemd/system/${name}.service` }
    })
    const guests = (GUESTS[spec.name] ?? []).map((g) => ({ node: spec.name, oci: false, uptime_s: 0, cpu_pct: 0, mem_used: 0, mem_total: 2 * GB, disk_used: 4 * GB, disk_total: 16 * GB, rx_bps: 0, tx_bps: 0, ip: "", ...g }))
    const body = {
      agent_version: VERSION, hostname: spec.name, os: `Linux (${spec.os ?? "Debian GNU/Linux 13"})`, kernel: spec.kind === "proxmox" ? "6.14.8-2-pve" : "6.12.48+deb13-amd64", arch: "x86_64", ip: spec.ip ?? "",
      kind: spec.kind, ct_autoinstall: !!spec.ct, dns: [], uptime_s: Math.round(now - started),
      cpu_pct: +cpu.toFixed(1), mem_used: Math.round(memTotal * mem / 100), mem_total: memTotal, swap_used: Math.round((spec.swap_pct ?? rnd(0, 10)) / 100 * GB), swap_total: GB,
      net_rx_bps: Math.round(rnd(2e3, spec.docker?.length ? 4e6 : 4e5)), net_tx_bps: Math.round(rnd(1e3, 1e6)),
      disks, temp_c: temp == null ? null : +temp.toFixed(1),
      cpus: spec.cores ?? 2, load: [cpu / 25, cpu / 30, cpu / 35].map((v) => +v.toFixed(2)), iowait_pct: +rnd(0, 6).toFixed(1), steal_pct: spec.kind === "vps" ? +rnd(0, 4).toFixed(1) : 0, tcp: [Math.round(rnd(10, 80)), Math.round(rnd(0, 20))],
      ...(physical && {
        cpu_model: "Intel(R) Core(TM) i5-12500", disk_io: [{ device: "nvme0n1", read_bps: Math.round(rnd(0, 4e7)), write_bps: Math.round(rnd(1e5, 2e7)), busy_pct: +rnd(1, 30).toFixed(1) }],
        sensors: temp == null ? [] : [["coretemp Package id 0", 0], ["nvme Composite", -8], ["acpitz", -20]].map(([name, d]) => ({ name, temp_c: +(temp + d + rnd(-1, 1)).toFixed(1) })),
      }),
      containers: spec.docker?.length ? spec.docker.map((c, i) => ({ name: c, image: `${c}:latest`, state: c === spec.stopped ? "exited" : "running", status: c === spec.stopped ? "Exited (1) 3 hours ago" : "Up 4 days", id: `a1b2c3d4e5f${i}`, cpu_pct: rnd(0, 20), mem_used: Math.round(rnd(50, 900)) * 1024 ** 2, mem_limit: memTotal })) : null,
      smart: first ? smartOf(spec) : null,
      ...(first && spec.storage && {
        pools: [
          { name: "tank", kind: "zfs", state: "DEGRADED", health: "crit", reason: "degraded, a disk failed or went missing", activity: "resilver in progress since Sun Nov  8 00:36:02 2026" },
          { name: "md0", kind: "raid", state: "raid1 [2/2]", health: "ok", reason: "", activity: "" },
        ],
        ups: [{ name: "eaton", model: "Eaton Ellipse PRO 850", status: "OB DISCHRG", charge_pct: 82, runtime_s: 1260, load_pct: 31 }],
        gpus: [{ name: "NVIDIA T400 4GB", load_pct: 12, mem_used: GB, mem_total: 4 * GB, temp_c: 47, power_w: 18 }],
      }),
      updates: first ? updates : null,
      guests: guests.length ? guests.map((g) => g.status === "running" ? { ...g, uptime_s: Math.round(now - started), cpu_pct: rnd(0, 6), mem_used: Math.round(rnd(0.2, 0.7) * g.mem_total), rx_bps: Math.round(rnd(1e3, 2e5)), tx_bps: Math.round(rnd(1e3, 1e5)) } : g) : null,
      logs: reports % 4 === 0 ? [`${now} <6> sshd: Accepted publickey for admin from 10.0.10.100`, ...(spec.failed ? [`${now} <3> ${spec.failed}: Error: serial port /dev/ttyACM0 not found`] : [])] : [],
      results: results.splice(0), progress: null, reboot_required: !!spec.reboot, reboot_for: spec.reboot ? (spec.security ? ["kernel", "openssl"] : ["libc6"]) : [],
      vpn: spec.vpn ? [{ iface: "tailscale0", kind: "Tailscale", ip: "100.64.0.7", up: true, rx_bps: Math.round(rnd(1e3, 5e4)), tx_bps: Math.round(rnd(1e3, 5e4)) }] : [],
      firewall: null, repos: first || reposSent !== spec.repos ? (reposSent = spec.repos ?? null) : null, services: first ? services : null,
    }
    const raw = JSON.stringify(body)
    const sig = createHmac("sha256", creds.key).update(`${now}\n${raw}`).digest("hex")
    const res = await fetch(`${MONITOR}/agent/v1/report`, { method: "POST", headers: { "content-type": "application/json", "x-nyx-token": creds.token, "x-nyx-ts": String(now), "x-nyx-sig": sig }, body: raw })
    if (!res.ok) throw new Error(`${spec.name}: ${res.status} ${await res.text()}`)
    const reply = await res.json()
    first = reply.resync
    reports++
    for (const c of reply.commands ?? []) {
      if (c.action?.type === "repos") {
        // As the agent: written, then refused when a server cannot be reached.
        const bad = c.action.files.some((f) => f.content.includes(".invalid"))
        if (!bad) spec.repos = [...(spec.repos ?? []).filter((f) => !c.action.files.some((g) => g.path === f.path)), ...c.action.files.filter((f) => f.content)].sort((a, b) => a.path.localeCompare(b.path))
        results.push({ id: c.id, ok: !bad, output: bad ? "the sources are back as they were: apt-get update could not use these sources:\nErr:1 Could not resolve host" : "source file(s) saved" })
      } else console.log(`${spec.name}: ignored command ${JSON.stringify(c.action ?? c)}`)
    }
    return Math.min(reply.interval_s || 15, 15)
  }
  return { report, resend: () => (first = true) }
}

// Probes in categories. Pings aim at this machine and stay up; the others are simulated, so
// the /dev page sets them: `["name", "sim", up at start]`. The PDU starts down, to show one.
const PROBES = [
  ["Infrastructure", [["Router", "ping", "127.0.0.1"], ["Core switch", "ping", "localhost"], ["Access point", "ping", "127.0.0.1"], ["PDU", "sim", false]]],
  ["Services", [["Nextcloud", "sim"], ["Vaultwarden", "sim"], ["Grafana", "sim"], ["Home Assistant", "sim"], ["Jellyfin", "sim"]]],
  ["DNS", [["Pi-hole", "sim"]]],
  ["", [["Old NAS", "ping", "127.0.0.1", "", false]]],
]
async function seedProbes() {
  const cats = (await call(MONITOR, "/api/c/probe_categories?perPage=200")).items
  const probes = (await call(MONITOR, "/api/c/probes?perPage=500")).items
  for (const [i, [name, list]] of PROBES.entries()) {
    const cat = !name ? null : cats.find((c) => c.name === name) ?? await call(MONITOR, "/api/c/probe_categories", { name, position: i })
    for (const [probe, type, ...rest] of list) {
      const found = probes.find((p) => p.name === probe)
      if (type === "sim") {
        simProbes.set(probe, { up: rest[0] ?? true, latency_ms: 40, status: 200 })
        const def = { type: "http", target: probeTarget(probe), dns_server: "", interval_s: 10 }
        // Probes from before aimed at closed ports: they become simulated ones.
        if (!found) await call(MONITOR, "/api/c/probes", { name: probe, ...def, enabled: true, category: cat?.id ?? "" })
        else if (found.target !== def.target) await call(MONITOR, `/api/c/probes/${found.id}`, def, "PATCH")
      } else if (!found) {
        const [target, dns_server = "", enabled = true] = rest
        await call(MONITOR, "/api/c/probes", { name: probe, type, target, dns_server, enabled, interval_s: 30, category: cat?.id ?? "" })
      }
    }
  }
  await call(MONITOR, "/api/probes/reload", undefined, "POST")
}

// The simulated hosts and probes, by name.
const agents = new Map()
const simProbes = new Map()
let saved = {}

function run(spec) {
  const agent = { spec, ...makeAgent(spec, saved[spec.name]), stopped: false }
  agents.set(spec.name, agent)
  let timer, busy = false, again = false
  const loop = async () => {
    clearTimeout(timer)
    if (agent.stopped) return
    // One report at a time: a change that comes during one sends another right after.
    if (busy) return void (again = true)
    // Offline: the agent keeps quiet, as a machine that went down.
    if (spec.offline) return void (timer = setTimeout(loop, 5000))
    busy = true
    let next = 15
    try {
      next = await agent.report()
      // Gone offline after its first report, to show an offline host; the /dev page brings it back.
      if (spec.dies) (spec.dies = false), (spec.offline = true), console.log(`${spec.name}: stops reporting, to show an offline host`)
    } catch (e) { console.error(e.message) }
    busy = false
    if (again) return (again = false), loop()
    timer = setTimeout(loop, next * 1000)
  }
  // A change from the /dev page is reported at once, not at the next tick.
  agent.now = loop
  timer = setTimeout(loop, rnd(0, 2000))
}

async function addHost(spec) {
  const ids = Object.fromEntries((await call(MONITOR, "/api/hosts")).map((h) => [h.name, h.id]))
  const res = await call(MONITOR, "/api/hosts", { name: spec.name, kind: spec.kind, parent: spec.parent ? ids[spec.parent] ?? "" : "", ct_autoinstall: !!spec.ct })
  saved[spec.name] = { id: res.id, token: res.ansible.nyx_agent_token, key: res.ansible.nyx_agent_key }
  return res.id
}
const save = () => writeFileSync(STATE, JSON.stringify(saved, null, 2))

// What the control API lets one set on a host, and how each value is read.
const NUM = ["cpu", "mem_pct", "swap_pct", "disk", "temp", "updates", "security", "mem"]
const BOOL = ["offline", "reboot", "vpn", "exact"]
const TEXT = ["failed", "stopped", "os", "ip"]
function applyPatch(spec, b) {
  for (const k of NUM) if (k in b) spec[k] = b[k] === null || b[k] === "" ? null : Number(b[k])
  for (const k of BOOL) if (k in b) spec[k] = !!b[k]
  for (const k of TEXT) if (k in b) spec[k] = String(b[k] ?? "")
  if ("docker" in b) spec.docker = (Array.isArray(b.docker) ? b.docker : String(b.docker).split(",")).map((c) => c.trim()).filter(Boolean)
  if ("smart" in b) spec.smart = b.smart === "none" ? false : b.smart === "ok" ? true : b.smart
  // Set by hand: sent as set, not as a value that wanders.
  if (["cpu", "mem_pct", "temp"].some((k) => k in b)) spec.exact = b.exact ?? true
}

const hostJson = (a) => {
  const { spec } = a
  return { ...spec, smart: spec.smart === true ? "ok" : spec.smart || "none", docker: spec.docker ?? [], id: saved[spec.name]?.id, dies: !!spec.dies, never: !!spec.never }
}

function probeTarget(name) {
  return `${SIM}/probe/${encodeURIComponent(name)}`
}

/** The control API, for the monitor's /dev page (proxied by Vite under /sim). Local only. */
async function control(req, res) {
  const url = new URL(req.url, SIM)
  const send = (code, v) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)) }
  // What a simulated probe reaches: up answers as set, after its latency; down is a 503.
  const hit = url.pathname.match(/^\/probe\/(.+)$/)
  if (hit) {
    const p = simProbes.get(decodeURIComponent(hit[1]))
    if (!p) return send(404, { error: "no such simulated probe" })
    return setTimeout(() => { res.writeHead(p.up ? p.status : 503); res.end(p.up ? "ok" : "down") }, p.latency_ms)
  }
  let body = {}
  if (req.method !== "GET") {
    let raw = ""
    for await (const chunk of req) raw += chunk
    try { body = raw ? JSON.parse(raw) : {} } catch { return send(400, { error: "invalid JSON" }) }
    // Each change in the log, to tell what the page sent from what the hosts then reported.
    console.log(`sim ${req.method} ${url.pathname} ${raw}`)
  }
  const [, , kind, name] = url.pathname.split("/").map(decodeURIComponent) // /sim/<kind>/<name>
  try {
    if (url.pathname === "/sim/state") return send(200, { hosts: [...agents.values()].map(hostJson), probes: [...simProbes.entries()].map(([n, p]) => ({ name: n, ...p })), monitor: MONITOR })
    if (kind === "hosts" && !name && req.method === "POST") {
      const n = String(body.name ?? "").trim()
      if (!n || agents.has(n)) return send(400, { error: n ? "a simulated host has this name already" : "a name is required" })
      const spec = { name: n, kind: body.kind ?? "vm", parent: body.parent || undefined, mem: 4, ip: body.ip ?? `10.0.99.${agents.size + 10}`, docker: [], smart: body.kind === "physical" || body.kind === "proxmox" }
      applyPatch(spec, body)
      await addHost(spec)
      saved[n].spec = spec
      save()
      run(spec)
      return send(200, hostJson(agents.get(n)))
    }
    const agent = kind === "hosts" && agents.get(name)
    if (agent && req.method === "PATCH") {
      applyPatch(agent.spec, body)
      agent.resend()
      agent.now()
      if (saved[name]?.spec) save()
      return send(200, hostJson(agent))
    }
    if (agent && req.method === "DELETE") {
      agent.stopped = true
      agents.delete(name)
      await call(MONITOR, `/api/hosts/${saved[name].id}`, undefined, "DELETE").catch(() => {})
      delete saved[name]
      save()
      return send(200, {})
    }
    if (kind === "probes" && !name && req.method === "POST") {
      const n = String(body.name ?? "").trim()
      if (!n || simProbes.has(n)) return send(400, { error: n ? "a simulated probe has this name already" : "a name is required" })
      simProbes.set(n, { up: true, latency_ms: 40, status: 200 })
      await call(MONITOR, "/api/c/probes", { name: n, type: "http", target: probeTarget(n), enabled: true, interval_s: 10, category: "" })
      await call(MONITOR, "/api/probes/reload", undefined, "POST")
      return send(200, { name: n, ...simProbes.get(n) })
    }
    const probe = kind === "probes" && simProbes.get(name)
    if (probe && req.method === "PATCH") {
      if ("up" in body) probe.up = !!body.up
      if ("latency_ms" in body) probe.latency_ms = Math.min(9000, Math.max(0, Number(body.latency_ms) || 0))
      if ("status" in body) probe.status = Number(body.status) || 200
      return send(200, { name, ...probe })
    }
    if (probe && req.method === "DELETE") {
      simProbes.delete(name)
      const target = probeTarget(name)
      const found = (await call(MONITOR, "/api/c/probes?perPage=500")).items.find((p) => p.target === target)
      if (found) await call(MONITOR, `/api/c/probes/${found.id}`, undefined, "DELETE")
      await call(MONITOR, "/api/probes/reload", undefined, "POST")
      return send(200, {})
    }
    send(404, { error: "not found" })
  } catch (e) { send(502, { error: e.message }) }
}

async function main() {
  await signIn(MONITOR)
  saved = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {}
  const known = await call(MONITOR, "/api/hosts")
  // The fleet, then the hosts added from the /dev page, kept with their settings.
  const extra = Object.entries(saved).filter(([n, v]) => v.spec && !FLEET.some((s) => s.name === n)).map(([, v]) => v.spec)
  for (const spec of [...FLEET, ...extra]) {
    if (saved[spec.name] && known.some((h) => h.id === saved[spec.name].id)) continue
    const keep = saved[spec.name]?.spec
    await addHost(spec)
    if (keep) saved[spec.name].spec = keep
    console.log(`created ${spec.name}`)
  }
  save()
  await seedProbes()
  // Simulated probes made before: they aim at this server, and start up.
  for (const p of (await call(MONITOR, "/api/c/probes?perPage=500")).items) {
    const name = p.target.startsWith(`${SIM}/probe/`) && decodeURIComponent(p.target.slice(SIM.length + 7))
    if (name && !simProbes.has(name)) simProbes.set(name, { up: true, latency_ms: 40, status: 200 })
  }

  // The manager reads the fleet through a link token. Optional: skipped when it is not running.
  try {
    const { token } = await call(MONITOR, "/api/link/token", undefined, "POST")
    await signIn(MANAGER)
    await call(MANAGER, "/api/settings/link", { url: MONITOR, token }, "PUT")
    console.log(`manager at ${MANAGER} linked`)
  } catch (e) { console.log(`manager not linked: ${e.message}`) }

  for (const spec of [...FLEET, ...extra].filter((s) => !s.never)) run(spec)
  createServer(control).listen(SIM_PORT, "127.0.0.1", () => console.log(`control API on ${SIM}: open /dev in pnpm dev:monitor`))
  console.log(`${agents.size} hosts simulated on ${MONITOR}. Ctrl-C to stop.`)
}

main().catch((e) => { console.error(e.message); process.exit(1) })
