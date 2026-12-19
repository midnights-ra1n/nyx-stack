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

/** An amount with two decimals, or `digits`, and its currency, as the language writes it. */
export const money = (n: number, cur: string, digits = 2) => `${n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${cur}`

const TEMPO_NAMES: Record<string, string> = { BLUE: "blue", WHITE: "white", RED: "red" }

/** Tempo's price of a kWh on a day of that colour (BLUE, WHITE or RED, as RTE gives it), in peak or off-peak hours (22:00 to 06:00). A colour's single price, from before the split, stands for both. */
export function tempoPrice(cfg: any, colour?: string | null, offPeak = false) {
  const name = TEMPO_NAMES[colour ?? ""]
  return name ? Number(cfg?.[`${name}_${offPeak ? "hc" : "hp"}`]) || Number(cfg?.[name]) || 0 : 0
}
/** A kWh drawn steadily over a day of that colour: 16 peak hours, 8 off-peak. */
export const tempoDayPrice = (cfg: any, colour: string) => (tempoPrice(cfg, colour) * 16 + tempoPrice(cfg, colour, true) * 8) / 24
/** The price of a kWh: one rate, or Tempo's averaged over a year of 300 blue, 43 white and 22 red days. */
export function kwhPrice(cfg: any) {
  if (cfg?.tempo) return (tempoDayPrice(cfg, "BLUE") * 300 + tempoDayPrice(cfg, "WHITE") * 43 + tempoDayPrice(cfg, "RED") * 22) / 365
  return Number(cfg?.price_kwh) || 0
}

/** Hours in each period a steady draw is priced over: a month is a twelfth of a year. */
export const SPANS = [["hour", 1], ["day", 24], ["week", 168], ["month", 730], ["year", 8760]] as const
/** The kWh and the cost of `watts` drawn without a pause: the hour at the price now, the day at its Tempo colour when known, the longer periods at the average price. */
export const steadyCost = (watts: number, cfg: any, nowPrice: number, colour?: string) => SPANS.map(([span, hours]) => {
  const kwh = (watts / 1000) * hours
  return { span, kwh, cost: kwh * (span === "hour" ? nowPrice : span === "day" && cfg?.tempo && colour ? tempoDayPrice(cfg, colour) : kwhPrice(cfg)) }
})

export interface EnergyDay { day: string; hp: number; hc: number }
/** What a Tempo day cost: its peak and off-peak kWh at its colour's prices, or at the average price when its colour is unknown. */
export function dayCost(cfg: any, d: EnergyDay, colour?: string) {
  // shortcut: RTE gives the current season only, so older days take the yearly average; fetch past seasons if that matters.
  return cfg?.tempo && colour ? d.hp * tempoPrice(cfg, colour) + d.hc * tempoPrice(cfg, colour, true) : (d.hp + d.hc) * kwhPrice(cfg)
}
/** Days summed per month, newest first. */
export function byMonth(days: (EnergyDay & { cost: number })[]) {
  const months = new Map<string, { month: string; hp: number; hc: number; cost: number }>()
  for (const d of days) {
    const m = months.get(d.day.slice(0, 7)) ?? { month: d.day.slice(0, 7), hp: 0, hc: 0, cost: 0 }
    m.hp += d.hp; m.hc += d.hc; m.cost += d.cost
    months.set(m.month, m)
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month))
}

/** The last `n` days, oldest first, as YYYY-MM-DD in local time, ending today. */
export function lastDays(n: number, now = new Date()) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - i), 12)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  })
}
