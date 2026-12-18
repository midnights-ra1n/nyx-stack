import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { lang, t } from "./i18n"
import { relayFetch, relayKey } from "./relay"
import type { Bytes } from "./envelope"

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

type Init = { method?: string; headers?: Record<string, string>; body?: string | Bytes }
let transport: ((path: string, init: Init) => Promise<Response>) | undefined
/** Sends this page's requests another way: the desktop app's home reads its servers through the app. */
export const setTransport = (t: typeof transport) => { transport = t }
/** Where each server's API starts, for a page that reads both. Empty on a server's own pages. */
export const servers = { monitor: "", manager: "" }

/** `fetch`, or the sealed one when this page came through the Cloudflare relay. */
const send = (path: string, init: Init = {}) => (transport ? transport(path, init) : relayKey() ? relayFetch(path, init) : fetch(path, init as RequestInit))

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await send(path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: opts.body === undefined ? opts.headers : { "content-type": "application/json", ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const text = await res.text()
  // An error the framework answers itself (a body it cannot read) is plain text, not JSON.
  if (!res.ok) throw new ApiError(res.status, (() => { try { return JSON.parse(text).error } catch { return text } })() || res.statusText)
  return text ? JSON.parse(text) : (null as T)
}

/** Saves what `path` answers as a file. A plain link cannot go through the relay. */
export async function download(path: string) {
  const res = await send(path)
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? res.statusText)
  const name = res.headers.get("content-disposition")?.match(/filename="?([^";]+)/)?.[1] ?? path.split(/[/?]/).filter(Boolean).pop() ?? "download"
  const a = document.createElement("a")
  a.href = URL.createObjectURL(await res.blob())
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/**
 * Through the relay, a file travels in one sealed WebSocket message, held whole in memory
 * by the browser, the Worker and the server: kept well under the 32 MiB a Cloudflare
 * WebSocket message may hold.
 */
export const RELAY_FILE_MAX = 20 << 20

/** Sends one file as the request body, its name in a header. */
export async function upload<T = any>(path: string, file: File): Promise<T> {
  if (relayKey() && file.size > RELAY_FILE_MAX) throw new ApiError(413, t("Through the relay, files up to {n} MB: open the server's own address for {name}.", { n: RELAY_FILE_MAX >> 20, name: file.name }))
  const headers = { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }
  const res = relayKey() ? await relayFetch(path, { method: "POST", headers, body: new Uint8Array(await file.arrayBuffer()) }) : await fetch(path, { method: "POST", headers, body: file })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText)
  return data
}

/** An address an <img> can load: the path itself, or through the relay, a copy fetched sealed. */
export function useFileUrl(path: string | null): string | undefined {
  const relayed = !!path && !!relayKey()
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!relayed) return
    let made = "", live = true
    send(path).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && live) setUrl(made = URL.createObjectURL(b)) }).catch(() => {})
    return () => { live = false; if (made) URL.revokeObjectURL(made) }
  }, [path, relayed])
  return relayed ? url : path ?? undefined
}

/** Opens a file in a new tab; through the relay, a copy fetched sealed. */
export async function openFile(path: string) {
  if (!relayKey()) { window.open(path, "_blank", "noreferrer"); return }
  // Opened before the wait, or the browser takes it for a pop-up.
  const tab = window.open("", "_blank")
  const res = await send(path)
  if (!res.ok) { tab?.close(); throw new ApiError(res.status, res.statusText) }
  const url = URL.createObjectURL(await res.blob())
  if (tab) tab.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** The logo of this app: each page names its own in index.html. */
export const markUrl = () => document.querySelector("link[rel=icon]")?.getAttribute("href") ?? "/nyx-mark.svg"

export const REFRESH: [number, string][] = [[5000, "5 s"], [15000, "15 s"], [30000, "30 s"], [60000, "1 min"], [0, t("Off")]]

// Global auto-refresh, set by the control bar. 0 turns it off.
let refreshMs = Number(globalThis.localStorage?.getItem("nyx.refresh") ?? 15000)
const listeners = new Set<() => void>()
export const setRefresh = (ms: number) => {
  refreshMs = ms
  localStorage.setItem("nyx.refresh", String(ms))
  listeners.forEach((l) => l())
}
export const useRefresh = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => refreshMs)

/** Fired when the session expired, so the shell can show the login screen. */
export const AUTH_LOST = "nyx:auth-lost"

/**
 * Fetch `path` and keep it fresh. Costs nothing in the background: polling stops
 * while the tab is hidden, and the old data stays on screen until the fresh data
 * arrives when the user comes back, the network returns or the device wakes up.
 */
export function useApi<T = any>(path: string | null, opts: { poll?: boolean; every?: number } = {}) {
  return useLoad<T>(path, () => api<T>(path!), opts)
}

const inflight = new Map<string, Promise<unknown>>()
/** A GET that callers asking for the same path at the same time share. Its answer must not be changed. */
export function sharedGet<T = any>(path: string): Promise<T> {
  let p = inflight.get(path)
  if (!p) {
    p = api<T>(path).finally(() => inflight.delete(path))
    inflight.set(path, p)
  }
  return p as Promise<T>
}

/** `useApi` for anything that loads: `key` names what `load` fetches, and a new key loads again. */
/** `every` (ms) polls at its own pace, whatever the page's refresh setting. */
export function useLoad<T = any>(path: string | null, load: () => Promise<T>, opts: { poll?: boolean; every?: number } = {}) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  // The HTTP status of the last error: 501 is a part of Nyx too old for what was asked.
  const [status, setStatus] = useState<number>()
  const [updated, setUpdated] = useState<Date>()
  const refresh = useRefresh()
  const ms = opts.every ?? refresh
  const live = useRef(path)
  live.current = path
  const loader = useRef(load)
  loader.current = load

  const reload = useCallback(async () => {
    if (!path) return
    try {
      const d = await loader.current()
      if (live.current === path) { setData(d); setError(undefined); setStatus(undefined); setUpdated(new Date()) }
    } catch (e) {
      if (live.current === path) { setError((e as Error).message); setStatus(e instanceof ApiError ? e.status : undefined) }
      if (e instanceof ApiError && e.status === 401) dispatchEvent(new Event(AUTH_LOST))
    }
  }, [path])

  useEffect(() => { reload() }, [reload])
  useEffect(() => {
    if (opts.poll === false || !ms) return
    const id = setInterval(() => { if (!document.hidden) reload() }, ms)
    return () => clearInterval(id)
  }, [reload, ms, opts.poll])
  useEffect(() => {
    if (opts.poll === false) return
    const wake = () => { if (!document.hidden) reload() }
    document.addEventListener("visibilitychange", wake)
    addEventListener("online", wake)
    addEventListener("pageshow", wake) // restored from the back/forward cache
    return () => {
      document.removeEventListener("visibilitychange", wake)
      removeEventListener("online", wake)
      removeEventListener("pageshow", wake)
    }
  }, [reload, opts.poll])

  return { data, error, status, reload, updated }
}

/** Whether `version` is newer than `than`, by release number only: a 1.4.1 beta counts as 1.4.1. */
export function newerThan(version: string, than: string) {
  const n = (v: string) => (v.match(/\d+/g) ?? []).slice(0, 3).map(Number)
  const a = n(version), b = n(than)
  if (!a.length) return false
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

/** An answer the manager could not get because the linked monitor runs an older version. */
export const MONITOR_TOO_OLD = 501
export const OLD_MONITOR = "The linked monitor runs an older version than this manager and cannot give this yet: update the monitor."
/** Why an answer from the monitor is missing, when the monitor is too old to give it. */
export const tooOld = (...qs: { status?: number }[]) => (qs.some((q) => q.status === MONITOR_TOO_OLD) ? OLD_MONITOR : undefined)

const onConnectivity = (l: () => void) => {
  addEventListener("online", l); addEventListener("offline", l)
  return () => { removeEventListener("online", l); removeEventListener("offline", l) }
}
export const useOnline = () => useSyncExternalStore(onConnectivity, () => navigator.onLine)

export function useMedia(query: string) {
  return useSyncExternalStore(
    (l) => { const m = matchMedia(query); m.addEventListener("change", l); return () => m.removeEventListener("change", l) },
    () => matchMedia(query).matches,
  )
}

/** State mirrored in localStorage. */
export function useStored<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? initial } catch { return initial }
  })
  // Stable, so an effect that depends on it is not restarted on every render.
  const store = useCallback((v: T) => { set(v); localStorage.setItem(key, JSON.stringify(v)) }, [key])
  return [value, store] as const
}

/** A number as the language writes it ("0,3" in French), with up to `digits` decimals and at least `min`. */
const num = (v: number, digits = 1, min = digits) => v.toLocaleString(lang, { minimumFractionDigits: min, maximumFractionDigits: digits })
// French writes octets: Mio, Gio.
const BYTES = lang === "fr" ? ["o", "Kio", "Mio", "Gio", "Tio", "Pio"] : ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]

const units = (v: number, base: number, names: string[]) => {
  let i = 0
  while (v >= base && i < names.length - 1) { v /= base; i++ }
  return `${num(v, v >= 100 || i === 0 ? 0 : 1)} ${names[i]}`
}

export const fmt = {
  num,
  pct: (v?: number | null) => (v == null ? "—" : `${num(v, v < 10 ? 1 : 0)} %`),
  bytes: (v?: number | null) => (v == null ? "—" : units(v, 1024, BYTES)),
  bps: (v?: number | null) => (v == null ? "—" : `${units(v, 1024, BYTES.slice(0, 4))}/s`),
  temp: (v?: number | null) => (v == null ? "—" : `${num(v, 0)} °C`),
  uptime(s?: number | null) {
    if (s == null) return "—"
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
    return d ? `${d} ${t("d")} ${h} h` : h ? `${h} h ${m} min` : `${m} min`
  },
  ago(at?: string | number | null) {
    if (!at) return "—"
    const ms = typeof at === "number" ? at * 1000 : Date.parse(at.replace(" ", "T"))
    if (Number.isNaN(ms)) return "—"
    const s = Math.max(0, (Date.now() - ms) / 1000)
    if (s < 60) return t("just now")
    if (s < 3600) return t("{n} min ago", { n: Math.floor(s / 60) })
    if (s < 86400) return t("{n} h ago", { n: Math.floor(s / 3600) })
    return t("{n} d ago", { n: Math.floor(s / 86400) })
  },
  date: (t?: string | null) => (t ? new Date(t.replace(" ", "T")).toLocaleDateString(lang) : "—"),
  time: (d?: Date) => d?.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) ?? "—",
}

export type Level = "ok" | "warn" | "crit" | "info" | "off"
export const levelOf = (v: number | null | undefined, warn = 75, crit = 90): Level =>
  v == null ? "off" : v >= crit ? "crit" : v >= warn ? "warn" : "ok"
/** The levels of one measure, from the settings' thresholds or a host's own. */
export type Measure = "cpu" | "mem" | "swap" | "disk" | "temp"
const LEVELS: Record<Measure, [number, number]> = { cpu: [85, 95], mem: [85, 95], swap: [60, 85], disk: [80, 90], temp: [80, 90] }
export const limits = (th: any, m: Measure) => ({ warn: th?.[`${m}_warn`] ?? LEVELS[m][0], crit: th?.[`${m}_crit`] ?? LEVELS[m][1] })
export const levelText: Record<Level, string> = { ok: "text-ok", warn: "text-warn", crit: "text-crit", info: "text-info", off: "text-off" }
export const levelBg: Record<Level, string> = { ok: "bg-ok", warn: "bg-warn", crit: "bg-crit", info: "bg-info", off: "bg-off" }
export const levelSoft: Record<Level, string> = { ok: "bg-ok-soft", warn: "bg-warn-soft", crit: "bg-crit-soft", info: "bg-info-soft", off: "bg-off-soft" }

const isBlank = (v: unknown) => v == null || v === ""

/** Natural order, so that `srv-10` follows `srv-9`. Rows without a value stay last either way. */
export function sortRows<T>(rows: T[], value: (r: T) => unknown, desc = false) {
  const filled = rows.filter((r) => !isBlank(value(r))).sort((a, b) => String(value(a)).localeCompare(String(value(b)), undefined, { numeric: true, sensitivity: "base" }))
  return [...(desc ? filled.reverse() : filled), ...rows.filter((r) => isBlank(value(r)))]
}

/** A date PocketBase stores, in the past of today. */
export const isOverdue = (date?: string | null) => !!date && Date.parse(date.replace(" ", "T")) < new Date().setHours(0, 0, 0, 0)

/** The sample of each series nearest to time `t`. */
export const samplesAt = <S extends { values: { t: number; v: number }[] }>(series: S[], t: number) =>
  series.map((s) => ({ series: s, point: s.values.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)) }))
