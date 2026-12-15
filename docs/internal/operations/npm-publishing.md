# npm Publishing Setup

This repository publishes public scoped packages under `@brightweblabs/*` and the unscoped `create-bw-app` CLI package through `.github/workflows/release.yml`.

## Trusted publishing requirements

1. Maintain npm ownership or publish access for the `@brightweblabs` packages and `create-bw-app`.
2. Configure each package's trusted publisher for the GitHub owner `BWLeoRibeiro`, repository `brightweb-platform`, and workflow filename `release.yml`. Enter only the workflow filename in npm, not its full path.
3. Keep the workflow on a GitHub-hosted runner with `id-token: write`. The existing release job uses npm trusted publishing with short-lived OIDC authentication; it does not require a long-lived `NPM_TOKEN` secret.
4. Create the `npm-publish` environment, restrict deployments to protected `main`, and require reviewer approval. Disable administrative bypass and prevent self-review when a second maintainer is available. Bind each npm trusted publisher to this exact environment. Only the release job receives OIDC access.
5. Protect the workflow files and publishing scripts with required review. Require the CI `required-verification` check, including the public-source scan and admin database tests. Enable repository secret scanning and push protection. Review outstanding alerts and historical artifacts privately.

See [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/) for account-side configuration.

## Release flow

1. Add a changeset alongside each publishable package change:

```bash
pnpm changeset
```

2. Open the feature PR, complete CI, and merge it into `main`.
3. After successful main CI, GitHub Actions creates or updates the Changesets version PR.
4. Review the version PR and merge it after its checks pass.
5. Publication stays on hold by default. Review the final package set, CI receipt and packed contents. After explicit release authorization, set repository variable `BW_NPM_PUBLISH_SHA` to the full 40-character versioned main SHA and rerun the original push CI for that SHA. The successful push CI triggers Release Packages.
6. Review the queued commit and approve the `npm-publish` deployment. The job checks approval history, the selected SHA and current main before publishing. To withdraw approval, cancel the pending run and clear the variable. Configuration values may already have been captured by a queued workflow.
7. Clear the variable after use. Verify npm versions, provenance, tags and the publication record before any client rollout. A partial failure requires reconciling published versions before any retry. Ignore any generic manual publication suggestion in the generated Changesets PR.

The automated version step runs `pnpm release:version`: Changesets updates versions and changelogs, then regenerates `brightweb-release.json` and the BrightWeb caret ranges in `packages/create-bw-app/src/constants.mjs`. This keeps the compatibility set and generated app dependency defaults aligned before CI validates them.

## Public source checks

Before pushing, review the entire diff for client names, domains, screenshots and operational notes. Files under internal documentation are public. Keep the empty registry template unchanged and store inventory elsewhere. From a clean checkout run `node scripts/check-public-source.mjs` and `bash scripts/scan-secrets.sh "$(git merge-base origin/main HEAD)"` on Linux x64 or Apple silicon. The scanner checks the Git index and incoming commits, including merge resolutions. Unstaged edits are outside that snapshot.

CI suppresses finding details. Investigate failures privately using the pinned Gitleaks version with redaction enabled. For a credible disclosure, pause releases, revoke and replace the affected credential, review access logs and affected artifacts, and coordinate any history cleanup separately. Removing the current file alone leaves earlier commits accessible.

## Local release inspection

Check the pending release plan without publishing:

```bash
pnpm release:check
```

To inspect the exact versioning output, run `pnpm release:version` in a disposable checkout. That command writes versions, changelogs and compatibility metadata; the normal release workflow performs these writes in the automated version PR.

## Manual publishing exception

Manual publishing requires an explicit request from the repository owner. When requested, verify the npm version before and after publishing and confirm CI will not republish that same version. If a package was already manually published, record an empty changeset and explain the existing publication instead of scheduling it again.

The release command is `pnpm release:publish`; running it is a publication action, not a local validation step.

## Package ownership

Public npm publishing is separate from GitHub visibility. A public GitHub repo does not automatically grant ownership of the `@brightweblabs` npm scope or the unscoped `create-bw-app` package name.

The retired marketing core stub was never a runtime dependency. The current `@brightweblabs/module-marketing` package is the supported Marketing runtime and follows the same Changesets release flow as the other scoped packages.

## Changing the GitHub owner

1. Freeze publishing and managed delivery. Clear release approvals, cancel pending runs, disable dispatch and confirm the protected default branch contains the owner checks before transferring. Review collaborators, secrets, App installations, webhooks and deployment integrations privately. Record the repository and workflow IDs, protected branches, release environment and required checks.
2. Verify destination ownership and repository availability. After transfer, confirm the public repository retains its numeric ID and check the new owner ID, CI and release workflow IDs, branch protections, Actions policy and environment reviewers. Verify the Version PR App is restricted to this repository. Leave publishing suspended if any check fails.
3. Change both job guards, the pre-publish shell check, both verifier copies, the raw verifier URL and hash, the caller template and all eleven package repository URLs together. Include a patch changeset for each package. Preserve the npm scope and CLI name. Keep a single trusted owner. Check the packed manifests and test rejection of the old identity.
4. Under separate approval replace the npm trusted publisher for every package, including the unscoped CLI. Verify the workflow filename and environment. Update Git remotes and each installed caller to the new path and reviewed full SHA. [Reusable workflows do not follow redirects](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations).
5. Require fresh push CI and a new release approval. Verify the resulting attestation and rehearse a dry run before considering client delivery. On failure keep writes disabled, retain the last verified client lockfiles and repair the destination configuration. Do not rely on transferring back or reusing the old namespace.
