import { describe, expect, it } from "vitest"
import { lastDays } from "../ui/energy"

describe("lastDays", () => {
  it("gives a fixed run of days ending today, across a month's end", () => {
    const days = lastDays(31, new Date(2026, 2, 2, 9))
    expect(days).toHaveLength(31)
    expect(days.at(-1)).toBe("2026-03-02")
    expect(days[0]).toBe("2026-01-31")
    expect(days).toContain("2026-02-28")
  })
})
