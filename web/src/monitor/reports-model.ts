import { t } from "../ui/i18n"

export interface Trouble { key: string; message: string; host: string; severity: string; seconds: number; start?: number; open?: boolean; times?: number }
export interface HostFigures { name: string; availability: number | null; cpu: number | null; mem: number | null; temp: number | null; disk: number | null; disk_change: number | null; rx: number | null; tx: number | null }
export interface ProbeFigures { name: string; type: string; availability: number | null; latency_ms: number | null }
/** The figures of one period, as `/api/reports` gives them. */
export interface Figures {
  hosts_availability: number | null
  probes_availability: number | null
  incidents: { count: number; crit: number; seconds: number; longest: Trouble[]; recurring: Trouble[] }
  kwh: number | null
  /** Bytes; `null`, as the means, for days whose samples are no longer kept. */
  rx: number | null
  tx: number | null
  hosts: Record<string, HostFigures>
  probes: Record<string, ProbeFigures>
}

/** Which way is better: more, less, or neither. */
export type Way = "up" | "down" | "none"

/** How much a figure moved, 0 under `least`, and whether for the better. `null` when one side is unknown. */
export function change(now: number | null | undefined, was: number | null | undefined, way: Way, least = 0): { by: number; better?: boolean } | null {
  if (now == null || was == null) return null
  const by = now - was
  if (!by || Math.abs(by) < least) return { by: 0 }
  return { by, better: way === "none" ? undefined : by > 0 === (way === "up") }
}

/** Each item with what it was before, the least available first, then by name. */
export function rowsOf<T extends { name: string; availability: number | null }>(now: Record<string, T>, was?: Record<string, T>) {
  const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  return Object.entries(now).map(([id, f]) => ({ id, now: f, was: was?.[id] }))
    .sort((a, b) => (a.now.availability ?? 101) - (b.now.availability ?? 101) || names.compare(a.now.name, b.now.name))
}

/** `3 h 05 min`, `2 d 4 h`: how long something lasted. */
export function lasted(seconds: number) {
  const min = Math.round(seconds / 60), h = Math.floor(min / 60)
  if (min < 1) return seconds > 0 ? "< 1 min" : "0 min"
  return h < 1 ? `${min} min` : h < 48 ? `${h} h ${String(min % 60).padStart(2, "0")} min` : `${Math.floor(h / 24)} ${t("d")} ${h % 24} h`
}
