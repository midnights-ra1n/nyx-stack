import { describe, expect, it } from "vitest"
import { appLink } from "./openinapp"

describe("appLink", () => {
  it("hands a record's page to the app", () => {
    expect(appLink("/hardware/abc123", "https://mgr.lan")).toBe("nyx://open?url=https%3A%2F%2Fmgr.lan%2Fhardware%2Fabc123")
    expect(appLink("/virtual/v1", "http://nas:8082")).toBe("nyx://open?url=http%3A%2F%2Fnas%3A8082%2Fvirtual%2Fv1")
  })
  it("leaves other pages alone", () => {
    for (const path of ["/hardware", "/hardware/", "/ipam/abc", "/hardware/a/b", "/hardware/a-b"]) expect(appLink(path, "https://x")).toBeNull()
  })
})
