// Release set parsing and npm publication verification.
// Only exact versions are accepted: never ranges, dist-tags or "latest".
import { createHash } from "node:crypto";

const PACKAGE_NAME_RE = /^@brightweblabs\/[a-z0-9-]+$/;
const IDENT = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const EXACT_SEMVER_RE = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${IDENT}(?:\\.${IDENT})*))?$`);
export const CREATE_BW_APP = "create-bw-app";

export const isAllowedPackageName = (name) => typeof name === "string" && (name === CREATE_BW_APP || PACKAGE_NAME_RE.test(name));
export const isExactVersion = (version) => typeof version === "string" && EXACT_SEMVER_RE.test(version);

/** @returns {{major:number, minor:number, patch:number, prerelease:string[]} | null} */
export function parseSemver(version) {
  const match = typeof version === "string" ? EXACT_SEMVER_RE.exec(version) : null;
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split(".") : [] };
}

/** Semver precedence comparison of two exact versions: -1, 0 or 1. */
export function compareSemver(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) throw new Error(`Cannot compare non-exact versions "${a}" and "${b}"`);
  for (const key of ["major", "minor", "patch"]) if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  if (!x.prerelease.length || !y.prerelease.length) return x.prerelease.length === y.prerelease.length ? 0 : x.prerelease.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i += 1) {
    const p = x.prerelease[i];
    const q = y.prerelease[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const sortedPackages = (packages) => Object.fromEntries(Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** Validates a brightweb-release.json-shaped object. Returns a normalized copy (packages sorted). Throws on errors. */
export function parseReleaseSet(obj) {
  const errors = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Release set must be a JSON object");
  for (const key of Object.keys(obj)) if (!["contractVersion", "packages"].includes(key)) errors.push(`unknown key "${key}"`);
  if (obj.contractVersion !== 1) errors.push("contractVersion must be 1");
  const packages = obj.packages;
  if (packages === null || typeof packages !== "object" || Array.isArray(packages)) {
    errors.push("packages must be an object");
  } else {
    for (const [name, version] of Object.entries(packages)) {
      if (!isAllowedPackageName(name)) errors.push(`package "${name}" is not an allowed BrightWeb package`);
      if (!isExactVersion(version)) errors.push(`package "${name}" must pin an exact version (got ${JSON.stringify(version)})`);
    }
    if (!Object.hasOwn(packages, CREATE_BW_APP)) errors.push(`packages must include ${CREATE_BW_APP}`);
  }
  if (errors.length > 0) throw new Error(`Invalid release set:\n- ${errors.join("\n- ")}`);
  return { contractVersion: 1, packages: sortedPackages(packages) };
}

/** Deterministic, order-independent id: cba-<create-bw-app version>-<12 hex of sha256(sorted packages JSON)>. */
export function releaseId(set) {
  const { packages } = parseReleaseSet(set);
  const digest = createHash("sha256").update(JSON.stringify(packages)).digest("hex").slice(0, 12);
  return `cba-${packages[CREATE_BW_APP]}-${digest}`;
}

/** Parses Changesets `publishedPackages` output (JSON string or array of {name, version}). */
export function parsePublishedPackages(json) {
  const list = typeof json === "string" ? JSON.parse(json) : json;
  if (!Array.isArray(list)) throw new Error("publishedPackages must be a JSON array");
  const seen = new Set();
  return list.map((entry, index) => {
    if (entry === null || typeof entry !== "object") throw new Error(`publishedPackages[${index}] must be an object`);
    const { name, version } = entry;
    if (!isAllowedPackageName(name)) throw new Error(`publishedPackages[${index}]: package "${name}" is not allowed`);
    if (!isExactVersion(version)) throw new Error(`publishedPackages[${index}]: version ${JSON.stringify(version)} is not exact`);
    if (seen.has(name)) throw new Error(`publishedPackages lists "${name}" more than once`);
    seen.add(name);
    return { name, version };
  });
}

/** Every published package must appear in the release set at the same version. Throws otherwise. */
export function assertPublishedMatchesReleaseSet(published, set) {
  if (!Array.isArray(published) || published.length === 0) throw new Error("No published packages: nothing to distribute");
  const { packages } = parseReleaseSet(set);
  const mismatches = published
    .filter(({ name, version }) => packages[name] !== version)
    .map(({ name, version }) => `${name}@${version} (release set: ${packages[name] ?? "absent"})`);
  if (mismatches.length > 0) throw new Error(`Published packages do not match the release set: ${mismatches.join(", ")}`);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Verifies every package of the release set on the npm registry at its exact version.
 * 404s and 5xx/network errors are retried (registry propagation right after publish).
 * @param {{
 *   releaseSet: any;
 *   publishedPackages?: Array<{ name: string; version: string }>;
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{ status: number; ok?: boolean; json: () => Promise<any> }>;
 *   registryUrl?: string;
 *   requireProvenanceFor?: string[];
 *   retries?: number;
 *   retryDelayMs?: number;
 *   sleep?: (ms: number) => Promise<void>;
 * }} options
 */
export async function verifyPublication({
  releaseSet,
  publishedPackages = [],
  fetchImpl = globalThis.fetch,
  registryUrl = "https://registry.npmjs.org",
  requireProvenanceFor = publishedPackages.map((p) => p.name),
  retries = 3,
  retryDelayMs = 10_000,
  sleep = defaultSleep,
}) {
  const { packages } = parseReleaseSet(releaseSet);
  const provenance = new Set(requireProvenanceFor);
  const base = registryUrl.replace(/\/+$/, "");
  const failures = [];

  for (const [name, version] of Object.entries(packages)) {
    // Exact version document only; encodeURIComponent turns "@scope/name" into "%40scope%2Fname".
    const url = `${base}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
    let response;
    let reason;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (attempt > 0) await sleep(retryDelayMs);
      reason = undefined;
      try {
        response = await fetchImpl(url, { headers: { accept: "application/json" } });
      } catch (error) {
        response = undefined;
        reason = `request failed: ${error.message}`;
        continue;
      }
      if (response.status === 404 || response.status >= 500) {
        reason = `HTTP ${response.status}`;
        continue;
      }
      break;
    }
    if (!response || reason) {
      failures.push({ name, version, reason: `${reason ?? "no response"} after ${retries + 1} attempts` });
      continue;
    }
    if (response.status !== 200) {
      failures.push({ name, version, reason: `HTTP ${response.status}` });
      continue;
    }
    let body;
    try {
      body = await response.json();
    } catch {
      failures.push({ name, version, reason: "invalid JSON response" });
      continue;
    }
    if (body?.name !== name) failures.push({ name, version, reason: `registry returned name ${JSON.stringify(body?.name)}` });
    else if (body.version !== version) failures.push({ name, version, reason: `registry returned version ${JSON.stringify(body.version)}` });
    else if (typeof body.dist?.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(body.dist.integrity)) {
      failures.push({ name, version, reason: "missing sha512 dist.integrity" });
    } else if (provenance.has(name) && body.dist.attestations?.provenance?.predicateType !== "https://slsa.dev/provenance/v1") {
      failures.push({ name, version, reason: "missing npm provenance attestation" });
    }
  }
  return { ok: failures.length === 0, failures };
}
