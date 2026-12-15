# Automated Client Distribution

After Changesets publishes a release to npm, enrolled client apps receive an upgrade pull request. The release goes to canary clients first, then to stable batches, and it stops at the first failure. Every client gets a reported status. Nothing merges, deploys or touches a database except through the client's own branch protection and deployment pipeline.

**Public distribution is disabled.** The workflow requires a private repository, even for dry runs. Keep the public registry empty. Client inventory, retries, logs and deployment records belong in private infrastructure. The activation instructions describe a future private deployment only.

## Flow

1. `release.yml`: `changesets/action` publishes. Only when its `published` output is `true`, the job uploads a `brightweb-publication` artifact with three files:
   - `brightweb-release.json` from the released commit
   - Changesets' `publishedPackages`
   - the commit SHA
2. `distribute-release.yml` runs after Release Packages completes on main. It:
   1. Runs only from `main` (`github.ref`), so a feature branch can never reach the dispatch environment.
   2. Confirms the release run is a `release.yml` run on main of this repository whose *Create release PR or publish* step succeeded and whose *Upload publication record* step did not fail. The automatic trigger also needs the whole run to succeed. A manual retry accepts a run that failed later, for example in the development sync.
   3. Exits quietly when no publication record exists, so release-PR-only runs distribute nothing.
   4. Checks the record against `brightweb-release.json` at the released commit. A `previous_status_run_id` must name a `distribute-release.yml` run on main of this repository.
   5. Runs `scripts/distribution/distribute.mjs`, which:
      - verifies the publication on npm using exact version URLs only, never `latest`: version and name match, a `sha512` integrity value is present, and every package published in this release has a provenance attestation
      - validates `distribution/clients.json`
      - plans the waves: canary, then `stable-batch-N` in ascending order
      - dispatches each client's `bw-upgrade.yml` and waits for its run, which it finds by `run-name` = distribution id
      - halts every later wave after any failure
      - writes `brightweb-distribution-status` (JSON) after every wave (`in-progress`) and at the end, plus a step summary. A cancelled or timed-out job still leaves a status a retry can use.
      - stops polling and halts later waves after 50 minutes in GitHub Actions, before the dispatch token expires. A client job may still be running. Check its result before resuming with the saved status and a fresh token.
3. The client's `bw-upgrade.yml` calls the reusable `client-upgrade.yml` at a pinned platform SHA. It runs only on the client's default branch. The client repository's own variables decide the app directory (`BW_UPGRADE_APP_DIRECTORY`) and whether auto-merge is allowed (`BW_UPGRADE_AUTO_MERGE`); the dispatcher can only narrow them. It runs two jobs:
   - **prepare**, with only the read-only `GITHUB_TOKEN` (`contents: read`, `pull-requests: read`). Package code and project scripts run only here.
     1. Validates the inputs. It recomputes the release id from the set (same algorithm as the CLI and the dispatcher), so the id must match the set exactly. It rejects `..`, `.git` and `.github` in the app directory.
     2. Looks for an existing PR or branch for this release. An open or merged PR is reported and never rewritten. A closed PR, or a branch without a PR, fails the delivery.
     3. Installs the committed lockfile with `--ignore-scripts`, so the CLI sees the versions actually installed.
     4. Installs the exact release CLI in a temporary directory with npm and runs its `bw upgrade --release-set … --result-file … --package-manager <manager> --install`, which updates the lockfile, and checks the result is for this release id.
     5. Checks that installed and declared versions equal the set exactly.
     6. Captures the change as a patch and uploads it **before** running checks, so files written by the checks can never be committed.
     7. Runs the app's `typecheck`, `lint`, `test` and `build` scripts when they exist.
   - **publish**, the only job that mints the upgrader App token (`contents: write`, `pull-requests: write`, `checks: read`, `statuses: read`). It never installs dependencies or runs project scripts.
     1. Applies the patch to a clean checkout and refuses changes, checked from the repository root, to `.github/`, `.git/`, `.husky/`, `.env*`, `.npmrc`, `.pnpmfile.cjs` and `.yarnrc*`.
     2. Commits with hooks disabled and opens `bw-upgrade/<release id>` with the result and labels.
     3. Enables auto-merge only when the client opted in and no review is required.
     4. Waits for the PR's required checks.

Registry clients with `kind: "standalone-site"` are never dispatched and are reported `unsupported`. Disabled clients are reported `disabled`.

## Retries

Rerun **Distribute Release** manually with these inputs:

- `release_run_id`: the Release Packages run.
- `previous_status_run_id`: the failed, cancelled or timed-out distribution run (it must be a `distribute-release.yml` run on main). Clients that already succeeded for the same release id are skipped, and only failed or halted ones are dispatched.
- `clients`: an optional subset.
- `dry_run`: defaults to `true`.

Stable clients cannot be targeted until the canary has succeeded for that release. Client-side delivery is idempotent: the branch name derives from the release id, and an existing PR is reused rather than rewritten.

If a release run was cancelled after publishing but before uploading its record, no automatic distribution happens. Upgrade those clients by hand with `bw upgrade --release-set`.

## Activation (external setup, not done)

### Private distribution repository

1. Create a **dispatch GitHub App** with only *Actions: read & write* (no contents, PRs, secrets or metadata beyond the default). Install it on the client owner, limited to enrolled client repositories.
2. Create the `client-distribution` environment with a deployment branch policy of **`main` only** (required reviewers recommended). Add `BW_DISPATCH_APP_PRIVATE_KEY` as an **environment** secret, never a repository secret, and `BW_DISPATCH_APP_ID` as a variable. The workflow refuses other refs, but the environment policy is what keeps the key away from branch workflows.
3. Set `BW_DISTRIBUTION_ENABLED=true`. Leave `BW_DISTRIBUTION_MODE` unset first: runs then verify and plan without dispatching. Set it to `live` only after a dry-run looks right.
4. Enroll clients only in the private registry through a reviewed PR. All repositories share one `owner`. You need at least one enabled canary before any stable client. `pnpm check:distribution-registry` validates the file.

```json
{
  "schemaVersion": 1,
  "owner": "example-org",
  "clients": [
    { "id": "acme-portal", "repository": "example-org/acme-portal", "kind": "platform-app", "ring": "canary", "enabled": true, "autoMerge": false },
    { "id": "globex", "repository": "example-org/globex", "kind": "platform-app", "ring": "stable", "batch": 1, "enabled": true, "autoMerge": true, "appDirectory": "apps/portal" }
  ]
}
```

### Threat model you must accept on activation

- `actions: write` lets the dispatch App trigger **any** `workflow_dispatch` workflow in an enrolled repository, not only `bw-upgrade.yml`, and cancel or re-run runs. In every client repository, put deploy, database and release workflows behind protected environments (required reviewers or branch policies) so a dispatch alone cannot run them.
- Whoever can merge to `main` here controls `distribution/clients.json` and the dispatcher code. Protect `main` with required reviews.
- A client's upgrader App can push branches and open PRs. Add a branch ruleset on the default branch that this App **cannot bypass** (required reviews or required checks), so it can never merge on its own beyond auto-merge through those checks.

### Each client repository

1. Create (once) an **upgrader GitHub App** with *Contents: read & write*, *Pull requests: read & write*, *Checks: read* and *Commit statuses: read* only. Don't grant workflows permission, so upgrades can never change CI. Install it on the client repository.
2. Add variable `BW_UPGRADER_APP_ID` and secret `BW_UPGRADER_APP_PRIVATE_KEY` to the client repository. The platform repository never holds credentials that can write client code.
3. Copy `distribution/client-caller.yml` to `.github/workflows/bw-upgrade.yml` and pin `<PLATFORM_SHA>` to a reviewed full commit SHA. Set `BW_UPGRADE_APP_DIRECTORY` if the app is not at the repository root, and `BW_UPGRADE_AUTO_MERGE=true` only if the client opts into auto-merge. The registry's `appDirectory` and `autoMerge` must agree with these; the client's values win.
4. Protect the default branch with required status checks. The upgrade waits for them, and auto-merge depends on them. Enable "Allow auto-merge" only if the client opts in.
5. Create these labels (optional; missing labels only warn):
   - `bw-upgrade`
   - `bw-upgrade:needs-review`
   - `bw-upgrade:auto-merge-eligible`
   - `bw-upgrade:breaking`
   - `bw-upgrade:migrations`
   - `bw-upgrade:authorization`
   - `bw-upgrade:destructive-held`
6. Make sure the app has a migration cursor (`bw doctor`) and pnpm or npm lockfiles committed.

The first live release after activation must also publish a `create-bw-app` that contains `--release-set`, which means the version that consumes this changeset or later. Earlier CLI versions reject the flag, and that client's run fails safely.

## Local verification

```bash
node --experimental-strip-types --loader ./tests/support/ts-extension-loader.mjs --test \
  tests/distribution-*.test.ts tests/create-bw-app-release-set-upgrade.test.ts
node scripts/distribution/distribute.mjs --dry-run --release-set brightweb-release.json \
  --published-packages <published.json>   # still verifies npm; use only when that lookup is intended
```

Tests use only synthetic fixtures: fake npm registry, fake GitHub API and generated temporary apps.
