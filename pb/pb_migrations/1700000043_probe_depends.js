/// <reference path="../pb_data/types.d.ts" />
// What a probe is reached through: the id of another probe, or `host:` and the id of a host.
// While that is down, the probe does not alert.
migrate((app) => {
  const c = app.findCollectionByNameOrId("probes")
  c.fields.add(new TextField({ name: "depends_on" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("probes")
  c.fields.removeByName("depends_on")
  app.save(c)
})
