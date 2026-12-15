import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "../scripts/distribution/distribute.mjs";
import { createGitHubClient } from "../scripts/distribution/github.mjs";
import { releaseId as computeReleaseId } from "../scripts/distribution/release.mjs";
import { planRollout, renderSummary, runRollout } from "../scripts/distribution/rollout.mjs";

const releaseSet = { contractVersion: 1, packages: { "@brightweblabs/ui": "1.5.8", "create-bw-app": "0.27.9" } };
const releaseId = computeReleaseId(releaseSet);
const client = (id: string, extra: object) => ({ id, repository: `acme/${id}`, kind: "platform-app", enabled: true, ...extra });
const registry = {
  schemaVersion: 1,
  owner: "acme",
  clients: [
    client("b2", { ring: "stable", batch: 2 }),
    client("b1", { ring: "stable", batch: 1, appDirectory: "apps/web", autoMerge: true }),
    client("can", { ring: "canary" }),
    client("site", { ring: "stable", batch: 1, kind: "standalone-site" }),
    client("off", { ring: "stable", batch: 1, enabled: false }),
  ],
};

function fakeClock() {
  let t = Date.parse("2026-12-14T10:00:00Z");
  return { now: () => new Date(t), sleep: async (ms: number) => void (t += ms) };
}

function fakeGitHub({ conclusions = {}, dispatchErrors = {}, noRun = [] as string[] }: { conclusions?: Record<string, string>; dispatchErrors?: Record<string, number>; noRun?: string[] } = {}, clock = fakeClock()) {
  const calls: { method: string; args: any }[] = [];
  const runs = new Map<string, any>();
  let nextId = 1;
  return {
    calls,
    dispatched: () => calls.filter((c) => c.method === "dispatch").map((c) => c.args.repository.split("/")[1]),
    github: {
      async dispatchWorkflow(args: any) {
        calls.push({ method: "dispatch", args });
        const status = dispatchErrors[args.repository];
        if (status) throw Object.assign(new Error(`HTTP ${status}`), { status });
        if (!noRun.includes(args.repository)) {
          runs.set(args.repository, { id: nextId++, display_title: `bw-upgrade ${args.inputs.distribution_id}`, status: "queued", conclusion: null, html_url: `https://github.com/${args.repository}/actions/runs/1`, created_at: clock.now().toISOString() });
        }
      },
      async listWorkflowRuns(args: any) {
        calls.push({ method: "list", args });
        const run = runs.get(args.repository);
        return run ? [{ id: 999, display_title: "unrelated", status: "completed", conclusion: "success", created_at: run.created_at }, run] : [];
      },
      async getWorkflowRun(args: any) {
        calls.push({ method: "get", args });
        const run = runs.get(args.repository);
        return { ...run, status: "completed", conclusion: conclusions[args.repository] ?? "success" };
      },
    },
  };
}

async function rollout(plan: any, fake: ReturnType<typeof fakeGitHub>, clock = fakeClock(), extra = {}) {
  return runRollout({ plan, releaseSet, releaseId, github: fake.github, now: clock.now, sleep: clock.sleep, ...extra });
}

test("plan: canary first, stable batches ascending, unsupported and disabled excluded", () => {
  const plan = planRollout(registry, { releaseId });
  assert.deepEqual(plan.waves.map((w: any) => [w.name, w.clients.map((c: any) => c.id)]), [["canary", ["can"]], ["stable-batch-1", ["b1"]], ["stable-batch-2", ["b2"]]]);
  assert.deepEqual(plan.unsupported.map((c: any) => c.id), ["site"]);
  assert.deepEqual(plan.disabled.map((c: any) => c.id), ["off"]);
});

test("plan rejects unknown clients, foreign previous status, and stable without confirmed canary", () => {
  assert.throws(() => planRollout(registry, { releaseId, onlyClients: ["nope"] }), /unknown client/);
  assert.throws(() => planRollout(registry, { releaseId, previousStatus: { schemaVersion: 1, releaseId: "cba-0.0.1-aaaaaaaaaaaa", clients: {} } }), /not cba-/);
  assert.throws(() => planRollout(registry, { releaseId, onlyClients: ["b1"] }), /stable batches only after confirmed canary success/);
  const previousStatus = { schemaVersion: 1, releaseId, clients: { can: { status: "succeeded" } } };
  assert.deepEqual(planRollout(registry, { releaseId, onlyClients: ["b1"], previousStatus }).waves.map((w: any) => w.name), ["stable-batch-1"]);
});

test("successful rollout dispatches exact string inputs in wave order", async () => {
  const fake = fakeGitHub();
  const status = await rollout(planRollout(registry, { releaseId }), fake);
  assert.equal(status.outcome, "succeeded");
  assert.deepEqual(fake.dispatched(), ["can", "b1", "b2"]);
  const b1 = fake.calls.find((c) => c.method === "dispatch" && c.args.repository === "acme/b1")!.args;
  assert.deepEqual(b1, {
    repository: "acme/b1",
    workflow: "bw-upgrade.yml",
    ref: "main",
    inputs: { distribution_id: `${releaseId}--b1`, release_set: JSON.stringify(releaseSet), app_directory: "apps/web", auto_merge: "true" },
  });
  assert.ok(Object.values(b1.inputs).every((v) => typeof v === "string"));
  assert.deepEqual(JSON.parse(b1.inputs.release_set), releaseSet);
  assert.equal(status.clients.b1.runUrl, "https://github.com/acme/b1/actions/runs/1");
  assert.equal(status.clients.site.status, "unsupported");
  assert.equal(status.clients.off.status, "disabled");
  assert.match(renderSummary(status), /\| b1 \| acme\/b1 \| stable-batch-1 \| succeeded \|/);
});

test("canary failure halts all stable batches without dispatching them", async () => {
  const fake = fakeGitHub({ conclusions: { "acme/can": "failure" } });
  const status = await rollout(planRollout(registry, { releaseId }), fake);
  assert.equal(status.outcome, "failed");
  assert.deepEqual(fake.dispatched(), ["can"]);
  assert.equal(status.clients.can.status, "failed");
  assert.equal(status.clients.b1.status, "halted");
  assert.equal(status.clients.b2.status, "halted");
});

test("batch 1 failure halts batch 2", async () => {
  const fake = fakeGitHub({ conclusions: { "acme/b1": "cancelled" } });
  const status = await rollout(planRollout(registry, { releaseId }), fake);
  assert.deepEqual(fake.dispatched(), ["can", "b1"]);
  assert.match(status.clients.b1.reason, /cancelled/);
  assert.equal(status.clients.b2.status, "halted");
});

test("dry run makes zero GitHub calls", async () => {
  const fake = fakeGitHub();
  const status = await rollout(planRollout(registry, { releaseId }), fake, fakeClock(), { dryRun: true });
  assert.equal(fake.calls.length, 0);
  assert.equal(status.outcome, "dry-run");
  assert.deepEqual(["can", "b1", "b2"].map((id) => status.clients[id].status), ["planned", "planned", "planned"]);
});

test("retry with previous status skips succeeded clients and redispatches failed ones", async () => {
  const previousStatus = { schemaVersion: 1, releaseId, clients: { can: { status: "succeeded", runUrl: "u" }, b1: { status: "failed" }, b2: { status: "halted" } } };
  const fake = fakeGitHub();
  const status = await rollout(planRollout(registry, { releaseId, previousStatus }), fake);
  assert.deepEqual(fake.dispatched(), ["b1", "b2"]);
  assert.equal(status.clients.can.status, "skipped");
  assert.equal(status.clients.can.reason, "already succeeded for this release");
  assert.equal(status.outcome, "succeeded");
});

test("dispatch 403 becomes failed without throwing; missing run times out as failed", async () => {
  const forbidden = fakeGitHub({ dispatchErrors: { "acme/can": 403 } });
  const status = await rollout(planRollout(registry, { releaseId }), forbidden);
  assert.equal(status.clients.can.status, "failed");
  assert.match(status.clients.can.reason, /dispatch failed: HTTP 403/);

  const clock = fakeClock();
  const lost = fakeGitHub({ noRun: ["acme/can"] }, clock);
  const timedOut = await rollout(planRollout(registry, { releaseId }), lost, clock, { findRunTimeoutMs: 120_000, pollIntervalMs: 30_000 });
  assert.equal(timedOut.clients.can.status, "failed");
  assert.match(timedOut.clients.can.reason, /not found/);
  assert.equal(timedOut.clients.b1.status, "halted");
});

test("github client never leaks the token in errors", async () => {
  const token = "ghs_supersecret";
  const seen: any[] = [];
  const fetchImpl = async (url: string, init: any) => {
    seen.push({ url, init });
    return { status: 401, json: async () => ({ message: `Bad credentials ${token}` }) };
  };
  const gh = createGitHubClient({ token, fetchImpl: fetchImpl as unknown as typeof globalThis.fetch });
  await assert.rejects(gh.dispatchWorkflow({ repository: "acme/app", workflow: "bw-upgrade.yml", ref: "main", inputs: {} }), (error: any) => {
    assert.equal(error.status, 401);
    assert.ok(!error.message.includes(token));
    return true;
  });
  assert.equal(seen[0].url, "https://api.github.com/repos/acme/app/actions/workflows/bw-upgrade.yml/dispatches");
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${token}`);
  await assert.rejects(gh.dispatchWorkflow({ repository: "acme/../x", workflow: "bw-upgrade.yml", ref: "main", inputs: {} }), /Invalid repository/);
  assert.equal(seen.length, 1);
});

async function writeFixtures(clients = registry) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bw-distribution-"));
  const files = { set: path.join(dir, "set.json"), published: path.join(dir, "published.json"), registry: path.join(dir, "clients.json"), status: path.join(dir, "status.json") };
  await fs.writeFile(files.set, JSON.stringify(releaseSet));
  await fs.writeFile(files.published, JSON.stringify([{ name: "@brightweblabs/ui", version: "1.5.8" }]));
  await fs.writeFile(files.registry, JSON.stringify(clients));
  return files;
}

function fakeFetch({ npmOk = true } = {}) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (url.startsWith("https://registry.npmjs.org/")) {
      const [, name, version] = /org\/([^/]+)\/([^/]+)$/.exec(url)!.map(decodeURIComponent);
      const body = { name, version, dist: { integrity: "sha512-x", attestations: npmOk ? { provenance: {} } : undefined } };
      return { status: 200, json: async () => body };
    }
    return { status: 204, json: async () => null };
  };
  return { fetchImpl, calls, github: () => calls.filter((u) => u.startsWith("https://api.github.com")) };
}

const quiet = { write: () => true } as unknown as typeof process.stdout;
const argsFor = (f: any) => ["--release-set", f.set, "--published-packages", f.published, "--registry", f.registry, "--status-file", f.status];

test("distribute: publication verification failure => no dispatch, exit 1", async () => {
  const f = await writeFixtures();
  const fetch = fakeFetch({ npmOk: false });
  const code = await main(argsFor(f), { env: { BW_DISPATCH_TOKEN: "t" }, fetchImpl: fetch.fetchImpl as unknown as typeof globalThis.fetch, sleep: async () => {}, stdout: quiet });
  assert.equal(code, 1);
  assert.equal(fetch.github().length, 0);
});

test("distribute: missing token => exit 1, no dispatch; dry run works without token", async () => {
  const f = await writeFixtures();
  const fetch = fakeFetch();
  assert.equal(await main(argsFor(f), { env: {}, fetchImpl: fetch.fetchImpl as unknown as typeof globalThis.fetch, sleep: async () => {}, stdout: quiet }), 1);
  assert.equal(fetch.github().length, 0);

  assert.equal(await main([...argsFor(f), "--dry-run"], { env: {}, fetchImpl: fetch.fetchImpl as unknown as typeof globalThis.fetch, sleep: async () => {}, stdout: quiet }), 0);
  assert.equal(fetch.github().length, 0);
  const status = JSON.parse(await fs.readFile(f.status, "utf8"));
  assert.equal(status.outcome, "dry-run");
  assert.equal(status.releaseId, releaseId);
});

test("progress is recorded after every successful wave, so a cut-off job still leaves a retryable status", async () => {
  const snapshots: any[] = [];
  const fake = fakeGitHub();
  const status = await rollout(planRollout(registry, { releaseId }), fake, fakeClock(), { onProgress: async (doc: any) => void snapshots.push(doc) });
  assert.equal(status.outcome, "succeeded");
  assert.deepEqual(snapshots.map((s) => s.outcome), ["in-progress", "in-progress", "in-progress"]);
  assert.equal(snapshots[0].clients.can.status, "succeeded");
  assert.equal(snapshots[0].clients.b1, undefined, "later waves are not reported before they run");
  // A retry from the canary-only snapshot skips the canary and still runs stable waves.
  const retry = planRollout(registry, { releaseId, previousStatus: snapshots[0] });
  assert.ok(retry.skipped.some((c: any) => c.id === "can"));
  assert.deepEqual(retry.waves.flatMap((w: any) => w.clients.map((c: any) => c.id)), ["b1", "b2"]);
});

test("a missing client run fails on the short find timeout, not the long run timeout", async () => {
  const clock = fakeClock();
  const fake = fakeGitHub({ noRun: ["acme/can"] }, clock);
  const started = clock.now().getTime();
  const status = await rollout(planRollout(registry, { releaseId, onlyClients: ["can"] }), fake, clock);
  assert.equal(status.clients.can.status, "failed");
  assert.ok(clock.now().getTime() - started < 9_000_000, "a missing run still fails fast");
});

test("token deadline preserves completed waves and prevents further dispatch", async () => {
  const clock = fakeClock();
  const fake = fakeGitHub({}, clock);
  const plan = planRollout(registry, { releaseId });
  const result = await rollout(plan, fake, clock, { deadline: clock.now().getTime() + 45_000 });
  assert.equal(result.outcome, "failed");
  assert.deepEqual(fake.dispatched(), ["can", "b1"]);
  assert.equal(result.clients.can.status, "succeeded");
  assert.match(result.clients.b1.reason, /token window/);
  assert.ok(result.clients.b1.runUrl);
  assert.equal(result.clients.b2.status, "halted");
  const resume = planRollout(registry, { releaseId, previousStatus: result });
  assert.deepEqual(resume.skippedAlreadySucceeded, ["can"]);
});

test("targeted retries preserve canary evidence through another failure", async () => {
  const prior = { schemaVersion: 1, releaseId, clients: { can: { status: "succeeded" } } };
  const subset = (previousStatus: object) => planRollout(registry, { releaseId, onlyClients: ["b1"], previousStatus });
  const result = await rollout(subset(prior), fakeGitHub({ conclusions: { "acme/b1": "failure" } }));
  assert.equal(result.clients.can.status, "skipped");
  assert.deepEqual(subset(result).waves.map((wave: any) => wave.name), ["stable-batch-1"]);
});

test("an earlier success and a longer client id cannot satisfy a new dispatch", async () => {
  const clock = fakeClock();
  const fake = fakeGitHub({ conclusions: { "acme/can": "failure" } }, clock);
  const list = fake.github.listWorkflowRuns;
  const old = { id: 44, display_title: `bw-upgrade ${releaseId}--can`, created_at: clock.now().toISOString(), status: "completed", conclusion: "success" };
  fake.github.listWorkflowRuns = async (args) => {
    const current = await list(args);
    return [old, ...(current.length ? [{ ...old, id: 45, display_title: old.display_title + "-extra" }] : []), ...current];
  };
  const result = await rollout(planRollout(registry, { releaseId }), fake, clock);
  assert.equal(result.clients.can.status, "failed");
  assert.deepEqual(fake.dispatched(), ["can"]);
});
