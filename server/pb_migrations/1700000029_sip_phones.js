/// <reference path="../pb_data/types.d.ts" />
// Phones are SIP desk phones (Mitel, Yealink, Snom…) or mobiles: `phone_kind` tells which
// (empty reads as SIP), with the extension and the SIP server a desk phone registers to.
migrate((app) => {
  const hw = app.findCollectionByNameOrId("hardware")
  hw.fields.add(new TextField({ name: "phone_kind" }))
  hw.fields.add(new TextField({ name: "sip_extension" }))
  hw.fields.add(new TextField({ name: "sip_server" }))
  app.save(hw)
}, (app) => {
  const hw = app.findCollectionByNameOrId("hardware")
  ;["phone_kind", "sip_extension", "sip_server"].forEach((name) => hw.fields.removeByName(name))
  app.save(hw)
})
