import { describe, expect, it } from "vitest"
import { byPackage, FILTERS, headline } from "./updates"

describe("updates", () => {
  it("lists each package once, security first, then the most widespread", () => {
    const rows = byPackage([
      { id: "a", name: "alpha", packages: [{ name: "curl", version: "8.1", security: false }, { name: "openssl", version: "3.1", security: true }] },
      { id: "b", name: "beta", packages: [{ name: "curl", version: "8.2", security: false }, { name: "vim", version: "9", security: false }] },
    ])
    expect(rows.map((p) => [p.name, p.hosts.length, p.security])).toEqual([["openssl", 1, true], ["curl", 2, false], ["vim", 1, false]])
    expect(rows[1].versions).toEqual(["8.1", "8.2"])
  })

  it("says what matters most in one sentence", () => {
    expect(headline([{ updates: 3, security: 2 }, { updates: 1 }]).level).toBe("crit")
    expect(headline([{ updates: 3 }, { reboot_required: true }])).toMatchObject({ level: "warn", text: expect.stringContaining("restart") })
    // Updates without a security fix are information, not a warning.
    expect(headline([{ updates: 3 }, { agent_outdated: true }])).toMatchObject({ level: "info", text: expect.stringContaining("3") })
    expect(headline([{ agent_outdated: true }]).level).toBe("info")
    expect(headline([{}]).level).toBe("ok")
  })

  it("puts a host under every filter that applies", () => {
    const h = { updates: 2, security: 1, agent_outdated: true }
    expect(FILTERS.filter((f) => f.keep(h)).map((f) => f.id)).toEqual(["todo", "security", "packages", "agent", "all"])
    expect(FILTERS.filter((f) => f.keep({})).map((f) => f.id)).toEqual(["current", "all"])
  })
})
