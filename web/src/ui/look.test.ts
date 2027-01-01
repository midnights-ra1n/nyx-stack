import { describe, expect, it } from "vitest"
import { ACCENTS, arrange, clean, DEFAULT, lookVars, phoneTabs, resolve } from "./look"

describe("look", () => {
  it("drops what it does not understand", () => {
    expect(clean(null)).toEqual({})
    expect(clean({ theme: "neon", accent: "constructor", size: 400, start: "//evil.example", compact: "yes", later: 1 })).toEqual({})
    expect(clean({ theme: "light", accent: "", size: 110, start: "/hosts", hidden: ["/logs", "/logs", 3], tabs: ["/a", "/b", "/c", "/d", "/e"], name: "  Home lab " }))
      .toEqual({ theme: "light", accent: "", size: 110, start: "/hosts", hidden: ["/logs"], tabs: ["/a", "/b", "/c", "/d"], name: "Home lab" })
  })
  it("lets a device win over the shared look, but not over its name", () => {
    expect(resolve({ theme: "light", size: 110, name: "Home lab" }, { theme: "nyx", name: "mine" })).toEqual({ ...DEFAULT, theme: "nyx", size: 110, name: "Home lab" })
  })
  it("arranges each group and never hides the overview", () => {
    const groups = [{ label: "A", items: [{ to: "/" }, { to: "/hosts" }, { to: "/map" }, { to: "/charts" }] }, { label: "B", items: [{ to: "/logs" }] }]
    expect(arrange(groups, { hidden: ["/", "/logs"], order: ["/map", "/"] })).toEqual([{ label: "A", items: [{ to: "/map" }, { to: "/" }, { to: "/hosts" }, { to: "/charts" }] }])
  })
  it("keeps the tabs of this server", () => {
    expect(phoneTabs(["/gone", "/logs"], ["/", "/logs"], ["/"])).toEqual(["/logs"])
    expect(phoneTabs(["/gone"], ["/", "/logs"], ["/"])).toEqual(["/"])
  })
  it("leaves the colours of charts alone", () => {
    expect(lookVars("nyx", "blue")).not.toHaveProperty("--color-s1")
    expect(lookVars("light", "blue")).toMatchObject({ "--color-accent": ACCENTS.blue.light, "--color-s1": "#b85a1c", "--color-accent-ink": "#ffffff" })
    for (const a of Object.keys(ACCENTS)) expect(lookVars("nyx", a)["--color-accent-ink"]).toBe("#1b1209")
  })
})
