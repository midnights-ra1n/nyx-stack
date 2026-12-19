/// <reference path="../pb_data/types.d.ts" />
// What a host reports besides its main figures, averaged with them: load, disk traffic, each
// temperature, and each container until its rows are merged by the hour.
migrate((app) => {
  const c = app.findCollectionByNameOrId("rollups")
  c.fields.add(new JSONField({ name: "values" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("rollups")
  c.fields.removeByName("values")
  app.save(c)
})
