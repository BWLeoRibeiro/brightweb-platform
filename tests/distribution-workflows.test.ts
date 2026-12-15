import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { packageNames, publisher } from "../scripts/publication.mjs";
import os from "node:os";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const { load } = createRequire(path.join(REPO_ROOT, "packages/create-bw-app/package.json"))("js-yaml");
const read = async (file: string) => load(await fs.readFile(path.join(REPO_ROOT, file), "utf8")) as any;

const release = await read(".github/workflows/release.yml");
const client = await read(".github/workflows/client-upgrade.yml");
const caller = await read("distribution/client-caller.yml");

function steps(workflow: any) {
  return Object.values(workflow.jobs).flatMap((job: any) => job.steps ?? []);
}

// Untrusted values must reach shell through env, never through expression
// interpolation inside a script (workflow injection).
function assertNoInterpolatedRunScripts(workflow: any, label: string) {
  for (const step of steps(workflow)) {
    if (typeof step.run !== "string") continue;
    assert.doesNotMatch(step.run, /\$\{\{/, `${label}: step "${step.name}" interpolates an expression into a script`);
  }
}

test("release evidence requires fresh Changesets publication or a checked same-run checkpoint", () => {
  const all = steps(release);
  const changesets = all.find((step: any) => step.with?.publish === "pnpm release:publish");
  assert.equal(changesets.id, "changesets");
  const record = all.filter((step: any) => /publication/i.test(step.name ?? ""));
  assert.equal(record.length, 2);
  for (const name of ["Create release PR or publish", "Upload publication record"]) assert.ok(all.some((step: any) => step.name === name));
  assert.equal(record[0].if, "steps.changesets.outputs.published == 'true' || steps.prior.outputs.recover == 'true'");
  assert.equal(record[1].if, "steps.record.outcome == 'success'");
  assert.equal(changesets.if, "steps.prior.outputs.recover != 'true'");
  const checkpoint = all.find((s: any) => s.with?.name === "bw-publish-checkpoint");
  assert.equal(checkpoint.if, "steps.changesets.outputs.published == 'true'");
  assert.ok(all.indexOf(record[0]) > all.indexOf(changesets));
  assertNoInterpolatedRunScripts(release, "release");
});

test("only the approval-gated publishing job can mint OIDC tokens", () => {
  const { version, release: publish } = release.jobs;
  assert.deepEqual(release.permissions, {});
  assert.equal(release.concurrency["cancel-in-progress"], false);
  assert.match(version.if, /workflow_run\.event == 'push'/);
  assert.match(version.if, /head_repository\.full_name == github\.repository/);
  assert.match(version.if, /head_branch == 'main'/);
  assert.match(version.if, /conclusion == 'success'/);
  assert.equal(version.permissions["id-token"], undefined);
  const pr = version.steps.find((step: any) => step.id === "version");
  assert.equal(pr.uses, "changesets/action@a45c4d594aa4e2c509dc14a9f2b3b67ba3780d0d");
  assert.equal(pr.with.version, "pnpm release:version");
  assert.equal(pr.with.publish, undefined);
  assert.equal(pr.with.commitMode, "github-api");
  assert.equal(pr.with["github-token"], "${{ steps.version-token.outputs.token || secrets.GITHUB_TOKEN }}");
  assert.equal(pr.env?.GITHUB_TOKEN, undefined);
  assert.equal(version.steps.find((step: any) => step.id === "gate").if, "steps.version.outputs.hasChangesets == 'false'");
  assert.equal(publish.needs, "version");
  assert.ok(publish.if.endsWith("needs.version.outputs.publish == 'true'"));
  assert.equal(publish.environment, "npm-publish");
  assert.equal(publish.permissions["id-token"], "write");
  assert.equal(publish.permissions["attestations"], "write");
  assert.equal(version.permissions["attestations"], undefined);
  const attest = publish.steps.find((step: any) => step.uses?.startsWith("actions/attest@"));
  assert.equal(attest.if, "steps.record.outcome == 'success'");
  assert.match(attest.with["subject-path"], /brightweb-publication\/publication.json$/);
  assert.equal(publish.permissions["pull-requests"], undefined);
  const publishAction = publish.steps.find((step: any) => step.id === "changesets");
  assert.equal(publishAction.uses, "changesets/action@a45c4d594aa4e2c509dc14a9f2b3b67ba3780d0d");
});

test("release workflow disables package-manager caching and scopes the optional Version PR token narrowly", () => {
  for (const jobName of ["version", "release"] as const) {
    const setupNode = release.jobs[jobName].steps.find((step: any) => step.uses?.startsWith("actions/setup-node@"));
    assert.ok(setupNode, `release.yml:${jobName} must configure actions/setup-node`);
    assert.equal(setupNode.with["package-manager-cache"], false, `release.yml:${jobName} must disable package-manager-cache`);
    assert.equal(setupNode.with.cache, undefined, `release.yml:${jobName} must not enable pnpm cache`);
  }
  const clientNode = steps(client).find((step: any) => step.uses?.startsWith("actions/setup-node@"));
  assert.equal(clientNode.with["package-manager-cache"], false);
  assert.equal(clientNode.with.cache, undefined);

  const versionSteps = release.jobs.version.steps;
  const verifyIndex = versionSteps.findIndex((step: any) => step.name === "Verify successful CI commit is current main");
  const tokenIndex = versionSteps.findIndex((step: any) => step.id === "version-token");
  assert.ok(verifyIndex >= 0 && tokenIndex > verifyIndex, "version-token must run after verifying current main");
  const tokenStep = versionSteps[tokenIndex];
  assert.match(tokenStep.uses, /^actions\/create-github-app-token@[a-f0-9]{40}$/);
  assert.equal(tokenStep.if, "vars.BW_VERSION_PR_APP_ID != ''");
  const permissions = Object.keys(tokenStep.with).filter((key) => key.startsWith("permission-")).sort();
  assert.deepEqual(permissions, ["permission-contents", "permission-pull-requests"]);
  assert.equal(tokenStep.with["permission-contents"], "write");
  assert.equal(tokenStep.with["permission-pull-requests"], "write");
  assert.equal(tokenStep.with["permission-actions"], undefined);
  assert.equal(tokenStep.with["permission-id-token"], undefined);
});

test("both write jobs require the same publisher before any steps can run", () => {
  assert.equal(publisher.repository, "BrightWeb-HQ/brightweb-platform");
  assert.equal(publisher.repositoryId, 1178055363);
  assert.equal(publisher.ownerId, 369370691);
  const identity = [
    `github.repository == '${publisher.repository}'`,
    `github.repository_id == '${publisher.repositoryId}'`,
    `github.repository_owner_id == '${publisher.ownerId}'`,
  ];
  for (const job of [release.jobs.version, release.jobs.release]) {
    assert.deepEqual(job.if.split(" && ").slice(0, 3), identity);
    assert.ok(!job.if.includes("||"));
    assert.doesNotMatch(job.if, /BWLeoRibeiro|187354407/);
  }
  assert.ok(release.jobs.version.if.includes(`github.event.workflow_run.workflow_id == ${publisher.ciWorkflowId}`));

  const evalGuard = (expr: string, ctx: Record<string, string | number>) => {
    const resolve = (token: string) => {
      if (token.startsWith("'") && token.endsWith("'")) return token.slice(1, -1);
      if (/^\d+$/.test(token)) return Number(token);
      assert.ok(Object.hasOwn(ctx, token), `unexpected guard token: ${token}`);
      return ctx[token];
    };
    return expr.split(/\s+&&\s+/).every((clause) => {
      const [lhs, rhs] = clause.trim().split(/\s+==\s+/);
      assert.ok(lhs && rhs, `expected equality clause, got: ${clause}`);
      return resolve(lhs) === resolve(rhs);
    });
  };

  const baseCtx = {
    "github.repository": "BrightWeb-HQ/brightweb-platform",
    "github.repository_id": "1178055363",
    "github.repository_owner_id": "369370691",
    "github.ref": "refs/heads/main",
    "github.event.workflow_run.workflow_id": 244460738,
    "github.event.workflow_run.event": "push",
    "github.event.workflow_run.head_repository.full_name": "BrightWeb-HQ/brightweb-platform",
    "github.event.workflow_run.head_branch": "main",
    "github.event.workflow_run.conclusion": "success",
    "needs.version.outputs.publish": "true",
  };
  for (const [name, job] of [["version", release.jobs.version], ["release", release.jobs.release]] as const) {
    assert.equal(evalGuard(job.if, baseCtx), true, `${name} guard must accept post-transfer identity`);
    assert.equal(
      evalGuard(job.if, {
        ...baseCtx,
        "github.repository": "BWLeoRibeiro/brightweb-platform",
        "github.event.workflow_run.head_repository.full_name": "BWLeoRibeiro/brightweb-platform",
      }),
      false,
      `${name} guard must reject old owner slug`,
    );
    assert.equal(
      evalGuard(job.if, { ...baseCtx, "github.repository_owner_id": "187354407" }),
      false,
      `${name} guard must reject old numeric owner ID`,
    );
    assert.equal(
      evalGuard(job.if, {
        ...baseCtx,
        "github.repository": "BWLeoRibeiro/brightweb-platform",
        "github.event.workflow_run.head_repository.full_name": "BWLeoRibeiro/brightweb-platform",
        "github.repository_owner_id": "187354407",
      }),
      false,
      `${name} guard must reject combined old slug and numeric owner ID`,
    );
  }
});

test("npm metadata, reusable workflow and pinned verifier agree on the publisher", async () => {
  for (const name of packageNames) {
    const file = path.join(REPO_ROOT, "packages", name.split("/").at(-1)!, "package.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(manifest.name, name);
    assert.equal(manifest.repository.url, `git+https://github.com/${publisher.repository}.git`);
  }
  assert.equal(caller.jobs.upgrade.uses, `${publisher.repository}/.github/workflows/client-upgrade.yml@<PLATFORM_SHA>`);
  const callerSource = await fs.readFile(path.join(REPO_ROOT, "distribution/client-caller.yml"), "utf8");
  assert.doesNotMatch(callerSource, /BWLeoRibeiro/);
  const verify = client.jobs.prepare.steps.find((s: any) => s.name === "Verify approved publisher and package bytes");
  const source = await fs.readFile(path.join(REPO_ROOT, "scripts/publication.mjs"));
  const digest = createHash("sha256").update(source).digest("hex");
  assert.ok(verify.run.includes(`https://raw.githubusercontent.com/${publisher.repository}/$sha/scripts/publication.mjs`));
  assert.ok(verify.run.includes(`${digest}  publication.mjs`));
  assert.doesNotMatch(verify.run, /BWLeoRibeiro|680bc39a895ad71ec2d3feaf99719c5bdb05a150c1f50b44c2ce44db43b41245/);
});

test("publication requires an exact SHA, protected environment, recorded approval and current main", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sha = "a".repeat(40);
  const output = path.join(dir, "output");
  const environment = { protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] };
  const reviewed = [{ state: "approved", environments: [{ name: "npm-publish" }] }];
  const run = async (
    script: string,
    response: unknown,
    approved = sha,
    remote = sha,
    owner = "369370691",
    repository = "BrightWeb-HQ/brightweb-platform",
  ) => {
    await fs.writeFile(output, "");
    const result = spawnSync("bash", ["-ec", `
      gh() { printf '%s' "$RESPONSE"; }
      git() {
        case "$1" in
          rev-parse) echo "$CI_HEAD_SHA" ;;
          ls-remote) echo "$REMOTE" ;;
          diff) return 0 ;;
          *) return 1 ;;
        esac
      }
      ${script}
    `], {
      cwd: dir,
      env: {
        PATH: process.env.PATH, CI_HEAD_SHA: sha, GITHUB_SHA: sha, GITHUB_REPOSITORY_ID: "1178055363", APPROVED_SHA: approved, REMOTE: remote,
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
        RESPONSE: JSON.stringify(response), GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_OWNER_ID: owner, GITHUB_RUN_ID: "1",
      },
    });
    return { status: result.status, output: (await fs.readFile(output, "utf8")).trim() };
  };
  const gate = release.jobs.version.steps.find((s: any) => s.id === "gate").run;
  for (const approved of ["", "true", sha.slice(0, 7), "b".repeat(40)]) {
    assert.deepEqual(await run(gate, environment, approved), { status: 0, output: "" });
  }
  for (const rules of [[], [{ type: "wait_timer" }], [{ type: "required_reviewers", reviewers: [] }]]) {
    assert.deepEqual(await run(gate, { protection_rules: rules }), { status: 1, output: "" });
  }
  assert.deepEqual(await run(gate, environment), { status: 0, output: "publish=true" });
  const publish = release.jobs.release.steps;
  const approval = publish.find((s: any) => s.name.includes("recorded approval")).run;
  for (const response of [[], [{ ...reviewed[0], state: "rejected" }], [{ state: "approved", environments: [{ name: "other" }] }]]) {
    assert.notEqual((await run(approval, response)).status, 0);
  }
  assert.equal((await run(approval, reviewed)).status, 0);
  const recheck = publish[publish.findIndex((s: any) => s.id === "changesets") - 1].run;
  assert.notEqual((await run(recheck, null, sha, "b".repeat(40))).status, 0);
  assert.notEqual((await run(recheck, null, "")).status, 0);
  assert.notEqual((await run(recheck, null, sha, sha, "42")).status, 0);
  assert.notEqual((await run(recheck, null, sha, sha, "187354407")).status, 0, "old numeric owner must be rejected");
  assert.notEqual((await run(recheck, null, sha, sha, "369370691", "BWLeoRibeiro/brightweb-platform")).status, 0, "old owner slug must be rejected");
  assert.notEqual((await run(recheck, null, sha, sha, "187354407", "BWLeoRibeiro/brightweb-platform")).status, 0, "old slug and numeric owner must be rejected");
  assert.equal((await run(recheck, null)).status, 0);
});

test("client upgrade keeps the write token away from package code", () => {
  assert.deepEqual(client.permissions, { contents: "read" });
  const prepare = client.jobs.prepare;
  const publish = client.jobs.publish;
  assert.deepEqual(prepare.permissions, { contents: "read", "pull-requests": "read" });
  assert.deepEqual(publish.permissions, { contents: "read" });
  assert.deepEqual(publish.needs, "prepare");
  // Only publish mints the App token, and publish never installs or runs scripts.
  const isToken = (step: any) => step.uses?.startsWith("actions/create-github-app-token");
  assert.equal(prepare.steps.filter(isToken).length, 0);
  assert.doesNotMatch(JSON.stringify(prepare), /upgrader_private_key|steps\.token/);
  const token = publish.steps.find(isToken);
  assert.deepEqual(
    Object.keys(token.with).filter((key) => key.startsWith("permission-")).sort(),
    ["permission-checks", "permission-contents", "permission-pull-requests", "permission-statuses"],
  );
  assert.equal(token.with["permission-checks"], "read");
  assert.equal(token.with["permission-statuses"], "read");
  assert.ok(token.with.repositories, "token is limited to the client repository");
  for (const step of publish.steps) {
    assert.ok(!step.uses?.match(/setup-node|pnpm\/action-setup/), `publish step "${step.name}" prepares a toolchain`);
    if (typeof step.run === "string") {
      assert.doesNotMatch(step.run, /\b(pnpm|npm|npx|yarn|bw)\s/, `publish step "${step.name}" runs project code`);
    }
  }
  const commit = publish.steps.find((step: any) => step.id === "pr");
  assert.match(commit.run, /core\.hooksPath=\/dev\/null/);
  assert.match(commit.run, /commit --no-verify/);
  for (const job of [prepare, publish]) {
    for (const step of job.steps.filter((s: any) => s.uses?.startsWith("actions/checkout"))) {
      assert.equal(step.with["persist-credentials"], false);
    }
  }
});

test("client upgrade captures the patch before checks and re-checks paths from the repository root", () => {
  const prepare = client.jobs.prepare;
  const names = prepare.steps.map((step: any) => step.name);
  const at = (pattern: RegExp) => names.findIndex((name: string) => pattern.test(name));
  assert.ok(at(/Install current/) < at(/exact release set/), "current lockfile is installed before upgrading");
  assert.match(prepare.steps[at(/Install current/)].run, /--ignore-scripts/);
  assert.ok(at(/Capture upgrade patch/) > at(/Verify installed/));
  assert.ok(at(/Capture upgrade patch/) < at(/Typecheck/), "checks cannot add files to the commit");
  assert.ok(at(/Upload upgrade patch/) < at(/Typecheck/));
  const upgrade = prepare.steps[at(/exact release set/)];
  assert.ok(at(/Verify approved publisher/) < at(/Checkout/));
  assert.ok(at(/Install only the authenticated CLI/) < at(/Install current/));
  assert.ok(at(/Check installed BrightWeb contents/) < at(/Capture upgrade patch/));
  assert.match(prepare.steps[at(/Install only the authenticated CLI/)].run, /bw-archives\/create-bw-app\.tgz/);
  assert.doesNotMatch(upgrade.run, /npm install/);
  assert.match(upgrade.run, /--release-set/);
  assert.doesNotMatch(upgrade.run, /latest|--refresh-starters|--include-destructive|--through-migration|--allow-stale-fallback/);
  const paths = client.jobs.publish.steps.find((step: any) => /check paths/.test(step.name));
  assert.match(paths.run, /cd "\$GITHUB_WORKSPACE"/);
  assert.match(paths.run, /status\.relativePaths=false/);
  for (const protectedPath of [".github", ".husky", ".env", ".npmrc", ".pnpmfile", ".yarnrc"]) {
    assert.ok(paths.run.includes(protectedPath.replace(".", "\\.")), `${protectedPath} is protected`);
  }
  assertNoInterpolatedRunScripts(client, "client-upgrade");
});

test("client upgrade only auto-merges eligible upgrades and succeeds only through required checks", () => {
  const publish = client.jobs.publish;
  assert.match(publish.if, /status == 'upgraded'/);
  assert.match(publish.if, /existing_state == 'OPEN'/);
  const merge = publish.steps.find((step: any) => /auto-merge/.test(step.name));
  assert.match(merge.if, /review_required == 'false'/);
  assert.match(merge.if, /inputs\.auto_merge == 'true'/);
  assert.match(merge.run, /--auto/, "merging waits for branch protection's required checks");
  const checks = publish.steps.find((step: any) => /required checks/.test(step.name));
  assert.match(checks.run, /--required/);
  const existing = client.jobs.prepare.steps.find((step: any) => step.id === "existing");
  assert.match(existing.run, /"CLOSED"/, "a closed upgrade PR fails the delivery");
  assert.match(existing.env.GH_TOKEN, /github\.token/);
  const result = client.jobs.prepare.steps.find((step: any) => step.id === "result");
  assert.match(result.run, /upgraded\|no-op\) ;;/, "unsupported fails: dispatched clients are registered platform apps");
  assert.match(result.run, /\.releaseId/);
});

// Runs the real validation script with synthetic inputs.
async function runValidate(env: Record<string, string>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-validate-"));
  const output = path.join(dir, "output");
  await fs.writeFile(output, "");
  const step = client.jobs.prepare.steps.find((s: any) => s.id === "inputs");
  const result = spawnSync("bash", ["-c", step.run], {
    env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, ...env },
    encoding: "utf8",
  });
  const outputs = Object.fromEntries((await fs.readFile(output, "utf8")).split("\n").filter(Boolean).map((line) => line.split("=")));
  await fs.rm(dir, { recursive: true, force: true });
  return { status: result.status, stdout: result.stdout, outputs };
}

test("client input validation recomputes the release id and rejects unsafe inputs", async () => {
  const { releaseId } = await import("../scripts/distribution/release.mjs");
  const set = { contractVersion: 1, packages: { "create-bw-app": "1.2.3", "@brightweblabs/core-auth": "0.9.0", "@brightweblabs/app-shell": "0.4.1" } };
  const id = releaseId(set);
  const good = { DEFAULT_BRANCH: "main", GITHUB_REF: "refs/heads/main", DISTRIBUTION_ID: `${id}--acme-portal`, RELEASE_SET: JSON.stringify(set), APP_DIRECTORY: ".", AUTO_MERGE: "false" };
  const ok = await runValidate(good);
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.outputs.release_id, id);
  assert.equal(ok.outputs.cli_version, "1.2.3");
  assert.equal(ok.outputs.branch, `bw-upgrade/${id}`);
  const tampered = { ...set, packages: { ...set.packages, "@brightweblabs/core-auth": "0.9.1" } };
  const cases: Record<string, Partial<typeof good>> = {
    "non-default branch": { GITHUB_REF: "refs/heads/development" },
    "tag named like default branch": { GITHUB_REF: "refs/tags/main" },
    "set changed under the same id": { RELEASE_SET: JSON.stringify(tampered) },
    "range instead of exact": { RELEASE_SET: JSON.stringify({ ...set, packages: { ...set.packages, "@brightweblabs/app-shell": "^0.4.1" } }) },
    "parent traversal": { APP_DIRECTORY: "apps/../.." },
    "workflow directory": { APP_DIRECTORY: ".github/workflows" },
    "git directory": { APP_DIRECTORY: "apps/.git" },
    "absolute path": { APP_DIRECTORY: "/etc" },
    "bad auto_merge": { AUTO_MERGE: "yes" },
    "injected id": { DISTRIBUTION_ID: `${id}--acme;rm -rf /` },
  };
  for (const [label, override] of Object.entries(cases)) {
    const run = await runValidate({ ...good, ...override } as Record<string, string>);
    assert.notEqual(run.status, 0, label);
  }
});

test("client caller template forwards dispatcher inputs and names runs for correlation", () => {
  assert.equal(caller["run-name"], "bw-upgrade ${{ inputs.distribution_id }}");
  assert.deepEqual(Object.keys(caller.on.workflow_dispatch.inputs).sort(), ["app_directory", "auto_merge", "distribution_id", "publication", "release_set"]);
  assert.deepEqual(caller.permissions, client.jobs.prepare.permissions);
  assert.match(caller.jobs.upgrade.uses, /client-upgrade\.yml@<PLATFORM_SHA>$/);
  assert.equal(caller.jobs.upgrade.if, undefined, "a branch mismatch must fail the run rather than skipping the only job");
  const forwarded = caller.jobs.upgrade.with;
  assert.equal(forwarded.app_directory, "${{ vars.BW_UPGRADE_APP_DIRECTORY || '.' }}", "the client, not the dispatcher, picks the directory");
  assert.match(forwarded.auto_merge, /^\$\{\{ vars\.BW_UPGRADE_AUTO_MERGE == 'true' && inputs\.auto_merge == 'true'/, "auto-merge needs the client's own opt-in");
});

test("client upgrade selects the nearest lockfile and runs the release CLI with that manager", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bw-manager-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, "apps/portal");
  await fs.mkdir(app, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "--quiet");
  const output = path.join(root, "outputs");
  const select = client.jobs.prepare.steps.find((step: any) => step.id === "manager");
  const env = { PATH: process.env.PATH, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: output, RUNNER_TEMP: root };
  const detect = async () => {
    await fs.writeFile(output, "");
    const result = spawnSync("bash", ["-c", select.run], { cwd: app, env });
    return result.status === 0 ? await fs.readFile(output, "utf8") : null;
  };
  assert.equal(await detect(), null, "missing lockfile");
  await fs.writeFile(path.join(root, "pnpm-lock.yaml"), "");
  git("add", "pnpm-lock.yaml");
  assert.match(await detect() ?? "", /^name=pnpm\nversion=\d/);
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@10.27.0" }));
  assert.equal(await detect(), "name=pnpm\n");
  await fs.writeFile(path.join(app, "package-lock.json"), "");
  git("add", "apps/portal/package-lock.json");
  assert.equal(await detect(), "name=npm\n");
  await fs.writeFile(path.join(app, "pnpm-lock.yaml"), "");
  git("add", "apps/portal/pnpm-lock.yaml");
  assert.equal(await detect(), null, "conflicting lockfiles");

  const bin = path.join(root, "cli/node_modules/create-bw-app/bin");
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, "bw.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
  const upgrade = client.jobs.prepare.steps.find((step: any) => /exact release set/.test(step.name));
  for (const manager of ["npm", "pnpm"]) {
    const args = execFileSync("bash", ["-c", upgrade.run], {
      cwd: app, encoding: "utf8", env: { ...env, PATH: `${root}:${env.PATH}`, CLI_VERSION: "1.2.3", MANAGER: manager },
    });
    assert.deepEqual(JSON.parse(args), ["upgrade", "--package-manager", manager, "--release-set", path.join(root, "release-set.json"), "--result-file", path.join(root, "bw-result.json"), "--install"]);
  }
});

test("client verification handles hoisted packages with private manifests and rejects a stale local copy", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bw-installed-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, "apps/portal");
  await fs.mkdir(app, { recursive: true });
  const name = "@brightweblabs/app-shell";
  const packages = { [name]: "1.2.3" };
  await fs.writeFile(path.join(root, "release-set.json"), JSON.stringify({ packages }));
  await fs.writeFile(path.join(app, "package.json"), JSON.stringify({ dependencies: packages }));
  const install = async (directory: string, version: string) => {
    const dir = path.join(directory, "node_modules", name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version, exports: { ".": "./index.js" } }));
  };
  const verify = client.jobs.prepare.steps.find((step: any) => /Verify installed/.test(step.name));
  const run = () => spawnSync("bash", ["-c", verify.run], { cwd: app, env: { PATH: process.env.PATH, RUNNER_TEMP: root }, encoding: "utf8" });
  await install(root, "1.2.3");
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  await install(app, "1.2.2");
  const stale = run();
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /resolved to 1\.2\.2/);
});

test("recovery accepts only a matching checkpoint and never retries a mismatched release", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-recovery-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const prior = release.jobs.release.steps.find((s: any) => s.id === "prior");
  const file = path.join(dir, "output");
  await fs.writeFile(path.join(dir, "brightweb-release.json"), "{}");
  for (const [sha, set, success] of [["a", "{}", true], ["b", "{}", false], ["a", "[]", false]] as const) {
    await fs.writeFile(file, "");
    const result = spawnSync("bash", ["-c", `
      gh() {
        if [[ "$1" == api ]]; then
          echo '{"total_count":1,"artifacts":[{"name":"bw-publish-checkpoint"}]}'
        else
          [[ "$1 $2 $3" == "run download 42" ]] || return 1
          mkdir -p "$RUNNER_TEMP/brightweb-publication"
          echo "$SHA" > "$RUNNER_TEMP/brightweb-publication/release-sha"
          printf '%s' "$SET" > "$RUNNER_TEMP/brightweb-publication/release-set.json"
        fi
      }
      ${prior.run}
    `], { cwd: dir, env: { PATH: process.env.PATH, CI_HEAD_SHA: "a", SHA: sha, SET: set, RUNNER_TEMP: dir, GITHUB_REPOSITORY: "example/platform", GITHUB_RUN_ID: "42", GITHUB_OUTPUT: file } });
    assert.equal(result.status === 0, success);
    assert.equal((await fs.readFile(file, "utf8")).trim(), success ? "recover=true" : "");
  }
});

test("client verifier is hash-pinned and rejects missing approval before retrieving code", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-trust-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const step = client.jobs.prepare.steps.find((s: any) => /Verify approved publisher/.test(s.name));
  assert.equal(step.env.BW_APPROVED_PUBLICATION_SHA256, "${{ vars.BW_APPROVED_PUBLICATION_SHA256 }}");
  const record = JSON.stringify({ commit: "a".repeat(40) });
  const approved = createHash("sha256").update(record).digest("hex");
  for (const approval of ["", "b".repeat(64), approved]) {
    const result = spawnSync("bash", ["-c", `curl() { echo fetched; echo 'throw Error()' > publication.mjs; }\n${step.run}`],
      { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, PUBLICATION: record, BW_APPROVED_PUBLICATION_SHA256: approval } });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.includes("fetched"), approval !== "" && approval !== "b".repeat(64), result.stderr);
  }
  const currentVerifier = await fs.readFile(path.join(REPO_ROOT, "scripts/publication.mjs"), "utf8");
  const legacyVerifier = path.join(dir, "legacy-publication.mjs");
  await fs.writeFile(
    legacyVerifier,
    currentVerifier
      .replace("BrightWeb-HQ/brightweb-platform", "BWLeoRibeiro/brightweb-platform")
      .replace("369370691", "187354407"),
  );
  const legacyResult = spawnSync(
    "bash",
    ["-c", `curl() { cp "$LEGACY_VERIFIER" publication.mjs; }\n${step.run}`],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        PUBLICATION: record,
        BW_APPROVED_PUBLICATION_SHA256: approved,
        LEGACY_VERIFIER: legacyVerifier,
      },
    },
  );
  assert.notEqual(legacyResult.status, 0, "pinned hash must reject the pre-transfer verifier bytes");
  assert.match(legacyResult.stdout + legacyResult.stderr, /publication\.mjs: FAILED/);
});
