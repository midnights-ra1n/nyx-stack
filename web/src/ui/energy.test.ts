import { describe, expect, it } from "vitest"
import { starts, steadyCost, tempoSlot, today, totals } from "./energy"

const at = (s: string) => new Date(s).getTime() / 1000

describe("energy over periods", () => {
  // Wednesday 9 December 2026, 10:30 local time.
  const now = at("2026-12-09T10:30:00")
  const data = {
    now,
    pending: { nas: 50 },
    hours: [
      { plug: "nas", t: at("2026-11-30T12:00:00"), kwh: 1 }, // last month, before the week
      { plug: "nas", t: at("2026-12-01T12:00:00"), kwh: 2 }, // this month, before Monday the 7th
      { plug: "nas", t: at("2026-12-07T09:00:00"), kwh: 3 }, // this week
      { plug: "pc", t: at("2026-12-09T08:00:00"), kwh: 4 }, // today
    ],
  }
  it("finds where the day, the week and the month began", () => {
    const s = starts(new Date(now * 1000))
    expect([s.day, s.week, s.month]).toEqual([at("2026-12-09T00:00:00"), at("2026-12-07T00:00:00"), at("2026-12-01T00:00:00")])
  })
  it("sums each period, with what was drawn since the last sample", () => {
    expect(totals(data)).toEqual({ day: 4.05, week: 7.05, month: 9.05 })
    expect(totals(data, () => 1, "pc")).toEqual({ day: 4, week: 4, month: 4 })
    expect(totals(data, () => 0.5).month).toBeCloseTo(4.525)
    expect(totals(null)).toEqual({ day: 0, week: 0, month: 0 })
  })
  it("spreads today over its hours", () => {
    const h = today(data)
    expect(h[8]).toBe(4)
    expect(h[10]).toBeCloseTo(0.05)
  })
  it("puts the night before 06:00 in the previous Tempo day, off-peak", () => {
    expect(tempoSlot(at("2026-12-09T05:00:00"))).toEqual({ day: "2026-12-08", offPeak: true })
    expect(tempoSlot(at("2026-12-09T12:00:00"))).toEqual({ day: "2026-12-09", offPeak: false })
    expect(tempoSlot(at("2026-12-09T22:30:00"))).toEqual({ day: "2026-12-09", offPeak: true })
  })
})

describe("the cost of a draw typed in watts", () => {
  const of = (cfg: any, now: number) => Object.fromEntries(steadyCost(100, cfg, now).map((s) => [s.span, s]))
  it("prices each period from one rate", () => {
    const c = of({ price_kwh: 0.2 }, 0.2)
    expect([c.hour, c.day, c.week, c.month, c.year].map((s) => Number(s.cost.toFixed(4)))).toEqual([0.02, 0.48, 3.36, 14.6, 175.2])
    expect(c.year.kwh).toBe(876)
  })
  it("with Tempo, prices the hour at the rate now and the rest at the yearly average", () => {
    const cfg = { tempo: true, blue: 0.1, white: 0.1, red: 0.1 + 365 / 220 }
    const c = of(cfg, 0.7)
    expect(c.hour.cost).toBeCloseTo(0.07)
    expect(c.day.cost).toBeCloseTo(2.4 * 0.2)
    const red = steadyCost(100, cfg, 0.7, "RED").find((s) => s.span === "day")!
    expect(red.cost, "a day whose colour is known takes its prices").toBeCloseTo(2.4 * cfg.red)
  })
})
