/// <reference path="../pb_data/types.d.ts" />
// Read-only accounts and a log of who changed what. Hosts and probes kept out of alerts
// until a date. Website probes that look for a text, and heartbeat probes, which have no
// target: a job calls Nyx. A backup can take its date from such a heartbeat.
migrate((app) => {
  const add = (name, fields) => {
    const c = app.findCollectionByNameOrId(name)
    fields.forEach((f) => c.fields.add(f))
    app.save(c)
  }
  // `viewer`, or empty for an administrator, as every account was until now.
  add("users", [new TextField({ name: "role" })])
  add("hosts", [new DateField({ name: "muted_until" })])
  add("probes", [new DateField({ name: "muted_until" }), new TextField({ name: "keyword" }), new TextField({ name: "push_token" }), new DateField({ name: "last_push" })])
  add("backups", [new TextField({ name: "heartbeat" })])

  const probes = app.findCollectionByNameOrId("probes")
  probes.fields.getByName("target").required = false
  app.save(probes)

  app.save(new Collection({
    type: "base",
    name: "audit",
    fields: [
      { name: "who", type: "text" },
      { name: "via", type: "text" },
      { name: "action", type: "text", required: true },
      { name: "target", type: "text" },
      { name: "detail", type: "text", max: 2000 },
      { name: "created", type: "autodate", onCreate: true },
    ],
    indexes: ["CREATE INDEX idx_audit_created ON audit (created)"],
  }))

  // Tokens restored from a backup belonged to an account that was not: they now need a real one.
  const owner = app.findAllRecords("users")[0]
  if (owner) {
    app.findAllRecords("api_tokens").forEach((t) => {
      try { app.findRecordById("users", t.get("user")) } catch { t.set("user", owner.id); app.save(t) }
    })
  }
}, (app) => {
  app.delete(app.findCollectionByNameOrId("audit"))
  const drop = (name, fields) => {
    const c = app.findCollectionByNameOrId(name)
    fields.forEach((f) => c.fields.removeByName(f))
    app.save(c)
  }
  drop("users", ["role"])
  drop("hosts", ["muted_until"])
  drop("probes", ["muted_until", "keyword", "push_token", "last_push"])
  drop("backups", ["heartbeat"])
})
