// In-memory simulation state for demo mode only (the audit log records the
// operator action itself). Simulated actions change this
// process's demo snapshot and nothing else; a restart or reset clears them.
import { retryableClients } from "./retry";
import type { OperationsSnapshot } from "./types";
import { deliveryKey } from "./types";

type DemoOverride = { releaseId: string; clientIds: string[]; at: string; actor: string | null };

// Shared via globalThis: server actions and page renders may load separate module instances.
const store = globalThis as typeof globalThis & { __bwOperationsDemoOverrides?: DemoOverride[] };
const overrides: DemoOverride[] = (store.__bwOperationsDemoOverrides ??= []);

export function recordSimulatedRetry(override: DemoOverride) {
  overrides.push(override);
}

export function resetDemoState() {
  overrides.length = 0;
}

/** Applies simulated retries: failed/halted clients become "planned (simulated)". */
export function applyDemoOverrides(snapshot: OperationsSnapshot): OperationsSnapshot {
  if (snapshot.mode !== "demo" || overrides.length === 0) return snapshot;
  const next: OperationsSnapshot = { ...snapshot, deliveries: { ...snapshot.deliveries } };
  for (const override of overrides) {
    const retryable = new Set(retryableClients(next, override.releaseId));
    for (const clientId of override.clientIds) {
      const key = deliveryKey(override.releaseId, clientId);
      const delivery = next.deliveries[key];
      if (!delivery || !retryable.has(clientId)) continue;
      next.deliveries[key] = { ...delivery, dispatch: "planned", dispatchReason: "Simulado: repetição planeada em dry-run", checks: "unknown", updatedAt: override.at };
    }
  }
  return next;
}
