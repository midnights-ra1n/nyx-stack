/// <reference path="../pb_data/types.d.ts" />
// The public key a browser seals sudo passwords with for this host, once a person trusted it.
migrate((app) => {
  const c = app.findCollectionByNameOrId("hosts")
  c.fields.add(new TextField({ name: "sudo_key", max: 200 }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("hosts")
  c.fields.removeByName("sudo_key")
  app.save(c)
})
