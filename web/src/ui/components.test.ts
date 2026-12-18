import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { Gauge } from "./components"

const gauge = (value: number | null) => renderToStaticMarkup(createElement(Gauge, { label: "CPU", value }))

test("a gauge without a value shows a dash, and a real zero stays a zero", () => {
  expect(gauge(null)).toContain(">—</div>")
  expect(gauge(null)).not.toContain("0 %")
  expect(gauge(0)).toContain(">0 %</div>")
})
