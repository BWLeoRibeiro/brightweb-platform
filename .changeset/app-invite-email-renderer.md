---
"@brightweblabs/module-orgs": minor
"@brightweblabs/module-admin": minor
---

Let an app render its own invitation emails. `configureOrganizationInviteEmail(renderer)` and `configureAdminUserInviteEmail(renderer)` take a function that gets the worked-out invitation (accept link, role label, brand, logo, expiry label) and returns `{ subject, html, text }`. Sending, tags and error handling stay in the module. Without a renderer the emails are byte-identical to before; `buildDefaultOrganizationInviteEmail` and `buildDefaultAdminUserInviteEmail` expose that default.
