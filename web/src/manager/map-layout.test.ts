import { describe, expect, it } from "vitest"
import { arrange, curve, flows, gather, H, INDENT, liveOf, parents, rate, separate, TOP, treePath } from "./map-layout"

const nodes = [
  { id: "r", name: "router", type: "router" },
  { id: "p2", name: "PVE-2", type: "proxmox" },
  { id: "p10", name: "PVE-10", type: "proxmox" },
  { id: "a", name: "alpha", type: "lxc" },
  { id: "b", name: "Beta", type: "vm" },
  { id: "c", name: "cloud", type: "vps" },
]
const links = [
  { source: "a", target: "p2" },
  { source: "p10", target: "b" }, // either direction
  { source: "p2", target: "p10" }, // two hosts: no hierarchy
  { source: "r", target: "p2" },
]

describe("network map layout", () => {
  it("finds the host of each guest only", () => {
    expect(parents(nodes, links)).toEqual({ a: "p2", b: "p10" })
  })

  it("puts gear on top, a column per host with its guests, then the rest", () => {
    const at = arrange(nodes, links)
    expect(at.r.y).toBe(TOP)
    expect(at.p2.y).toBe(at.p10.y)
    expect(at.p2.x).toBeLessThan(at.p10.x) // natural order: 2 before 10
    expect(at.a).toEqual({ x: at.p2.x + INDENT, y: at.p2.y + H + 14 })
    expect(at.b.x).toBe(at.p10.x + INDENT)
    expect(at.c.y).toBeGreaterThan(at.a.y)
    expect(Object.keys(at)).toHaveLength(nodes.length)
  })

  it("brings a card thrown far away back near the rest, and leaves a normal map alone", () => {
    const map = [{ x: 0, y: 0 }, { x: 900, y: 300 }]
    expect(gather(map)).toEqual(map)
    expect(gather([...map, { x: 9e8, y: 300 }])).toEqual([...map, { x: 2900, y: 300 }])
  })

  it("lines the network gear up from the Internet down", () => {
    const gear = [{ id: "s", name: "a-switch", type: "switch" }, { id: "i", name: "isp", type: "internet" }, { id: "f", name: "fw", type: "firewall" }]
    const at = arrange(gear, [])
    expect(at.i.x).toBeLessThan(at.f.x)
    expect(at.f.x).toBeLessThan(at.s.x)
    expect(at.i.y).toBe(at.s.y)
  })

  it("arcs over the row between two cards side by side", () => {
    const c = curve({ x: 0, y: 100 }, { x: 600, y: 100 })
    expect(c.my).toBeLessThan(100)
  })

  it("draws a guest moved away with a straight line", () => {
    expect(treePath({ x: 0, y: 0 }, { x: 28, y: 100 })).toMatch(/^M14 /)
    expect(treePath({ x: 300, y: 300 }, { x: 0, y: 0 })).toContain("L")
  })
})

describe("live traffic", () => {
  const net = [
    { id: "i", name: "Internet", type: "internet" }, { id: "r", name: "router", type: "router" }, { id: "s", name: "switch", type: "switch" },
    { id: "p", name: "pve", type: "proxmox", ip: "10.0.0.2" }, { id: "n", name: "NAS", type: "nas" }, { id: "v", name: "web", type: "vm" }, { id: "x", name: "lamp", type: "iot" },
  ]
  const wires = [
    { id: "ir", source: "i", target: "r" }, { id: "rs", source: "r", target: "s" }, { id: "sp", source: "s", target: "p" },
    { id: "ns", source: "n", target: "s" }, { id: "pv", source: "p", target: "v" }, { id: "sx", source: "s", target: "x" },
  ]
  const live = liveOf(net, [
    { name: "PVE.lan", hostname: "pve", state: "ok", rx: 100, tx: 10 },
    { name: "storage", ip: "10.0.0.9", state: "warn", rx: 50, tx: 5 },
    { name: "nas", state: "ok", rx: 40, tx: 4 },
    { name: "web", state: "ok", rx: 30, tx: 3 },
  ])

  it("matches devices by name, host name or address", () => {
    expect(Object.keys(live).sort()).toEqual(["n", "p", "v"])
    expect(live.p).toEqual({ state: "ok", rx: 100, tx: 10 })
  })

  it("gives each link the traffic of the side away from the Internet", () => {
    const f = flows(net, wires, parents(net, wires), live)
    expect(f.sp).toEqual({ to: "p", rx: 100, tx: 10 })
    expect(f.ns).toEqual({ to: "n", rx: 40, tx: 4 })
    expect(f.pv).toEqual({ to: "v", rx: 30, tx: 3 })
    expect(f.rs).toEqual({ to: "s", rx: 140, tx: 14 })
    expect(f.ir).toEqual({ to: "r", rx: 140, tx: 14 })
    expect(f.sx).toBeUndefined()
  })

  it("survives a loop between switches", () => {
    const loop = [...wires, { id: "s2", source: "s", target: "t" }, { id: "t2", source: "t", target: "r" }]
    const f = flows([...net, { id: "t", name: "switch 2", type: "switch" }], loop, {}, live)
    expect(f.rs.rx).toBe(140)
  })

  it("counts in bits per second", () => {
    expect(rate(1_500_000)).toBe("12 Mb/s")
    expect(rate(150_000)).toBe("1.2 Mb/s")
    expect(rate(125_000_000, true)).toBe("1.0G")
    expect(rate(50)).toBe("400 b/s")
  })
})

describe("separate", () => {
  it("moves a card off another, down a row at a time, and leaves clear ones alone", () => {
    const out = separate([{ id: "a", x: 0, y: 0 }, { id: "b", x: 20, y: 10 }, { id: "c", x: 400, y: 0 }])
    expect(out[0]).toEqual({ id: "a", x: 0, y: 0 })
    expect(out[1]).toEqual({ id: "b", x: 20, y: 76 })
    expect(out[2]).toEqual({ id: "c", x: 400, y: 0 })
  })
  it("keeps the dragged card where it is and moves the other", () => {
    const out = separate([{ id: "a", x: 0, y: 0 }, { id: "b", x: 0, y: 10 }], "b")
    expect(out[1].y).toBe(10)
    expect(out[0].y).toBeGreaterThanOrEqual(10 + 52)
  })
})
