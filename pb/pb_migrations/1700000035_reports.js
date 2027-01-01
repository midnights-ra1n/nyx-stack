/// <reference path="../pb_data/types.d.ts" />
// Weekly and monthly reports: what happened in a period, next to the one before. Kept as they
// were written, as the history they come from is merged, then deleted.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "reports",
    fields: [
      // week or month.
      { name: "kind", type: "text", required: true },
      // The first day of the period, as 2026-12-28.
      { name: "start", type: "text", required: true },
      { name: "data", type: "json", maxSize: 5000000 },
      { name: "created", type: "autodate", onCreate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_reports_period ON reports (kind, start)"],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("reports"))
})
