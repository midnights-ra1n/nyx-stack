/// <reference path="../pb_data/types.d.ts" />
// An open alert keeps what it means or what to do, for the apps that list open alerts.
migrate((app) => {
  const c = app.findCollectionByNameOrId("alerts")
  c.fields.add(new TextField({ name: "detail" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("alerts")
  c.fields.removeByName("detail")
  app.save(c)
})
