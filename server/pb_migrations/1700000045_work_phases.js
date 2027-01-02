/// <reference path="../pb_data/types.d.ts" />
// The phases of a piece of work, drawn as bars on the manager's Gantt: a JSON list of
// `{kind, start, end, note}`, empty for none.
migrate((app) => {
  for (const name of ["tasks", "interventions", "deployments", "decisions"]) {
    const c = app.findCollectionByNameOrId(name)
    c.fields.add(new TextField({ name: "phases", max: 100000 }))
    app.save(c)
  }
}, (app) => {
  for (const name of ["tasks", "interventions", "deployments", "decisions"]) {
    const c = app.findCollectionByNameOrId(name)
    c.fields.removeByName("phases")
    app.save(c)
  }
})
