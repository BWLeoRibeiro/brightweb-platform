import assert from "node:assert/strict";
import test from "node:test";
import { authorizeAction, dispatchDistributionDryRun, type ActionConfig, type OperatorContext } from "../apps/operations/lib/operations/actions";
import { auditEntries, clearAudit, recordAudit } from "../apps/operations/lib/operations/audit";
import { buildDemoSnapshot } from "../apps/operations/lib/operations/demo";
import { applyDemoOverrides, recordSimulatedRetry, resetDemoState } from "../apps/operations/lib/operations/demo-store";
import { assessRetry, previousStatusFor, retryDispatchInputs, retryableClients } from "../apps/operations/lib/operations/retry";
import { approvalReasons, deriveStage, isAffected, needsHumanApproval, packageDrift } from "../apps/operations/lib/operations/states";
import { deliveryKey, type Delivery, type OperationsSnapshot } from "../apps/operations/lib/operations/types";
import { approvalInbox, attentionRows, deliveryRows, waveGroups } from "../apps/operations/lib/operations/view";

const NOW = new Date("2026-12-14T12:00:00Z");

function delivery(overrides: Partial<Delivery> = {}): Delivery {
  return {
    clientId: "c", releaseId: "r", wave: null, dispatch: "succeeded", dispatchReason: null, runUrl: null, pullRequest: null,
    checks: "unknown", review: "unknown", deploy: "unknown", deploymentUrl: null, health: "unknown", healthCheckedAt: null, updatedAt: null,
    ...overrides,
  };
}
const pr = (state: "open" | "merged" | "closed", labels: string[] = []) => ({
  number: 7, url: "https://github.com/acme/c/pull/7", title: "upgrade", state, labels, headSha: "a".repeat(40), mergeCommitSha: state === "merged" ? "b".repeat(40) : null, mergedAt: state === "merged" ? NOW.toISOString() : null,
});
const auto = { mergePolicy: "automatic" as const };
const manual = { mergePolicy: "manual" as const };

// ---- Stage derivation: each stage claims only what was observed ----------

test("a successful run alone may be a no-op and proves neither checks nor deployment", () => {
  assert.equal(deriveStage(delivery({ dispatch: "succeeded" }), auto), "unknown");
  assert.equal(deriveStage(delivery({ dispatch: "succeeded", health: "healthy" }), auto), "unknown");
});

test("merge, deploy and health are separate stages", () => {
  const merged = { dispatch: "succeeded" as const, pullRequest: pr("merged"), checks: "passed" as const };
  assert.equal(deriveStage(delivery({ ...merged, deploy: "unknown", health: "healthy" }), auto), "merged");
  assert.equal(deriveStage(delivery({ ...merged, deploy: "pending" }), auto), "merged");
  assert.equal(deriveStage(delivery({ ...merged, deploy: "deployed", health: "unknown" }), auto), "deployed");
  assert.equal(deriveStage(delivery({ ...merged, deploy: "deployed", health: "healthy" }), auto), "healthy");
  assert.equal(deriveStage(delivery({ ...merged, deploy: "deployed", health: "down" }), auto), "unhealthy");
  assert.equal(deriveStage(delivery({ ...merged, deploy: "failed" }), auto), "failed");
});

test("open PRs: failed checks, sensitive labels, manual policy and closed PRs", () => {
  assert.equal(deriveStage(delivery({ pullRequest: pr("open"), checks: "failed" }), auto), "failed");
  assert.equal(deriveStage(delivery({ pullRequest: pr("open", ["bw-upgrade:auto-merge-eligible"]), checks: "passed" }), auto), "checks-passed");
  assert.equal(deriveStage(delivery({ pullRequest: pr("open", ["bw-upgrade:auto-merge-eligible"]), checks: "pending" }), auto), "in-progress");
  assert.equal(deriveStage(delivery({ pullRequest: pr("open", ["bw-upgrade:migrations"]), checks: "passed" }), auto), "awaiting-review");
  assert.equal(deriveStage(delivery({ pullRequest: pr("open"), checks: "passed" }), manual), "awaiting-review");
  assert.equal(deriveStage(delivery({ pullRequest: pr("closed") }), auto), "failed");
});

test("dispatcher outcomes map to explicit stages", () => {
  assert.equal(deriveStage(delivery({ dispatch: "failed" }), auto), "failed");
  assert.equal(deriveStage(delivery({ dispatch: "halted" }), auto), "halted");
  assert.equal(deriveStage(delivery({ dispatch: "disabled" }), auto), "excluded");
  assert.equal(deriveStage(delivery({ dispatch: "unsupported" }), auto), "excluded");
  assert.equal(deriveStage(delivery({ dispatch: "no-op" }), auto), "up-to-date");
  assert.equal(deriveStage(delivery({ dispatch: "unknown" }), auto), "unknown");
});

test("approval reasons: sensitive labels can never be auto-merged", () => {
  const reasons = approvalReasons(delivery({ pullRequest: pr("open", ["bw-upgrade:authorization", "bw-upgrade:migrations", "bw-upgrade:destructive-held"]) }), auto);
  assert.deepEqual(reasons.map((r) => r.code).sort(), ["authorization", "destructive-held", "migrations"]);
  assert.ok(reasons.every((r) => r.sensitive));
  assert.equal(needsHumanApproval(delivery({ pullRequest: pr("open") }), auto), true);
  assert.equal(needsHumanApproval(delivery({ pullRequest: pr("open", ["bw-upgrade:breaking"]) }), auto), true);
  assert.ok(approvalReasons(delivery({ pullRequest: pr("open") }), manual).some((r) => r.code === "manual-policy"));
  assert.ok(approvalReasons(delivery({ pullRequest: pr("open"), review: "changes-requested" }), auto).some((r) => r.code === "changes-requested"));
  assert.equal(needsHumanApproval(delivery({ pullRequest: pr("open", ["bw-upgrade:auto-merge-eligible"]) }), auto), false);
});

test("package drift distinguishes current, behind, ahead and unknown installs", () => {
  const release = { id: "r", set: { contractVersion: 1 as const, packages: { "@brightweblabs/ui": "1.5.7", "@brightweblabs/infra": "0.7.0", "@brightweblabs/theme": "0.8.4", "create-bw-app": "0.27.8" } }, publishedAt: null, source: "demo" as const, releaseRunId: null, summary: null };
  const drift = packageDrift({ status: "known", source: "package.json", packages: [{ name: "@brightweblabs/ui", version: "^1.5.7" }, { name: "@brightweblabs/infra", version: "0.6.9" }, { name: "@brightweblabs/theme", version: "0.9.0" }] }, release);
  assert.deepEqual(drift.map((d) => [d.name, d.status]), [["@brightweblabs/ui", "current"], ["@brightweblabs/infra", "behind"], ["@brightweblabs/theme", "ahead"]]);
  assert.equal(isAffected({ status: "unknown", reason: "x" }, release), null);
  assert.equal(packageDrift(undefined, release).every((d) => d.status === "unknown"), true);
});

// ---- Retry, using the unchanged rollout engine ----------------------------

test("retry targets only failed or halted platform apps and plans them in waves", () => {
  const snapshot = buildDemoSnapshot(NOW);
  const releaseId = snapshot.currentReleaseId!;
  assert.deepEqual(retryableClients(snapshot, releaseId).sort(), ["delta-engenharia", "estrela-educacao", "fenix-energia"]);
  const assessment = assessRetry(snapshot, releaseId);
  assert.equal(assessment.eligible, true);
  if (assessment.eligible) {
    assert.ok(assessment.waves.length >= 1);
    assert.deepEqual(assessment.waves.flatMap((w) => w.clients).sort(), ["delta-engenharia", "estrela-educacao", "fenix-energia"]);
  }
});

test("retry is refused for healthy, disabled and unknown targets", () => {
  const snapshot = buildDemoSnapshot(NOW);
  const releaseId = snapshot.currentReleaseId!;
  assert.equal(assessRetry(snapshot, releaseId, ["atlas-portal"]).eligible, false);
  assert.equal(assessRetry(snapshot, releaseId, ["gaia-retail"]).eligible, false);
  assert.equal(assessRetry(snapshot, "cba-0.0.0-000000000000").eligible, false);
});

test("retry of a stable client is blocked until the canary succeeded", () => {
  const snapshot = buildDemoSnapshot(NOW);
  const releaseId = snapshot.currentReleaseId!;
  const key = deliveryKey(releaseId, "atlas-portal");
  const blocked: OperationsSnapshot = { ...snapshot, deliveries: { ...snapshot.deliveries, [key]: { ...snapshot.deliveries[key], dispatch: "failed", pullRequest: null } } };
  const assessment = assessRetry(blocked, releaseId, ["delta-engenharia"]);
  assert.equal(assessment.eligible, false);
  if (!assessment.eligible) assert.match(assessment.reason, /canary/);
});

test("a succeeded run whose PR was later closed is not reported to the engine as done", () => {
  const snapshot = buildDemoSnapshot(NOW);
  const releaseId = snapshot.currentReleaseId!;
  const key = deliveryKey(releaseId, "costa-imoveis");
  const changed: OperationsSnapshot = { ...snapshot, deliveries: { ...snapshot.deliveries, [key]: { ...snapshot.deliveries[key], dispatch: "succeeded", pullRequest: pr("closed") } } };
  assert.notEqual(previousStatusFor(changed, releaseId).clients["costa-imoveis"].status, "succeeded");
  assert.ok(retryableClients(changed, releaseId).includes("costa-imoveis"));
});

test("retry dispatch inputs are always a dry run and need numeric run ids", () => {
  const inputs = retryDispatchInputs({ releaseRunId: "123", previousStatusRunId: "456", clients: ["a", "b"] });
  assert.deepEqual(inputs, { release_run_id: "123", clients: "a,b", previous_status_run_id: "456", dry_run: "true" });
  assert.equal(retryDispatchInputs({ releaseRunId: null, previousStatusRunId: null, clients: ["a"] }), null);
  assert.equal(retryDispatchInputs({ releaseRunId: "12; rm", previousStatusRunId: null, clients: ["a"] }), null);
  assert.equal(retryDispatchInputs({ releaseRunId: "12", previousStatusRunId: "x", clients: ["a"] }), null);
});

// ---- Authorization -------------------------------------------------------

const admin: OperatorContext = { userId: "u1", email: "ops@example.com", isAdmin: true };
const live: ActionConfig = { mode: "live", liveActions: "disabled", hasDispatchToken: false, platformRepository: "acme/platform" };

test("actions are denied without a session, without admin role, or when unconfigured", () => {
  for (const kind of ["plan-preview", "retry-prepare", "dispatch-dry-run"] as const) {
    assert.equal(authorizeAction(kind, null, live).allowed, false);
    assert.equal(authorizeAction(kind, { userId: null, email: null, isAdmin: true }, live).allowed, false);
    assert.equal(authorizeAction(kind, { ...admin, isAdmin: false }, live).allowed, false);
    assert.equal(authorizeAction(kind, admin, { ...live, mode: "unconfigured" }).allowed, false);
  }
});

test("live dispatch stays off unless explicitly enabled with a token and repository", () => {
  assert.equal(authorizeAction("dispatch-dry-run", admin, live).allowed, false);
  assert.equal(authorizeAction("dispatch-dry-run", admin, { ...live, liveActions: "dry-run-dispatch" }).allowed, false);
  assert.equal(authorizeAction("dispatch-dry-run", admin, { ...live, liveActions: "dry-run-dispatch", hasDispatchToken: true, platformRepository: "not a repo" }).allowed, false);
  assert.deepEqual(authorizeAction("dispatch-dry-run", admin, { ...live, liveActions: "dry-run-dispatch", hasDispatchToken: true }), { allowed: true, execution: "github" });
  assert.deepEqual(authorizeAction("dispatch-dry-run", admin, { ...live, mode: "demo" }), { allowed: true, execution: "simulated" });
  assert.deepEqual(authorizeAction("retry-prepare", admin, live), { allowed: true, execution: "local" });
});

test("dry-run dispatch always sends dry_run=true and treats anything but 204 as failure", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const ok = async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 204 }); };
  const inputs = { release_run_id: "1", clients: "a,b", previous_status_run_id: "2", dry_run: "false" as unknown as "true" };
  assert.deepEqual(await dispatchDistributionDryRun({ token: "tok", platformRepository: "acme/platform", inputs, fetchImpl: ok }), { ok: true });
  assert.equal(calls[0].url, "https://api.github.com/repos/acme/platform/actions/workflows/distribute-release.yml/dispatches");
  assert.equal(calls[0].init?.method, "POST");
  const body = JSON.parse(String(calls[0].init?.body));
  assert.equal(body.inputs.dry_run, "true");
  assert.equal(body.ref, "main");

  const refused = await dispatchDistributionDryRun({ token: "tok", platformRepository: "acme/platform", inputs, fetchImpl: async () => new Response("{}", { status: 403 }) });
  assert.equal(refused.ok, false);
  const offline = await dispatchDistributionDryRun({ token: "tok", platformRepository: "acme/platform", inputs, fetchImpl: async () => { throw new Error("tok leaked?"); } });
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.doesNotMatch(offline.reason, /tok/);

  let fetched = false;
  const spy = async () => { fetched = true; return new Response(null, { status: 204 }); };
  assert.equal((await dispatchDistributionDryRun({ token: "t", platformRepository: "acme/platform", inputs: { ...inputs, clients: "a;b" }, fetchImpl: spy })).ok, false);
  assert.equal((await dispatchDistributionDryRun({ token: "t", platformRepository: "../x", inputs, fetchImpl: spy })).ok, false);
  assert.equal((await dispatchDistributionDryRun({ token: "t", platformRepository: "acme/platform", inputs: { ...inputs, previous_status_run_id: "" }, fetchImpl: spy })).ok, false);
  assert.equal(fetched, false);
});

// ---- Demo simulation and audit --------------------------------------------

test("simulated retries change only the demo snapshot and reset cleanly", () => {
  resetDemoState();
  const snapshot = buildDemoSnapshot(NOW);
  const releaseId = snapshot.currentReleaseId!;
  recordSimulatedRetry({ releaseId, clientIds: ["delta-engenharia", "atlas-portal"], at: NOW.toISOString(), actor: "ops@example.com" });
  const next = applyDemoOverrides(snapshot);
  assert.equal(next.deliveries[deliveryKey(releaseId, "delta-engenharia")].dispatch, "planned");
  assert.equal(next.deliveries[deliveryKey(releaseId, "atlas-portal")].dispatch, snapshot.deliveries[deliveryKey(releaseId, "atlas-portal")].dispatch);
  assert.equal(snapshot.deliveries[deliveryKey(releaseId, "delta-engenharia")].dispatch, "failed", "the source snapshot is not mutated");
  assert.equal(applyDemoOverrides({ ...snapshot, mode: "live" }).deliveries, snapshot.deliveries, "never applied outside demo mode");
  resetDemoState();
  assert.equal(applyDemoOverrides(snapshot), snapshot);
});

test("audit entries are logged as one JSON line and capped", () => {
  clearAudit();
  const lines: string[] = [];
  for (let i = 0; i < 205; i += 1) {
    recordAudit({ at: NOW.toISOString(), actor: "ops@example.com", action: "retry-prepare", mode: "demo", outcome: "denied", detail: `n=${i}`, releaseId: null }, (line) => lines.push(line));
  }
  assert.equal(auditEntries().length, 200);
  assert.equal(JSON.parse(lines[0]).scope, "operations.audit");
  clearAudit();
});

// ---- Read models ----------------------------------------------------------

test("demo portfolio covers every stage the UI must explain", () => {
  const snapshot = buildDemoSnapshot(NOW);
  const rows = deliveryRows(snapshot, snapshot.currentReleaseId!);
  const stages = new Set(rows.map((row) => row.stage));
  for (const stage of ["healthy", "awaiting-review", "merged", "failed", "halted", "excluded"]) assert.ok(stages.has(stage as never), stage);
  assert.equal(snapshot.clients.every((client) => !client.productionUrl || new URL(client.productionUrl).hostname.endsWith("example.com")), true);
  assert.deepEqual(waveGroups(rows).map((g) => g.label)[0], "Canary");
  assert.equal(waveGroups(rows).at(-1)?.label, "Fora do rollout");
  assert.ok(["unhealthy", "failed"].includes(attentionRows(rows)[0].stage));
  assert.ok(approvalInbox(snapshot).some((item) => item.client.id === "brisa-saude" && item.needsApproval));
});
