---
"create-bw-app": patch
---

Speed up project and task reads, including the tasks dashboard, without changing who can see what. A new forward Projects migration checks the caller's admin and staff roles and project memberships once per query instead of once per row.
