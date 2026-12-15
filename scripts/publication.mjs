// Standalone so a pinned reusable workflow can authenticate this file before
// checking out the client. Keep the private verifier byte-for-byte identical.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const publisher = {
  repository: "BWLeoRibeiro/brightweb-platform", repositoryId: 1178055363, ownerId: 187354407,
  workflow: ".github/workflows/release.yml", workflowId: 244248966, ciWorkflowId: 244460738,
};

export const packageNames = [
  "app-shell", "core-auth", "infra", "module-admin", "module-crm", "module-marketing",
  "module-orgs", "module-projects", "theme", "ui",
].map(name => "@brightweblabs/" + name).concat("create-bw-app");

export function publicationDigest(record) {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

export function assertRecord(record, set) {
  if (record?.schema !== 1 || !isDeepStrictEqual(record.publisher, publisher)
      || !/^[a-f0-9]{40}$/.test(record.commit) || typeof record.commit !== "string"
      || ![record.runId, record.attempt, record.ciRunId, record.ciAttempt].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Untrusted publication identity");
  }
  if (set?.contractVersion !== 1 || !isDeepStrictEqual(record.releaseSet, set)
      || !isDeepStrictEqual(Object.keys(set.packages).sort(), packageNames)
      || !isDeepStrictEqual(Object.keys(record.integrity).sort(), packageNames)) {
    throw new Error("Publication does not match the complete release set");
  }
  for (const name of packageNames) {
    const version = set.packages[name];
    const hash = record.integrity[name];
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)
        || typeof hash !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(hash)
        || Buffer.from(hash.slice(7), "base64").toString("base64") !== hash.slice(7)) {
      throw new Error("Invalid package version or SHA-512");
    }
  }
  const published = record.publishedPackages;
  if (!Array.isArray(published) || !published.length || new Set(published.map(p => p.name)).size !== published.length
      || published.some(p => !packageNames.includes(p.name) || set.packages[p.name] !== p.version)) {
    throw new Error("Invalid published package subset");
  }
}

// Never use a caller-supplied host, registry, tarball URL or authorization header.
export async function fetchArchive(name, version, expected, fetchImpl = fetch) {
  const base = "https://registry.npmjs.org/" + name;
  const url = base + "/-/" + name.split("/").at(-1) + "-" + version + ".tgz";
  async function get(endpoint) {
    const response = await fetchImpl(endpoint, { redirect: "error", signal: AbortSignal.timeout(30000) });
    if (response.status !== 200) throw new Error("Registry request failed for " + name);
    return response;
  }
  const metadata = await (await get(base + "/" + version)).json();
  if (metadata.name !== name || metadata.version !== version || metadata.dist?.tarball !== url
      || (expected && metadata.dist.integrity !== expected)) throw new Error("Registry mismatch for " + name);
  const bytes = Buffer.from(await (await get(url)).arrayBuffer());
  const digest = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  if (digest !== metadata.dist.integrity) throw new Error("Archive digest mismatch for " + name);
  return { bytes, digest };
}

function checkRun(run, record, ci) {
  const repo = run.repository;
  if (repo?.id !== publisher.repositoryId || repo.full_name !== publisher.repository || repo.owner?.id !== publisher.ownerId
      || run.head_repository?.id !== publisher.repositoryId || run.head_branch !== "main" || run.head_sha !== record.commit
      || run.id !== (ci ? record.ciRunId : record.runId) || run.run_attempt !== (ci ? record.ciAttempt : record.attempt)
      || run.workflow_id !== (ci ? publisher.ciWorkflowId : publisher.workflowId)
      || run.path !== (ci ? ".github/workflows/ci.yml" : publisher.workflow)
      || run.event !== (ci ? "push" : "workflow_run") || run.status !== "completed" || run.conclusion !== "success") {
    throw new Error("Untrusted or superseded " + (ci ? "CI" : "release") + " run");
  }
}

function github(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 60000, env: { ...process.env, GH_HOST: "github.com" } });
}

export async function verifyPublicationRecord(record, set, {
  approvedDigest = process.env.BW_APPROVED_PUBLICATION_SHA256, gh = github, fetchImpl = fetch,
} = {}) {
  assertRecord(record, set);
  if (publicationDigest(record) !== approvedDigest) throw new Error("Publication is not currently approved");
  const dir = await mkdtemp(join(tmpdir(), "bw-attestation-"));
  try {
    const file = join(dir, "publication.json");
    await writeFile(file, JSON.stringify(record), { flag: "wx" });
    gh(["attestation", "verify", file, "--repo", publisher.repository,
      "--signer-workflow", publisher.repository + "/" + publisher.workflow,
      "--source-ref", "refs/heads/main", "--source-digest", record.commit,
      "--deny-self-hosted-runners"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  for (const ci of [true, false]) {
    const endpoint = "repos/" + publisher.repository + "/actions/runs/" + (ci ? record.ciRunId : record.runId);
    checkRun(JSON.parse(gh(["api", endpoint])), record, ci);
  }
  const archives = new Map();
  for (const name of packageNames) {
    const { bytes } = await fetchArchive(name, set.packages[name], record.integrity[name], fetchImpl);
    archives.set(name, bytes);
  }
  return archives;
}

// Compare the installed payload before running any BrightWeb code. npm and
// pnpm may hoist packages, so resolve from the consuming directory upwards.
export async function checkInstalled(root, archives, names) {
  const seen = new Set();
  async function check(root, name) {
    if (!packageNames.includes(name)) throw new Error("Unexpected BrightWeb dependency");
    let dir = root;
    while (!existsSync(join(dir, "node_modules", name, "package.json"))) {
      if (dir === dirname(dir)) throw new Error("Missing installed package " + name);
      dir = dirname(dir);
    }
    const installed = await realpath(join(dir, "node_modules", name));
    if (seen.has(installed)) return;
    seen.add(installed);
    const scratch = await mkdtemp(join(tmpdir(), "bw-check-"));
    try {
      execFileSync("tar", ["-xzf", join(archives, name.split("/").at(-1) + ".tgz"), "-C", scratch]);
      const expected = join(scratch, "package");
      if (!isDeepStrictEqual(await files(expected), await files(installed))) {
        throw new Error("Installed contents differ from verified archive for " + name);
      }
      const pkg = JSON.parse(await readFile(join(expected, "package.json"), "utf8"));
      if (pkg.name !== name) throw new Error("Package identity mismatch");
      for (const dependency of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
        if (dependency.startsWith("@brightweblabs/")) await check(installed, dependency);
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  for (const name of names) await check(root, name);
}

async function files(dir) {
  const result = new Map();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.name === "node_modules") continue;
    if (entry.isDirectory()) result.set(entry.name, await files(file));
    else if (entry.isFile()) result.set(entry.name, await readFile(file));
    else throw new Error("Unexpected link or device in installed package");
  }
  return result;
}
