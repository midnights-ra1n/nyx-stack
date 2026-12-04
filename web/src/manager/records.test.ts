import { describe, expect, it } from "vitest"
import { byMonth, dayCost, disksSummary, fillPatch, fromAgent, fromProxmox, kwhPerMonth, kwhPrice, monthly, tempoPrice, restoreState } from "./assets"
import { cablesOf, parseHosts } from "./network"
import { impactOf, pbq } from "./records"

describe("impactOf", () => {
  it("follows what depends on, runs on or is powered by a record, and the guests on it, through chains", () => {
    const rel = [
      { source: "web", kind: "depends_on", target: "db" },
      { source: "db", kind: "runs_on", target: "pve-01" },
      { source: "pve-01", kind: "powered_by", target: "ups" },
      { source: "pbs", kind: "backs_up", target: "pve-01" },
    ]
    const hit = impactOf("ups", rel, [{ name: "dns", parent: "PVE-01" }])
    expect(hit.map((h) => h.name).sort()).toEqual(["db", "dns", "pve-01", "web"])
    expect(hit.find((h) => h.name === "web")!.path).toEqual(["ups", "pve-01", "db"])
  })
  it("stops on loops", () => {
    expect(impactOf("a", [{ source: "b", kind: "uses", target: "a" }, { source: "a", kind: "uses", target: "b" }], []).map((h) => h.name)).toEqual(["b"])
  })
})

describe("discovery", () => {
  it("makes a device of bare metal and a guest of a VM, and fills only empty fields", () => {
    const nas = fromAgent({ name: "nas", kind: "physical", os: "Debian 13", ip: "10.0.0.5", mem_total: 34359738368, disks: [{ capacity: 4e12, kind: "HDD" }, { capacity: 4e12, kind: "HDD" }, { capacity: 5e11, kind: "NVMe" }] })
    expect(nas.coll).toBe("hardware")
    expect(nas.body).toMatchObject({ ram: "32 GB", storage: "2 × 4 TB HDD, 1 × 500 GB NVMe", mgmt_ip: "10.0.0.5" })
    expect(fromAgent({ name: "web", kind: "lxc", mem_total: 2147483648, disk_total: 8589934592, parent: "pve" }).body).toMatchObject({ type: "container", ram_mb: 2048, disk_gb: 8, parent: "pve" })
    expect(fromProxmox({ kind: "vm", name: "ha", vmid: 105, node: "pve", vcpu: 2, ram_mb: 4096, disk_gb: 32, status: "running", tags: "home;iot" }).body).toMatchObject({ type: "vm", vmid: 105, parent: "pve", tags: "home,iot" })
    expect(fillPatch({ name: "nas", ram: "64 GB", storage: "", mgmt_ip: null }, nas.body)).toEqual({ category: "Server", firmware: "Debian 13", storage: "2 × 4 TB HDD, 1 × 500 GB NVMe", mgmt_ip: "10.0.0.5", status: "In service" })
    expect(disksSummary([{ capacity: null }])).toBe("")
  })
})

describe("costs", () => {
  it("spreads yearly costs over months and leaves one-off ones out", () => {
    expect(monthly({ cost: 120, period: "yearly" })).toBe(10)
    expect(monthly({ cost: 5, period: "monthly" })).toBe(5)
    expect(monthly({ cost: 300, period: "once" })).toBe(0)
  })
  it("averages Tempo prices over their days", () => {
    expect(kwhPrice({ price_kwh: 0.25 })).toBe(0.25)
    expect(kwhPrice({ tempo: true, blue: 0.365, white: 0.365, red: 0.365 })).toBeCloseTo(0.365)
    expect(tempoPrice({ blue: 0.16, red: 0.75 }, "RED")).toBe(0.75)
    expect(tempoPrice({ blue: 0.16 }, null)).toBe(0)
    expect(kwhPerMonth(100)).toBeCloseTo(73.06, 1)
  })

  it("prices peak and off-peak hours at the day's colour", () => {
    const cfg = { tempo: true, blue_hp: 0.16, blue_hc: 0.13, red_hp: 0.75, red_hc: 0.15, white: 0.2 }
    expect(tempoPrice(cfg, "RED", true)).toBe(0.15)
    expect(tempoPrice(cfg, "WHITE", true)).toBe(0.2)
    expect(kwhPrice({ tempo: true, blue_hp: 0.3, blue_hc: 0.15, white: 0.25, red: 0.25 })).toBeCloseTo((0.25 * 300 + 0.25 * 65) / 365)
    const day = { day: "2026-12-04", hp: 10, hc: 5 }
    expect(dayCost(cfg, day, "RED")).toBeCloseTo(8.25)
    expect(dayCost({ price_kwh: 0.2 }, day, "RED")).toBeCloseTo(3)
    expect(dayCost(cfg, day)).toBeCloseTo(15 * kwhPrice(cfg))
    const months = byMonth([{ ...day, cost: 1 }, { day: "2026-11-30", hp: 1, hc: 1, cost: 2 }, { day: "2026-12-05", hp: 2, hc: 0, cost: 3 }])
    expect(months.map((m) => [m.month, m.hp, m.cost])).toEqual([["2026-12", 12, 4], ["2026-11", 1, 2]])
  })
})

describe("backups", () => {
  it("asks for a restore test when none or an old one was made", () => {
    expect(restoreState({}).label).toBe("Never tested")
    expect(restoreState({ last_test_at: "2000-01-01 00:00:00Z" }).label).toBe("Test due")
    expect(restoreState({ last_test_at: new Date().toISOString() }).label).toBe("Tested")
  })
})

describe("network", () => {
  it("reads hosts files, dnsmasq and AdGuard lines", () => {
    expect(parseHosts("# Pi-hole\n10.0.0.5 nas nas.lan\n127.0.0.1 localhost\naddress=/pve.lan/10.0.0.2\nfd00::5 nas6.lan\nha.lan 10.0.0.9\nnot a line")).toEqual([
      { name: "nas", type: "A", value: "10.0.0.5" }, { name: "nas.lan", type: "A", value: "10.0.0.5" },
      { name: "pve.lan", type: "A", value: "10.0.0.2" }, { name: "nas6.lan", type: "AAAA", value: "fd00::5" }, { name: "ha.lan", type: "A", value: "10.0.0.9" },
    ])
  })
  it("counts each cable once, whichever port holds the link", () => {
    const ports = [{ id: "a", peer: "b" }, { id: "b", peer: "" }, { id: "c", peer: "" }, { id: "d", peer: "c" }, { id: "e", peer: "" }]
    expect(cablesOf(ports).map((c) => `${c.a.id}-${c.b.id}`)).toEqual(["a-b", "c-d"])
  })
  it("quotes filter values", () => {
    expect(pbq("it's")).toBe("'it\\'s'")
  })
})
