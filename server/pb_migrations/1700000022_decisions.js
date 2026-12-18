/// <reference path="../pb_data/types.d.ts" />
// Decisions: why the homelab is the way it is (a choice of hardware, software or design),
// proposed, then accepted or rejected, as an architecture decision record.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "decisions",
    fields: [
      { name: "title", type: "text", required: true },
      // proposed, accepted, rejected or superseded.
      { name: "status", type: "text" },
      // What it is about: a device, a service or a part of the network.
      { name: "scope", type: "text" },
      { name: "scheduled_at", type: "date" },
      { name: "done_at", type: "date" },
      { name: "owner", type: "text" },
      { name: "tags", type: "text" },
      { name: "context", type: "text", max: 2000000 },
      { name: "options", type: "text", max: 2000000 },
      { name: "notes", type: "text", max: 2000000 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("decisions"))
})
