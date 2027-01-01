import { describe, expect, it } from "vitest"
import { type Fs, fsGroups } from "./fs-groups"

const hosts = [{ id: "pve", name: "pve" }, { id: "web", name: "web", parent: "pve" }, { id: "db", name: "db", parent: "pve" }, { id: "nas", name: "nas" }, { id: "vps", name: "vps" }]
const fs = (host_id: string, mount: string, used: number, total = 100): Fs => ({ host: host_id, host_id, mount, device: `/dev/${host_id}${mount}`, fs: "ext4", used, total, pct: (used / total) * 100 })
const disks = [fs("pve", "/", 10), fs("pve", "/boot/efi", 2), fs("web", "/", 95), fs("db", "/", 30), fs("db", "/data", 50, 1000), fs("nas", "/", 40), fs("vps", "/", 85)]
const shape = (o: Parameters<typeof fsGroups>[2] = {}) => fsGroups(hosts, disks, o).map((g) => [g.id, g.level, g.hosts.map((h) => `${h.name}:${h.main.map((d) => d.mount).join()}`)])

describe("file systems by server", () => {
  it("puts guests under their server, itself first, and lone machines together last", () => {
    expect(shape()).toEqual([["pve", "crit", ["pve:/", "web:/", "db:/,/data"]], ["", "warn", ["vps:/", "nas:/"]]])
  })
  it("orders by free space, size or name", () => {
    expect(shape({ sort: "name" })[0][2]).toEqual(["pve:/", "db:/,/data", "web:/"])
    expect(shape({ sort: "total" })[0][2]).toEqual(["pve:/", "db:/data,/", "web:/"])
    expect(shape({ sort: "free" })[1][2]).toEqual(["vps:/", "nas:/"])
  })
  it("keeps the server's group when a filter leaves only its guests", () => {
    expect(shape({ watch: true })).toEqual([["pve", "crit", ["web:/"]], ["", "warn", ["vps:/"]]])
    expect(shape({ q: "DATA" })).toEqual([["pve", "ok", ["db:/data"]]])
  })
  it("folds boot partitions, but never one that fills up, is alone or is searched for", () => {
    expect(fsGroups(hosts, disks)[0].hosts[0].minor.map((d) => d.mount)).toEqual(["/boot/efi"])
    expect(fsGroups(hosts, [fs("nas", "/", 1), fs("nas", "/boot", 92)])[0].hosts[0].minor).toEqual([])
    expect(fsGroups(hosts, [fs("nas", "/boot", 2)])[0].hosts[0].main).toHaveLength(1)
    expect(fsGroups(hosts, disks, { q: "efi" })[0].hosts[0].main).toHaveLength(1)
  })
  it("shows hosts before the list of hosts is there, and survives a loop of parents", () => {
    expect(fsGroups([], disks)).toHaveLength(1)
    expect(fsGroups([{ id: "a", name: "a", parent: "b" }, { id: "b", name: "b", parent: "a" }], [fs("a", "/", 1)])[0].hosts[0].name).toBe("a")
  })
  it("counts an offline host without raising its group", () => {
    const g = fsGroups(hosts, [{ ...fs("nas", "/", 99), online: false }])[0]
    expect([g.level, g.online, g.used]).toEqual(["ok", false, 99])
  })
})
