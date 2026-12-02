/**
 * CSV as spreadsheets write it (RFC 4180): quoted fields may hold separators, quotes doubled
 * and line breaks. The separator is guessed from the first line: comma, semicolon or tab,
 * as French spreadsheets often use a semicolon.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "")
  const first = src.split(/\r?\n/, 1)[0] ?? ""
  const [sep] = [",", ";", "\t"].map((s) => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0]
  const rows: string[][] = []
  let row: string[] = [], field = "", quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === "") quoted = true
    else if (c === sep) { row.push(field); field = "" }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++
      row.push(field); field = ""
      if (row.some((f) => f !== "")) rows.push(row)
      row = []
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f !== "")) rows.push(row)
  return rows.map((r) => r.map((f) => f.trim()))
}

/** Lowercase, without accents or punctuation, to match a column heading to a field. */
export const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "")
