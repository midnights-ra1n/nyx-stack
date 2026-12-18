/// <reference path="../pb_data/types.d.ts" />
// A Docker container of the virtual inventory says which image it runs.
migrate((app) => {
  const c = app.findCollectionByNameOrId("virtual_assets")
  c.fields.add(new TextField({ name: "image" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("virtual_assets")
  c.fields.removeByName("image")
  app.save(c)
})
