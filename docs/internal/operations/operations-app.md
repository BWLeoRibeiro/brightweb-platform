# BrightWeb Operations App

Public source for an admin-only app for the client portfolio and hybrid upgrades (Initiative C).
It lives in `apps/operations` (`brightweb-operations`, private, never published, not part of
`create-bw-app` templates or the root `pnpm build` filter). Generated client apps never import it.

## What it shows

| Page | Purpose |
| --- | --- |
| Visão geral `/overview` | KPIs, current release by wave (canary, then stable batches), attention list, recent activity |
| Clientes `/clients`, `/clients/[id]` | Repository and production links, ring, automatic/manual policy, installed modules vs release, six delivery axes, approval reasons, safe retry, release history |
| Releases `/releases`, `/releases/[id]` | Package set, affected clients, per-wave status, rollout-engine retry plan |
| Atualizações `/updates` | Approval inbox: open upgrade PRs, why they need a person, link to review in GitHub |
| Deploy e saúde `/deployments` | Merge, production deploy and health as separate facts |
| Atividade `/activity` | Observed GitHub events plus operator actions (simulated ones tagged) |
| Definições `/settings` | Configuration presence flags, read issues, per-client policy, required GitHub permissions, demo reset |

A delivery tracks six observations independently for each client and release. They cover the upgrade run,
PR checks, human review, PR state, production deployment and health. A successful run can be a no-op.
Without PR evidence the headline stays unknown. The checks reflect the commit checks and statuses visible
to the app. GitHub enforces branch protection. An open PR with no eligibility label stays in the review
inbox pending approval, even when the registry allows automatic merges.

Keep the public registry empty. Use a private deployment and set `BW_OPERATIONS_REPO_ROOT` to a separate private data directory for live operation. Never commit client records, display metadata, private URLs or rollout reports here.

## Modes

- **demo**: synthetic fixtures (`lib/operations/demo.ts`, `example.com`, owner `demo-clients`). Used when the
  registry is empty or there is no read credential, and only when `BW_OPERATIONS_DEMO` is not `false`
  (default: allowed outside production). A permanent banner says so. Actions are simulated in memory and
  never reach GitHub.
- **unconfigured**: no demo allowed and no usable registry or credential. Shows honest empty states.
- **live**: valid non-empty `distribution/clients.json` plus `BW_OPERATIONS_GITHUB_TOKEN`. Read-only by default.

## Access and security

- Admin role only (`requireServerUserAccess` role `admin`). Every page reads data through
  `getSnapshot()`, which enforces the gate itself: App Router layouts are not a security boundary, since page
  segments render and stream independently. Non-admins are redirected to `/account`.
- Server actions check the operator before reading any data source. Anonymous or non-admin calls are
  logged to the server log only, so they cannot trigger GitHub reads or push real entries out of the
  in-memory audit trail. Admin calls validate ids against a fresh snapshot, refuse if the data mode changed
  since the decision, and write an audit entry.
- Links from GitHub payloads are shown only when they are `https://github.com/` pages; deployment URLs
  must pass `isSafePublicUrl`; `ExternalLink` renders nothing but https.
- The health probe refuses non-public names (including trailing-dot forms), resolves the host and refuses
  private, loopback, link-local and CGNAT addresses, and never follows redirects. A DNS-rebinding window
  remains between the check and the request; the probe only ever reports a status code.
- Credentials are server-only (`server-only` module). The UI sees presence flags, never values. Errors from
  GitHub are redacted and response bodies are never echoed.
- Headers: `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `X-Robots-Tag: noindex`.
- No database migrations or tables were added.

## Actions

| Action | Demo | Live |
| --- | --- | --- |
| Preparar repetição (dry-run) | builds the same inputs; changes nothing | builds Distribute Release inputs from the rollout engine plan; nothing is sent |
| Iniciar dry-run no GitHub ("Simular envio" in demo) | marks the clients "planned (simulated)"; nothing reaches GitHub | disabled unless `BW_OPERATIONS_LIVE_ACTIONS=dry-run-dispatch` **and** `BW_OPERATIONS_DISPATCH_TOKEN` and `BW_OPERATIONS_PLATFORM_REPOSITORY`; always sends `dry_run=true` |
| Approve, merge, deploy, live distribution | never | never: done in GitHub, behind required checks, reviews and the `client-distribution` environment |

Retries use the unchanged Initiative A engine (`scripts/distribution/rollout.mjs`). A stable-batch retry is
refused until the canary succeeded. For live retries the app checks the ten most recent Distribute Release
runs for a successful `Distributed <releaseId> from <releaseRunId>` step. A matching `Published <releaseId>`
step must exist in the referenced Release Packages run. Both records must belong to the configured repository
on main, and both artifacts must be available. A failed distribution can supply a retry record. A dry-run
cannot. Missing evidence leaves the local plan available and disables dispatch. The workflow revalidates the
artifacts and applies the registry at the published commit.

## Configuration (server env)

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY`, `NEXT_PUBLIC_APP_URL` | BrightWeb auth (same project as the platform) |
| `BW_OPERATIONS_GITHUB_TOKEN` | Read-only GitHub App installation token: Contents, Pull requests, Checks, Commit statuses, Actions, Deployments, Metadata (read) on client repos and the platform repo |
| `BW_OPERATIONS_PLATFORM_REPOSITORY` | `owner/repo` that runs Distribute Release |
| `BW_OPERATIONS_LIVE_ACTIONS` | `disabled` (default) or `dry-run-dispatch` |
| `BW_OPERATIONS_DISPATCH_TOKEN` | Optional. Actions write on the platform repo only |
| `BW_OPERATIONS_DEMO` | `false` disables demo fallback |
| `BW_OPERATIONS_REPO_ROOT` | Where `distribution/clients.json`, optional `distribution/operations.json` and `brightweb-release.json` are read (default: `../..` from the app) |

`distribution/operations.json` (optional, private data directory) adds display metadata only:
`{ "schemaVersion": 1, "clients": { "<id>": { "name": "…", "productionUrl": "https://…", "healthUrl": "https://…" } } }`.
URLs must be public `https` (no credentials, IPs, localhost, `.local`, `.internal`).

## Run locally

```sh
export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH
pnpm db:local:start && pnpm db:local:seed   # local Supabase only
# export the local NEXT_PUBLIC_SUPABASE_* values (supabase status -o env) and NEXT_PUBLIC_APP_URL=http://localhost:3100
pnpm --filter brightweb-operations dev       # http://localhost:3100, sign in as the seeded admin
```

Tests: `tests/operations-domain.test.ts`, `tests/operations-integrations.test.ts` (part of `pnpm test`).
CI runs `pnpm --filter brightweb-operations lint` and `pnpm --filter brightweb-operations build` separately.

## Known limitations

- Audit log and demo simulation are in process memory: lost on restart, not shared across instances.
  A persistent audit store is the next step before multi-instance hosting.
- Live mode observes only the current checkout's release set (`brightweb-release.json`); older releases
  and their run ids come from GitHub only once a release history source is added.
- Live snapshots are cached for 60 seconds. Server actions recheck the selected release and clients before dispatch.
- Not deployed anywhere; hosting (private network or access proxy) is an open decision.

## Status / handoff

- Done: domain layer, app, pages, actions, tests (`tests/operations-*.test.ts`), security gate fix.
- Independent security review (Opus): no critical/high findings. Fixed: unauthenticated actions reaching
  data sources and the audit trail, unvalidated GitHub/deployment links, health-probe trailing-dot and
  private-DNS bypass, stale mode decision, inherited metadata keys. The app is in `.changeset/config.json`
  `ignore`, like `platform-preview`.
- Sol visual pass: fixed mobile overflow on release detail, header width (`max-w-3xl` resolves to the 3rem
  spacing token in this theme), duplicate h1, demo state not shared between actions and pages (state now
  lives on `globalThis`), English labels, placeholder help email, and the demo send button vanishing
  because prepare already changed state (now only the simulated send moves clients to planned).
- Open, outside this app: the shared `@brightweblabs/app-shell` nav lacks `aria-current` and always shows an
  empty mobile "Ferramentas" toggle; the shared wordmark asset carries "starter client" text and is
  low-contrast in dark mode.
