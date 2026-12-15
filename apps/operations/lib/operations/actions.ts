// Authorization and execution rules for operator actions. Pure and testable:
// the server action layer resolves the operator and configuration, then calls
// these. Nothing here can approve, merge, deploy or run a live distribution.
import { distributeWorkflowUrl, type RetryDispatchInputs } from "./retry";
import type { DataMode } from "./types";

export type OperatorContext = { userId: string | null; email: string | null; isAdmin: boolean };

export type ActionConfig = {
  mode: DataMode;
  /** "dry-run-dispatch" is the only live action that can ever be enabled. */
  liveActions: "disabled" | "dry-run-dispatch";
  hasDispatchToken: boolean;
  platformRepository: string | null;
};

export type ActionKind = "plan-preview" | "retry-prepare" | "dispatch-dry-run";

export type ActionDecision =
  | { allowed: true; execution: "local" | "simulated" | "github" }
  | { allowed: false; reason: string };

export function authorizeAction(kind: ActionKind, operator: OperatorContext | null, config: ActionConfig): ActionDecision {
  if (!operator?.userId) return { allowed: false, reason: "Sessão inválida." };
  if (!operator.isAdmin) return { allowed: false, reason: "Apenas administradores BrightWeb podem usar Operações." };
  if (config.mode === "unconfigured") return { allowed: false, reason: "Operações não está configurado: não há portefólio nem credenciais." };

  if (kind === "plan-preview" || kind === "retry-prepare") {
    return { allowed: true, execution: config.mode === "demo" ? "simulated" : "local" };
  }

  // dispatch-dry-run
  if (config.mode === "demo") return { allowed: true, execution: "simulated" };
  if (config.liveActions !== "dry-run-dispatch") {
    return { allowed: false, reason: "Ações em direto desativadas (BW_OPERATIONS_LIVE_ACTIONS não autoriza envio)." };
  }
  if (!config.hasDispatchToken) return { allowed: false, reason: "Sem credencial de envio configurada no servidor." };
  if (!distributeWorkflowUrl(config.platformRepository)) return { allowed: false, reason: "Repositório da plataforma não configurado." };
  return { allowed: true, execution: "github" };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Starts a Distribute Release run in dry-run mode. dry_run is forced to "true"
 * whatever the caller passes: a live distribution is only ever started in
 * GitHub, behind the protected client-distribution environment.
 */
export async function dispatchDistributionDryRun({
  token,
  platformRepository,
  inputs,
  fetchImpl = globalThis.fetch as FetchLike,
  apiUrl = "https://api.github.com",
}: {
  token: string;
  platformRepository: string;
  inputs: RetryDispatchInputs;
  fetchImpl?: FetchLike;
  apiUrl?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!distributeWorkflowUrl(platformRepository)) return { ok: false, reason: "invalid platform repository" };
  if (!/^\d+$/.test(inputs.release_run_id)) return { ok: false, reason: "invalid release run id" };
  if (!/^\d+$/.test(inputs.previous_status_run_id)) return { ok: false, reason: "invalid previous status run id" };
  if (!/^[a-z0-9-]+(,[a-z0-9-]+)*$/.test(inputs.clients)) return { ok: false, reason: "invalid client list" };
  const repo = platformRepository.split("/").map(encodeURIComponent).join("/");
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl}/repos/${repo}/actions/workflows/distribute-release.yml/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "brightweb-operations",
      },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          release_run_id: inputs.release_run_id,
          clients: inputs.clients,
          previous_status_run_id: inputs.previous_status_run_id,
          dry_run: "true",
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, reason: "GitHub não respondeu." };
  }
  if (response.status !== 204) return { ok: false, reason: `GitHub recusou o pedido (HTTP ${response.status}).` };
  return { ok: true };
}
