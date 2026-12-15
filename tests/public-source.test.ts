import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { forbiddenPublicPath, isPublicRegistry } from "../scripts/check-public-source.mjs";
import { verificationReceipt } from "../scripts/verification-receipt.mjs";

const { load } = createRequire(new URL("../packages/create-bw-app/package.json", import.meta.url))("js-yaml");
const workflows = new URL("../.github/workflows/", import.meta.url);
const workflow = (name: string) => load(readFileSync(new URL(name, workflows), "utf8"));

test("the public registry accepts only the empty template", () => {
  const empty = { schemaVersion: 1, owner: "", clients: [] };
  assert.ok(isPublicRegistry(JSON.stringify(empty, null, 2)));
  for (const value of [
    { ...empty, owner: "example" }, { ...empty, clients: [{ enabled: false }] },
    { ...empty, notes: "private" }, { ...empty, clients: null },
  ]) assert.equal(isPublicRegistry(JSON.stringify(value)), false);
  assert.equal(isPublicRegistry('{"schemaVersion":1,"owner":"example","owner":"","clients":[]}'), false);
  assert.equal(isPublicRegistry("{"), false);
});

test("private files are blocked even when force-added, while example configuration remains allowed", () => {
  for (const file of ["distribution/operations.json", "distribution/archive/status.json", ".env",
    "supabase/clients/example/stack.json", "app/.env.production", "supabase/.temp/linked-project.json", "app/.npmrc"]) {
    assert.equal(forbiddenPublicPath(file), true, file);
  }
  for (const file of ["distribution/clients.json", "distribution/client-caller.yml", "supabase/clients/brightweb-platform/stack.json", "app/.env.example", ".npmrc.example"]) {
    assert.equal(forbiddenPublicPath(file), false, file);
  }
});

test("every external workflow action is pinned to a full commit", () => {
  for (const file of readdirSync(workflows).filter(name => /\.ya?ml$/.test(name))) {
    for (const job of Object.values(workflow(file).jobs) as any[]) {
      for (const { uses } of [job, ...(job.steps ?? [])]) {
        if (uses && !uses.startsWith("./")) assert.match(uses, /@[a-f0-9]{40}$/, file);
      }
    }
  }
});

test("every required CI gate and split build dependency is enforced by the CI receipt", () => {
  const jobs = workflow("ci.yml").jobs;
  const expectedRequired = [
    "public-source",
    "build-preflight",
    "packed-release",
    "verify-workspace",
    "runtime-smoke",
    "database-admin",
    "database",
    "consumer",
  ];
  const needsOf = (name: string) => [jobs[name]?.needs].flat().filter(Boolean);
  assert.deepEqual(needsOf("build-preflight"), ["public-source"]);
  assert.deepEqual(needsOf("packed-release"), ["build-preflight"]);
  assert.deepEqual(needsOf("verify-workspace"), ["build-preflight"]);

  const job = jobs["required-verification"];
  const required = job.steps.find((step: any) => step.env?.BW_REQUIRED_JOBS).env.BW_REQUIRED_JOBS.split(",");
  assert.deepEqual(job.needs, expectedRequired);
  assert.deepEqual(required, expectedRequired);
  for (const gate of expectedRequired) {
    for (const result of [undefined, "failure", "skipped", "cancelled"]) {
      const results = Object.fromEntries(required.map((name: string) => [name, { result: name === gate ? result : "success" }]));
      assert.throws(() => verificationReceipt({ required, results }), /Required verification/);
    }
  }
});
