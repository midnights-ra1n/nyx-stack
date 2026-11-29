/// <reference path="../pb_data/types.d.ts" />
// The containers a Proxmox host had when first seen: the agent goes only in those created after.
migrate((app) => {
  const hosts = app.findCollectionByNameOrId("hosts")
  hosts.fields.add(new JSONField({ name: "ct_known" }))
  app.save(hosts)
}, (app) => {
  const hosts = app.findCollectionByNameOrId("hosts")
  hosts.fields.removeByName("ct_known")
  app.save(hosts)
})
