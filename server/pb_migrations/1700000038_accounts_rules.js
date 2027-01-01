/// <reference path="../pb_data/types.d.ts" />
// PocketBase comes with a `users` collection where anyone who reaches it may sign up, and change
// their own record. Nyx's accounts are made and changed by its servers only, as all the rest.
migrate((app) => {
  const c = app.findCollectionByNameOrId("users")
  c.listRule = c.viewRule = c.createRule = c.updateRule = c.deleteRule = null
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("users")
  c.listRule = c.viewRule = c.updateRule = c.deleteRule = "id = @request.auth.id"
  c.createRule = ""
  app.save(c)
})
