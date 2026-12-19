import { expect, test } from "vitest"
import { nearest, runs, timeTicks } from "./time-chart"

const at = (s: string) => new Date(s).getTime() / 1000

test("time ticks fall on round local times, as many as fit", () => {
  expect(timeTicks(at("2026-12-09T10:07:00"), at("2026-12-09T11:07:00"), 6).map((v) => new Date(v * 1000).getMinutes())).toEqual([10, 20, 30, 40, 50, 0])
  const days = timeTicks(at("2026-10-20T10:00:00"), at("2026-10-30T10:00:00"), 11)
  expect(days.length).toBe(10)
  expect(days.every((v) => new Date(v * 1000).getHours() === 0), "at midnight, across a clock change").toBe(true)
})

test("a silence cuts the line rather than joining its ends", () => {
  const p = [0, 60, 120, 1000, 1060].map((t) => ({ t, v: 1 }))
  expect(runs(p).map((r) => r.length)).toEqual([3, 2])
  expect(runs([0, 300, 600, 615, 630].map((t) => ({ t, v: 1 }))).length, "a change of pace is no silence").toBe(1)
  expect(runs([]).length).toBe(0)
})

test("the pointer snaps to the nearest sample", () => {
  expect([-5, 0, 14, 16, 99].map((v) => nearest([0, 10, 20], v))).toEqual([0, 0, 1, 2, 2])
  expect(nearest([7], 100)).toBe(0)
})
