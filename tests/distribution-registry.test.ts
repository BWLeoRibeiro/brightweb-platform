import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRegistry, validateRegistry } from "../scripts/distribution/registry.mjs";

const canary = { id: "acme-canary", repository: "acme/canary-app", kind: "platform-app", ring: "canary", enabled: true };
const stable = { id: "acme-one", repository: "acme/one", kind: "platform-app", ring: "stable", batch: 1, enabled: true };
const registry = (clients: object[], owner = "acme") => ({ schemaVersion: 1, owner, clients });
const errorsFor = (clients: object[], owner?: string) => validateRegistry(registry(clients, owner)).join("\n");

test("empty committed registry is valid", () => {
  assert.deepEqual(validateRegistry({ schemaVersion: 1, owner: "", clients: [] }), []);
});

test("valid registry normalizes with defaults", () => {
  const normalized = normalizeRegistry(registry([canary, stable]));
  assert.deepEqual(normalized.clients[0], { workflow: "bw-upgrade.yml", ref: "main", appDirectory: ".", autoMerge: false, ...canary });
});

test("registry validation errors", () => {
  assert.match(errorsFor([canary, { ...stable, id: "acme-canary", repository: "acme/x" }]), /duplicate client id/);
  assert.match(errorsFor([canary, { ...stable, repository: "acme/canary-app" }]), /duplicate repository/);
  assert.match(errorsFor([{ ...canary, repository: "not a repo" }]), /owner\/name/);
  assert.match(errorsFor([{ ...canary, repository: "other/app" }]), /must equal registry owner/);
  assert.match(errorsFor([canary], ""), /owner is required/);
  assert.match(errorsFor([stable]), /canary is required/);
  assert.match(errorsFor([{ ...canary, enabled: false }, stable]), /canary is required/);
  assert.match(errorsFor([canary, { ...stable, id: "site", kind: "standalone-site", autoMerge: true }]), /autoMerge is not allowed/);
  assert.match(errorsFor([{ ...canary, extra: 1 }]), /unknown key "extra"/);
  assert.match(errorsFor([{ ...canary, appDirectory: "apps/../../etc" }]), /appDirectory/);
  assert.match(errorsFor([{ ...canary, appDirectory: "/abs" }]), /appDirectory/);
  assert.match(errorsFor([{ ...canary, workflow: "../x.yml" }]), /workflow/);
  assert.match(errorsFor([canary, { ...stable, batch: 0 }]), /batch >= 1/);
  assert.match(errorsFor([{ ...canary, batch: 1 }]), /must not set batch/);
  assert.match(errorsFor([{ ...canary, id: "Bad_Id" }]), /kebab-case/);
  assert.equal(errorsFor([canary, { ...stable, appDirectory: "apps/web", autoMerge: true }]), "");
});

test("standalone-site may be enrolled without a canary requirement", () => {
  assert.deepEqual(validateRegistry(registry([{ ...stable, kind: "standalone-site" }])), []);
});

test("client ids are capped at 63 characters", () => {
  assert.equal(errorsFor([canary, { ...stable, id: "a".repeat(63) }]), "");
  assert.match(errorsFor([canary, { ...stable, id: "a".repeat(64) }]), /id/);
});
