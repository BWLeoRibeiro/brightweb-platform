import "server-only";
import { authorizeAction } from "./actions";
import { getActionConfig, resolveOperator } from "./server";

/** Whether the dry-run dispatch button may be enabled for the current operator. */
export async function dispatchAvailability(releaseRunId: string | null, statusRunId: string | null): Promise<{ allowed: boolean; reason: string | null }> {
  const operator = await resolveOperator();
  const decision = authorizeAction("dispatch-dry-run", operator.status === 200 ? operator : null, await getActionConfig());
  if (decision.allowed && decision.execution === "github" && (!releaseRunId || !statusRunId)) {
    return { allowed: false, reason: "Publicação e distribuição desta release por confirmar no GitHub." };
  }
  return decision.allowed ? { allowed: true, reason: null } : { allowed: false, reason: decision.reason };
}
