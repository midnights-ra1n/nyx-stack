import type { PowerHours } from "../ui/energy"

/** A device or a guest of the inventory. */
export interface Machine { id: string; name: string; to: string; plug?: string; price?: number; purchased_at?: string }
export interface Sub { name: string; asset?: string; cost?: number; period?: string; starts_at?: string }
/** What one machine costs in a month, by origin. `kind` tells what has no machine apart. */
export interface CostRow { key: string; name: string; to?: string; kind: "machine" | "plug" | "subscription"; kwh: number; power: number; subs: number; purchase: number; month: number }

const DAY = 86400
const MONTH_DAYS = 365 / 12
const norm = (s?: string) => (s ?? "").trim().toLowerCase()

/** What a plug draws in an average month, from its hours of the last 30 days, or since it is measured. */
export function plugMonth(data: PowerHours | null | undefined, plug: string, priceAt: (t: number) => number): { kwh: number; cost: number } {
  const from = (data?.now ?? 0) - 30 * DAY
  const hours = (data?.hours ?? []).filter((h) => norm(h.plug) === norm(plug) && h.t >= from)
  if (!data || !hours.length) return { kwh: 0, cost: 0 }
  // A plug measured since this morning would make a day out of a few hours.
  const days = Math.max(1, (data.now - Math.min(...hours.map((h) => h.t))) / DAY)
  const scale = MONTH_DAYS / days
  return { kwh: hours.reduce((n, h) => n + h.kwh, 0) * scale, cost: hours.reduce((n, h) => n + h.kwh * priceAt(h.t), 0) * scale }
}

/** A purchase spread over `years`, per month; nothing once they are over. An unknown date counts as recent. */
export function spread(price: number | undefined, date: string | undefined, years: number, now: Date): number {
  if (!price || years <= 0) return 0
  const bought = date ? Date.parse(date.slice(0, 10)) : NaN
  return !Number.isNaN(bought) && now.getTime() - bought > years * 365.25 * DAY * 1000 ? 0 : price / (years * 12)
}

/**
 * Every machine that costs something, the dearest first, then the plugs and subscriptions tied
 * to none, so that the total is that of the homelab. Machines on one plug share what it draws.
 */
export function machineCosts(machines: Machine[], subs: Sub[], power: PowerHours | null | undefined, priceAt: (t: number) => number, years: number, now = new Date()): CostRow[] {
  const perMonth = (s: Sub) => (s.period === "yearly" ? (s.cost ?? 0) / 12 : s.period === "once" ? spread(s.cost, s.starts_at, years, now) : s.cost ?? 0)
  const row = (r: Omit<CostRow, "month">): CostRow => ({ ...r, month: r.power + r.subs + r.purchase })
  const on = (plug: string) => machines.filter((m) => m.plug && norm(m.plug) === norm(plug)).length
  // Two records of one name would count a subscription twice: the first takes it.
  const taken = new Set<Sub>()
  const rows = machines.map((m) => {
    const drawn = m.plug ? plugMonth(power, m.plug, priceAt) : { kwh: 0, cost: 0 }
    const share = m.plug ? on(m.plug) : 1
    const mine = subs.filter((s) => norm(s.asset) && norm(s.asset) === norm(m.name) && !taken.has(s))
    mine.forEach((s) => taken.add(s))
    return row({ key: m.id, name: m.name, to: m.to, kind: "machine", kwh: drawn.kwh / share, power: drawn.cost / share, subs: mine.reduce((n, s) => n + perMonth(s), 0), purchase: spread(m.price, m.purchased_at, years, now) })
  }).filter((r) => r.month > 0)
  const plugs = [...new Set((power?.hours ?? []).map((h) => h.plug))].filter((p) => !on(p)).map((p) => {
    const d = plugMonth(power, p, priceAt)
    return row({ key: `plug:${p}`, name: p, kind: "plug", kwh: d.kwh, power: d.cost, subs: 0, purchase: 0 })
  })
  const rest = subs.filter((s) => !taken.has(s)).map((s, i) => row({ key: `sub:${i}`, name: s.name, kind: "subscription", kwh: 0, power: 0, subs: perMonth(s), purchase: 0 }))
  const dear = (a: CostRow, b: CostRow) => b.month - a.month
  return [...rows.sort(dear), ...[...plugs, ...rest].filter((r) => r.month > 0 || r.kwh > 0).sort(dear)]
}
