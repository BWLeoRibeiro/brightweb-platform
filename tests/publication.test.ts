import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkInstalled, packageNames, publicationDigest, publisher, verifyPublicationRecord } from "../scripts/publication.mjs";

const hash = (bytes: string) => "sha512-" + createHash("sha512").update(bytes).digest("base64");
const set = { contractVersion: 1, packages: Object.fromEntries(packageNames.map(name => [name, "1.0.0"])) };
const record = {
  schema: 1, publisher, commit: "a".repeat(40), runId: 75, attempt: 2, ciRunId: 74, ciAttempt: 1,
  releaseSet: set, publishedPackages: [{ name: "create-bw-app", version: "1.0.0" }],
  integrity: Object.fromEntries(packageNames.map(name => [name, hash(name)])),
};

function harness(fault = "", change = {}, ciFault = false) {
  const calls: string[] = [];
  const gh = (args: string[]) => {
    calls.push(args[0]);
    if (args[0] === "attestation") {
      assert.deepEqual(args.slice(3), ["--repo", publisher.repository, "--signer-workflow",
        publisher.repository + "/" + publisher.workflow, "--source-ref", "refs/heads/main",
        "--source-digest", record.commit, "--deny-self-hosted-runners"]);
      if (fault === "unsigned") throw new Error("Unverified attestation");
      return "";
    }
    const ci = args[1].endsWith("/74");
    return JSON.stringify({
      repository: { id: publisher.repositoryId, full_name: publisher.repository, owner: { id: publisher.ownerId } },
      head_repository: { id: publisher.repositoryId }, head_branch: "main", head_sha: record.commit,
      id: ci ? 74 : 75, run_attempt: ci ? 1 : 2, workflow_id: ci ? publisher.ciWorkflowId : publisher.workflowId,
      path: ci ? ".github/workflows/ci.yml" : publisher.workflow, event: ci ? "push" : "workflow_run",
      status: "completed", conclusion: "success", ...(ci === ciFault ? change : {}),
    });
  };
  const fetchImpl: typeof fetch = async input => {
    assert.equal(typeof input, "string");
    const url = String(input);
    calls.push("registry");
    const name = packageNames.find((n: string) => url.startsWith("https://registry.npmjs.org/" + n + "/"))!;
    assert.ok(name);
    if (url.endsWith(".tgz")) return new Response(fault === "bytes" ? "altered" : name);
    const tarball = fault === "redirect" ? "https://example.invalid" : url.replace("/1.0.0", "/-/" + name.split("/").at(-1) + "-1.0.0.tgz");
    return Response.json({ name, version: "1.0.0", dist: { integrity: hash(fault === "digest" ? "other" : name), tarball } });
  };
  return { calls, options: { approvedDigest: publicationDigest(record), gh, fetchImpl } };
}

test("a verified publication supplies every authenticated archive", async () => {
  const { calls, options } = harness();
  const archives = await verifyPublicationRecord(record, set, options);
  assert.deepEqual(calls.slice(0, 3), ["attestation", "api", "api"]);
  assert.equal(archives.size, 11);
  assert.equal(archives.get("create-bw-app").toString(), "create-bw-app");
});

test("reject revoked approval, altered evidence, missing packages and mismatched releases", async () => {
  const { calls, options } = harness();
  await assert.rejects(verifyPublicationRecord(record, set, { ...options, approvedDigest: "" }), /approved/);
  await assert.rejects(verifyPublicationRecord({ ...record, runId: 76 }, set, options), /approved/);
  await assert.rejects(verifyPublicationRecord(record, { ...set, packages: {} }, options), /complete/);
  for (const patch of [
    { publisher: { ...publisher, repositoryId: 1 } }, { integrity: {} }, { publishedPackages: [] },
    { integrity: { ...record.integrity, "create-bw-app": "sha512-" } },
    { publishedPackages: [{ name: "create-bw-app", version: "2.0.0" }] },
  ]) {
    const changed = { ...record, ...patch };
    await assert.rejects(verifyPublicationRecord(changed, set, { ...options, approvedDigest: publicationDigest(changed) }));
  }
  assert.deepEqual(calls, []);
});

test("untrusted runs and signatures stop before contacting npm", async () => {
  for (const ci of [false, true]) {
    for (const patch of [{ repository: { id: 1 } }, { head_repository: { id: 1 } }, { event: "pull_request" },
      { path: "other.yml" }, { head_sha: "b".repeat(40) }, { head_branch: "feature" }, { workflow_id: 7 },
      { run_attempt: 3 }, { status: "in_progress" }, { conclusion: "failure" }]) {
      const { calls, options } = harness("", patch, ci);
      await assert.rejects(verifyPublicationRecord(record, set, options), /Untrusted/);
      assert.ok(!calls.includes("registry"));
    }
  }
  const { calls, options } = harness("unsigned");
  await assert.rejects(verifyPublicationRecord(record, set, options), /attestation/);
  assert.deepEqual(calls, ["attestation"]);
});

test("rejects the pre-transfer owner slug and numeric owner ID in records and workflow runs", async () => {
  assert.deepEqual(publisher, {
    repository: "BrightWeb-HQ/brightweb-platform",
    repositoryId: 1178055363,
    ownerId: 369370691,
    workflow: ".github/workflows/release.yml",
    workflowId: 244248966,
    ciWorkflowId: 244460738,
  });
  const oldSlug = "BWLeoRibeiro/brightweb-platform";
  const oldOwnerId = 187354407;

  for (const badPublisher of [
    { ...publisher, repository: oldSlug },
    { ...publisher, ownerId: oldOwnerId },
    { ...publisher, repository: oldSlug, ownerId: oldOwnerId },
  ]) {
    const changed = { ...record, publisher: badPublisher };
    const { calls, options } = harness();
    await assert.rejects(
      verifyPublicationRecord(changed, set, { ...options, approvedDigest: publicationDigest(changed) }),
      /Untrusted/,
    );
    assert.deepEqual(calls, []);
  }

  for (const ci of [false, true]) {
    for (const badRepository of [
      { id: publisher.repositoryId, full_name: oldSlug, owner: { id: publisher.ownerId } },
      { id: publisher.repositoryId, full_name: publisher.repository, owner: { id: oldOwnerId } },
      { id: publisher.repositoryId, full_name: oldSlug, owner: { id: oldOwnerId } },
    ]) {
      const { calls, options } = harness("", { repository: badRepository }, ci);
      await assert.rejects(verifyPublicationRecord(record, set, options), /Untrusted/);
      assert.ok(!calls.includes("registry"));
    }
  }
});

test("reject registry substitution, incorrect digests and tampered package bytes", async () => {
  for (const fault of ["redirect", "digest", "bytes"]) {
    await assert.rejects(verifyPublicationRecord(record, set, harness(fault).options), /mismatch/);
  }
});

test("a matching version cannot hide modified CLI code or swapped migrations", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-archive-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const src = path.join(dir, "package");
  const dest = path.join(dir, "node_modules/create-bw-app");
  await fs.mkdir(src);
  await fs.writeFile(path.join(src, "package.json"), JSON.stringify({ name: "create-bw-app", version: "1.0.0" }));
  await fs.writeFile(path.join(src, "migration.sql"), "select 1;");
  execFileSync("tar", ["-czf", "create-bw-app.tgz", "package"], { cwd: dir });
  await fs.cp(src, dest, { recursive: true });
  const check = () => checkInstalled(dir, dir, ["create-bw-app"]);
  await check();
  await fs.writeFile(path.join(dest, "migration.sql"), "select 2;");
  await assert.rejects(check(), /differ/);
  await fs.writeFile(path.join(dest, "migration.sql"), "select 1;");
  await fs.symlink("migration.sql", path.join(dest, "unexpected"));
  await assert.rejects(check(), /link/);
});

test("repacking tolerates dependency order only and preserves conditional export priority", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-repack-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "package"));
  const pack = async (name: string, dependencies: object, conditions: object) => {
    await fs.writeFile(path.join(dir, "package/package.json"), JSON.stringify({ dependencies, exports: conditions }));
    execFileSync("tar", ["-czf", name, "package/package.json"], { cwd: dir });
  };
  const conditions = { node: "./node.js", default: "./default.js" };
  const compare = () => execFileSync("python3", ["scripts/compare-package.py", path.join(dir, "a"), path.join(dir, "b")], { stdio: "pipe" });
  await pack("a", { first: "1", second: "2" }, conditions);
  await pack("b", { second: "2", first: "1" }, conditions);
  compare();
  await pack("b", { second: "2", first: "3" }, conditions);
  assert.throws(compare);
  await pack("b", { second: "2", first: "1" }, { default: "./default.js", node: "./node.js" });
  assert.throws(compare);
});
