# Client upgrade contract

Managed rollout remains on hold. Keep auto-merge off. This repository contains
no enrollment data or dispatcher. A release ID identifies a compatibility set.

## Publication approval and recovery

After publishing, the release job compares all eleven npm archives with packages
rebuilt from the tested commit, including versions carried forward. The
`brightweb-publication` artifact contains the release set, published subset,
source SHA and an attested `publication.json` binding those details to both
workflow attempts and the SHA-512 digests. Archive it before the 90-day
retention expires. The verifier still needs online access to GitHub and npm.

Review the successful publisher run and its CI commit independently. Compare
`shasum -a 256 publication.json` with the digest in that run. Use the reviewed
digest as the client repository variable `BW_APPROVED_PUBLICATION_SHA256`.
Never take approval from dispatch inputs. Pass the original compact file as
`publication`, without reformatting. Clear approval to stop new attempts.
A rerun needs fresh review. Older unsigned releases cannot use this workflow.
Client builds and manual upgrades remain independent of managed distribution.

If signing or upload fails, rerun the same approved release while its commit
is still current main. A matching 30-day checkpoint allows evidence recovery
without publishing again. If npm succeeded without a usable checkpoint, stop
and reconcile the actual published versions manually. Never invent a subset.
Before a repository transfer, suspend publishing and review the owner and
repository IDs, workflow IDs and paths, npm trusted publishers, verifier copies,
workflow hash pin, caller SHA and App permissions before reactivation.

## Client-side workflow

The client's `bw-upgrade.yml` calls the reusable `client-upgrade.yml` at a pinned platform SHA. It runs only on the client's default branch. The client repository's own variables decide the app directory (`BW_UPGRADE_APP_DIRECTORY`) and whether auto-merge is allowed (`BW_UPGRADE_AUTO_MERGE`); the dispatcher can only narrow them. It runs two jobs:
   - **prepare**, with only the read-only `GITHUB_TOKEN` (`contents: read`, `pull-requests: read`). Package code and project scripts run only here.
     1. Validates the inputs and verifies the pinned verifier, independent approval, GitHub attestation, successful run identities and all archive digests before client checkout. It recomputes the release id from the set (same algorithm as the CLI and the dispatcher), so the id must match the set exactly. It rejects `..`, `.git` and `.github` in the app directory.
     2. Looks for an existing PR or branch for this release. An open or merged PR is reported and never rewritten. A closed PR, or a branch without a PR, fails the delivery.
     3. Installs the committed lockfile with `--ignore-scripts`, so the CLI sees the versions actually installed.
     4. Installs the verified local CLI archive without lifecycle scripts, checks installed contents and runs its `bw upgrade --release-set … --result-file … --package-manager <manager> --install`, which updates the lockfile, and checks the result is for this release id.
     5. Checks installed BrightWeb files against the verified archives and validates installed and declared versions.
     6. Captures the change as a patch and uploads it **before** running checks, so files written by the checks can never be committed.
     7. Runs the app's `typecheck`, `lint`, `test` and `build` scripts when they exist.
   - **publish**, the only job that mints the upgrader App token (`contents: write`, `pull-requests: write`, `checks: read`, `statuses: read`). It never installs dependencies or runs project scripts.
     1. Applies the patch to a clean checkout and refuses changes, checked from the repository root, to `.github/`, `.git/`, `.husky/`, `.env*`, `.npmrc`, `.pnpmfile.cjs` and `.yarnrc*`.
     2. Commits with hooks disabled and opens `bw-upgrade/<release id>` with the result and labels.
     3. Enables auto-merge only when the client opted in and no review is required.
     4. Waits for the PR's required checks.

## Client prerequisites for future activation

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

Use a reviewed CLI release that supports `--release-set`. Earlier versions reject the flag.
