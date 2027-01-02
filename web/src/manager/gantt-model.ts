/** A stretch of a piece of work, from one instant to another. Kept as JSON in the `phases` field of its record. */
export interface Phase { kind: string; start: string; end: string; note?: string }

export const PHASE_KINDS = ["prepare", "study", "execute", "test", "review", "wait"]

export const at = (iso: string) => Date.parse(iso)

/** The phases of a record, by start. Text that is not ours, or a phase without a length, is left out. */
export function readPhases(text?: string | null): Phase[] {
  let list: unknown
  try { list = JSON.parse(text || "[]") } catch { return [] }
  if (!Array.isArray(list)) return []
  return list.filter((p): p is Phase => PHASE_KINDS.includes(p?.kind) && at(p.end) > at(p.start)).sort((a, b) => at(a.start) - at(b.start))
}

/** The row each phase is drawn on: phases at the same time go under each other. */
export function lanes(phases: Phase[]): number[] {
  const ends: number[] = []
  return phases.map((p) => {
    const free = ends.findIndex((end) => end <= at(p.start))
    const lane = free < 0 ? ends.length : free
    ends[lane] = at(p.end)
    return lane
  })
}

export type Scale = "day" | "week" | "month" | "quarter"
export interface Tick { from: number; to: number; weekend: boolean }

const MINUTE = 60_000, HOUR = 60 * MINUTE
/** What a drag moves by, and how long a phase added with a click lasts. */
export const STEP: Record<Scale, number> = { day: 15 * MINUTE, week: HOUR, month: 6 * HOUR, quarter: 24 * HOUR }
export const NEW_LENGTH: Record<Scale, number> = { day: HOUR, week: 4 * HOUR, month: 24 * HOUR, quarter: 72 * HOUR }

/** The period a scale shows around a day, as local midnights: days are not all 24 hours long. */
export function periodAround(day: Date, scale: Scale): [Date, Date] {
  const [y, m, d] = [day.getFullYear(), day.getMonth(), day.getDate()]
  if (scale === "day") return [new Date(y, m, d), new Date(y, m, d + 1)]
  if (scale === "week") { const monday = d - ((day.getDay() + 6) % 7); return [new Date(y, m, monday), new Date(y, m, monday + 7)] }
  if (scale === "month") return [new Date(y, m, 1), new Date(y, m + 1, 1)]
  const first = m - (m % 3)
  return [new Date(y, first, 1), new Date(y, first + 3, 1)]
}

/** A day in the next or the previous period. */
export function shifted(day: Date, scale: Scale, by: number): Date {
  const [start] = periodAround(day, scale)
  const [y, m, d] = [start.getFullYear(), start.getMonth(), start.getDate()]
  return scale === "day" ? new Date(y, m, d + by) : scale === "week" ? new Date(y, m, d + 7 * by) : new Date(y, m + by * (scale === "month" ? 1 : 3), 1)
}

/** The columns of a period: hours in a day, weeks in a quarter, else days. */
export function ticks([from, to]: [Date, Date], scale: Scale): Tick[] {
  const out: Tick[] = []
  let cur = from
  while (cur < to) {
    const [y, m, d] = [cur.getFullYear(), cur.getMonth(), cur.getDate()]
    const next = scale === "day" ? new Date(cur.getTime() + HOUR) : new Date(y, m, d + (scale === "quarter" ? 7 - ((cur.getDay() + 6) % 7) : 1))
    out.push({ from: cur.getTime(), to: Math.min(next.getTime(), to.getTime()), weekend: (scale === "week" || scale === "month") && cur.getDay() % 6 === 0 })
    cur = next
  }
  return out
}

export type Grip = "move" | "start" | "end"
/** A phase dragged by `by` ms, in whole steps: whole, or by one end, which never passes the other. */
export function dragged(p: Phase, grip: Grip, by: number, step: number): Phase {
  const d = Math.round(by / step) * step, iso = (ms: number) => new Date(ms).toISOString()
  // An end dragged past the other leaves one step, or the length it had when shorter.
  const least = Math.min(step, at(p.end) - at(p.start))
  if (grip === "start") return { ...p, start: iso(Math.min(at(p.start) + d, at(p.end) - least)) }
  if (grip === "end") return { ...p, end: iso(Math.max(at(p.end) + d, at(p.start) + least)) }
  return { ...p, start: iso(at(p.start) + d), end: iso(at(p.end) + d) }
}
