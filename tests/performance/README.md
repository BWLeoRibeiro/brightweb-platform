# Dashboard data performance benchmark

Compares `getTasksDashboardData` (`packages/module-projects/src/dashboard.ts`) and
`getCrmReportData` (`packages/module-crm/src/data.ts`) between a **baseline** git ref
(default `983a617`) and a **candidate** (default: the current worktree, frozen at run start).

Not part of `pnpm test` or CI. Run it by hand.

## What it measures

- Both implementations run through the real `@supabase/supabase-js` client against a real
  **PostgREST 14.13 + Postgres 17.6** stack (Supabase images) in throwaway Docker containers
  on `127.0.0.1`. Nothing remote is touched; no database URL is accepted.
- Schema is the real module migration history (`core, admin, orgs, crm, projects`) from
  `--schema-ref` (default `worktree`, so candidate migrations such as new RPCs are present
  for both sides).
- Data is deterministic and synthetic (md5-derived ids, `setseed`): 60 profiles, 800 orgs,
  4,500 CRM contacts, 23,000 activity events (3,000 CRM status changes), 300 projects,
  1,800 milestones, 15,000 tasks. `--scale` multiplies this (contacts are capped at 5,000,
  the legacy report's hard limit). Dates are relative to a fixed anchor (`2026-12-14`), and the
  benchmark passes a fixed `now`.
- The caller is a signed-in **admin** by default (`authenticated` JWT, so RLS runs, and
  admin sees every row). `--auth=staff` scopes to a third of the projects;
  `--auth=service` bypasses RLS, which isolates query cost from policy cost.
- Per call it records: HTTP requests (count and mix), sequential depth (longest chain of
  requests that waited on an earlier one), peak requests in flight, response size, and
  wall-clock latency (median/p95 over `--iterations`, after `--warmup`). Baseline and
  candidate alternate order each round.
- `--rtt` adds a **simulated** delay before every HTTP request to model app-server to
  Supabase distance. `0` is loopback only. Request count and depth decide how much this
  costs.

## Correctness checks

- **Parity:** baseline and candidate outputs are deep-compared (everything except
  `generatedAt`); differing paths are printed.
- **Oracle:** KPI counts (total, due this week, overdue, blocked, attention total) and
  CRM summary counts are checked against direct SQL run as the same caller.
- The exit code is 1 on any parity or oracle mismatch.

## Commands

Prerequisites: Docker running, with `public.ecr.aws/supabase/postgres:17.6.1.139` and
`public.ecr.aws/supabase/postgrest:v14.13` already pulled (the benchmark never pulls).
Override with `BW_PERF_POSTGRES_IMAGE` / `BW_PERF_POSTGREST_IMAGE`.

Run one benchmark at a time. Concurrent runs share Docker's CPU and memory
even when they use separate containers. Discard overlapping samples.

```sh
# Baseline only
node --no-warnings tests/performance/dashboard-data.bench.mjs --candidate=none

# Baseline 983a617 vs current worktree
node --no-warnings tests/performance/dashboard-data.bench.mjs

# Vs a committed candidate, one scenario, more samples
node --no-warnings tests/performance/dashboard-data.bench.mjs --candidate=my-branch --only=crm-report --iterations=30

# Without RLS (service role), loopback only
node --no-warnings tests/performance/dashboard-data.bench.mjs --auth=service --rtt=0
```

### Current code only, output-equivalence check (B.1 vs B.2)

`--baseline-ref=worktree --candidate=none` benchmarks only the current worktree.
`--schema-through=<timestamp>` applies migrations up to and including that timestamp
(it must name an existing migration), so a later migration can be left out.
Every run records a per-scenario output hash (sha256 of the canonical, key-sorted
output without `generatedAt`) in `resultHashes` of the JSON and prints it.
`--compare-results=<file>` checks those hashes against a reference run and exits 1 on any
differing hash, on a scenario missing from either side (so use the same `--only`), or on a
different `--auth`/`--scale`.

```sh
# B.1: current code on the schema cut off at the tasks dashboard RPC
node --no-warnings tests/performance/dashboard-data.bench.mjs --baseline-ref=worktree --candidate=none \
  --schema-through=20261214121000 --out=tests/performance/results/b1-admin.json
# B.2: current code on the full worktree schema, outputs must match B.1
node --no-warnings tests/performance/dashboard-data.bench.mjs --baseline-ref=worktree --candidate=none \
  --compare-results=tests/performance/results/b1-admin.json --out=tests/performance/results/b2-admin.json
# Repeat both with --auth=staff (and b1-staff.json / b2-staff.json)
```

Options: `--baseline-ref`, `--candidate=worktree|<ref>|none`, `--schema-ref=worktree|<ref>`, `--schema-through=<timestamp>`,
`--compare-results=<file>`,
`--scale`, `--iterations` (10), `--warmup` (2), `--rtt` (`0,25`), `--auth=admin|staff|service`,
`--db-pool` (PostgREST pool, 10), `--only=<scenario,...>`, `--out=<file>`, `--keep-stack`.
`BW_PERF_DEBUG=1` logs every request.

Scenarios: `tasks-all` (no profile filter), `tasks-mine-heavy` (the busiest assignee),
`tasks-mine-light` (a quiet assignee), `tasks-all-page3x100`, `crm-report`.

Raw JSON goes to `tests/performance/results/` (gitignored).

## Limitations

- Docker Desktop on macOS runs Postgres in a VM. Absolute times are not production
  numbers; compare baseline and candidate within one run.
- `--rtt` is simulated and flat (no jitter, no TLS, no pooler). The PostgREST pool size and
  max-rows (1000) match hosted defaults but are configurable.
- The seed skips triggers (`session_replication_role=replica`), so trigger-maintained side
  tables stay empty. Neither function reads one today.
- The candidate must keep the export names and call signatures.
- The baseline and the candidate share one schema. If the candidate changes indexes or
  policies, the baseline gains from them too. Use `--schema-ref=983a617` to measure the
  baseline on its own schema; a candidate that needs new SQL will then fail on that run.
