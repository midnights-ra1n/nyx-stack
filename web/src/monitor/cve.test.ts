import { describe, expect, it } from "vitest"
import { byCve, howExploited, whatItGives } from "./cve"

describe("cve", () => {
  it("lists each CVE once, worst first, with its packages and hosts", () => {
    const rows = [
      { id: "a", name: "web", packages: [{ name: "curl", cves: ["CVE-2024-2"], severity: "medium" }, { name: "openssl", cves: ["CVE-2024-1"], severity: "high" }] },
      { id: "b", name: "db", packages: [{ name: "libssl3", cves: ["CVE-2024-1"], severity: "low" }, { name: "vim" }] },
    ]
    const list = byCve(rows)
    expect(list.map((c) => c.id)).toEqual(["CVE-2024-1", "CVE-2024-2"])
    expect(list[0]).toMatchObject({ severity: "high", packages: ["openssl", "libssl3"], hosts: [{ id: "a" }, { id: "b" }] })
  })
  it("says how a flaw is exploited in plain words", () => {
    expect(howExploited({ vector: "NETWORK", complexity: "LOW", privileges: "NONE", interaction: "NONE" }))
      .toBe("An attacker can exploit it from anywhere on the network, the Internet included, without any account, and without anyone doing anything. It is easy to do.")
    expect(howExploited({})).toBe("")
    expect(whatItGives({ confidentiality: "HIGH", integrity: "NONE", availability: "LOW" })).toBe("It can read data it should not, stop the service or the machine.")
  })
})
