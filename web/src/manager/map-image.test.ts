import { describe, expect, it } from "vitest"
import { placeStreams } from "./map-image"

const stream = (seconds: number, back = false) => ({ el: { style: { strokeDashoffset: "" } }, seconds, back })

describe("placeStreams", () => {
  it("runs each stream a whole number of dashes per loop, so the GIF loops without a jump", () => {
    const s = [stream(0.5), stream(1.8, true)]
    placeStreams(s, 0, 2)
    const start = s.map((x) => Math.abs(Number(x.el.style.strokeDashoffset)))
    placeStreams(s, 0.999999, 2)
    s.forEach((x, i) => expect(Math.abs(Number(x.el.style.strokeDashoffset)) % 24).toBeCloseTo(start[i] === 0 ? 24 : start[i], 1))
  })
  it("moves a stream the other way when it runs back", () => {
    const s = [stream(2), stream(2, true)]
    placeStreams(s, 0.25, 2)
    expect(Number(s[0].el.style.strokeDashoffset)).toBe(-6)
    expect(Number(s[1].el.style.strokeDashoffset)).toBe(6)
  })
  it("keeps a stream that starts half a dash ahead half a dash ahead", () => {
    const s = [{ ...stream(2), lead: 0.5 }]
    placeStreams(s, 0, 2)
    expect(Number(s[0].el.style.strokeDashoffset)).toBe(-12)
  })
})
