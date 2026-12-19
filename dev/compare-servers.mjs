#!/usr/bin/env node
// Plays the same requests on two managers started on empty data, the one in Rust and the one in
// Go, and prints each difference: status, headers that matter, and JSON. Ids and dates differ by
// nature, so only their kind is compared.
//   node dev/compare-servers.mjs http://127.0.0.1:8182 http://127.0.0.1:8183
import { isDeepStrictEqual } from "node:util"

const urls = process.argv.slice(2)
if (urls.length !== 2) throw new Error("usage: compare-servers.mjs <manager in Rust> <manager in Go>")
const HEADERS = ["content-security-policy", "x-content-type-options", "referrer-policy", "cache-control", "content-encoding"]

const jars = urls.map(() => ({})), vars = urls.map(() => ({}))
/** The ids each server gave, wherever they come back: in a path, an export, the audit log. */
const ids = urls.map(() => new Set())
function learn(v, seen) {
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) k === "id" && typeof x === "string" && x ? seen.add(x) : learn(x, seen)
}
const kind = (v, seen) =>
  Array.isArray(v) ? v.map((x) => kind(x, seen))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, k === "shared_database" ? "<setup>" : kind(x, seen)]))
  : typeof v !== "string" ? v
  : v.replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<date>").replace(/(nyx_|\b)[0-9a-f]{48}\b/g, "<token>").replace(/_[a-z0-9]{10}(\.\w+)$/, "_<random>$1").replace(/nyx_[0-9a-f]{4}….{4}/g, "<hint>").replace(/[a-z0-9]{15}/g, (x) => (seen.has(x) ? "<id>" : x)).replace(/[a-z0-9]{16,}/g, (x) => [...seen].reduce((t, id) => t.replace(id, "<id>"), x))

async function send(i, who, method, path, body, headers = {}) {
  const fill = (s) => s.replace(/\$(\w+)/g, (_, k) => vars[i][k] ?? "missing")
  const res = await fetch(urls[i] + fill(path), {
    method, redirect: "manual", body: body && fill(typeof body === "string" ? body : JSON.stringify(body)),
    headers: { "content-type": "application/json", ...(jars[i][who] && { cookie: jars[i][who] }), ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fill(v)])) },
  })
  const set = res.headers.get("set-cookie")
  if (set) jars[i][who] = set.split(";")[0]
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, cookie: set?.split("; ").slice(1).map((p) => p.toLowerCase()).sort().join("; "), headers: res.headers }
}

let asked = 0, differ = 0
/** One request on both. `keep` names what later ones use: `{ hw: "id" }` then `$hw`. */
async function both(who, method, path, body, { keep, headers, textMayDiffer } = {}) {
  const [a, b] = await Promise.all(urls.map((_, i) => send(i, who, method, path, body, headers)))
  for (const [i, r] of [a, b].entries()) learn(r.json, ids[i])
  for (const [i, r] of [a, b].entries()) for (const [name, field] of Object.entries(keep ?? {})) vars[i][name] = r.json?.[field]
  const bad = []
  if (a.status !== b.status) bad.push(`status ${a.status} / ${b.status}`)
  if (a.cookie !== b.cookie) bad.push(`cookie ${a.cookie} / ${b.cookie}`)
  for (const h of HEADERS) if (path[1] !== "a" && a.headers.get(h) !== b.headers.get(h) || h[0] !== "c" && a.headers.get(h) !== b.headers.get(h)) bad.push(`${h}: ${a.headers.get(h)} / ${b.headers.get(h)}`)
  if (!(textMayDiffer && a.status >= 400) && !isDeepStrictEqual(kind(a.json, ids[0]), kind(b.json, ids[1]))) bad.push(`${JSON.stringify(kind(a.json, ids[0]))?.slice(0, 500)}\n    ${JSON.stringify(kind(b.json, ids[1]))?.slice(0, 500)}`)
  asked++
  if (bad.length) { differ++; console.log(`${who} ${method} ${path}\n  ${bad.join("\n  ")}`) }
}

const pass = "correct horse battery"
await both("owner", "GET", "/api/health")
await both("owner", "GET", "/api/auth/status")
await both("owner", "POST", "/api/auth/setup", { email: "owner@nyx.lan", password: "short" })
await both("owner", "POST", "/api/auth/setup", { email: "owner@nyx.lan", password: pass })
await both("nobody", "POST", "/api/auth/setup", { email: "x@nyx.lan", password: pass })
await both("owner", "GET", "/api/auth/status")
for (const p of ["/api/c/hardware", "/api/accounts", "/api/tokens", "/api/audit", "/api/auth/passkeys", "/api/nothing", "/", "/hardware"]) await both("nobody", "GET", p)
await both("nobody", "POST", "/api/auth/login", { email: "owner@nyx.lan", password: "wrong" })
await both("nobody", "POST", "/api/auth/passkey/login/start", { email: "" })

// Records, with their history.
await both("owner", "POST", "/api/c/hardware", { name: "pve1", notes: "n".repeat(300) }, { keep: { hw: "id" } })
await both("owner", "PATCH", "/api/c/hardware/$hw", { name: "pve2", notes: "short" })
await both("owner", "GET", "/api/c/hardware/$hw")
await both("owner", "GET", "/api/c/hardware/$hw/history")
await both("owner", "GET", "/api/c/hardware?filter=name%3D%22pve2%22&sort=-created&perPage=5")
await both("owner", "GET", "/api/c/hardware?sort=nofield", undefined, { textMayDiffer: true })
await both("owner", "GET", "/api/c/subnets/$hw/history")
await both("owner", "POST", "/api/c/hardware", {}, { textMayDiffer: true })
await both("owner", "POST", "/api/c/hardware", "not json", { textMayDiffer: true })
await both("owner", "POST", "/api/c/hardware", "{}", { headers: { "content-type": "text/plain" }, textMayDiffer: true })
await both("owner", "GET", "/api/c/hardware/a%2Fb")
for (const coll of ["users", "settings", "hosts", "api_tokens"]) await both("owner", "GET", `/api/c/${coll}`)
for (const site of ["cross-site", "same-site"]) await both("owner", "DELETE", "/api/c/hardware/$hw", undefined, { headers: { "sec-fetch-site": site } })

// An account that only reads.
await both("owner", "POST", "/api/accounts", { email: "guest@nyx.lan", password: pass, role: "boss" })
await both("owner", "POST", "/api/accounts", { email: "guest@nyx.lan", password: pass, role: "viewer" }, { keep: { guest: "id" } })
await both("owner", "GET", "/api/accounts")
await both("guest", "POST", "/api/auth/login", { email: "guest@nyx.lan", password: pass })
await both("guest", "GET", "/api/auth/status")
for (const p of ["/api/c/hardware", "/api/c/notif_channels", "/api/c/mcp_tokens", "/api/accounts", "/api/tokens", "/api/audit", "/api/auth/passkeys"]) await both("guest", "GET", p)
await both("guest", "POST", "/api/c/hardware", { name: "x" })
await both("guest", "DELETE", "/api/c/hardware/$hw")

// API tokens.
await both("owner", "POST", "/api/tokens", { name: "" })
await both("owner", "POST", "/api/tokens", { name: "r", days: 30 }, { keep: { read: "token", readId: "id" } })
await new Promise((r) => setTimeout(r, 20)) // two dates, so one order
await both("owner", "POST", "/api/tokens", { name: "w", scope: "write" }, { keep: { write: "token" } })
await both("owner", "GET", "/api/tokens")
for (const [who, t] of [["reader", "$read"], ["writer", "$write"], ["liar", "nyx_0000"]]) {
  const headers = { authorization: `Bearer ${t}` }
  await both(who, "GET", "/api/c/hardware", undefined, { headers })
  await both(who, "POST", "/api/c/vlans", { name: who, number: 10 }, { headers })
  for (const p of ["/api/tokens", "/api/accounts", "/api/c/mcp_tokens", "/api/audit"]) await both(who, "GET", p, undefined, { headers })
}
await both("owner", "DELETE", "/api/tokens/$readId")
await both("reader", "GET", "/api/c/hardware", undefined, { headers: { authorization: "Bearer $read" } })

// A plan with everything wrong in it, the simulator, the map and the overview.
const make = async (coll, rows) => { for (const [i, r] of rows.entries()) await both("owner", "POST", `/api/c/${coll}`, r, { keep: { [coll + i]: "id" } }) }
await make("subnets", [
  { name: "site", cidr: "10.0.0.0/16" }, { name: "servers", cidr: "10.0.10.0/24", gateway: "10.0.10.1", dhcp_start: "10.0.10.100", dhcp_end: "10.0.10.200", threshold: 2 },
  { name: "lab", cidr: "10.0.20.0/24", gateway: "10.0.20.1" }, { name: "twin", cidr: "10.0.20.0/24", gateway: "10.9.0.1" }, { name: "vrf", cidr: "10.0.20.0/24", vrf: "lab" },
  { name: "v6", cidr: "2001:db8::/64", gateway: "2001:db8::1" }, { name: "pair", cidr: "10.1.0.0/31" }, { name: "wrong", cidr: "nope" }, { name: "pool", cidr: "10.2.0.0/24", dhcp_start: "10.2.0.9", dhcp_end: "10.2.0.3" },
])
await make("ip_addresses", [
  { address: "10.0.10.1", device: "fw" }, { address: "10.0.20.1", device: "fw" }, { address: "10.0.10.20", device: "nextcloud", mac: "AA:BB:CC:00:00:01" }, { address: "10.0.10.21", device: "gitea" },
  { address: "10.0.10.21", device: "Forge", hostname: "gitea" }, { address: "10.0.20.30", device: "k3s" }, { address: "10.0.20.30", device: "printer", mac: "aa:bb:cc:00:00:01" }, { address: "10.0.10.150", device: "nas" },
  { address: "10.0.10.255", device: "odd" }, { address: "192.0.2.7", device: "lost" }, { address: "2001:db8::5", device: "k3s" }, { address: "what", device: "typo" }, { address: "10.3.0.1", device: "a", shared: true }, { address: "10.3.0.1", device: "b", shared: true },
])
await make("routes", [{ device: "fw", destination: "0.0.0.0/0", next_hop: "192.0.2.7", metric: 5 }, { device: "lost", destination: "0.0.0.0/0", next_hop: "10.0.10.1", metric: 1 }])
await make("hardware", [{ name: "fw", category: "Firewall", mgmt_ip: "10.0.10.1", status: "In service" }, { name: "sw <1>", category: "Switch", mgmt_ip: "10.0.10.2", warranty_until: "2020-01-01 00:00:00.000Z" }, { name: "old", category: "Server", status: "Retired" }, { name: "panel", category: "Patch panel" }])
await make("virtual_assets", [{ name: "web", type: "vm", ip: "10.0.10.40", parent: "fw" }, { name: "dns", type: "container", parent: "fw" }, { name: "redis", type: "docker", ip: "10.0.10.41", parent: "web" }])
await make("ports", [{ device: "$hardware0", name: "1" }, { device: "$hardware1", name: "eth0", peer: "$ports0" }])
await make("vpn_links", [{ name: "tunnel", side_a: "web", side_b: "dns" }])
await make("map_zones", [{ name: "DMZ & <co>", color: "red", x: -30, y: 12.5, w: 400, h: 10 }])
await make("deployments", [{ name: "blog", status: "running" }])
for (const p of ["/api/ipam/report", "/api/ipam/topology", "/api/overview", "/api/tasks", "/api/events"]) await both("owner", "GET", p)
for (let i = 0; i < 9; i++) for (const p of ["subnet", "next"]) await both("owner", "GET", `/api/ipam/${p}/$subnets${i}`)
for (const c of ["10.0.0.7/22", "10.0.0.0/31", "10.0.0.1/32", "2001:db8::/56", "0.0.0.0/0", "10.0.0.0", ""]) await both("owner", "GET", `/api/ipam/calc?cidr=${encodeURIComponent(c)}`)
for (const [from, destination] of [["nextcloud", "k3s"], ["nextcloud", "10.0.10.21"], ["10.0.10.20", "8.8.8.8"], ["nextcloud", "10.0.10.99"], ["nextcloud", "10.0.10.255"], ["nobody", "k3s"], ["k3s", "FW"], ["lost", "nextcloud"], ["k3s", "2001:db8::5"], ["typo", "fw"], ["a", "b"]]) await both("owner", "POST", "/api/ipam/simulate", { from, destination })
await both("guest", "POST", "/api/ipam/simulate", { from: "k3s", destination: "fw" })
await both("guest", "POST", "/api/ipam/scan/$subnets1")
for (const i of [0, 5, 7]) await both("owner", "POST", `/api/ipam/scan/$subnets${i}`)
for (const when of ["first", "again"]) await both("owner", "POST", "/api/map/import")
for (const c of ["map_nodes", "map_links"]) await both("owner", "GET", `/api/c/${c}`)
for (const f of ["svg", "dot", "mermaid", "drawio", "json", "pdf"]) await both("owner", "GET", `/api/map/export/${f}`)
for (const p of ["overview", "nothing", "power_series/24h", "power_series/a.b"]) await both("owner", "GET", `/api/monitor/${p}`)
for (const who of ["owner", "guest"]) {
  await both(who, "PUT", "/api/settings/reminders", { warranty_days: 30 })
  for (const k of ["reminders", "link", "session_secret", "costs"]) await both(who, "GET", `/api/settings/${k}`)
}

// Tasks, events, shares, files and DNS checks.
await make("dns_records", [{ name: "localhost", type: "A", value: "127.0.0.1" }, { name: "nas.invalid", type: "A", value: "10.0.10.21" }, { name: "x.invalid", type: "TXT", value: "v" }, { name: "bad.invalid", type: "AAAA", value: "nope" }])
for (const [i, b] of [{ title: "Order disks", tags: " web, ,urgent ", due: "2026-12-24 00:00:00.000Z" }, { title: "Call", kind: "event", due: "2026-12-24 10:00:00.000Z" }, { title: "Old", done: true }, { title: "Off", status: "cancelled" }].entries()) await both("owner", "POST", "/api/tasks", b, { keep: { ["task" + i]: "id" } })
await both("owner", "POST", "/api/tasks", { title: "x", status: "nonsense" })
await both("owner", "POST", "/api/tasks", { title: "" }, { textMayDiffer: true })
await both("guest", "POST", "/api/tasks", { title: "x" })
await both("owner", "PATCH", "/api/tasks/$task0", { title: "Order disks", status: "doing" })
await both("owner", "PATCH", "/api/tasks/nothere", { title: "x" })
await both("owner", "DELETE", "/api/tasks/$task3")
for (const p of ["/api/tasks", "/api/events", "/api/overview"]) await both("owner", "GET", p)
await both("owner", "POST", "/api/sync")
await both("owner", "POST", "/api/dns/check")
for (const b of [{ coll: "hardware", record: "$hardware0", label: "x", days: 2 }, { coll: "virtual_assets", record: "$virtual_assets0" }, { coll: "map" }, { coll: "users", record: "$hardware0" }, { coll: "hardware", record: "nothere" }, { coll: "map", days: 9999 }]) {
  await both("owner", "POST", "/api/shares", b, { keep: { share: "token" } })
  await both("nobody", "GET", "/api/public/$share")
}
await both("guest", "POST", "/api/shares", { coll: "map" })
await both("owner", "GET", "/api/c/shares")
for (const [kind, name] of [["text/html", "facture%20n%C2%B01.html"], ["image/png", "..%2Fphoto%22.png"], ["image/svg+xml", "logo.svg"]]) {
  await both("owner", "POST", "/api/attachments/hardware/$hardware0", "<b>", { headers: { "content-type": kind, "x-file-name": name }, keep: { file: "id" } })
  for (const q of ["", "?download=true"]) await both("owner", "GET", "/api/attachments/$file" + q)
  await both("nobody", "GET", "/api/attachments/$file")
}
await both("guest", "POST", "/api/attachments/hardware/$hardware0", "x")
await both("owner", "POST", "/api/attachments/users/$hardware0", "x")
await both("owner", "GET", "/api/attachments/nothere")
await both("owner", "GET", "/api/qr?text=")

// Passwords, changes to accounts, and the end.
await both("owner", "POST", "/api/auth/password", { current: "wrong", password: pass + "2" })
await both("owner", "PATCH", "/api/accounts/$guest", { password: pass + "3" })
await both("owner", "DELETE", "/api/accounts/$guest")
await both("guest", "GET", "/api/c/hardware")
for (let i = 0; i < 6; i++) await both("nobody", "POST", "/api/auth/login", { email: "ghost@nyx.lan", password: "wrong" })
await both("owner", "DELETE", "/api/c/hardware/$hw")
await both("owner", "DELETE", "/api/c/hardware/$hw", undefined, { textMayDiffer: true })
await new Promise((r) => setTimeout(r, 500)) // the audit log is written after the answers
await both("owner", "GET", "/api/audit")
await both("owner", "GET", "/api/audit?page=2")
await both("owner", "POST", "/api/auth/logout")
await both("owner", "GET", "/api/auth/status")

console.log(`${asked} requests, ${differ} differ`)
process.exit(differ ? 1 : 0)
