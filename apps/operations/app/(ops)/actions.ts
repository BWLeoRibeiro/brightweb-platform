"use server";

// Operator actions. Each one re-checks the session and role on the server,
// validates ids against the current snapshot and records an audit entry.
// None can approve, merge or deploy: those happen only in GitHub.
import { revalidatePath } from "next/cache";
import { authorizeAction, dispatchDistributionDryRun, type ActionKind } from "../../lib/operations/actions";
import { recordAudit } from "../../lib/operations/audit";
import { recordSimulatedRetry, resetDemoState } from "../../lib/operations/demo-store";
import { assessRetry, distributeWorkflowUrl, retryDispatchInputs, type RetryDispatchInputs } from "../../lib/operations/retry";
import { getActionConfig, getDispatchToken, getSnapshotForAuthorizedAction, invalidateSnapshot, resolveOperator } from "../../lib/operations/server";

export type ActionResult =
  | { status: "idle" }
  | {
      status: "ok" | "error";
      message: string;
      execution?: "local" | "simulated" | "github";
      inputs?: RetryDispatchInputs | null;
      workflowUrl?: string | null;
    };

const ID_RE = /^[a-z0-9][a-z0-9.-]{0,127}$/;

function readIds(formData: FormData) {
  const releaseId = String(formData.get("releaseId") ?? "");
  const clients = formData.getAll("clientId").map(String).filter((id) => id !== "");
  return { releaseId, clients };
}

async function authorize(kind: ActionKind) {
  const operator = await resolveOperator();
  if (operator.status !== 200) {
    // Check identity before touching any data source: anonymous or non-admin
    // callers must not trigger GitHub reads or fill the in-memory audit trail.
    console.info(JSON.stringify({ scope: "operations.audit", at: new Date().toISOString(), action: kind, outcome: "denied", status: operator.status }));
    return { rejected: { status: "error", message: "Apenas administradores BrightWeb com sessão iniciada." } as ActionResult };
  }
  const config = await getActionConfig();
  return { operator, config, decision: authorizeAction(kind, operator, config), rejected: null };
}

function audit(action: string, actor: string | null, mode: Parameters<typeof recordAudit>[0]["mode"], outcome: Parameters<typeof recordAudit>[0]["outcome"], detail: string, releaseId: string | null) {
  recordAudit({ at: new Date().toISOString(), actor, action, mode, outcome, detail, releaseId });
}

async function prepare(kind: ActionKind, formData: FormData) {
  const authorized = await authorize(kind);
  if (authorized.rejected) return { error: authorized.rejected };
  const { operator, config, decision } = authorized;
  const { releaseId, clients } = readIds(formData);
  const actor = operator?.email ?? null;
  if (!decision.allowed) {
    audit(kind, actor, config.mode, "denied", decision.reason, ID_RE.test(releaseId) ? releaseId : null);
    return { error: { status: "error", message: decision.reason } as ActionResult };
  }
  if (!ID_RE.test(releaseId) || clients.length === 0 || clients.some((id) => !ID_RE.test(id))) {
    audit(kind, actor, config.mode, "denied", "Identificadores inválidos.", null);
    return { error: { status: "error", message: "Identificadores inválidos." } as ActionResult };
  }
  const snapshot = await getSnapshotForAuthorizedAction({ fresh: true });
  if (snapshot.mode !== config.mode) {
    // The decision was made against a cached snapshot; never apply it to data in another mode.
    audit(kind, actor, snapshot.mode, "denied", "O modo de dados mudou entretanto. Volte a tentar.", releaseId);
    return { error: { status: "error", message: "O modo de dados mudou entretanto. Volte a tentar." } as ActionResult };
  }
  const known = new Set(snapshot.clients.map((client) => client.id));
  if (clients.some((id) => !known.has(id))) {
    audit(kind, actor, config.mode, "denied", "Cliente desconhecido.", releaseId);
    return { error: { status: "error", message: "Cliente desconhecido." } as ActionResult };
  }
  const assessment = assessRetry(snapshot, releaseId, clients);
  if (!assessment.eligible) {
    audit(kind, actor, config.mode, "denied", assessment.reason, releaseId);
    return { error: { status: "error", message: assessment.reason } as ActionResult };
  }
  const release = snapshot.releases.find((entry) => entry.id === releaseId) ?? null;
  const inputs = retryDispatchInputs({
    releaseRunId: release?.releaseRunId ?? null,
    previousStatusRunId: snapshot.distributionRunIds[releaseId] ?? null,
    clients: assessment.clients,
  });
  return { ok: { operator, config, decision, snapshot, releaseId, assessment, inputs, actor } };
}

/** Builds the dry-run rerun inputs. In demo mode it also marks the clients as planned (simulated). */
export async function prepareRetry(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const result = await prepare("retry-prepare", formData);
  if (result.error) return result.error;
  const { decision, config, releaseId, assessment, inputs, actor, snapshot } = result.ok;
  const execution = decision.allowed ? decision.execution : "local";
  const workflowUrl = distributeWorkflowUrl(snapshot.platformRepository);
  // Preparing changes nothing, in demo or live: only a (simulated) send moves clients to planned.
  audit("retry-prepare", actor, config.mode, "succeeded", `clientes=${assessment.clients.join(",")} execução=${execution}`, releaseId);
  return {
    status: "ok",
    execution,
    inputs,
    workflowUrl,
    message:
      execution === "simulated"
        ? `Simulado: entradas de dry-run preparadas para ${assessment.clients.length} cliente(s). Nada foi enviado ao GitHub.`
        : inputs
          ? "Entradas de dry-run preparadas. Abra o workflow no GitHub para o executar."
          : "Plano local válido. Publicação e distribuição desta release por confirmar no GitHub.",
  };
}

/** Starts a Distribute Release run with dry_run=true. Simulated in demo mode; gated off by default in live mode. */
export async function dispatchDryRun(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const result = await prepare("dispatch-dry-run", formData);
  if (result.error) return result.error;
  const { decision, config, releaseId, assessment, inputs, actor, snapshot } = result.ok;
  const workflowUrl = distributeWorkflowUrl(snapshot.platformRepository);
  const execution = decision.allowed ? decision.execution : null;
  if (!execution) return { status: "error", message: "Ação não autorizada." };

  if (execution === "simulated") {
    recordSimulatedRetry({ releaseId, clientIds: assessment.clients, at: new Date().toISOString(), actor });
    invalidateSnapshot();
    revalidatePath("/", "layout");
    audit("dispatch-dry-run", actor, config.mode, "succeeded", `simulado clientes=${assessment.clients.join(",")}`, releaseId);
    return {
      status: "ok",
      execution: "simulated",
      inputs,
      workflowUrl,
      message: `Simulado: ${assessment.clients.length} cliente(s) marcados como planeados. Nenhum workflow foi iniciado no GitHub.`,
    };
  }

  const token = getDispatchToken();
  if (!inputs || !token || !config.platformRepository) {
    const message = !inputs ? "Falta o id do run de release ou do estado anterior." : "Envio não configurado no servidor.";
    audit("dispatch-dry-run", actor, config.mode, "denied", message, releaseId);
    return { status: "error", message, inputs, workflowUrl };
  }
  const response = await dispatchDistributionDryRun({ token, platformRepository: config.platformRepository, inputs });
  if (!response.ok) {
    audit("dispatch-dry-run", actor, config.mode, "failed", response.reason, releaseId);
    return { status: "error", message: response.reason, inputs, workflowUrl };
  }
  audit("dispatch-dry-run", actor, config.mode, "succeeded", `clientes=${inputs.clients}`, releaseId);
  invalidateSnapshot();
  revalidatePath("/", "layout");
  return { status: "ok", execution: "github", inputs, workflowUrl, message: "Dry-run iniciado no GitHub. Acompanhe o run no separador Actions." };
}

/** Clears simulated demo state. Demo mode only. */
export async function resetDemo(_previous: ActionResult): Promise<ActionResult> {
  const authorized = await authorize("plan-preview");
  if (authorized.rejected) return authorized.rejected;
  const { operator, config, decision } = authorized;
  if (!decision.allowed) return { status: "error", message: decision.reason };
  if (config.mode !== "demo") return { status: "error", message: "Só disponível em modo demo." };
  resetDemoState();
  invalidateSnapshot();
  audit("demo-reset", operator?.email ?? null, config.mode, "succeeded", "estado simulado limpo", null);
  revalidatePath("/", "layout");
  return { status: "ok", execution: "simulated", message: "Estado demo reposto." };
}
