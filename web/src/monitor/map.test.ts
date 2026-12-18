import { describe, expect, it } from "vitest"
import { autoLayout, connector, enrich, figures, frameOf, hubState, type MapNode, zoomed } from "./map"

const node = (parent: number | null = null, state: MapNode["state"] = "ok"): MapNode => ({ label: "n", state, type: "vm", parent })
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

describe("autoLayout", () => {
  it("keeps nodes apart, even on a crowded homelab", () => {
    const nodes = [node(), ...Array.from({ length: 30 }, () => node(0)), ...Array.from({ length: 12 }, () => node())]
    const at = autoLayout(nodes)
    for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) expect(distance(at[i], at[j])).toBeGreaterThan(50)
  })
  it("puts children further out, on their parent's side", () => {
    const at = autoLayout([node(), node(), node(0)])
    expect(distance(at[2], { x: 0, y: 0 })).toBeGreaterThan(distance(at[0], { x: 0, y: 0 }))
    expect(distance(at[2], at[0])).toBeLessThan(distance(at[2], at[1]))
  })
  it("gives the same answer each time, so that a refresh moves nothing", () => {
    const nodes = [node(), node(0), node(0), node()]
    expect(autoLayout(nodes)).toEqual(autoLayout(nodes))
  })
  it("copes with an empty fleet", () => {
    expect(autoLayout([])).toEqual([])
  })
  it("shares the leaves between both sides of the hub", () => {
    const at = autoLayout(Array.from({ length: 10 }, () => node()))
    expect(at.filter((p) => p.x > 0)).toHaveLength(5)
    expect(at.filter((p) => p.x < 0)).toHaveLength(5)
  })
  it("staggers many guests in two columns, half a row apart", () => {
    const at = autoLayout([node(), ...Array.from({ length: 6 }, () => node(0))]).slice(1)
    expect(new Set(at.map((p) => p.x)).size).toBe(2)
    expect(Math.max(...at.map((p) => p.y)) - Math.min(...at.map((p) => p.y))).toBe(2.5 * 84)
  })
  it("sits a parent level with the middle of its children", () => {
    const at = autoLayout([node(), node(0), node(0), node(0)])
    expect(at[0].y).toBe(at[2].y)
    expect(at[1].y).toBeLessThan(at[3].y)
  })
})

describe("connector", () => {
  it("leaves and reaches the sides that face each other", () => {
    expect(connector({ x: 0, y: 0 }, 20, { x: 100, y: 50 }, 40)).toMatchObject({ from: { x: 10, y: 0 }, to: { x: 80, y: 50 } })
    expect(connector({ x: 0, y: 0 }, 20, { x: -100, y: 0 }, 40)).toMatchObject({ from: { x: -10, y: 0 }, to: { x: -80, y: 0 } })
  })
})

describe("hubState", () => {
  it("is the worst of the fleet, a stopped guest being a warning", () => {
    expect(hubState([node(), node()])).toBe("ok")
    expect(hubState([node(null, "off")])).toBe("warn")
    expect(hubState([node(null, "off"), node(null, "crit")])).toBe("crit")
  })
})

describe("zoomed", () => {
  it("keeps the point under the pointer in place", () => {
    const v = zoomed({ k: 1, x: 10, y: 20 }, 100, 50, 2)
    expect([v.k, (100 - v.x) / v.k, (50 - v.y) / v.k]).toEqual([2, 90, 30])
  })
  it("stops at its limits", () => {
    expect(zoomed({ k: 3.5, x: 0, y: 0 }, 0, 0, 2).k).toBe(4)
    expect(zoomed({ k: 0.4, x: 0, y: 0 }, 0, 0, 0.5).k).toBe(0.3)
  })
})

describe("cards", () => {
  it("show the figures they were sent, and none on a public page", () => {
    expect(figures({ Address: "10.0.0.2", CPU: "12 %", Memory: "40 %", Temperature: "45 °C" })).toBe("CPU 12 % · RAM 40 % · 45 °C")
    expect(figures({ CPU: null, Latency: "8 ms" })).toBe("8 ms")
    expect(figures(undefined)).toBe("")
  })
  it("frame a host with what it runs", () => {
    const f = frameOf([{ x: 0, y: 0 }, { x: 300, y: 100 }], [0, 1])
    expect(f.x).toBeLessThan(-100)
    expect(f.x + f.w).toBeGreaterThan(400)
    expect(f.y + f.h).toBeGreaterThan(130)
  })
})

describe("enrich", () => {
  const th = { mem_warn: 75, mem_crit: 90 }
  const host = (more: object) => ({ id: "h", status: "ok", installed: true, muted: false, cpu: 10, mem: 80, disk: 95, issues: [], ...more })
  const live = (state: MapNode["state"], more: object = {}) => enrich({ ...node(null, state), id: "h" }, [host({ status: state, ...more })], [], th).live!
  it("draws the bars at the thresholds' levels, and none once offline", () => {
    expect(live("ok").bars!.map((b) => b.level)).toEqual(["ok", "warn", "crit"])
    expect(live("off").bars).toEqual([])
  })
  it("blinks on trouble, not for a muted host or one that never had an agent", () => {
    expect([live("ok"), live("crit"), live("off")].map((l) => l.trouble)).toEqual([false, true, true])
    expect([live("crit", { muted: true }), live("off", { installed: false })].map((l) => l.trouble)).toEqual([false, false])
  })
})
