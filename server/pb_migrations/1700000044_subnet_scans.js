/// <reference path="../pb_data/types.d.ts" />
// Subnets scanned on a schedule, and the devices found there that the IPAM does not know: one
// record each, by MAC address where the manager can see it, else by address.
migrate((app) => {
  const subnets = app.findCollectionByNameOrId("subnets")
  subnets.fields.add(new NumberField({ name: "scan_every", min: 0 }))
  subnets.fields.add(new DateField({ name: "scanned_at" }))
  app.save(subnets)
  app.save(new Collection({
    type: "base",
    name: "ip_finds",
    fields: [
      { name: "key", type: "text", required: true },
      { name: "address", type: "text", required: true },
      { name: "mac", type: "text" },
      { name: "subnet", type: "text" },
      { name: "last_seen", type: "date" },
      // Known to whoever looks after this network, and not worth a record.
      { name: "dismissed", type: "bool" },
      { name: "created", type: "autodate", onCreate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_ip_finds_key ON ip_finds (key)"],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("ip_finds"))
  const subnets = app.findCollectionByNameOrId("subnets")
  subnets.fields.removeByName("scan_every")
  subnets.fields.removeByName("scanned_at")
  app.save(subnets)
})
