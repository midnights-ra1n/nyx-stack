/// <reference path="../pb_data/types.d.ts" />
// A SIP desk phone names the phone system it belongs to (PABX, IPBX, FreePBX…):
// `hardware:<id>` for a device of the inventory, `virtual:<id>` for a VM or a container.
migrate((app) => {
  const hw = app.findCollectionByNameOrId("hardware")
  hw.fields.add(new TextField({ name: "pbx" }))
  app.save(hw)
}, (app) => {
  const hw = app.findCollectionByNameOrId("hardware")
  hw.fields.removeByName("pbx")
  app.save(hw)
})
