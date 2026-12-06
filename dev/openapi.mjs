#!/usr/bin/env node
// Builds docs/openapi.json from the tables of docs/api.md, which stay the one place the API
// is described. The servers serve the result at /api/openapi.json.
//   node dev/openapi.mjs           write it
//   node dev/openapi.mjs --check   fail when it is out of date (CI)
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const md = readFileSync(new URL("docs/api.md", root), "utf8")
const version = readFileSync(new URL("Cargo.toml", root), "utf8").match(/^version = "([^"]+)"/m)?.[1] ?? "0.0.0"
const out = new URL("docs/openapi.json", root)

const TAGS = { "Both servers": "Both servers", Monitor: "Monitor", Manager: "Manager" }

/** Who may call: the security of the operation, and a word for its description. */
const ACCESS = {
  Public: [],
  Session: [{ session: [] }, { apiToken: [] }],
  Browser: [{ session: [] }],
  Link: [{ linkToken: [] }],
}

const plain = (s) => s.replace(/`([^`]*)`/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\\\|/g, "|").trim()

/** `/a/b/start`, `/finish` → /a/b/start and /a/b/finish; queries are dropped. */
function paths(cell) {
  const all = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].split("?")[0])
  return all.map((p, i) => (i > 0 && p.split("/").length === 2 && all[0].split("/").length > 3 ? all[0].replace(/\/[^/]+$/, p) : p))
}

/** Splits a table row on its pipes, but not on `\|` inside a cell. */
const cells = (line) => line.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim())

export function build(text) {
  const spec = {
    openapi: "3.1.0",
    info: {
      title: "Nyx API",
      version,
      description: "The HTTP API of the Nyx monitor (port 8081) and manager (port 8082). Generated from docs/api.md: see it for the details, and docs/security.md for the tokens.\n\nAnswers are JSON; errors are `{\"error\": \"message\"}`. Not versioned yet: expect changes before 2.0.",
    },
    servers: [{ url: "http://localhost:8081", description: "Monitor" }, { url: "http://localhost:8082", description: "Manager" }],
    tags: Object.values(TAGS).map((name) => ({ name })),
    components: {
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "nyx_session_…", description: "Set by POST /api/auth/login. Its name ends with 8 characters that depend on the install." },
        apiToken: { type: "http", scheme: "bearer", description: "A personal API token (`nyx_…`) from Settings → Security. Read-only tokens may only GET; no token reaches the operations marked Browser." },
        linkToken: { type: "http", scheme: "bearer", description: "The monitor's link token, given to the manager." },
      },
      schemas: { Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] } },
      responses: {
        Unauthorized: { description: "Not signed in, or an invalid or expired token", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        Forbidden: { description: "A read-only token on a write, or a token where only a browser session goes", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
    },
    paths: {},
  }
  let tag = null
  for (const line of text.split("\n")) {
    const h = line.match(/^## (.+)$/)
    if (h) { tag = TAGS[h[1].trim()] ?? null; continue }
    if (!tag || !line.startsWith("| ") || /^\| (Method|---)/.test(line)) continue
    const [methods, where, access, purpose] = cells(line)
    if (!purpose) continue
    for (const path of paths(where)) {
      for (const method of methods.split(",").map((m) => m.trim().toLowerCase())) {
        if (!/^(get|post|put|patch|delete)$/.test(method)) continue
        const params = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }))
        const security = ACCESS[access.split(",")[0].trim()]
        const op = {
          tags: [tag],
          summary: plain(purpose).split(/(?<=[a-z)])[.:] /)[0].slice(0, 120),
          description: `${plain(purpose)}\n\nAccess: ${plain(access)}.`,
          ...(params.length ? { parameters: params } : {}),
          ...(security ? { security } : {}),
          ...(["post", "put", "patch"].includes(method) ? { requestBody: { required: false, content: { "application/json": { schema: { type: "object" } } } } } : {}),
          responses: {
            200: { description: "OK" },
            ...(security?.length ? { 401: { $ref: "#/components/responses/Unauthorized" }, 403: { $ref: "#/components/responses/Forbidden" } } : {}),
          },
        }
        spec.paths[path] ??= {}
        const same = spec.paths[path][method]
        // The monitor and the manager both have it, each with its own answer.
        if (same) {
          same.tags.push(tag)
          same.summary = `${same.tags[0]}: ${same.summary} · ${tag}: ${op.summary}`.slice(0, 200)
          same.description = `${same.tags[0]}: ${same.description}\n\n${tag}: ${op.description}`
        } else spec.paths[path][method] = op
      }
    }
  }
  return JSON.stringify(spec, null, 2) + "\n"
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const next = build(md)
  if (process.argv.includes("--check")) {
    let now = ""
    try { now = readFileSync(out, "utf8") } catch {}
    if (now !== next) { console.error("docs/openapi.json is out of date: run node dev/openapi.mjs"); process.exit(1) }
    console.log("docs/openapi.json is up to date")
  } else {
    writeFileSync(out, next)
    console.log(`docs/openapi.json: ${Object.keys(JSON.parse(next).paths).length} paths`)
  }
}
