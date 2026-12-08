/** kWh a plug drew in one hour, from the monitor's `/power/hours`: `t` is the hour's start, in Unix seconds. */
export interface Hour { plug: string; t: number; kwh: number }
export interface PowerHours { hours: Hour[]; pending: Record<string, number>; now: number }
export type Period = "day" | "week" | "month"
export const PERIODS: Period[] = ["day", "week", "month"]

/** Where today, this week (from Monday) and this month began, in local time, in Unix seconds. */
export function starts(now: Date): Record<Period, number> {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const week = new Date(day)
  week.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  const month = new Date(day.getFullYear(), day.getMonth(), 1)
  return { day: day.getTime() / 1000, week: week.getTime() / 1000, month: month.getTime() / 1000 }
}

/**
 * What the plugs drew since the start of each period, weighed by `weigh` at the hour it was
 * drawn (1 for kWh, the price of a kWh then for a cost). What each plug drew since its last
 * sample counts now, so the figures move with the plugs. `only` keeps one plug.
 */
export function totals(data: PowerHours | null | undefined, weigh: (t: number) => number = () => 1, only?: string): Record<Period, number> {
  const out = { day: 0, week: 0, month: 0 }
  if (!data) return out
  const s = starts(new Date(data.now * 1000))
  const add = (t: number, v: number) => { for (const p of PERIODS) if (t >= s[p]) out[p] += v }
  for (const h of data.hours) if (!only || h.plug === only) add(h.t, h.kwh * weigh(h.t))
  for (const [plug, wh] of Object.entries(data.pending ?? {})) if (!only || plug === only) add(data.now, (wh / 1000) * weigh(data.now))
  return out
}

/** kWh of every plug in each hour of today, 0 to 23, local time. */
export function today(data: PowerHours | null | undefined): number[] {
  const out = Array<number>(24).fill(0)
  if (!data) return out
  const from = starts(new Date(data.now * 1000)).day
  for (const h of data.hours) if (h.t >= from) out[new Date(h.t * 1000).getHours()] += h.kwh
  out[new Date(data.now * 1000).getHours()] += Object.values(data.pending ?? {}).reduce((a, b) => a + b, 0) / 1000
  return out
}

/** The Tempo day an instant belongs to, from 06:00 to 06:00, as `YYYY-MM-DD`, and whether it is off-peak (22:00 to 06:00). Local time. */
export function tempoSlot(t: number): { day: string; offPeak: boolean } {
  const d = new Date(t * 1000)
  const h = d.getHours()
  if (h < 6) d.setDate(d.getDate() - 1)
  return { day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, offPeak: h < 6 || h >= 22 }
}
