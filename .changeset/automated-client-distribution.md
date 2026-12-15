---
"create-bw-app": minor
---

Add `bw upgrade --release-set <file> --result-file <file>` for automated client upgrades. The upgrade pins every installed BrightWeb package to the exact version named in a published release set instead of following npm `latest`. It refuses downgrades, packages missing from the set, a CLI version that differs from the set, and any option that widens scope (destructive migrations, migration cutoffs, starter refresh, stale fallbacks). It writes a machine-readable result: `upgraded`, `no-op`, `unsupported` for standalone sites without shared runtime packages, or `blocked`. The result lists package changes, appended and held migrations (flagging destructive and authorization-sensitive SQL) and managed-file drift. It also says whether the change needs human review. Without `--release-set`, `bw upgrade` behaves as before.
