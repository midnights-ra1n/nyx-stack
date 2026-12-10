import { describe, expect, it } from "vitest"
import { upsState } from "./hardware"
import { muteOf } from "./mute"

describe("upsState", () => {
  it("puts the worst flag first, as the monitor does", () => {
    expect(upsState("OL CHRG")[0]).toBe("ok")
    expect(upsState("OB DISCHRG")[0]).toBe("warn")
    expect(upsState("OB LB")[0]).toBe("crit")
    expect(upsState("OL RB")).toEqual(["warn", "Replace the battery"])
    expect(upsState("OFF")[0]).toBe("off")
  })
})

describe("muteOf", () => {
  const now = 1000, current = { muted: true, until: 5000 }
  it("turns a pick into an end date", () => {
    expect(muteOf("3600", now, current)).toEqual({ muted: true, until: 4600 })
    expect(muteOf("always", now, current)).toEqual({ muted: true, until: 0 })
    expect(muteOf("no", now, current)).toEqual({ muted: false, until: 0 })
    expect(muteOf("keep", now, current)).toBe(current)
  })
})
