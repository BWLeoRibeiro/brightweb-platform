---
"@brightweblabs/module-projects": patch
"create-bw-app": patch
---

Load the tasks dashboard with one database call instead of 22. A new forward Projects migration adds `get_tasks_dashboard`, an invoker-rights function, so row-level security, profile scoping, sorting, paging limits and counts stay the same. Databases that have not applied the migration yet keep using the previous queries until they do.
