/// <reference path="../pb_data/types.d.ts" />
// Where a probe runs in a monitoring cluster, in order and comma-separated: `primary` or the
// name of a node. Empty: the primary, with what every node sees to confirm it.
migrate((app) => {
  const c = app.findCollectionByNameOrId("probes")
  c.fields.add(new TextField({ name: "run_from" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("probes")
  c.fields.removeByName("run_from")
  app.save(c)
})
