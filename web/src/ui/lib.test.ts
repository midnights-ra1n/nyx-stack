import { describe, expect, it } from "vitest"
import { isOverdue, newerThan, sortRows } from "./lib"

describe("newerThan", () => {
  it("compares release numbers, a beta counting as its release", () => {
    expect(newerThan("1.4.2-beta.1", "1.4.0")).toBe(true)
    expect(newerThan("1.10.0", "1.9.9")).toBe(true)
    expect(newerThan("1.4.0", "1.4.0")).toBe(false)
    expect(newerThan("1.3.9", "1.4.0")).toBe(false)
    expect(newerThan("", "1.4.0")).toBe(false)
  })
})

describe("sortRows", () => {
  const rows = ["srv-10", "", "srv-9", "Alpha"]
  it("orders numbers inside names naturally and ignores case", () => {
    expect(sortRows(rows, (r) => r)).toEqual(["Alpha", "srv-9", "srv-10", ""])
  })
  it("keeps blanks last when descending", () => {
    expect(sortRows(rows, (r) => r, true)).toEqual(["srv-10", "srv-9", "Alpha", ""])
  })
  it("leaves the input alone", () => {
    sortRows(rows, (r) => r)
    expect(rows[0]).toBe("srv-10")
  })
})

describe("isOverdue", () => {
  it("only counts days before today", () => {
    expect(isOverdue("2020-01-01 00:00:00.000Z")).toBe(true)
    expect(isOverdue(new Date(Date.now() + 864e5 * 2).toISOString())).toBe(false)
    expect(isOverdue("")).toBe(false)
  })
})
