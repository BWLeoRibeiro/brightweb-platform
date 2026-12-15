#!/usr/bin/env node
// Post-release client distribution: verify npm publication, plan the staged rollout,
// dispatch client upgrade workflows, and report per-client status.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createGitHubClient } from "./github.mjs";
import { normalizeRegistry } from "./registry.mjs";
import { assertPublishedMatchesReleaseSet, parsePublishedPackages, parseReleaseSet, releaseId as computeReleaseId, verifyPublication } from "./release.mjs";
import { planRollout, renderSummary, runRollout } from "./rollout.mjs";

const OPTIONS = {
  "release-set": { type: "string" },
  "published-packages": { type: "string" },
  registry: { type: "string", default: "distribution/clients.json" },
  "status-file": { type: "string" },
  "previous-status": { type: "string" },
  clients: { type: "string" },
  "summary-file": { type: "string" },
  "dry-run": { type: "boolean", default: false },
  "npm-registry": { type: "string", default: "https://registry.npmjs.org" },
};

const readJson = async (file, label) => {
  try {
    return JSON.parse(await fs.readFile(path.resolve(file), "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${label} ${file}: ${error.message}`);
  }
};

/**
 * @param {string[]} [argv]
 * @param {{
 *   env?: NodeJS.ProcessEnv;
 *   fetchImpl?: typeof globalThis.fetch;
 *   sleep?: (ms: number) => Promise<void>;
 *   now?: () => Date;
 *   stdout?: { write: (chunk: string) => unknown };
 *   rolloutOptions?: Record<string, unknown>;
 * }} [options]
 * @returns {Promise<number>} process exit code
 */
export async function main(argv = process.argv.slice(2), {
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep,
  now = () => new Date(),
  stdout = process.stdout,
  rolloutOptions = {},
} = {}) {
  const log = (line) => stdout.write(`${line}\n`);
  try {
    const { values: args } = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
    if (!args["release-set"] || !args["published-packages"]) throw new Error("--release-set and --published-packages are required");

    // Leave time to persist resumable status before the installation token expires.
    const deadline = env.GITHUB_ACTIONS === "true" ? new Date(now()).getTime() + 50 * 60_000 : Infinity;
    const releaseSet = parseReleaseSet(await readJson(args["release-set"], "release set"));
    const id = computeReleaseId(releaseSet);
    const published = parsePublishedPackages(await readJson(args["published-packages"], "published packages"));
    assertPublishedMatchesReleaseSet(published, releaseSet);
    log(`Release ${id}: ${published.length} package(s) published.`);

    // Gate: nothing is dispatched unless every package of the set is verifiably on npm.
    const verification = await verifyPublication({ releaseSet, publishedPackages: published, fetchImpl, registryUrl: args["npm-registry"], ...(sleep ? { sleep } : {}) });
    if (!verification.ok) {
      log("npm publication verification failed; no client was dispatched:");
      for (const f of verification.failures) log(`- ${f.name}@${f.version}: ${f.reason}`);
      return 1;
    }
    log("npm publication verified.");

    const registry = normalizeRegistry(await readJson(args.registry, "registry"));
    const previousStatus = args["previous-status"] ? await readJson(args["previous-status"], "previous status") : undefined;
    const onlyClients = args.clients ? args.clients.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    const plan = planRollout(registry, { onlyClients, previousStatus, releaseId: id });

    let github = null;
    if (!args["dry-run"]) {
      const token = env.BW_DISPATCH_TOKEN;
      if (!token) {
        log("BW_DISPATCH_TOKEN is not set; refusing to dispatch client workflows.");
        return 1;
      }
      github = createGitHubClient({ token, fetchImpl });
    }

    const writeStatus = async (doc) => {
      if (args["status-file"]) await fs.writeFile(path.resolve(args["status-file"]), `${JSON.stringify(doc, null, 2)}\n`);
    };
    const status = await runRollout({
      plan, releaseSet, releaseId: id, github, deadline, dryRun: args["dry-run"], now, log, onProgress: writeStatus,
      ...(sleep ? { sleep } : {}), ...rolloutOptions,
    });
    await writeStatus(status);
    const summary = renderSummary(status);
    if (args["summary-file"]) await fs.appendFile(path.resolve(args["summary-file"]), summary);
    log(`Distribution outcome: ${status.outcome}`);
    return status.outcome === "failed" ? 1 : 0;
  } catch (error) {
    log(`Distribution error: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
