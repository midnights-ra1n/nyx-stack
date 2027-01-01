import { useSyncExternalStore } from "react"
import { api } from "./lib"
import { themeVars } from "./theme"

/**
 * How the interface looks. Two layers over the defaults: what an administrator shares from the
 * server with every device, and what this device chose, which wins. Each server has its own,
 * as their menus differ.
 */
export interface Look {
  /** A theme of `theme.ts`, or `auto` to follow the device. */
  theme: string
  /** A key of `ACCENTS`, empty for the theme's own. */
  accent: string
  /** Size of text and controls, in percent. */
  size: number
  compact: boolean
  /** No animation, whatever the device asks for. */
  still: boolean
  /** The page shown when the interface is opened. */
  start: string
  /** Menu entries left out. Their pages stay within reach of Go to. */
  hidden: string[]
  /** Menu entries in the order wanted, each within its group; those not named come after. */
  order: string[]
  /** Tabs of the phone's bar, empty for the server's choice. */
  tabs: string[]
  /** Name of this install, under the logo. Shared only. */
  name: string
}

export const DEFAULT: Look = { theme: "nyx", accent: "", size: 100, compact: false, still: false, start: "/", hidden: [], order: [], tabs: [], name: "" }
export const THEMES = ["nyx", "graphite", "black", "light", "auto"]
export const SIZES = [90, 100, 110, 125]
export const MAX_TABS = 4
/** One colour for dark themes, one for light ones: each reads as text on its surfaces. */
export const ACCENTS: Record<string, { dark: string; light: string }> = {
  blue: { dark: "#7fb2f5", light: "#2867b2" },
  teal: { dark: "#74d3cf", light: "#14716d" },
  green: { dark: "#7fd6a0", light: "#1d7657" },
  violet: { dark: "#b9aefc", light: "#6a55c2" },
  pink: { dark: "#f7a3c6", light: "#a8386f" },
}

/** Keeps what is understood: a look may come from another version, or from a hand-made call. */
export function clean(raw: unknown): Partial<Look> {
  if (!raw || typeof raw !== "object") return {}
  const r = raw as Record<string, unknown>, out: Partial<Look> = {}
  const paths = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.startsWith("/")))].slice(0, 50) : undefined)
  if (THEMES.includes(r.theme as string)) out.theme = r.theme as string
  if (r.accent === "" || (typeof r.accent === "string" && Object.hasOwn(ACCENTS, r.accent))) out.accent = r.accent as string
  if (SIZES.includes(r.size as number)) out.size = r.size as number
  if (typeof r.compact === "boolean") out.compact = r.compact
  if (typeof r.still === "boolean") out.still = r.still
  if (typeof r.start === "string" && /^\/(?!\/)/.test(r.start)) out.start = r.start
  for (const k of ["hidden", "order", "tabs"] as const) { const v = paths(r[k]); if (v) out[k] = v }
  if (out.tabs) out.tabs = out.tabs.slice(0, MAX_TABS)
  if (typeof r.name === "string") out.name = r.name.trim().slice(0, 40)
  return out
}

const DEVICE = "nyx.look", SHARED = "nyx.look.shared"
const kept = (key: string) => { try { return clean(JSON.parse(localStorage.getItem(key) ?? "null")) } catch { return {} } }
const keep = (key: string, v: Partial<Look>) => { try { Object.keys(v).length ? localStorage.setItem(key, JSON.stringify(v)) : localStorage.removeItem(key) } catch { /* private mode: this visit only */ } }

// The shared look is kept too, so that a page opens in its colours before the server answers.
let device = kept(DEVICE), shared = kept(SHARED)
export const resolve = (shared: Partial<Look>, device: Partial<Look>): Look => ({ ...DEFAULT, ...shared, ...device, name: shared.name ?? "" })
let look = resolve(shared, device)
const listeners = new Set<() => void>()
const changed = () => { look = resolve(shared, device); applyLook(); listeners.forEach((l) => l()) }

export const useLook = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => look)
/** Whether this device has choices of its own. */
export const ownLook = () => Object.keys(device).length > 0

export function setLook(part: Partial<Look>) {
  device = { ...device, ...part }
  keep(DEVICE, device)
  changed()
}

/** Back to the shared look on this device. */
export function resetLook() {
  device = {}
  keep(DEVICE, device)
  changed()
}

function take(v: unknown) {
  const next = clean(v)
  if (JSON.stringify(next) === JSON.stringify(shared)) return
  shared = next
  keep(SHARED, shared)
  changed()
}

/** Reads the shared look again. A server too old to have one leaves things as they are. */
export const loadLook = () => api("/api/interface").then(take, () => {})

/** Gives what this device shows to every device that has not chosen otherwise. */
export async function shareLook(part: Partial<Look>) {
  const next = clean({ ...shared, ...part })
  await api("/api/interface", { method: "PUT", body: next })
  take(next)
}

const systemLight = () => matchMedia("(prefers-color-scheme: light)")
const themeOf = (l: Look) => (l.theme === "auto" ? (systemLight().matches ? "light" : "nyx") : l.theme)

/** The CSS variables of a look. Charts keep their colours: an accent close to one would hide it. */
export function lookVars(theme: string, accent: string): Record<string, string> {
  const { "--color-s1": _, ...vars } = themeVars(theme, ACCENTS[accent]?.[theme === "light" ? "light" : "dark"] ?? "") as Record<string, string>
  const plain = themeVars(theme, "") as Record<string, string>
  return plain["--color-s1"] ? { ...vars, "--color-s1": plain["--color-s1"] } : vars
}

let set: string[] = []
/** Writes the look on the page. Only from the app: a status page has a theme of its own. */
export function applyLook() {
  if (!globalThis.document || !active) return
  const root = document.documentElement, vars = lookVars(themeOf(look), look.accent)
  set.forEach((k) => root.style.removeProperty(k))
  set = Object.keys(vars).filter((k) => k.startsWith("--"))
  set.forEach((k) => root.style.setProperty(k, vars[k]))
  root.style.colorScheme = vars.colorScheme
  root.style.fontSize = look.size === 100 ? "" : `${look.size}%`
  root.toggleAttribute("data-sized", look.size !== 100)
  root.toggleAttribute("data-compact", look.compact)
  root.toggleAttribute("data-still", look.still)
  document.querySelector("meta[name=theme-color]")?.setAttribute("content", getComputedStyle(root).getPropertyValue("--color-sidebar").trim())
}

let active = false
/** Called once by the app, before it draws. */
export function startLook() {
  if (active) return
  active = true
  applyLook()
  systemLight().addEventListener("change", changed)
  // Another tab of the same server changed it.
  addEventListener("storage", (e) => { if (e.key === DEVICE || e.key === SHARED) { device = kept(DEVICE); shared = kept(SHARED); changed() } })
}

interface Entry { to: string }
/** The menu as this look wants it: entries in their order, without the hidden ones. */
export function arrange<I extends Entry, G extends { items: I[] }>(groups: G[], look: Pick<Look, "hidden" | "order">): G[] {
  const rank = (i: I) => { const at = look.order.indexOf(i.to); return at < 0 ? look.order.length : at }
  return groups.map((g) => ({ ...g, items: g.items.filter((i) => i.to === "/" || !look.hidden.includes(i.to)).sort((a, b) => rank(a) - rank(b)) })).filter((g) => g.items.length)
}

/** The phone's tabs: those chosen that this server has, else its own. */
export function phoneTabs(chosen: string[], known: string[], standard: string[]) {
  const ok = chosen.filter((t) => known.includes(t))
  return ok.length ? ok : standard
}
