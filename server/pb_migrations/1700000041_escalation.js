/// <reference path="../pb_data/types.d.ts" />
// Rules of schedule `unacked`: they tell of alerts nobody took care of, this many minutes after
// they opened, then again every so many. An alert keeps when each rule last told of it.
migrate((app) => {
  const rules = app.findCollectionByNameOrId("notif_rules")
  rules.fields.add(new NumberField({ name: "after_min", min: 0 }))
  rules.fields.add(new NumberField({ name: "repeat_min", min: 0 }))
  app.save(rules)
  const alerts = app.findCollectionByNameOrId("alerts")
  alerts.fields.add(new JSONField({ name: "escalated" }))
  app.save(alerts)
}, (app) => {
  const rules = app.findCollectionByNameOrId("notif_rules")
  rules.fields.removeByName("after_min")
  rules.fields.removeByName("repeat_min")
  app.save(rules)
  const alerts = app.findCollectionByNameOrId("alerts")
  alerts.fields.removeByName("escalated")
  app.save(alerts)
})
