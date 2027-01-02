import { describe, expect, it } from "vitest"
import { dragged, lanes, periodAround, type Phase, readPhases, shifted, ticks } from "./gantt-model"

const phase = (start: string, end: string, kind = "execute"): Phase => ({ kind, start: `2027-01-04T${start}:00.000Z`, end: `2027-01-04T${end}:00.000Z` })

describe("phases", () => {
  it("reads them by start and leaves out what it cannot draw", () => {
    const [a, b] = [phase("09:00", "10:00"), phase("10:00", "12:00", "test")]
    expect(readPhases(JSON.stringify([b, { ...a, end: a.start }, { ...a, kind: "other" }, { kind: "test" }, null, a]))).toEqual([a, b])
    for (const text of [undefined, null, "", "not json", "{}", "null"]) expect(readPhases(text)).toEqual([])
  })
  it("puts phases at the same time under each other, and the next one back on the first row", () => {
    expect(lanes([phase("09:00", "11:00"), phase("10:00", "12:00"), phase("11:00", "13:00"), phase("11:30", "12:30")])).toEqual([0, 1, 0, 2])
  })
  it("drags by whole steps, and never turns a phase inside out", () => {
    const p = phase("09:00", "10:00"), step = 15 * 60_000
    expect(dragged(p, "move", 20 * 60_000, step)).toEqual(phase("09:15", "10:15"))
    expect(dragged(p, "end", -5 * 3600_000, step)).toEqual(phase("09:00", "09:15"))
    expect(dragged(p, "start", 5 * 3600_000, step)).toEqual(phase("09:45", "10:00"))
    // Shorter than one step of the quarter: grabbing an end keeps its length.
    expect(dragged(p, "end", -3600_000, 24 * 3600_000)).toEqual(p)
  })
})

describe("periods", () => {
  const ymd = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].join("-")
  it("starts weeks on Monday, over a change of year", () => {
    expect(periodAround(new Date(2027, 0, 3), "week").map(ymd)).toEqual(["2026-12-28", "2027-1-4"])
    expect(ymd(shifted(new Date(2027, 0, 3), "week", 1))).toBe("2027-1-4")
  })
  it("moves by whole months from a day the next one does not have", () => {
    expect(ymd(shifted(new Date(2027, 0, 31), "month", 1))).toBe("2027-2-1")
    expect(periodAround(new Date(2027, 4, 31), "quarter").map(ymd)).toEqual(["2027-4-1", "2027-7-1"])
  })
  it("covers the period without a gap, whatever the scale", () => {
    for (const scale of ["day", "week", "month", "quarter"] as const) {
      // March: the clocks change in Europe and in America.
      const period = periodAround(new Date(2027, 2, 28), scale), all = ticks(period, scale)
      expect([all[0].from, all.at(-1)!.to]).toEqual(period.map(Number))
      expect(all.slice(1).every((x, i) => x.from === all[i].to)).toBe(true)
    }
    expect(ticks(periodAround(new Date(2027, 1, 10), "month"), "month").filter((x) => x.weekend)).toHaveLength(8)
  })
})
