import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBrightwebClientApp } from "../packages/create-bw-app/src/generator.mjs";
import { upgradeBrightwebApp } from "../packages/create-bw-app/src/upgrade.mjs";
import { runBwCli } from "../packages/create-bw-app/src/bw.mjs";
import {
  classifyVersionChange,
  evaluateReviewRequirements,
  isAuthorizationSensitiveSql,
  parseReleaseSet,
  releaseSetId,
} from "../packages/create-bw-app/src/release-set.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const CRM = "@brightweblabs/module-crm";
const release = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "brightweb-release.json"), "utf8"));

// Any npm lookup during a release-set upgrade is a bug: targets must come from the set.
const forbiddenFetch = async (url: string) => { throw new Error(`unexpected registry lookup: ${url}`); };

async function snapshot(root: string, ignore: string[] = []) {
  const files: Record<string, string> = {};
  async function walk(directory: string) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (ignore.includes(entry.name)) continue;
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) files[path.relative(root, file)] = createHash("sha256").update(await fs.readFile(file)).digest("hex");
    }
  }
  await walk(root);
  return files;
}

async function temporary(t: any, prefix: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function platformApp(t: any, olderCrm = "^0.18.5") {
  const root = await temporary(t, "bw-release-set-");
  const app = path.join(root, "app");
  await createBrightwebClientApp({ name: "release-set-app", template: "platform", modules: "crm,admin,projects", install: false, yes: true }, { targetDir: app, workspaceRoot: REPO_ROOT, dependencyMode: "published", banner: "test" });
  const manifestPath = path.join(app, "package.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.dependencies[CRM] = olderCrm;
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const setFile = path.join(root, "release-set.json");
  await fs.writeFile(setFile, JSON.stringify(release));
  return { root, app, setFile, result: path.join(root, "out", "result.json") };
}

async function writeSet(root: string, packages: Record<string, unknown>) {
  const file = path.join(root, `set-${Math.random().toString(16).slice(2)}.json`);
  await fs.writeFile(file, JSON.stringify({ contractVersion: 1, packages }));
  return file;
}

const runtime = (app: string) => ({ targetDir: app, workspaceRoot: REPO_ROOT, fetchImpl: forbiddenFetch });
const readJson = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));

test("release-set upgrade pins exact versions without consulting npm latest, then is an idempotent no-op", async t => {
  const { root, app, setFile, result } = await platformApp(t);
  await upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result }, runtime(app));
  const manifest = await readJson(path.join(app, "package.json"));
  for (const [name, spec] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (name.startsWith("@brightweblabs/")) assert.equal(spec, release.packages[name], `${name} must be pinned exactly`);
  }
  const first = await readJson(result);
  assert.equal(first.status, "upgraded");
  assert.equal(first.releaseId, releaseSetId(parseReleaseSet(release)));
  const crm = first.packageChanges.find((change: any) => change.name === CRM);
  assert.deepEqual(crm, { name: CRM, from: "^0.18.5", to: release.packages[CRM], kind: "patch" });

  const before = await snapshot(root, ["out"]);
  await upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result }, runtime(app));
  const second = await readJson(result);
  assert.equal(second.status, "no-op");
  assert.equal(second.review.required, false);
  assert.deepEqual(await snapshot(root, ["out"]), before, "a repeated delivery must not change any file");
});

test("release-set upgrade through the bw CLI parses string flags", async t => {
  const { app, setFile, result } = await platformApp(t);
  await runBwCli(["upgrade", "--release-set", setFile, `--result-file=${result}`, "--target-dir", app], { workspaceRoot: REPO_ROOT, fetchImpl: forbiddenFetch });
  assert.equal((await readJson(result)).status, "upgraded");
});

test("release-set upgrade refuses unsafe inputs before any write and records a blocked result", async t => {
  const { root, app, setFile, result } = await platformApp(t, "^0.18.7");
  const cases: Array<[string, any, any, RegExp]> = [
    ["downgrade", { releaseSet: await writeSet(root, { ...release.packages, [CRM]: "0.18.0" }) }, {}, /move backwards/],
    ["installed package missing", { releaseSet: await writeSet(root, Object.fromEntries(Object.entries(release.packages).filter(([name]) => name !== CRM))) }, {}, /not part of the release set/],
    ["mismatched CLI", { releaseSet: setFile }, { cliVersion: "0.0.1" }, /requires create-bw-app@/],
    ["range instead of exact", { releaseSet: await writeSet(root, { ...release.packages, [CRM]: "^0.18.7" }) }, {}, /exact version/],
    ["dist-tag instead of exact", { releaseSet: await writeSet(root, { ...release.packages, [CRM]: "latest" }) }, {}, /exact version/],
    ["unknown package", { releaseSet: await writeSet(root, { ...release.packages, "left-pad": "1.0.0" }) }, {}, /unsupported package/],
    ["destructive scope", { releaseSet: setFile, includeDestructiveMigrations: true }, {}, /cannot be combined/],
    ["starter refresh", { releaseSet: setFile, refreshStarters: true }, {}, /cannot be combined/],
    ["stale fallback", { releaseSet: setFile, allowStaleFallback: true }, {}, /cannot be combined/],
  ];
  const before = await snapshot(app);
  for (const [label, options, extraRuntime, expected] of cases) {
    await fs.rm(result, { force: true });
    await assert.rejects(upgradeBrightwebApp(undefined, { ...options, resultFile: result }, { ...runtime(app), ...extraRuntime }), expected, label);
    const recorded = await readJson(result);
    assert.equal(recorded.status, "blocked", label);
    assert.match(recorded.error, expected, label);
    assert.equal(recorded.review.required, true, label);
  }
  await assert.rejects(upgradeBrightwebApp("crm", { releaseSet: setFile }, runtime(app)), /whole app/);
  await assert.rejects(upgradeBrightwebApp(undefined, { resultFile: result }, runtime(app)), /requires --release-set/);
  assert.deepEqual(await snapshot(app), before, "refusals must not touch the app");
});

test("standalone sites without shared runtime packages are reported unsupported, not upgraded", async t => {
  const root = await temporary(t, "bw-release-site-");
  const site = path.join(root, "site");
  await createBrightwebClientApp({ name: "plain-site", template: "site", install: false, yes: true }, { targetDir: site, dependencyMode: "published", banner: "test" });
  const setFile = await writeSet(root, release.packages);
  const result = path.join(root, "result.json");
  const before = await snapshot(site);
  await upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result }, { targetDir: site, fetchImpl: forbiddenFetch });
  const recorded = await readJson(result);
  assert.equal(recorded.status, "unsupported");
  assert.equal(recorded.review.required, false);
  assert.deepEqual(await snapshot(site), before);
});

test("appended migrations are classified and always require review", async t => {
  const { app, setFile, result } = await platformApp(t, "^0.18.7");
  const appManifestPath = path.join(app, ".brightweb", "app-manifest.json");
  const appManifest = await readJson(appManifestPath);
  const crmMigrations = (await fs.readdir(path.join(REPO_ROOT, "packages/create-bw-app/template/supabase/modules/crm/migrations"))).filter(name => name.endsWith(".sql")).sort();
  const policyMigration = crmMigrations.find(name => name.includes("crm_contact_staff_policy_initplan")) ?? crmMigrations.at(-1)!;
  const policyIndex = crmMigrations.indexOf(policyMigration);
  appManifest.migrationCursor.crm = crmMigrations[policyIndex - 1];
  await fs.writeFile(appManifestPath, `${JSON.stringify(appManifest, null, 2)}\n`);
  // Simulate an app generated before this migration shipped: no copy on disk.
  const appMigrations = path.join(app, "supabase", "migrations");
  for (const later of crmMigrations.slice(policyIndex)) {
    for (const file of await fs.readdir(appMigrations)) if (file.endsWith(later)) await fs.rm(path.join(appMigrations, file));
  }

  await upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result, dryRun: true }, runtime(app));
  const planned = await readJson(result);
  assert.equal(planned.status, "planned");
  const appended = planned.migrations.appended.find((entry: any) => entry.fileName === policyMigration);
  assert.ok(appended, "the migration after the cursor is planned for append");
  assert.equal(appended.destructive, false);
  assert.equal(appended.authorizationSensitive, isAuthorizationSensitiveSql(await fs.readFile(path.join(REPO_ROOT, "packages/create-bw-app/template/supabase/modules/crm/migrations", policyMigration), "utf8")));
  assert.equal(planned.review.required, true);
  assert.ok(planned.review.labels.includes("bw-upgrade:migrations"));
  assert.ok(planned.review.labels.includes("bw-upgrade:needs-review"));
  assert.ok(!planned.review.labels.includes("bw-upgrade:auto-merge-eligible"));
});

test("version change and SQL classification gate breaking, authorization-sensitive and destructive changes", () => {
  assert.equal(classifyVersionChange("^0.18.5", "0.18.7"), "patch");
  assert.equal(classifyVersionChange("^0.18.5", "0.19.0"), "major", "0.x minor bumps are breaking");
  assert.equal(classifyVersionChange("^1.5.7", "1.6.0"), "minor");
  assert.equal(classifyVersionChange("^1.5.7", "2.0.0"), "major");
  assert.equal(classifyVersionChange("1.5.7", "1.5.7"), "none");
  assert.equal(classifyVersionChange(null, "1.0.0"), "added");

  assert.equal(isAuthorizationSensitiveSql("create policy staff_read on crm.contacts for select using (true);"), true);
  assert.equal(isAuthorizationSensitiveSql("grant execute on function public.x() to authenticated;"), true);
  assert.equal(isAuthorizationSensitiveSql("create function f() returns void language sql security definer as $$ select 1 $$;"), true);
  assert.equal(isAuthorizationSensitiveSql("alter table t enable row level security;"), true);
  assert.equal(isAuthorizationSensitiveSql("create index if not exists idx on t (a);\n-- grant nothing here"), false);

  const base = { packageChanges: [], migrations: { appended: [], deferred: [] }, managedFiles: { deleted: [], drifted: [] } };
  const patchOnly = evaluateReviewRequirements({ ...base, packageChanges: [{ name: CRM, from: "^0.18.5", to: "0.18.7", kind: "patch" }] });
  assert.equal(patchOnly.required, false);
  assert.ok(patchOnly.labels.includes("bw-upgrade:auto-merge-eligible"));
  const breaking = evaluateReviewRequirements({ ...base, packageChanges: [{ name: CRM, from: "^0.18.5", to: "0.19.0", kind: "major" }] });
  assert.equal(breaking.required, true);
  assert.ok(breaking.labels.includes("bw-upgrade:breaking"));
  const held = evaluateReviewRequirements({ ...base, migrations: { appended: [], deferred: [{ moduleKey: "crm", fileName: "x.sql", destructive: true }] } });
  assert.equal(held.required, true);
  assert.ok(held.labels.includes("bw-upgrade:destructive-held"));
  const drift = evaluateReviewRequirements({ ...base, managedFiles: { deleted: [], drifted: ["app/page.tsx"] } });
  assert.equal(drift.required, true);
  const downgrade = evaluateReviewRequirements({ ...base, packageChanges: [{ name: CRM, from: "0.18.9", to: "0.18.7", kind: "downgrade" }] });
  assert.equal(downgrade.required, true);
  assert.match(downgrade.reasons.join(), /backwards/);
  const recovered = evaluateReviewRequirements({ ...base, migrations: { appended: [], recovered: [{ moduleKey: "crm", fileName: "x.sql" }], deferred: [] } });
  assert.equal(recovered.required, true, "recovered migration files are re-written SQL and need a human");
  assert.match(recovered.reasons.join(), /recovered/);
});

test("release set ids are deterministic and independent of key order", () => {
  const reversed = { contractVersion: 1, packages: Object.fromEntries(Object.entries(release.packages).reverse()) };
  assert.equal(releaseSetId(parseReleaseSet(release)), releaseSetId(parseReleaseSet(reversed)));
  assert.match(releaseSetId(parseReleaseSet(release)), new RegExp(`^cba-${release.packages["create-bw-app"].replaceAll(".", "\\.")}-[0-9a-f]{12}$`));
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { [CRM]: "0.18.7" } }), /must include create-bw-app/);
  assert.throws(() => parseReleaseSet({ ...release, extra: true }), /unsupported keys/);
});

test("the CLI and the platform dispatcher derive the same release id (it names the upgrade branch)", async () => {
  const platform = await import("../scripts/distribution/release.mjs");
  const reversed = { contractVersion: 1, packages: Object.fromEntries(Object.entries(release.packages).reverse()) };
  for (const set of [release, reversed]) assert.equal(platform.releaseId(set), releaseSetId(parseReleaseSet(set)));
});

test("release-set upgrade compares against the installed version and refuses non-registry specs", async t => {
  const target = release.packages[CRM] as string;
  const [major, minor, patch] = target.split(".").map(Number);
  const newerInstalled = `${major}.${minor}.${patch + 1}`;
  {
    const { app, setFile, result } = await platformApp(t, `^${target}`);
    // The lockfile installed a newer patch than the declared range's floor.
    const installed = path.join(app, "node_modules", ...CRM.split("/"));
    await fs.mkdir(installed, { recursive: true });
    await fs.writeFile(path.join(installed, "package.json"), JSON.stringify({ name: CRM, version: newerInstalled }));
    const before = await snapshot(app);
    await assert.rejects(upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result }, runtime(app)), /move backwards from installed/);
    assert.equal((await readJson(result)).status, "blocked");
    assert.deepEqual(await snapshot(app), before);
  }
  for (const spec of ["file:../module-crm", "npm:@brightweblabs/module-crm@0.18.7", "github:acme/module-crm", "latest"]) {
    const { app, setFile, result } = await platformApp(t, spec);
    const before = await snapshot(app);
    await assert.rejects(upgradeBrightwebApp(undefined, { releaseSet: setFile, resultFile: result }, runtime(app)), /non-registry spec/, spec);
    assert.deepEqual(await snapshot(app), before, spec);
  }
});
