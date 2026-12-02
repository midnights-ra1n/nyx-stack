import { describe, expect, it } from "vitest"
import { parseBlocks, safeHref } from "./markdown"

describe("parseBlocks", () => {
  it("reads headings, checklists, numbered steps, code and paragraphs", () => {
    const src = "# Replace a disk\n\nWhen **ZFS** says so.\nStill the same paragraph.\n\n- [ ] Find the bay\n- [x] Order the disk\n\n1. Offline it\n2. Swap it\n\n```sh\nzpool replace tank sdb\n```\n---\n> Careful"
    expect(parseBlocks(src)).toEqual([
      { kind: "h", level: 1, text: "Replace a disk" },
      { kind: "p", text: "When **ZFS** says so. Still the same paragraph." },
      { kind: "list", ordered: false, items: [{ text: "Find the bay", done: false }, { text: "Order the disk", done: true }] },
      { kind: "list", ordered: true, items: [{ text: "Offline it" }, { text: "Swap it" }] },
      { kind: "code", text: "zpool replace tank sdb", lang: "sh" },
      { kind: "hr" },
      { kind: "quote", text: "Careful" },
    ])
  })
  it("keeps links to the web and to the app only", () => {
    expect(safeHref("javascript:alert(1)")).toBe("")
    expect(safeHref("//evil.example")).toBe("")
    expect(safeHref("https://pve.lan:8006")).toBe("https://pve.lan:8006")
    expect(safeHref("/hardware/abc")).toBe("/hardware/abc")
  })
})
