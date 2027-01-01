import { describe, expect, it } from "vitest"
import { machineCosts, plugMonth, spread } from "./machine-costs"

const now = Date.UTC(2027, 0, 31) / 1000
/** One kWh every hour for the last `days`. */
const hours = (plug: string, days: number) => Array.from({ length: days * 24 }, (_, i) => ({ plug, t: now - (i + 1) * 3600, kwh: 1 }))
const price = () => 0.2

describe("cost per machine", () => {
  it("makes a month of what a plug drew, however long it is measured", () => {
    const month = (24 * 365) / 12
    for (const days of [30, 10]) {
      const m = plugMonth({ hours: hours("nas", days), pending: {}, now }, "NAS ", price)
      expect(m.kwh).toBeCloseTo(month, 5)
      expect(m.cost).toBeCloseTo(month * 0.2, 5)
    }
    expect(plugMonth({ hours: hours("nas", 30), pending: {}, now }, "tv", price)).toEqual({ kwh: 0, cost: 0 })
    expect(plugMonth(null, "nas", price).cost).toBe(0)
  })

  it("spreads a purchase, then counts it as paid", () => {
    const at = new Date(Date.UTC(2027, 0, 31))
    expect(spread(600, "2026-01-01 00:00:00.000Z", 5, at)).toBe(10)
    expect(spread(600, "2020-01-01", 5, at)).toBe(0)
    expect(spread(600, undefined, 5, at)).toBe(10)
    expect(spread(600, "2026-01-01", 0, at)).toBe(0)
  })

  it("adds up to the whole homelab, each thing once", () => {
    const power = { hours: [...hours("rack", 30), ...hours("tv", 30)], pending: {}, now }
    const machines = [
      { id: "a", name: "pve", to: "/hardware/a", plug: "rack", price: 600, purchased_at: "2026-06-01" },
      { id: "b", name: "switch", to: "/hardware/b", plug: "Rack" },
      { id: "c", name: "web", to: "/virtual/c" },
      { id: "d", name: "idle", to: "/hardware/d" },
    ]
    const subs = [
      { name: "Proxmox", asset: "PVE", cost: 120, period: "yearly" }, { name: "Domain", asset: "web", cost: 12, period: "yearly" },
      { name: "Backblaze", cost: 6, period: "monthly" }, { name: "Gone", asset: "old", cost: 2, period: "monthly" },
    ]
    const rows = machineCosts(machines, subs, power, price, 5, new Date(Date.UTC(2027, 0, 31)))
    const plug = ((24 * 365) / 12) * 0.2
    expect(rows.map((r) => r.name)).toEqual(["pve", "switch", "web", "tv", "Backblaze", "Gone"])
    expect(rows[0].month).toBeCloseTo(plug / 2 + 10 + 10, 5)
    expect(rows[1].month).toBeCloseTo(plug / 2, 5)
    expect(rows.reduce((n, r) => n + r.month, 0)).toBeCloseTo(plug * 2 + 10 + 10 + 1 + 6 + 2, 5)
  })
})
