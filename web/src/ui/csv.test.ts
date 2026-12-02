import { describe, expect, it } from "vitest"
import { norm, parseCsv } from "./csv"

describe("parseCsv", () => {
  it("reads quoted fields, doubled quotes and line breaks inside quotes", () => {
    expect(parseCsv('name,notes\r\nnas,"two, words"\npve,"said ""hi""\nnext line"\n')).toEqual([["name", "notes"], ["nas", "two, words"], ["pve", 'said "hi"\nnext line']])
  })
  it("guesses a semicolon or a tab as the separator and skips blank lines", () => {
    expect(parseCsv("﻿Nom;Modèle\n\nnas;DS920+")).toEqual([["Nom", "Modèle"], ["nas", "DS920+"]])
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]])
  })
  it("matches headings without case, accents or punctuation", () => {
    expect(norm("Numéro de série")).toBe(norm("numero_de_serie"))
  })
})
