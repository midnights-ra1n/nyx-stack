/// <reference path="../pb_data/types.d.ts" />
// Proxmox application containers made from an OCI image: the image they follow, and the digest
// it had when Nyx last made them again from it, to tell when a newer one is out.
migrate((app) => {
  const c = app.findCollectionByNameOrId("hosts")
  c.fields.add(new TextField({ name: "oci_image", max: 255 }))
  c.fields.add(new TextField({ name: "oci_digest" }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("hosts")
  c.fields.removeByName("oci_image")
  c.fields.removeByName("oci_digest")
  app.save(c)
})
