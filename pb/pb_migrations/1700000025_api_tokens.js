/// <reference path="../pb_data/types.d.ts" />
// Personal API tokens: only their SHA-256 is kept. `scope` is "read" or "write", `expires`
// empty for never, `hint` the first and last characters, to tell tokens apart.
migrate((app) => {
  app.save(new Collection({
    type: "base",
    name: "api_tokens",
    fields: [
      { name: "user", type: "text", required: true, max: 0 },
      { name: "name", type: "text", required: true, max: 0 },
      { name: "token_hash", type: "text", required: true, max: 0 },
      { name: "hint", type: "text", max: 0 },
      { name: "scope", type: "text", max: 0 },
      { name: "expires", type: "date" },
      { name: "last_used", type: "date" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_api_tokens_hash ON api_tokens (token_hash)", "CREATE INDEX idx_api_tokens_user ON api_tokens (user)"],
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("api_tokens"))
})
