import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createReadOnlyGitHub, GitHubReadError, githubHtmlUrl, type ReadOnlyGitHub } from "../apps/operations/lib/operations/github-readonly";
import { isPrivateAddress, probeHealth } from "../apps/operations/lib/operations/health";
import { buildLiveSnapshot } from "../apps/operations/lib/operations/live-source";
import { buildPortfolio, isSafePublicUrl } from "../apps/operations/lib/operations/portfolio";
import { deliveryKey } from "../apps/operations/lib/operations/types";
import { deriveStage } from "../apps/operations/lib/operations/states";

const NOW = new Date("2026-12-14T12:00:00Z");
const releaseSet = JSON.parse(fs.readFileSync(new URL("../brightweb-release.json", import.meta.url), "utf8"));
const client = (id: string, extra: object = {}) => ({ id, repository: `acme/${id}`, kind: "platform-app", enabled: true, ...extra });
const registry = {
  schemaVersion: 1,
  owner: "acme",
  clients: [client("canary-app", { ring: "canary", autoMerge: false }), client("stable-app", { ring: "stable", batch: 1, autoMerge: true }), client("paused-app", { ring: "stable", batch: 1, enabled: false })],
};

// ---- Portfolio and metadata ------------------------------------------------

test("only public https URLs are accepted for production and health links", () => {
  assert.equal(isSafePublicUrl("https://app.example.com/health"), true);
  for (const bad of ["http://app.example.com", "https://user:pw@app.example.com", "https://localhost/x", "https://127.0.0.1", "https://[::1]/", "https://svc.internal", "https://box.local", "https://localhost./x", "https://foo.localhost./", "https://metadata.google.internal./", "javascript:alert(1)", 42]) {
    assert.equal(isSafePublicUrl(bad), false, String(bad));
  }
});

test("portfolio maps registry policy and rejects unsafe metadata", () => {
  const ok = buildPortfolio(registry, { schemaVersion: 1, clients: { "stable-app": { name: "Stable", productionUrl: "https://stable.example.com" } } });
  assert.equal(ok.registryValid, true);
  assert.equal(ok.clients.find((c) => c.id === "stable-app")?.mergePolicy, "automatic");
  assert.equal(ok.clients.find((c) => c.id === "canary-app")?.mergePolicy, "manual");
  assert.equal(ok.clients.find((c) => c.id === "stable-app")?.name, "Stable");

  const unsafe = buildPortfolio(registry, { schemaVersion: 1, clients: { "stable-app": { healthUrl: "http://10.0.0.1/health" } } });
  assert.ok(unsafe.issues.length > 0);
  assert.equal(unsafe.clients.find((c) => c.id === "stable-app")?.healthUrl, null);

  const unknown = buildPortfolio(registry, { schemaVersion: 1, clients: { ghost: { name: "Ghost" } } });
  assert.ok(unknown.issues.some((i) => i.message.includes("ghost")));

  const inherited = buildPortfolio({ ...registry, clients: [client("constructor", { ring: "canary" })] }, { schemaVersion: 1, clients: {} });
  assert.equal(inherited.clients[0]?.name, "constructor", "inherited object keys are not metadata");

  const invalid = buildPortfolio({ schemaVersion: 2, owner: "acme", clients: [] }, null);
  assert.equal(invalid.registryValid, false);
  assert.equal(invalid.clients.length, 0);
});

// ---- Read-only GitHub client -------------------------------------------------

test("GitHub reader only sends GET and never leaks the token in errors", async () => {
  const methods: string[] = [];
  const gh = createReadOnlyGitHub({
    token: "ghs_SECRET123",
    fetchImpl: async (_url, init) => { methods.push(String(init?.method)); throw new Error("connect failed with ghs_SECRET123"); },
  });
  await assert.rejects(gh.reviewState("acme/app", 3), (error: unknown) => {
    assert.ok(error instanceof GitHubReadError);
    assert.doesNotMatch((error as Error).message, /SECRET/);
    return true;
  });
  assert.deepEqual(methods, ["GET"]);

  const failing = createReadOnlyGitHub({ token: "t0k", fetchImpl: async () => new Response("secret body", { status: 500 }) });
  await assert.rejects(failing.reviewState("acme/app", 3), (error: unknown) => {
    assert.doesNotMatch((error as Error).message, /secret body/);
    return true;
  });
  await assert.rejects(failing.reviewState("acme/../etc", 3), /invalid repository/);
  await assert.rejects(failing.checksState("acme/app", "not-a-sha"), /invalid commit sha/);
  assert.throws(() => createReadOnlyGitHub({ token: " " }), /token is required/);
});

test("no production deployment record means deploy state is unknown, not deployed", async () => {
  const gh = createReadOnlyGitHub({ token: "t", fetchImpl: async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }) });
  const result = await gh.productionDeployment("acme/app", "a".repeat(40));
  assert.equal(result.state, "unknown");
});

test("links taken from GitHub payloads are restricted to github.com and public https hosts", async () => {
  assert.equal(githubHtmlUrl("https://github.com/acme/app/pull/3"), "https://github.com/acme/app/pull/3");
  for (const bad of ["https://github.com.evil.example/x", "http://github.com/acme", "data:text/html,hi", "javascript:alert(1)", null, 7]) {
    assert.equal(githubHtmlUrl(bad), null, String(bad));
  }
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const deploymentWith = (environment_url: string) =>
    createReadOnlyGitHub({
      token: "t",
      fetchImpl: async (url) => (String(url).includes("/statuses") ? json([{ state: "success", environment_url }]) : json([{ id: 1 }])),
    });
  assert.deepEqual(await deploymentWith("https://app.example.com").productionDeployment("acme/app", "a".repeat(40)), { state: "deployed", url: "https://app.example.com" });
  assert.deepEqual(await deploymentWith("data:text/html,phish").productionDeployment("acme/app", "a".repeat(40)), { state: "deployed", url: null });
  assert.deepEqual(await deploymentWith("https://169.254.169.254/").productionDeployment("acme/app", "a".repeat(40)), { state: "deployed", url: null });
});

// ---- Health probe ----------------------------------------------------------

test("health probe reports what it saw and refuses private targets", async () => {
  const status = (code: number) => async () => new Response(null, { status: code });
  const resolve = async () => ["93.184.215.14"];
  assert.equal((await probeHealth("https://a.example.com/h", { fetchImpl: status(200), resolve, now: () => NOW })).state, "healthy");
  assert.equal((await probeHealth("https://a.example.com/h", { fetchImpl: status(503), resolve })).state, "down");
  assert.equal((await probeHealth("https://a.example.com/h", { fetchImpl: status(429), resolve })).state, "degraded");
  assert.equal((await probeHealth("https://a.example.com/h", { fetchImpl: status(302), resolve })).state, "degraded");
  assert.equal((await probeHealth(null)).state, "unknown");
  let called = false;
  const spy = async () => { called = true; return new Response(null, { status: 200 }); };
  assert.equal((await probeHealth("https://localhost/h", { fetchImpl: spy })).state, "unknown");
  for (const addresses of [["169.254.169.254"], ["10.1.2.3"], ["93.184.215.14", "127.0.0.1"], ["::1"], ["::ffff:192.168.0.1"], ["fd00::1"], []]) {
    const result = await probeHealth("https://169.254.169.254.nip.io/h", { fetchImpl: spy, resolve: async () => addresses });
    assert.equal(result.state, "unknown", addresses.join(","));
  }
  assert.equal((await probeHealth("https://gone.example.com/h", { fetchImpl: spy, resolve: async () => { throw new Error("ENOTFOUND"); } })).state, "unknown");
  assert.equal(called, false);
  assert.equal(isPrivateAddress("100.64.0.1"), true);
  assert.equal(isPrivateAddress("172.32.0.1"), false);
  assert.equal(isPrivateAddress("2606:4700::1"), false);
});

// ---- Live snapshot -----------------------------------------------------------

const unknownHealth = async () => ({ state: "unknown" as const, checkedAt: NOW.toISOString(), detail: "n/a" });

function fakeGitHub(overrides: Partial<Record<keyof ReadOnlyGitHub, unknown>> = {}): ReadOnlyGitHub {
  const base = {
    installedPackages: async () => ({ status: "known", source: "package.json", packages: [{ name: "@brightweblabs/ui", version: "1.5.0" }] }),
    findUpgradeRun: async () => ({ id: 1, url: "https://github.com/acme/x/actions/runs/1", status: "completed", conclusion: "success", createdAt: NOW.toISOString(), title: "upgrade" }),
    findUpgradePullRequest: async (repository: string) => ({ number: 5, url: `https://github.com/${repository}/pull/5`, title: "upgrade", state: "merged", labels: ["bw-upgrade"], headSha: "a".repeat(40), mergeCommitSha: "b".repeat(40), mergedAt: NOW.toISOString() }),
    checksState: async () => "passed",
    reviewState: async () => "approved",
    productionDeployment: async () => ({ state: "unknown", url: null }),
    distributionRuns: async () => [],
    retryEvidence: async () => null,
  };
  return { ...base, ...overrides } as unknown as ReadOnlyGitHub;
}

test("empty registry or missing credential is unconfigured, never live", async () => {
  const empty = await buildLiveSnapshot({ registryJson: { schemaVersion: 1, owner: "", clients: [] }, metadataJson: null, releaseSetJson: releaseSet, platformRepository: null, github: fakeGitHub(), probe: unknownHealth, now: NOW });
  assert.equal(empty.mode, "unconfigured");
  const noToken = await buildLiveSnapshot({ registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: null, github: null, probe: unknownHealth, now: NOW });
  assert.equal(noToken.mode, "unconfigured");
  assert.equal(noToken.clients.length, 3);
});

test("live snapshot: merged without a deployment record stays merged", async () => {
  const snapshot = await buildLiveSnapshot({ registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: "acme/platform", github: fakeGitHub(), probe: unknownHealth, now: NOW });
  assert.equal(snapshot.mode, "live");
  const releaseId = snapshot.currentReleaseId!;
  assert.equal(releaseId.slice(0, -13), `cba-${releaseSet.packages["create-bw-app"]}`);
  assert.match(releaseId, /-[0-9a-f]{12}$/);
  const stable = snapshot.deliveries[deliveryKey(releaseId, "stable-app")];
  assert.equal(stable.deploy, "unknown");
  assert.equal(deriveStage(stable, { mergePolicy: "automatic" }), "merged");
  assert.equal(snapshot.deliveries[deliveryKey(releaseId, "paused-app")].dispatch, "disabled");
});

test("live snapshot: GitHub read failures become issues and unknown axes", async () => {
  const snapshot = await buildLiveSnapshot({
    registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: "acme/platform", probe: unknownHealth, now: NOW,
    github: fakeGitHub({ findUpgradeRun: async () => { throw new GitHubReadError("GET /x returned 403", 403); }, installedPackages: async () => { throw new GitHubReadError("GET /y returned 404", 404); } }),
  });
  const releaseId = snapshot.currentReleaseId!;
  assert.ok(snapshot.issues.length >= 2);
  const delivery = snapshot.deliveries[deliveryKey(releaseId, "stable-app")];
  assert.equal(delivery.dispatch, "unknown");
  assert.equal(snapshot.installed["stable-app"].status, "unknown");
});

test("live snapshot: failed upgrade run is reported as failed with its reason", async () => {
  const snapshot = await buildLiveSnapshot({
    registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: "acme/platform", probe: unknownHealth, now: NOW,
    github: fakeGitHub({ findUpgradeRun: async () => ({ id: 2, url: "https://github.com/acme/x/actions/runs/2", status: "completed", conclusion: "failure", createdAt: NOW.toISOString(), title: "u" }), findUpgradePullRequest: async () => null }),
  });
  const delivery = snapshot.deliveries[deliveryKey(snapshot.currentReleaseId!, "canary-app")];
  assert.equal(delivery.dispatch, "failed");
  assert.match(delivery.dispatchReason ?? "", /failure/);
});

test("denied commit status reads leave review and production observations intact", async () => {
  const snapshot = await buildLiveSnapshot({
    registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: null, probe: unknownHealth, now: NOW,
    github: fakeGitHub({
      checksState: async () => { throw new GitHubReadError("403", 403); },
      productionDeployment: async () => ({ state: "deployed", url: null }),
    }),
  });
  const delivery = snapshot.deliveries[deliveryKey(snapshot.currentReleaseId!, "stable-app")];
  assert.equal(delivery.checks, "unknown");
  assert.equal(delivery.review, "approved");
  assert.equal(delivery.deploy, "deployed");
  assert.ok(snapshot.issues.some((issue) => issue.message.includes("403")));
});

test("live retries require matching publication, non-dry distribution and unexpired artifacts on main", async () => {
  const source = { registryJson: registry, metadataJson: null, releaseSetJson: releaseSet, platformRepository: "acme/platform", probe: unknownHealth, now: NOW };
  const id = (await buildLiveSnapshot({ ...source, github: fakeGitHub() })).currentReleaseId!;
  const repository = { full_name: source.platformRepository };
  const run = { repository, head_repository: repository, head_branch: "main", status: "completed", event: "workflow_run", created_at: NOW.toISOString(), path: ".github/workflows/distribute-release.yml" };
  const steps = (name: string, conclusion = "success") => ({ jobs: [{ steps: [{ name, conclusion }] }] });
  async function observe(fault = "") {
    const reader = createReadOnlyGitHub({ token: "test", fetchImpl: async (url) => {
      const path = new URL(url).pathname.split("/actions/")[1];
      switch (path) {
        case "workflows/distribute-release.yml/runs":
          return Response.json({ workflow_runs: [
            { ...run, id: 5, head_branch: "feature" },
            { ...run, id: 4 },
            { ...run, id: 3 },
            { ...run, id: 2, conclusion: "failure" },
          ] });
        case "runs/4/jobs": return Response.json(steps(`Planned ${id} from 1`));
        case "runs/3/jobs": return Response.json(steps("Distributed another-release from 10"));
        case "runs/2/jobs": return Response.json(steps(`Distributed ${id} from 1`, fault === "skipped" ? "skipped" : "success"));
        case "runs/1": return Response.json({ ...run, id: 1, path: ".github/workflows/release.yml", head_repository: fault === "fork" ? null : repository });
        case "runs/1/jobs": return Response.json(steps(`Published ${fault === "wrong" ? "other" : id}`));
        case "runs/1/artifacts": return Response.json({ artifacts: [{ name: "brightweb-publication", expired: fault === "expired" }] });
        case "runs/2/artifacts": return Response.json({ artifacts: fault === "missing" ? [] : [{ name: "brightweb-distribution-status", expired: false }] });
        default: throw new Error("Unexpected request");
      }
    } });
    return buildLiveSnapshot({ ...source, github: fakeGitHub({ distributionRuns: reader.distributionRuns, retryEvidence: reader.retryEvidence }) });
  }
  const verified = await observe();
  assert.equal(verified.releases[0].releaseRunId, "1");
  assert.equal(verified.distributionRunIds[id], "2");
  for (const fault of ["skipped", "fork", "wrong", "expired", "missing"]) {
    const snapshot = await observe(fault);
    assert.equal(snapshot.releases[0].releaseRunId, null, fault);
    assert.equal(snapshot.distributionRunIds[id], null, fault);
  }
});

test("an upgrade with a longer client id and a truncated checks page are insufficient evidence", async () => {
  const reader = createReadOnlyGitHub({
    token: "test",
    fetchImpl: async (url) => {
      if (url.includes("/actions/")) return Response.json({ workflow_runs: [{ display_title: "bw-upgrade release--client-extra" }] });
      if (url.includes("/check-runs")) return Response.json({ total_count: 2, check_runs: [{ status: "completed", conclusion: "success" }] });
      return Response.json({ statuses: [], state: "pending" });
    },
  });
  assert.equal(await reader.findUpgradeRun("acme/client", "bw-upgrade.yml", "release--client"), null);
  assert.equal(await reader.checksState("acme/client", "a".repeat(40)), "unknown");
});

test("delivery only counts same-repository PRs into the enrolled branch", async () => {
  const reader = createReadOnlyGitHub({
    token: "test",
    fetchImpl: async (url) => {
      assert.equal(new URL(url).searchParams.get("base"), "production/main");
      return Response.json([
        { base: { ref: "development" }, head: { repo: { full_name: "acme/client" } } },
        { base: { ref: "production/main" }, head: { repo: { full_name: "other/client" } } },
      ]);
    },
  });
  assert.equal(await reader.findUpgradePullRequest("acme/client", "cba-0.28.0-abcdef123456", "production/main"), null);
});
