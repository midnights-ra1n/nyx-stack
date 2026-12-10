import { expect, it } from "vitest"
import { auditText } from "./accounts"

it("tells an audit line in words, and shows a route it has none for", () => {
  expect(auditText({ action: "PATCH /api/c/{coll}/{id}", target: "probes Website" })).toEqual(["Changed", "probes Website"])
  expect(auditText({ action: "POST /api/sync", target: "" })).toEqual(["Added", "sync"])
  expect(auditText({ action: "POST /api/hosts/{id}/command", target: "nas" })).toEqual(["Sent a command", "nas"])
})
