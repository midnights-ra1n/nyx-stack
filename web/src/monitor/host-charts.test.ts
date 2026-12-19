import { expect, test } from "vitest"
import { chartPanels, family } from "./host-charts"

test("containers past the limit are summed, so that a stack still reaches the real total", () => {
  const s = family({ "ctcpu:a": [[1, 5], [2, 5]], "ctcpu:b": [[1, 1], [2, 2]], "ctcpu:c": [[2, 3]], load1: [[1, 9]] }, "ctcpu:", 1)
  expect(s.map((x) => x.name)).toEqual(["a", "Others"])
  expect(s[1].values).toEqual([{ t: 1, v: 1 }, { t: 2, v: 5 }])
})

test("a chart the host has no data for is left out, the main ones stay", () => {
  const gone = chartPanels({ h: {}, points: [], details: { load1: [[1, 1]] }, thresholds: {} }).filter((p) => p.absent).map((p) => p.id)
  expect(gone).toContain("ctcpu")
  expect(gone).not.toContain("loadavg")
  expect(gone).not.toContain("cpu")
})
