import { describe, expect, it } from "vitest"
import { dnsGraph, ownersOf } from "./dns-topology"

describe("dnsGraph", () => {
  const records = [
    { id: "1", name: "nas.lan", type: "A", value: "10.0.0.5", source: "Pi-hole" },
    { id: "2", name: "files.lan", type: "CNAME", value: "nas.lan", source: "Pi-hole" },
    { id: "3", name: "backup.lan", type: "A", value: "10.0.0.5", source: "NextDNS" },
  ]
  it("draws each server and target once, and names the machine holding an address", () => {
    const g = dnsGraph(records, { "10.0.0.5": "nas-01" })
    expect(g.servers.map((s) => s.key)).toEqual(["NextDNS", "Pi-hole"])
    expect(g.names).toHaveLength(3)
    expect(g.targets.find((x) => x.key === "v:10.0.0.5")).toMatchObject({ label: "nas-01", sub: "10.0.0.5" })
    expect(g.targets.find((x) => x.key === "n:nas.lan")?.label).toBe("nas.lan")
  })
  it("never lets two targets overlap", () => {
    const g = dnsGraph(records, {})
    const ys = g.targets.map((x) => x.y).sort((a, b) => a - b)
    ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBeGreaterThanOrEqual(40))
  })
  it("takes the IPAM's name over the inventory's", () => {
    expect(ownersOf([{ address: "10.0.0.5", device: "nas" }], [{ name: "box", mgmt_ip: "10.0.0.5" }], [])).toEqual({ "10.0.0.5": "nas" })
  })
})
