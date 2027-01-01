/// <reference path="../pb_data/types.d.ts" />
// When an alert opened, if not when its record was made: one copied between the monitors of a
// cluster keeps its own time.
migrate((app) => {
  const c = app.findCollectionByNameOrId("alerts")
  c.fields.add(new DateField({ name: "started_at" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("alerts")
  c.fields.removeByName("started_at")
  app.save(c)
})
