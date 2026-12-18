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
const kind = (v) =>
  Array.isArray(v) ? v.map(kind)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, k === "id" && typeof x === "string" ? "<id>" : k === "shared_database" ? "<setup>" : kind(x)]))
  : typeof v !== "string" ? v
  : v.replace(/\d{4}-\d\d-\d\d[ T][\d:.]+Z/g, "<date>").replace(/nyx_[0-9a-f]{48}/g, "<token>").replace(/nyx_[0-9a-f]{4}….{4}/g, "<hint>").replace(/\b(?=[a-z0-9]*\d)[a-z0-9]{15}\b/g, "<id>")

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
  for (const [i, r] of [a, b].entries()) for (const [name, field] of Object.entries(keep ?? {})) vars[i][name] = r.json?.[field]
  const bad = []
  if (a.status !== b.status) bad.push(`status ${a.status} / ${b.status}`)
  if (a.cookie !== b.cookie) bad.push(`cookie ${a.cookie} / ${b.cookie}`)
  for (const h of HEADERS) if (path[1] !== "a" && a.headers.get(h) !== b.headers.get(h) || h[0] !== "c" && a.headers.get(h) !== b.headers.get(h)) bad.push(`${h}: ${a.headers.get(h)} / ${b.headers.get(h)}`)
  if (!(textMayDiffer && a.status >= 400) && !isDeepStrictEqual(kind(a.json), kind(b.json))) bad.push(`${JSON.stringify(kind(a.json))?.slice(0, 500)}\n    ${JSON.stringify(kind(b.json))?.slice(0, 500)}`)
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
