// Read models for pages. Pure and client-safe: they only reshape a snapshot.
import { compareByRing } from "./portfolio";
import { approvalReasons, deriveStage, needsHumanApproval } from "./states";
import type { ApprovalReason, Delivery, DeliveryStage, OperationsSnapshot, PortfolioClient, Release } from "./types";
import { deliveryKey } from "./types";

export type DeliveryRow = {
  client: PortfolioClient;
  delivery: Delivery | null;
  stage: DeliveryStage;
  reasons: ApprovalReason[];
  needsApproval: boolean;
};

export function findRelease(snapshot: OperationsSnapshot, releaseId: string | null): Release | null {
  if (!releaseId) return null;
  return snapshot.releases.find((release) => release.id === releaseId) ?? null;
}

export function currentRelease(snapshot: OperationsSnapshot): Release | null {
  return findRelease(snapshot, snapshot.currentReleaseId) ?? snapshot.releases[0] ?? null;
}

export function findClient(snapshot: OperationsSnapshot, clientId: string): PortfolioClient | null {
  return snapshot.clients.find((client) => client.id === clientId) ?? null;
}

export function deliveryRow(snapshot: OperationsSnapshot, releaseId: string, client: PortfolioClient): DeliveryRow {
  const delivery = snapshot.deliveries[deliveryKey(releaseId, client.id)] ?? null;
  if (!delivery) {
    const stage: DeliveryStage = !client.enabled || client.kind !== "platform-app" ? "excluded" : "not-started";
    return { client, delivery: null, stage, reasons: [], needsApproval: false };
  }
  return {
    client,
    delivery,
    stage: deriveStage(delivery, client),
    reasons: approvalReasons(delivery, client),
    needsApproval: needsHumanApproval(delivery, client),
  };
}

export function deliveryRows(snapshot: OperationsSnapshot, releaseId: string): DeliveryRow[] {
  return [...snapshot.clients].sort(compareByRing).map((client) => deliveryRow(snapshot, releaseId, client));
}

export function stageCounts(rows: DeliveryRow[]): Partial<Record<DeliveryStage, number>> {
  const counts: Partial<Record<DeliveryStage, number>> = {};
  for (const row of rows) counts[row.stage] = (counts[row.stage] ?? 0) + 1;
  return counts;
}

/** Wave grouping in rollout order: canary, then stable batches, then excluded. */
export function waveGroups(rows: DeliveryRow[]): { key: string; label: string; rows: DeliveryRow[] }[] {
  const groups = new Map<string, { key: string; label: string; rows: DeliveryRow[] }>();
  for (const row of rows) {
    const { client } = row;
    const excluded = !client.enabled || client.kind !== "platform-app";
    const key = excluded ? "zz-excluded" : client.ring === "canary" ? "a-canary" : `b-${String(client.batch ?? 0).padStart(3, "0")}`;
    const label = excluded ? "Fora do rollout" : client.ring === "canary" ? "Canary" : `Estável · lote ${client.batch ?? 1}`;
    const group = groups.get(key) ?? { key, label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

const ATTENTION_ORDER: DeliveryStage[] = ["unhealthy", "failed", "halted", "awaiting-review", "merged", "deployed"];

/** Deliveries a person should look at, most urgent first. */
export function attentionRows(rows: DeliveryRow[]): DeliveryRow[] {
  return rows
    .filter((row) => ATTENTION_ORDER.includes(row.stage) || (row.needsApproval && row.delivery?.pullRequest?.state === "open"))
    .sort((a, b) => rank(a) - rank(b));
}

function rank(row: DeliveryRow) {
  const index = ATTENTION_ORDER.indexOf(row.stage);
  return index === -1 ? ATTENTION_ORDER.length : index;
}

/** Open upgrade PRs across every release that wait on a person in GitHub. */
export function approvalInbox(snapshot: OperationsSnapshot): (DeliveryRow & { release: Release })[] {
  const items: (DeliveryRow & { release: Release })[] = [];
  for (const release of snapshot.releases) {
    for (const client of snapshot.clients) {
      const row = deliveryRow(snapshot, release.id, client);
      if (row.delivery?.pullRequest?.state === "open") items.push({ ...row, release });
    }
  }
  return items.sort((a, b) => Number(b.needsApproval) - Number(a.needsApproval) || compareByRing(a.client, b.client));
}

/** The latest release each client has a recorded delivery for, newest release first. */
export function latestDeliveryFor(snapshot: OperationsSnapshot, client: PortfolioClient): DeliveryRow & { release: Release | null } {
  for (const release of snapshot.releases) {
    const delivery = snapshot.deliveries[deliveryKey(release.id, client.id)];
    if (delivery) return { ...deliveryRow(snapshot, release.id, client), release };
  }
  const release = currentRelease(snapshot);
  return { ...deliveryRow(snapshot, release?.id ?? "", client), release };
}
