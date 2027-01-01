/// <reference path="../pb_data/types.d.ts" />
// Planned maintenance: what stays out of alerts, from when and for how long, once or repeated.
// `start` is a local time of the server, as 2027-01-05T03:00: a repeat keeps its hour when the
// clocks change.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "maintenance_windows",
    fields: [
      { name: "name", type: "text", required: true },
      { name: "start", type: "text", required: true },
      { name: "minutes", type: "number" },
      // Empty for once, else daily, weekly or monthly.
      { name: "repeat", type: "text" },
      { name: "everything", type: "bool" },
      { name: "hosts", type: "json" },
      { name: "tags", type: "text" },
      { name: "probes", type: "json" },
      { name: "enabled", type: "bool" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("maintenance_windows"))
})
