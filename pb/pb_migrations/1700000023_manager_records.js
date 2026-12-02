/// <reference path="../pb_data/types.d.ts" />
// What the manager keeps beside the inventory: files attached to records, licences and
// subscriptions, links between records, backups, DNS records, runbooks and read-only
// shares. Interventions can repeat, devices tell their power draw, cables their colour,
// subnets their DHCP pool, and decisions get a reminder.
migrate((app) => {
  const add = (name, fields) => {
    const c = app.findCollectionByNameOrId(name)
    fields.forEach((f) => c.fields.add(f))
    app.save(c)
  }
  add("decisions", [new DateField({ name: "reminded_at" })])
  // Repeats `every` `every_unit` (days, weeks, months or years) after it is done; `checklist`
  // holds its steps as a Markdown checklist, copied unticked into the next one.
  add("interventions", [new NumberField({ name: "every" }), new TextField({ name: "every_unit" }), new TextField({ name: "checklist", max: 2000000 }), new BoolField({ name: "next_made" })])
  // Average draw in watts, or the Meross plug that measures it.
  add("hardware", [new NumberField({ name: "power_w" }), new TextField({ name: "plug" })])
  add("ports", ["cable_color", "cable_length", "cable_label"].map((name) => new TextField({ name })))
  add("subnets", [new TextField({ name: "dhcp_start" }), new TextField({ name: "dhcp_end" })])

  const coll = (name, fields) => app.save(new Collection({
    type: "base",
    name,
    fields: [
      ...fields,
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  }))
  const text = (name, required = false) => ({ name, type: "text", required })
  const long = (name) => ({ name, type: "text", max: 2000000 })
  const date = (name) => ({ name, type: "date" })
  const num = (name) => ({ name, type: "number" })

  // A file attached to any record: `coll` and `record` say which.
  coll("attachments", [text("coll", true), text("record", true), text("name", true), { name: "file", type: "file", maxSelect: 1, maxSize: 52428800 }, num("size"), text("mime")])
  // `kind`: License, Subscription, Domain, VPS, Certificate, Support or Other. `period`: monthly, yearly or once.
  coll("subscriptions", [text("name", true), text("kind"), text("vendor"), text("asset"), text("license_key"), num("seats"), num("cost"), text("period"), date("starts_at"), date("expires_at"), { name: "auto_renew", type: "bool" }, text("tags"), long("notes"), date("reminded_at")])
  // `source` depends on, backs up, runs on… `target`: both are record names, as `asset` on interventions.
  coll("relations", [text("source", true), text("kind", true), text("target", true), text("note")])
  // Where a device or guest is backed up, how often, and when a restore was last tested.
  coll("backups", [text("asset", true), text("target"), text("tool"), text("schedule"), text("retention"), date("last_backup_at"), date("last_test_at"), date("reminded_at"), long("notes")])
  coll("dns_records", [text("name", true), text("type"), text("value"), text("zone"), num("ttl"), text("source"), text("note")])
  // `assets`: the record names it applies to, comma separated, as tags.
  coll("runbooks", [text("title", true), text("assets"), text("tags"), long("body")])
  // A read-only link to one record or to the network map; only the hash of its token is kept.
  coll("shares", [text("token_hash", true), text("coll", true), text("record"), text("label"), date("expires_at")])
}, (app) => {
  ;["attachments", "subscriptions", "relations", "backups", "dns_records", "runbooks", "shares"].forEach((n) => app.delete(app.findCollectionByNameOrId(n)))
  const drop = (name, fields) => {
    const c = app.findCollectionByNameOrId(name)
    fields.forEach((f) => c.fields.removeByName(f))
    app.save(c)
  }
  drop("decisions", ["reminded_at"])
  drop("interventions", ["every", "every_unit", "checklist", "next_made"])
  drop("hardware", ["power_w", "plug"])
  drop("ports", ["cable_color", "cable_length", "cable_label"])
  drop("subnets", ["dhcp_start", "dhcp_end"])
})
