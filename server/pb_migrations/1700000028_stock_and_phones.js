/// <reference path="../pb_data/types.d.ts" />
// Where spare parts are kept (a drawer, a box, a cupboard) and how many of each, so the
// components page can tell what is in stock and what runs low; and phones in the inventory,
// with their IMEI and number.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "stock_places",
    fields: [
      { name: "name", type: "text", required: true },
      { name: "location", type: "text" },
      { name: "notes", type: "text", max: 2000000 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  }))
  const parts = app.findCollectionByNameOrId("components")
  // The stock place's id while it is not fitted in a device; how many alike; warn below `min_quantity`.
  parts.fields.add(new TextField({ name: "stock_place" }))
  parts.fields.add(new NumberField({ name: "quantity" }))
  parts.fields.add(new NumberField({ name: "min_quantity" }))
  app.save(parts)
  const hw = app.findCollectionByNameOrId("hardware")
  hw.fields.add(new TextField({ name: "imei" }))
  hw.fields.add(new TextField({ name: "phone_number" }))
  app.save(hw)
}, (app) => {
  app.delete(app.findCollectionByNameOrId("stock_places"))
  const parts = app.findCollectionByNameOrId("components")
  ;["stock_place", "quantity", "min_quantity"].forEach((name) => parts.fields.removeByName(name))
  app.save(parts)
  const hw = app.findCollectionByNameOrId("hardware")
  ;["imei", "phone_number"].forEach((name) => hw.fields.removeByName(name))
  app.save(hw)
})
