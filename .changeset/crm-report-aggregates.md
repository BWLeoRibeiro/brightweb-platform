---
"@brightweblabs/module-crm": patch
"create-bw-app": patch
---

Build the CRM report from a single aggregate database query instead of reading every contact and organization row in pages. The new `get_crm_report_aggregates` function runs with the caller's permissions, so row level security still decides what each person sees. Report values, labels, ordering and recent activity stay the same, and reports are no longer limited to 5000 records. Apps that have not yet applied the new CRM migration keep the previous bounded report until they do. Generated apps include the forward migration.
