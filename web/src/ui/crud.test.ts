import { describe, expect, it } from "vitest"
import { bulkFields, cellValue, type Col, columnChoices, csvRecords, guessMapping, mergeSteps, nextNames, tabsOf } from "./crud"

const COLS: Col[] = [
  { key: "category", label: "Category", type: "select", options: ["Server"], formOnly: true },
  { key: "name", label: "Name", required: true },
  { key: "category", label: "Category", type: "select", options: ["Server"], listOnly: true },
  { key: "serial", label: "Serial", mono: true },
  { key: "cpu", label: "CPU", formOnly: true },
  { key: "notes", label: "Notes", type: "area", formOnly: true },
  { key: "supplier", label: "Supplier", formOnly: true, tab: "Management" },
  { key: "price", label: "Price", type: "number", formOnly: true },
]

describe("record tabs", () => {
  it("opens a tab at each field naming one, the next fields follow it", () => {
    const t = tabsOf(COLS.filter((c) => !c.listOnly))
    expect(t.map((x) => x.id)).toEqual(["General", "Management"])
    expect(t[1].cols.map((c) => c.key)).toEqual(["supplier", "price"])
  })
})

describe("list columns", () => {
  it("offers each field once, at the place of its list version, and never long text", () => {
    const c = columnChoices(COLS)
    expect(c.map((x) => x.key)).toEqual(["name", "category", "serial", "cpu", "supplier", "price"])
    expect(c.find((x) => x.key === "category")?.listOnly).toBe(true)
  })

  it("sets in bulk only fields that are not unique to a record", () => {
    expect(bulkFields(COLS).map((c) => c.key)).toEqual(["category", "cpu", "supplier"])
  })
})

describe("nextNames", () => {
  it("offers the next number of each series, keeping its zeros", () => {
    expect(nextNames([{ name: "pve-01" }, { name: "pve-03" }, { name: "nas" }, { name: "sw9" }]).sort()).toEqual(["pve-04", "sw10"])
  })
})

describe("CSV import", () => {
  const cols: Col[] = [
    { key: "name", label: "Name", required: true },
    { key: "serial", label: "Serial number" },
    { key: "price", label: "Price", type: "number" },
    { key: "purchased_at", label: "Purchased", type: "date" },
    { key: "status", label: "Status", type: "select", options: ["In service", "Spare"] },
    { key: "rack", label: "Place", type: "select", choices: [{ value: "r1", label: "Rack A" }] },
    { key: "tags", label: "Tags", type: "tags" },
    { key: "racked", label: "Racked", type: "bool" },
  ]
  it("matches headings to fields by key or label", () => {
    expect(guessMapping(["NAME", "serial number", "Colour", "purchased_at"], cols)).toEqual(["name", "serial", "", "purchased_at"])
  })
  it("turns cells into the values each field keeps", () => {
    expect(cellValue(cols[2], "1 299,90")).toBe(1299.9)
    expect(cellValue(cols[3], "03/04/2025")).toBe("2025-04-03 00:00:00.000Z")
    expect(cellValue(cols[3], "2025-04-03T10:00")).toBe("2025-04-03 00:00:00.000Z")
    expect(cellValue(cols[4], "in service")).toBe("In service")
    expect(cellValue(cols[5], "rack a")).toBe("r1")
    expect(cellValue(cols[5], "nowhere")).toBe("")
    expect(cellValue(cols[6], "lab; prod")).toBe("lab,prod")
    expect(cellValue(cols[7], "Oui")).toBe(true)
  })
  it("leaves out empty cells and unmapped columns", () => {
    expect(csvRecords([["nas", "", "ignored"]], ["name", "serial", ""], cols)).toEqual([{ name: "nas" }])
  })
})

describe("steps of an add form", () => {
  const f = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${n}${i}`, label: "x" }))
  it("joins short sections to their neighbour", () => {
    const steps = mergeSteps([{ cols: f(1) }, { title: "Identity", cols: f(4) }, { title: "Where", cols: f(5) }, { title: "Notes", cols: f(1) }, { title: "Purchase", cols: f(5) }, { title: "Warranty", cols: f(2) }])
    expect(steps.map((s) => [s.title, s.cols.length])).toEqual([["Identity", 5], ["Where", 6], ["Purchase", 7]])
  })
  it("keeps a lone short section", () => {
    expect(mergeSteps([{ title: "Only", cols: f(1) }]).map((s) => s.cols.length)).toEqual([1])
  })
})
