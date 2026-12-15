---
"create-bw-app": patch
"@brightweblabs/infra": patch
"@brightweblabs/app-shell": patch
---

Require a current Supabase session for authenticated activity subscriptions and Storage object operations. The Core migration requires Storage and activity RLS and preserves existing access rules. The activity client closes its channels on sign-out and returns open app tabs to login. Previously issued signed links retain their own expiry.
