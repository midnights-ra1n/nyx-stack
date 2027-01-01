/// <reference path="../pb_data/types.d.ts" />
// The second step at sign-in: the secret of the authenticator app, the last code used and the
// hashes of the recovery codes. Empty: the password is enough. Hidden: signing in to the database
// does not give it.
migrate((app) => {
  const c = app.findCollectionByNameOrId("users")
  c.fields.add(new JSONField({ name: "totp", hidden: true }))
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("users")
  c.fields.removeByName("totp")
  app.save(c)
})
