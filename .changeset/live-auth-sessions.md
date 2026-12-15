---
"create-bw-app": patch
"@brightweblabs/core-auth": patch
---

Require a live Supabase session for authenticated Data API requests. Reset rejected browser sessions at login. The forward Core migration revokes sessions for banned accounts, including existing bans, and refuses to replace a different PostgREST pre-request hook.
