/// <reference path="../pb_data/types.d.ts" />
// Who takes care of an open alert, since when, and what they say about it.
migrate((app) => {
  const c = app.findCollectionByNameOrId("alerts")
  c.fields.add(new DateField({ name: "acked_at" }))
  c.fields.add(new TextField({ name: "acked_by" }))
  c.fields.add(new TextField({ name: "ack_note", max: 1000 }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("alerts")
  for (const f of ["acked_at", "acked_by", "ack_note"]) c.fields.removeByName(f)
  app.save(c)
})
