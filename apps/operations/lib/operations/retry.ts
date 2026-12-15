// Retry planning on top of the existing rollout engine (unchanged), so the
// Operations app can never plan something the dispatcher would refuse:
// stable batches stay behind a confirmed canary, and clients that already
// succeeded for the release are skipped.
import { planRollout } from "../../../../scripts/distribution/rollout.mjs";
import { deriveStage, TERMINAL_FAILURE_STAGES } from "./states";
import type { DispatchState, OperationsSnapshot, PortfolioClient, RetryAssessment } from "./types";
import { deliveryKey } from "./types";

const DONE: ReadonlySet<DispatchState> = new Set(["succeeded", "no-op", "skipped"]);

export function toRegistryDocument(owner: string | null, clients: PortfolioClient[]) {
  return {
    schemaVersion: 1,
    owner: owner ?? "",
    clients: clients.map((c) => ({
      id: c.id,
      repository: c.repository,
      kind: c.kind,
      ring: c.ring,
      ...(c.ring === "stable" ? { batch: c.batch ?? 1 } : {}),
      enabled: c.enabled,
      workflow: c.workflow,
      ref: c.ref,
      appDirectory: c.appDirectory,
      autoMerge: c.mergePolicy === "automatic",
    })),
  };
}

/** Rebuilds the dispatcher's previous-status document from observed deliveries. */
export function previousStatusFor(snapshot: OperationsSnapshot, releaseId: string) {
  const clients: Record<string, { status: string }> = {};
  for (const client of snapshot.clients) {
    const delivery = snapshot.deliveries[deliveryKey(releaseId, client.id)];
    if (!delivery) continue;
    // A run that succeeded but whose PR later failed checks or was closed is not done.
    const stage = deriveStage(delivery, client);
    const status = TERMINAL_FAILURE_STAGES.has(stage)
      ? (delivery.dispatch === "halted" ? "halted" : "failed")
      : DONE.has(delivery.dispatch) ? "succeeded" : delivery.dispatch;
    clients[client.id] = { status };
  }
  return { schemaVersion: 1, releaseId, clients };
}

/** Clients whose delivery for this release ended in a retryable failure. */
export function retryableClients(snapshot: OperationsSnapshot, releaseId: string): string[] {
  return snapshot.clients
    .filter((client) => client.enabled && client.kind === "platform-app")
    .filter((client) => {
      const delivery = snapshot.deliveries[deliveryKey(releaseId, client.id)];
      return delivery ? TERMINAL_FAILURE_STAGES.has(deriveStage(delivery, client)) : false;
    })
    .map((client) => client.id);
}

export function assessRetry(snapshot: OperationsSnapshot, releaseId: string, requested?: string[]): RetryAssessment {
  if (!snapshot.releases.some((r) => r.id === releaseId)) return { eligible: false, reason: "Release desconhecida." };
  const retryable = retryableClients(snapshot, releaseId);
  const selected = requested && requested.length > 0 ? requested : retryable;
  if (selected.length === 0) return { eligible: false, reason: "Nenhum cliente falhou ou ficou parado nesta release." };
  const notRetryable = selected.filter((id) => !retryable.includes(id));
  if (notRetryable.length > 0) {
    return { eligible: false, reason: `Sem falha a repetir para: ${notRetryable.join(", ")}.` };
  }
  let plan;
  try {
    plan = planRollout(toRegistryDocument(snapshot.owner, snapshot.clients), {
      onlyClients: selected,
      previousStatus: previousStatusFor(snapshot, releaseId),
      releaseId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("confirmed canary")) {
      return { eligible: false, reason: "Bloqueado: o canary ainda não teve sucesso nesta release. Repita o canary primeiro." };
    }
    return { eligible: false, reason: `O motor de rollout recusou o plano: ${message}` };
  }
  const waves = (plan.waves as { name: string; clients: { id: string }[] }[]).map((wave) => ({
    name: wave.name,
    clients: wave.clients.map((c) => c.id),
  }));
  return {
    eligible: true,
    clients: selected,
    waves,
    blockedBy: null,
    note: "Repetir primeiro com dry_run=true; o envio real é feito no GitHub, sujeito ao ambiente protegido client-distribution.",
  };
}

export type RetryDispatchInputs = {
  release_run_id: string;
  clients: string;
  previous_status_run_id: string;
  dry_run: "true";
};

/** Inputs for a manual Distribute Release rerun. Always a dry run. */
export function retryDispatchInputs(args: { releaseRunId: string | null; previousStatusRunId: string | null; clients: string[] }): RetryDispatchInputs | null {
  if (!args.releaseRunId || !/^\d+$/.test(args.releaseRunId)) return null;
  if (!args.previousStatusRunId || !/^\d+$/.test(args.previousStatusRunId)) return null;
  return {
    release_run_id: args.releaseRunId,
    clients: args.clients.join(","),
    previous_status_run_id: args.previousStatusRunId,
    dry_run: "true",
  };
}

export function distributeWorkflowUrl(platformRepository: string | null): string | null {
  if (!platformRepository || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(platformRepository)) return null;
  return `https://github.com/${platformRepository}/actions/workflows/distribute-release.yml`;
}
