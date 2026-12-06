import { describe, expect, it } from "vitest"
import { fromDeployment, fromIntervention, fromTask, groupWork, periodOf } from "./work"

describe("work items", () => {
  it("closes each kind on its own states", () => {
    expect(fromIntervention({ id: "i", title: "Swap disk", status: "doing" }).open).toBe(true)
    expect(fromIntervention({ id: "i", title: "Swap disk", status: "cancelled" }).open).toBe(false)
    expect(fromDeployment({ id: "d", name: "v2", status: "running" }).open).toBe(true)
    expect(fromDeployment({ id: "d", name: "v2", status: "failed" }).open).toBe(false)
    expect(fromDeployment({ id: "d", name: "v2" })).toMatchObject({ state: "planned", open: true })
  })
  it("keeps calendar events read-only, and behind us once their day has passed", () => {
    expect(fromTask({ id: "e", title: "Meeting", kind: "event", due: "2000-01-01 10:00:00.000Z" })).toMatchObject({ readOnly: true, open: false })
    expect(fromTask({ id: "t", title: "Rack", description: "- [x] a\n- [ ] b", done: false })).toMatchObject({ state: "todo", open: true, checklist: { done: 1, total: 2 } })
  })
})

describe("grouping work", () => {
  const today = Date.parse("2026-12-05")
  const at = (d: string) => `${d} 00:00:00.000Z`
  const items = [
    fromIntervention({ id: "a", title: "Swap disk", status: "todo", asset: "nas", scheduled_at: at("2026-12-01") }),
    fromIntervention({ id: "b", title: "Dust", status: "done", asset: "pve", scheduled_at: at("2026-12-01") }),
    fromDeployment({ id: "c", name: "v2", target: "nas", scheduled_at: at("2026-12-09") }),
    fromTask({ id: "d", title: "Label cables", done: false }),
  ]
  it("puts late open work first, finished work in its own period", () => {
    expect(groupWork(items, "due", today).map(([g, rows]) => [g, rows.map((w) => w.id)])).toEqual([["Late", ["a"]], ["Next 7 days", ["c"]], ["Earlier", ["b"]], ["No date", ["d"]]])
    expect(periodOf(items[0], today)).toBe("Late")
    expect(periodOf(items[1], today)).toBe("Earlier")
    expect(periodOf(items[3], today)).toBe("No date")
  })
  it("orders kinds and targets steadily, untargeted last", () => {
    expect(groupWork(items, "kind").map(([g]) => g)).toEqual(["Tasks", "Interventions", "Deployments"])
    expect(groupWork(items, "target").map(([g, rows]) => [g, rows.length])).toEqual([["nas", 2], ["pve", 1], ["No target", 1]])
    expect(groupWork(items, "state").map(([g]) => g)).toEqual(["To do", "Done", "Planned"])
  })
})
