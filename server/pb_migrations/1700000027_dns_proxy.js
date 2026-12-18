/// <reference path="../pb_data/types.d.ts" />
// A DNS record can be a host of a reverse proxy: which one, and the service behind it.
migrate((app) => {
  const c = app.findCollectionByNameOrId("dns_records")
  c.fields.add(new TextField({ name: "proxy" }))
  c.fields.add(new TextField({ name: "backend" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("dns_records")
  c.fields.removeByName("proxy")
  c.fields.removeByName("backend")
  app.save(c)
})
