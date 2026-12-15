---
"create-bw-app": patch
---

Generated apps include a CRM migration that checks Staff access to CRM contacts once per query instead of once per contact. Who can read, change or delete contacts stays exactly the same, and the rules for adding or changing contacts are untouched. Large CRM reports read their contacts faster.
