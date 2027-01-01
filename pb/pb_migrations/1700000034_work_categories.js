/// <reference path="../pb_data/types.d.ts" />
// Categories to sort the manager's work into, each with its colour, in the order they are
// listed. One per task, intervention, deployment or decision, where tags can be many.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "work_categories",
    fields: [
      { name: "name", type: "text", required: true },
      // A series colour of the interface, s1 to s8.
      { name: "color", type: "text" },
      { name: "position", type: "number" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  }))
  for (const name of ["tasks", "interventions", "deployments", "decisions"]) {
    const c = app.findCollectionByNameOrId(name)
    // The id of its category; empty for none.
    c.fields.add(new TextField({ name: "category" }))
    app.save(c)
  }
}, (app) => {
  for (const name of ["tasks", "interventions", "deployments", "decisions"]) {
    const c = app.findCollectionByNameOrId(name)
    c.fields.removeByName("category")
    app.save(c)
  }
  app.delete(app.findCollectionByNameOrId("work_categories"))
})
