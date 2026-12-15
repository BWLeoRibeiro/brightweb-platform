import assert from "node:assert/strict";
import test from "node:test";
import {
  assertPublishedMatchesReleaseSet,
  compareSemver,
  parsePublishedPackages,
  parseReleaseSet,
  releaseId,
  verifyPublication,
} from "../scripts/distribution/release.mjs";

const set = { contractVersion: 1, packages: { "@brightweblabs/ui": "1.5.8", "create-bw-app": "0.27.9" } };
const published = [{ name: "@brightweblabs/ui", version: "1.5.8" }];

function npmDoc(name: string, version: string, { provenance = true, integrity = "sha512-" + Buffer.alloc(64).toString("base64") } = {}) {
  return { name, version, dist: { integrity, ...(provenance ? { attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } } : {}) } };
}

function fakeNpm(overrides: Record<string, (attempt: number) => { status: number; body?: unknown }> = {}) {
  const calls: string[] = [];
  const attempts = new Map<string, number>();
  const fetchImpl = async (url: string) => {
    calls.push(url);
    const n = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, n);
    const match = /^https:\/\/registry\.npmjs\.org\/([^/]+)\/([^/]+)$/.exec(url);
    const name = decodeURIComponent(match![1]);
    const version = decodeURIComponent(match![2]);
    const reply = overrides[name]?.(n) ?? { status: 200, body: npmDoc(name, version) };
    return { status: reply.status, ok: reply.status === 200, json: async () => reply.body };
  };
  return { fetchImpl, calls };
}

const noSleep = async () => {};

test("release set validation", () => {
  assert.deepEqual(Object.keys(parseReleaseSet({ contractVersion: 1, packages: { "create-bw-app": "1.0.0", "@brightweblabs/ui": "1.0.0-rc.1" } }).packages), ["@brightweblabs/ui", "create-bw-app"]);
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { ...set.packages, "@brightweblabs/ui": "^1.5.8" } }), /exact version/);
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { ...set.packages, "@brightweblabs/ui": "latest" } }), /exact version/);
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { ...set.packages, "@brightweblabs/ui": "1.x" } }), /exact version/);
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { ...set.packages, "left-pad": "1.0.0" } }), /not an allowed/);
  assert.throws(() => parseReleaseSet({ contractVersion: 1, packages: { "@brightweblabs/ui": "1.5.8" } }), /must include create-bw-app/);
  assert.throws(() => parseReleaseSet({ contractVersion: 2, packages: set.packages }), /contractVersion/);
});

test("releaseId is deterministic and order-independent", () => {
  const reordered = { contractVersion: 1, packages: { "create-bw-app": "0.27.9", "@brightweblabs/ui": "1.5.8" } };
  assert.match(releaseId(set), /^cba-0\.27\.9-[0-9a-f]{12}$/);
  assert.equal(releaseId(set), releaseId(reordered));
  assert.notEqual(releaseId(set), releaseId({ contractVersion: 1, packages: { ...set.packages, "@brightweblabs/ui": "1.5.9" } }));
});

test("semver comparator", () => {
  assert.equal(compareSemver("1.2.3", "1.10.0"), -1);
  assert.equal(compareSemver("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0-rc.2", "1.0.0-rc.10"), -1);
  assert.equal(compareSemver("2.0.0", "2.0.0"), 0);
});

test("published packages must match the release set", () => {
  assert.deepEqual(parsePublishedPackages(JSON.stringify(published)), published);
  assert.throws(() => parsePublishedPackages('[{"name":"@brightweblabs/ui","version":"latest"}]'), /not exact/);
  assert.doesNotThrow(() => assertPublishedMatchesReleaseSet(published, set));
  assert.throws(() => assertPublishedMatchesReleaseSet([{ name: "@brightweblabs/ui", version: "1.5.7" }], set), /do not match/);
  assert.throws(() => assertPublishedMatchesReleaseSet([{ name: "@brightweblabs/theme", version: "1.0.0" }], set), /absent/);
  assert.throws(() => assertPublishedMatchesReleaseSet([], set), /No published packages/);
});

test("verifyPublication succeeds with exact-version URLs only", async () => {
  const npm = fakeNpm({ "create-bw-app": () => ({ status: 200, body: npmDoc("create-bw-app", "0.27.9", { provenance: false }) }) });
  const result = await verifyPublication({ releaseSet: set, publishedPackages: published, fetchImpl: npm.fetchImpl, sleep: noSleep });
  assert.deepEqual(result, { ok: true, failures: [] });
  assert.deepEqual(npm.calls, ["https://registry.npmjs.org/%40brightweblabs%2Fui/1.5.8", "https://registry.npmjs.org/create-bw-app/0.27.9"]);
  assert.ok(npm.calls.every((url) => !url.includes("latest")));
});

test("verifyPublication retries 404 then succeeds, or fails after bounded retries", async () => {
  const late = fakeNpm({ "@brightweblabs/ui": (n) => (n < 3 ? { status: 404 } : { status: 200, body: npmDoc("@brightweblabs/ui", "1.5.8") }) });
  assert.equal((await verifyPublication({ releaseSet: set, publishedPackages: published, fetchImpl: late.fetchImpl, sleep: noSleep })).ok, true);

  const missing = fakeNpm({ "@brightweblabs/ui": () => ({ status: 404 }) });
  const sleeps: number[] = [];
  const result = await verifyPublication({ releaseSet: set, publishedPackages: published, fetchImpl: missing.fetchImpl, sleep: async (ms: number) => void sleeps.push(ms), retries: 2 });
  assert.equal(result.ok, false);
  assert.match(result.failures[0].reason, /HTTP 404 after 3 attempts/);
  assert.equal(missing.calls.filter((u) => u.includes("ui")).length, 3);
  assert.equal(sleeps.length, 2);
});

test("verifyPublication rejects wrong version, missing integrity, and missing provenance", async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [npmDoc("@brightweblabs/ui", "1.5.7"), /version/],
    [npmDoc("@brightweblabs/ui", "1.5.8", { integrity: "sha1-abc" }), /integrity/],
    [npmDoc("@brightweblabs/ui", "1.5.8", { integrity: "sha512-" }), /integrity/],
    [{ ...npmDoc("@brightweblabs/ui", "1.5.8"), dist: { integrity: "sha512-" + Buffer.alloc(64).toString("base64"), attestations: { provenance: {} } } }, /provenance/],
    [npmDoc("@brightweblabs/ui", "1.5.8", { provenance: false }), /provenance/],
  ];
  for (const [body, reason] of cases) {
    const npm = fakeNpm({ "@brightweblabs/ui": () => ({ status: 200, body }) });
    const result = await verifyPublication({ releaseSet: set, publishedPackages: published, fetchImpl: npm.fetchImpl, sleep: noSleep });
    assert.equal(result.ok, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0].reason, reason);
  }
});
