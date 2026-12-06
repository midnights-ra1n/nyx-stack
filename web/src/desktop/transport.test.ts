import { describe, expect, it } from "vitest"
import { target } from "./transport"

describe("desktop home transport", () => {
  it("sends each path to its server, and nothing else anywhere", () => {
    expect(target("/~home")).toEqual({ home: true })
    expect(target("/~monitor/api/hosts?x=1")).toEqual({ which: "monitor", path: "/api/hosts?x=1" })
    expect(target("/~manager/api/c/hardware")).toEqual({ which: "manager", path: "/api/c/hardware" })
    expect(target("/api/hosts")).toBeNull()
    expect(target("/~monitor/settings")).toBeNull()
    expect(target("/~other/api/x")).toBeNull()
  })
})
