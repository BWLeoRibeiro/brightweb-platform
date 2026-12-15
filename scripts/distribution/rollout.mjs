// Staged rollout planning and execution over enrolled client repositories.
// Canary wave first, then stable batches in ascending order; any failure halts later waves.
import { isSupportedClient, normalizeRegistry } from "./registry.mjs";

const DONE_STATUSES = new Set(["succeeded", "no-op", "skipped"]);
const CLOCK_SKEW_MS = 60_000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toDate = (value) => (value instanceof Date ? value : new Date(value));

function previousClients(previousStatus, releaseId) {
  if (!previousStatus) return {};
  if (previousStatus.schemaVersion !== 1 || typeof previousStatus.clients !== "object" || previousStatus.clients === null) {
    throw new Error("previous status document is malformed");
  }
  if (previousStatus.releaseId !== releaseId) {
    throw new Error(`previous status is for release ${previousStatus.releaseId}, not ${releaseId}`);
  }
  return previousStatus.clients;
}

/**
 * @returns {{releaseId:string, waves:{name:string, clients:object[]}[], unsupported:object[], disabled:object[],
 *   skippedAlreadySucceeded:string[], skipped:object[], partial:boolean}}
 */
export function planRollout(registry, { onlyClients, previousStatus, releaseId } = {}) {
  if (typeof releaseId !== "string" || !releaseId) throw new Error("planRollout requires a releaseId");
  const { clients } = normalizeRegistry(registry);
  const previous = previousClients(previousStatus, releaseId);
  const alreadyDone = (id) => DONE_STATUSES.has(previous[id]?.status);

  let selected = null;
  if (onlyClients) {
    const known = new Set(clients.map((c) => c.id));
    const unknown = onlyClients.filter((id) => !known.has(id));
    if (unknown.length > 0) throw new Error(`unknown client id(s): ${unknown.join(", ")}`);
    selected = new Set(onlyClients);
  }

  const plan = { releaseId, waves: [], unsupported: [], disabled: [], skippedAlreadySucceeded: [], skipped: [], partial: false };
  const canary = [];
  const batches = new Map();
  for (const client of clients) {
    const active = client.enabled && isSupportedClient(client);
    if (selected && !selected.has(client.id) && !(active && alreadyDone(client.id))) {
      if (active && !alreadyDone(client.id)) plan.partial = true;
      continue;
    }
    if (!client.enabled) plan.disabled.push(client);
    else if (!isSupportedClient(client)) plan.unsupported.push(client);
    else if (alreadyDone(client.id)) {
      plan.skippedAlreadySucceeded.push(client.id);
      plan.skipped.push({ ...client, runUrl: previous[client.id].runUrl });
    } else if (client.ring === "canary") canary.push(client);
    else batches.set(client.batch, [...(batches.get(client.batch) ?? []), client]);
  }

  // Stable batches may only run when every enabled canary either runs first in this
  // invocation or already succeeded for this exact release.
  if (batches.size > 0) {
    const unconfirmed = clients.filter(
      (c) => c.enabled && isSupportedClient(c) && c.ring === "canary" && !alreadyDone(c.id) && !canary.includes(c),
    );
    if (unconfirmed.length > 0) {
      throw new Error(
        `stable batches only after confirmed canary success (unconfirmed: ${unconfirmed.map((c) => c.id).join(", ")})`,
      );
    }
  }

  if (canary.length > 0) plan.waves.push({ name: "canary", clients: canary });
  for (const batch of [...batches.keys()].sort((a, b) => a - b)) {
    plan.waves.push({ name: `stable-batch-${batch}`, clients: batches.get(batch) });
  }
  return plan;
}

function classifyConclusion(conclusion) {
  return conclusion === "success" ? "succeeded" : "failed";
}

async function runClient(client, ctx) {
  const { github, releaseSet, releaseId, now, sleep, pollIntervalMs, runTimeoutMs, findRunTimeoutMs } = ctx;
  const distributionId = `${releaseId}--${client.id}`;
  const result = { status: "failed", repository: client.repository };
  const dispatchedAt = toDate(now()).getTime();
  const expired = () => toDate(now()).getTime() >= ctx.deadline;
  const paused = () => ({ ...result, reason: "Dispatch token window ending; resume with this status after checking the client run" });
  if (expired()) return paused();
  // Immediate retries can share the previous run's title and time window.
  const createdAfter = new Date(dispatchedAt - CLOCK_SKEW_MS);
  const recent = () => github.listWorkflowRuns({ repository: client.repository, workflow: client.workflow, createdAfter: createdAfter.toISOString() });
  let priorIds;
  try {
    priorIds = new Set((await recent()).map((r) => r.id));
    if (expired()) return paused();
    await github.dispatchWorkflow({
      repository: client.repository,
      workflow: client.workflow,
      ref: client.ref,
      // workflow_dispatch inputs must all be strings.
      inputs: {
        distribution_id: distributionId,
        release_set: JSON.stringify(releaseSet),
        app_directory: client.appDirectory,
        auto_merge: String(client.autoMerge),
      },
    });
  } catch (error) {
    return { ...result, reason: `dispatch failed: ${error.message}` };
  }

  // Locate the run by the distribution id the client workflow puts in its run-name.
  let run;
  let lastError;
  while (!run) {
    if (expired()) return paused();
    try {
      const runs = await recent();
      run = runs.find(
        (r) => !priorIds.has(r.id) && r.display_title === `bw-upgrade ${distributionId}` && toDate(r.created_at) >= createdAfter,
      );
    } catch (error) {
      lastError = error;
    }
    if (run) break;
    if (toDate(now()).getTime() - dispatchedAt >= findRunTimeoutMs) {
      return { ...result, reason: `workflow run not found within ${findRunTimeoutMs}ms${lastError ? ` (${lastError.message})` : ""}` };
    }
    await sleep(pollIntervalMs);
  }

  result.runUrl = run.html_url;
  while (run.status !== "completed") {
    if (toDate(now()).getTime() - dispatchedAt >= runTimeoutMs) {
      return { ...result, reason: `workflow run did not complete within ${runTimeoutMs}ms` };
    }
    await sleep(pollIntervalMs);
    if (expired()) return paused();
    try {
      run = { ...run, ...(await github.getWorkflowRun({ repository: client.repository, runId: run.id })) };
    } catch (error) {
      lastError = error; // transient; keep polling until the run timeout
    }
  }
  const status = classifyConclusion(run.conclusion);
  return status === "succeeded" ? { ...result, status } : { ...result, status, reason: `workflow concluded "${run.conclusion}"` };
}

/** Executes a plan. Never throws for per-client failures; returns a status document. */
export async function runRollout({
  plan,
  releaseSet,
  releaseId,
  github,
  dryRun = false,
  now = () => new Date(),
  sleep = defaultSleep,
  pollIntervalMs = 30_000,
  // A client run includes the upgrade, the app's checks and the PR's required
  // checks (60 minutes by default), so allow well over that per client.
  runTimeoutMs = 9_000_000,
  deadline = Infinity,
  findRunTimeoutMs = 300_000,
  log = () => {},
  // Called with an "in-progress" status after every wave, so a cancelled or
  // timed-out job still leaves an accurate record for a retry.
  onProgress = async () => {},
}) {
  const startedAt = toDate(now()).toISOString();
  /** @type {Record<string, any>} */
  const clients = {};
  for (const c of plan.unsupported) {
    clients[c.id] = { status: "unsupported", wave: null, repository: c.repository, reason: `${c.kind} distribution is not supported` };
  }
  for (const c of plan.disabled) clients[c.id] = { status: "disabled", wave: null, repository: c.repository, reason: "client disabled in registry" };
  for (const c of plan.skipped ?? []) {
    clients[c.id] = { status: "skipped", wave: null, repository: c.repository, reason: "already succeeded for this release", ...(c.runUrl ? { runUrl: c.runUrl } : {}) };
  }

  const ctx = { deadline, github, releaseSet, releaseId, now, sleep, pollIntervalMs, runTimeoutMs, findRunTimeoutMs };
  let haltedBy = null;
  for (const wave of plan.waves) {
    if (dryRun) {
      for (const c of wave.clients) clients[c.id] = { status: "planned", wave: wave.name, repository: c.repository };
      continue;
    }
    if (haltedBy) {
      for (const c of wave.clients) {
        clients[c.id] = { status: "halted", wave: wave.name, repository: c.repository, reason: `not dispatched: failure in wave ${haltedBy}` };
      }
      continue;
    }
    log(`Wave ${wave.name}: dispatching ${wave.clients.map((c) => c.id).join(", ")}`);
    const results = await Promise.all(wave.clients.map((c) => runClient(c, ctx)));
    wave.clients.forEach((c, i) => {
      clients[c.id] = { ...results[i], wave: wave.name };
      log(`  ${c.id}: ${results[i].status}${results[i].reason ? ` (${results[i].reason})` : ""}`);
    });
    if (results.some((r) => r.status !== "succeeded")) haltedBy = wave.name;
    if (!haltedBy) {
      await onProgress({ schemaVersion: 1, releaseId, releaseSet, startedAt, finishedAt: null, outcome: "in-progress", clients: { ...clients } });
    }
  }

  // "partial": no failures, but some enabled clients were left out by --clients.
  const outcome = dryRun ? "dry-run" : haltedBy ? "failed" : plan.partial ? "partial" : "succeeded";
  return { schemaVersion: 1, releaseId, releaseSet, startedAt, finishedAt: toDate(now()).toISOString(), outcome, clients };
}

const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** Markdown summary for GITHUB_STEP_SUMMARY. */
export function renderSummary(statusDoc) {
  const lines = [
    `## Client distribution \`${cell(statusDoc.releaseId)}\``,
    "",
    `Outcome: **${cell(statusDoc.outcome)}**`,
    "",
    "| Client | Repository | Wave | Status | Run | Reason |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  const entries = Object.entries(statusDoc.clients ?? {});
  for (const [id, c] of entries) {
    lines.push(`| ${cell(id)} | ${cell(c.repository)} | ${cell(c.wave ?? "-")} | ${cell(c.status)} | ${c.runUrl ? `[run](${cell(c.runUrl)})` : "-"} | ${cell(c.reason ?? "")} |`);
  }
  if (entries.length === 0) lines.push("| _no enrolled clients_ | | | | | |");
  return `${lines.join("\n")}\n`;
}
