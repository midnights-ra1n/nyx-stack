/**
 * Package sources as a list of repositories, whatever file format holds them: one-line `deb`
 * lines (Debian 12 and older), deb822 stanzas (Debian 13), with or without the mirror lists of
 * Debian's cloud images, and dnf's `.repo` sections. Every change gives back only the files it
 * touches, and leaves the rest of them as it was.
 */
export interface RepoFile { path: string; content: string }
type Format = "line" | "deb822" | "dnf"
export interface Repo {
  path: string
  /** Its place among the blocks of the file. */
  at: number
  format: Format
  enabled: boolean
  /** `deb`, `deb-src` or both. */
  types: string[]
  uris: string[]
  suites: string[]
  comps: string[]
  /** The signing key it names: a path, or the key itself. */
  key: string
  /** The options of a one-line source, brackets included. */
  options: string
  name: string
}

const formatOf = (path: string): Format => (path.endsWith(".sources") ? "deb822" : path.endsWith(".repo") ? "dnf" : "line")
const MIRRORS = "/etc/apt/mirrors/"
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean)
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "")

/** Blocks at even places, what separates them at odd ones: joined, they are the file again. */
const blocksOf = (f: RepoFile) => f.content.split({ line: /(\n)/, deb822: /(\n(?:[ \t]*\n)+)/, dnf: /(\n(?=[ \t]*\[))/ }[formatOf(f.path)])

const LINE = /^(\s*#[#\s]*)?\s*(deb|deb-src)\s+(\[[^\]]*\]\s+)?([a-z][a-z+]*:\/\/?\S+)\s+([^\s#]+)([^#]*)/
const field = (stanza: string, key: string) => stanza.match(new RegExp(`^${key}:[ \\t]*(.*(?:\\n[ \\t]+.*)*)`, "im"))?.[1].trim() ?? ""
const ini = (section: string, key: string) => section.match(new RegExp(`^${key}[ \\t]*=[ \\t]*(.*)$`, "im"))?.[1].trim() ?? ""
const host = (uri: string) => uri.match(/^[a-z+]+:\/\/([^/]+)/)?.[1] ?? uri

function read(format: Format, block: string, path: string): Omit<Repo, "path" | "at"> | null {
  if (format === "line") {
    const m = block.match(LINE)
    if (!m) return null
    const file = base(path)
    return { format, enabled: !m[1], types: [m[2]], uris: [m[4]], suites: [m[5]], comps: words(m[6]), options: (m[3] ?? "").trim(), key: m[3]?.match(/signed-by=([^\s\]]+)/)?.[1] ?? "", name: file === "sources" ? host(m[4]) : file }
  }
  if (format === "deb822") {
    const uris = words(field(block, "URIs"))
    if (!uris.length) return null
    return { format, enabled: !/^(no|false|off|0|without|disable)$/i.test(field(block, "Enabled")), types: words(field(block, "Types")), uris, suites: words(field(block, "Suites")), comps: words(field(block, "Components")), key: field(block, "Signed-By"), options: "", name: field(block, "X-Repolib-Name") || base(path) }
  }
  const id = block.match(/^\s*\[([^\]]+)\]/m)?.[1]
  if (!id || id === "main") return null
  return { format, enabled: !/^(0|no|false|off)$/i.test(ini(block, "enabled")), types: [], uris: words(ini(block, "baseurl") || ini(block, "metalink") || ini(block, "mirrorlist")), suites: [], comps: [], key: ini(block, "gpgkey"), options: "", name: ini(block, "name") || id }
}

/** Every repository of the host, switched off ones included, in the order of the files. */
export const reposOf = (files: RepoFile[]): Repo[] => files.filter((f) => !f.path.startsWith(MIRRORS)).flatMap((f) => blocksOf(f).flatMap((b, at) => {
  const r = at % 2 ? null : read(formatOf(f.path), b, f.path)
  return r ? [{ ...r, path: f.path, at }] : []
}))

type Change = Partial<Pick<Repo, "enabled" | "types" | "uris" | "suites" | "comps">>

const line = (r: Repo) => `${r.enabled ? "" : "# "}${r.types[0]} ${r.options ? `${r.options} ` : ""}${r.uris[0]} ${r.suites[0]}${r.comps.length ? ` ${r.comps.join(" ")}` : ""}`

/** One block with a change made, its comments and other fields untouched. */
function edited(block: string, r: Repo, c: Change): string {
  // A one-line source holds one suite: several make as many lines.
  if (r.format === "line") return (c.suites ?? r.suites).map((s) => line({ ...r, ...c, suites: [s] })).join("\n")
  // A function, as a `$` in a value would otherwise be read as a pattern.
  const set = (text: string, key: string, value: string, re: RegExp, sep: string) =>
    re.test(text) ? text.replace(re, (_, k: string) => k + value) : text.replace(/\n*$/, (end) => `\n${key}${sep}${value}${end}`)
  if (r.format === "dnf") return c.enabled == null ? block : set(block, "enabled", c.enabled ? "1" : "0", /^(enabled[ \t]*=[ \t]*).*$/im, "=")
  const put = (text: string, key: string, value: string) => set(text, key, value, new RegExp(`^(${key}:[ \\t]*).*(?:\\n[ \\t]+.*)*`, "im"), ": ")
  let out = block
  if (c.enabled != null) out = put(out, "Enabled", c.enabled ? "yes" : "no")
  if (c.types) out = put(out, "Types", c.types.join(" "))
  if (c.uris) out = put(out, "URIs", c.uris.join(" "))
  if (c.suites) out = put(out, "Suites", c.suites.join(" "))
  if (c.comps && (c.comps.length || r.comps.length)) out = c.comps.length ? put(out, "Components", c.comps.join(" ")) : out.replace(/^Components:.*\n?/im, "")
  return out
}

/** The files with one block rewritten; an empty one is taken out, and a file left with nothing is emptied, which deletes it. */
function withBlock(files: RepoFile[], r: Repo, text: string): RepoFile[] {
  return files.map((f) => {
    if (f.path !== r.path) return f
    const b = blocksOf(f)
    if (text) b[r.at] = text
    else b.splice(r.at, 2)
    const content = b.join("")
    return { ...f, content: content.trim() ? content : "" }
  })
}

const blockOf = (files: RepoFile[], r: Repo) => blocksOf(files.find((f) => f.path === r.path)!)[r.at]
export const changeRepo = (files: RepoFile[], r: Repo, c: Change) => withBlock(files, r, edited(blockOf(files, r), r, c))
export const removeRepo = (files: RepoFile[], r: Repo) => withBlock(files, r, "")
const addAfter = (files: RepoFile[], r: Repo, text: string) => withBlock(files, r, blockOf(files, r).replace(/\n*$/, (end) => (r.format === "line" ? "\n" : "\n\n") + text + end))
/** What to send to the agent: the files that are no longer as they were, new ones included. */
export const changedFiles = (before: RepoFile[], after: RepoFile[]) => after.filter((f) => f.content !== before.find((b) => b.path === f.path)?.content)

// ---- The distribution's own repositories, set as a whole ----

interface Distro { name: string; path: RegExp; hosts: RegExp; keyring: RegExp; comps: string[]; security: string }
const DISTROS: Distro[] = [
  { name: "Debian", path: /\/debian(-security)?\/?$/, hosts: /(^|\.)debian\.org$/, keyring: /debian-archive/, comps: ["contrib", "non-free", "non-free-firmware"], security: "security.debian.org/debian-security" },
  { name: "Ubuntu", path: /\/ubuntu(-ports)?\/?$/, hosts: /(^|\.)ubuntu\.com$/, keyring: /ubuntu-archive/, comps: ["restricted", "universe", "multiverse"], security: "security.ubuntu.com/ubuntu" },
]
const SUFFIX = /[-/](updates|backports|security|proposed|proposed-updates)(\/updates)?$/
const isSecurity = (r: Repo) => r.suites.length > 0 && r.suites.every((s) => /[-/]security$|\/updates$/.test(s))

/** Debian's cloud images point to a list of mirrors in a file of its own. */
const listOf = (uri: string) => uri.match(/^mirror\+file:(?:\/\/)?(\/.*)$/)?.[1]
const urlsIn = (text: string) => text.split("\n").map((l) => words(l.replace(/#.*/, ""))[0]).filter(Boolean)
const resolved = (files: RepoFile[], r: Repo) => r.uris.flatMap((u) => {
  const list = listOf(u)
  return list ? urlsIn(files.find((f) => f.path === list)?.content ?? "") : [u]
})

/**
 * Whether a repository is the distribution's. Third parties also publish `main` under a path
 * ending in `/debian` (Tailscale, Docker, Jellyfin): the signing key tells them apart, else the
 * server, else a mirror's usual `/debian` root or the updates it carries.
 */
function isOfficial(files: RepoFile[], all: Repo[], r: Repo, d: Distro): boolean {
  if (r.format === "dnf" || !r.comps.includes("main")) return false
  const urls = resolved(files, r)
  if (urls.length ? !urls.every((u) => d.path.test(u)) : !r.uris.some((u) => listOf(u)?.includes(d.name.toLowerCase()))) return false
  if (r.key) return d.keyring.test(r.key)
  return urls.every((u) => d.hosts.test(host(u)) || /^[a-z+]+:\/\/[^/]+\/(debian|ubuntu)(-security|-ports)?\/?$/.test(u)
    || all.some((o) => o.uris.includes(r.uris[0]) && o.suites.some((s) => s.endsWith("-updates"))))
}

/** What the form of the distribution shows, and sets. */
export interface System { distro: string; code: string; format: Format; scheme: string; mirror: string; comps: string[]; updates: boolean; backports: boolean; security: boolean; source: boolean }
export const extraComps = (distro: string) => DISTROS.find((d) => d.name === distro)!.comps

function official(files: RepoFile[]) {
  const all = reposOf(files)
  for (const d of DISTROS) {
    const mine = all.filter((r) => isOfficial(files, all, r, d))
    const main = mine.find((r) => r.enabled && r.types.includes("deb") && !isSecurity(r) && r.suites.some((s) => !SUFFIX.test(s)))
    if (main) return { d, mine, main, code: main.suites.find((s) => !SUFFIX.test(s))! }
  }
  return null
}

export function systemOf(files: RepoFile[]): System | null {
  const o = official(files)
  if (!o) return null
  const { d, mine, main, code } = o
  const on = mine.filter((r) => r.enabled)
  const [, scheme = "https", mirror = ""] = resolved(files, main)[0]?.match(/^(https?):\/\/(.*?)\/?$/) ?? []
  const has = (s: string) => on.some((r) => r.types.includes("deb") && r.suites.some((x) => x === `${code}-${s}` || x === `${code}/${s === "security" ? "updates" : s}`))
  return { distro: d.name, code, format: main.format, scheme, mirror, comps: d.comps.filter((c) => main.comps.includes(c)), updates: has("updates"), backports: has("backports"), security: has("security"), source: on.some((r) => r.types.includes("deb-src")) }
}

/** The repositories that are not the distribution's. */
export function othersOf(files: RepoFile[]): Repo[] {
  const mine = official(files)?.mine ?? []
  return reposOf(files).filter((r) => !mine.some((m) => m.path === r.path && m.at === r.at))
}

/** Applies what differs from the present state, one thing at a time: each step reads the files the last one left. */
export function setSystem(files: RepoFile[], next: System): RepoFile[] {
  const now = systemOf(files)
  if (!now) return files
  let out = files
  const each = (want: (r: Repo) => boolean, change: (r: Repo) => Change) => {
    // From the end, as a source split in several lines moves those after it.
    for (const r of official(out)!.mine.filter(want).reverse()) out = changeRepo(out, r, change(r))
  }

  const mirror = next.mirror.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "")
  if (mirror && (mirror !== now.mirror || next.scheme !== now.scheme)) {
    const { mine } = official(files)!
    const url = (r: Repo, u: string) => (isSecurity(r) ? u.replace(/^https?(?=:)/, next.scheme) : `${next.scheme}://${mirror}`)
    for (const r of [...mine].reverse()) {
      const list = out.find((f) => f.path === listOf(r.uris[0]))
      const urls = resolved(files, r)
      if (list && urls.length) out = out.map((f) => (f === list ? { ...f, content: [...new Set(urls.map((u) => url(r, u)))].join("\n") + "\n" } : f))
      else if (!listOf(r.uris[0]) || !isSecurity(r)) out = changeRepo(out, r, { uris: [...new Set(r.uris.map((u) => url(r, u)))] })
    }
  }

  const extras = extraComps(now.distro)
  for (const c of extras) {
    const on = next.comps.includes(c)
    if (on === now.comps.includes(c)) continue
    each((r) => r.comps.includes(c) !== on, (r) => ({ comps: on ? [...r.comps, c] : r.comps.filter((x) => x !== c) }))
  }

  for (const s of ["updates", "backports", "security"] as const) {
    if (next[s] === now[s]) continue
    const suite = `${now.code}-${s}`
    if (!next[s]) {
      each((r) => r.enabled && r.suites.includes(suite), (r) => (r.suites.length > 1 ? { suites: r.suites.filter((x) => x !== suite) } : { enabled: false }))
      continue
    }
    const { mine, main, d } = official(out)!
    if (mine.some((r) => !r.enabled && r.types.includes("deb") && r.suites.includes(suite))) each((r) => !r.enabled && r.types.includes("deb") && r.suites.includes(suite), () => ({ enabled: true }))
    else if (s !== "security" && main.format === "deb822") out = changeRepo(out, main, { suites: [...main.suites, suite] })
    else out = addAfter(out, main, edited(blockOf(out, main), main, { suites: [suite], ...(s === "security" && { uris: [`${next.scheme}://${d.security}`] }) }))
  }

  if (next.source !== now.source) {
    if (official(out)!.main.format === "deb822") {
      each((r) => r.enabled && r.types.includes("deb-src") !== next.source, (r) => ({ types: next.source ? [...r.types, "deb-src"] : r.types.filter((x) => x !== "deb-src") }))
    } else if (!next.source) each((r) => r.enabled && r.types.includes("deb-src"), () => ({ enabled: false }))
    else {
      for (const r of official(out)!.mine.filter((x) => x.enabled && x.types.includes("deb")).reverse()) {
        const twin = official(out)!.mine.find((x) => !x.enabled && x.types.includes("deb-src") && x.suites[0] === r.suites[0])
        out = twin ? changeRepo(out, twin, { enabled: true }) : addAfter(out, r, line({ ...r, types: ["deb-src"] }))
      }
    }
  }
  return out
}

// ---- A new repository ----

export interface NewRepo { name: string; uri: string; suites: string; comps: string; key: string }

/** Fills the form from the `deb …` line vendors document, also inside an `echo "…" | tee`. */
export function pasted(text: string): Partial<NewRepo> | null {
  const r = read("line", text.slice(Math.max(0, text.search(/\bdeb(-src)?\s/))).replace(/["'].*$/s, ""), "sources.list")
  return r && { uri: r.uris[0], suites: r.suites[0], comps: r.comps.join(" "), key: r.key }
}

/** A file of its own, in the deb822 format that Debian 12, 13 and Ubuntu all read. A key pasted as text goes inside, so that nothing else is needed on the host. */
export function newRepoFile(n: NewRepo): RepoFile {
  const key = n.key.trim()
  const signed = key.includes("BEGIN PGP") ? `\n${key.split("\n").map((l) => ` ${l.trim() || "."}`).join("\n")}` : ` ${key}`
  return {
    path: `/etc/apt/sources.list.d/${n.name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "")}.sources`,
    content: ["Types: deb", `URIs: ${words(n.uri).join(" ")}`, `Suites: ${words(n.suites).join(" ")}`, ...(n.comps.trim() ? [`Components: ${words(n.comps).join(" ")}`] : []), ...(key ? [`Signed-By:${signed}`] : [])].join("\n") + "\n",
  }
}
