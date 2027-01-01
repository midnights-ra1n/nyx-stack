import { describe, expect, it } from "vitest"
import { hoursLeft } from "./disks"
import { capacity } from "./fs-groups"

describe("storage capacity", () => {
  it("adds up plain file systems", () => {
    expect(capacity([{ host_id: "a", device: "/dev/sda1", used: 10, total: 30 }, { host_id: "b", device: "/dev/sda1", used: 5, total: 10 }])).toEqual({ used: 15, free: 25, total: 40 })
  })
  it("counts the free space of a ZFS pool once, per host", () => {
    const d = (host_id: string, device: string, used: number) => ({ host_id, fs: "zfs", device, used, total: used + 100 })
    expect(capacity([d("a", "rpool/ROOT", 10), d("a", "rpool/data", 20), d("b", "rpool/ROOT", 5)])).toEqual({ used: 35, free: 200, total: 235 })
  })
})

describe("disk life left", () => {
  it("projects the wear so far", () => {
    expect(hoursLeft(90, 8760)).toBeCloseTo(8760 * 9)
    expect(hoursLeft(0, 8760)).toBe(0)
    expect([hoursLeft(100, 8760), hoursLeft(null, 8760), hoursLeft(50, 0)]).toEqual([null, null, null])
  })
})
