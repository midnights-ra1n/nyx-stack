import { describe, expect, it } from "vitest"
import { change, lasted, rowsOf } from "./reports-model"

describe("reports", () => {
  it("says which way a figure moved and whether it is good news", () => {
    expect(change(99.9, 99.5, "up")!.better).toBe(true)
    expect(change(5, 2, "down")).toEqual({ by: 3, better: false })
    expect(change(5, 2, "none")).toEqual({ by: 3, better: undefined })
    expect(change(40.4, 40, "none", 1)).toEqual({ by: 0 })
    expect(change(3, null, "up")).toBeNull()
  })
  it("puts the least available first and finds each one in the period before", () => {
    const f = (name: string, availability: number | null) => ({ name, availability })
    const rows = rowsOf({ a: f("web-10", 100), b: f("web-9", 100), c: f("nas", 97), d: f("new", null) }, { c: f("nas", 99) })
    expect(rows.map((r) => r.id)).toEqual(["c", "b", "a", "d"])
    expect(rows[0].was?.availability).toBe(99)
    expect(rows[1].was).toBeUndefined()
  })
  it("writes durations", () => {
    expect([0, 20, 600, 11100, 187200].map(lasted)).toEqual(["0 min", "< 1 min", "10 min", "3 h 05 min", "2 d 4 h"])
  })
})
