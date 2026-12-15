// Builds the client portfolio from the distribution registry (authoritative for
// rollout) plus optional, display-only operations metadata. The registry is
// validated by the same code the dispatcher uses; nothing here can widen it.
import { normalizeRegistry, validateRegistry } from "../../../../scripts/distribution/registry.mjs";
import type { PortfolioClient, SourceIssue } from "./types";

export type OperationsMetadata = {
  schemaVersion: 1;
  clients: Record<string, { name?: string; productionUrl?: string; healthUrl?: string }>;
};

const METADATA_CLIENT_KEYS = new Set(["name", "productionUrl", "healthUrl"]);

/** https only, no credentials, no localhost or private-looking hosts. */
export function isSafePublicUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  // A trailing dot is the same host to DNS ("localhost." is localhost).
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  // Reject IP literals entirely: health targets must be named public hosts.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[") || host.includes(":")) return false;
  return host.includes(".");
}

export function validateMetadata(obj: unknown): string[] {
  const errors: string[] = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return ["operations metadata must be a JSON object"];
  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) if (key !== "schemaVersion" && key !== "clients") errors.push(`unknown top-level key "${key}"`);
  if (record.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  const clients = record.clients;
  if (clients === null || typeof clients !== "object" || Array.isArray(clients)) {
    errors.push("clients must be an object keyed by client id");
    return errors;
  }
  for (const [id, entry] of Object.entries(clients as Record<string, unknown>)) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`clients.${id}: must be an object`);
      continue;
    }
    for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
      if (!METADATA_CLIENT_KEYS.has(key)) errors.push(`clients.${id}: unknown key "${key}"`);
      else if (key === "name" && (typeof value !== "string" || value.length > 120)) errors.push(`clients.${id}: name must be a short string`);
      else if (key !== "name" && !isSafePublicUrl(value)) errors.push(`clients.${id}: ${key} must be a public https URL without credentials`);
    }
  }
  return errors;
}

export type Portfolio = { owner: string | null; clients: PortfolioClient[]; issues: SourceIssue[]; registryValid: boolean };

export function buildPortfolio(registryJson: unknown, metadataJson: unknown | null): Portfolio {
  const issues: SourceIssue[] = [];
  const registryErrors = validateRegistry(registryJson);
  if (registryErrors.length > 0) {
    return {
      owner: null,
      clients: [],
      registryValid: false,
      issues: registryErrors.map((message: string) => ({ scope: "distribution/clients.json", message })),
    };
  }
  const registry = normalizeRegistry(registryJson);

  let metadata: OperationsMetadata["clients"] = {};
  if (metadataJson !== null) {
    const metadataErrors = validateMetadata(metadataJson);
    if (metadataErrors.length > 0) {
      issues.push(...metadataErrors.map((message) => ({ scope: "distribution/operations.json", message })));
    } else {
      metadata = (metadataJson as OperationsMetadata).clients;
      const known = new Set(registry.clients.map((c: { id: string }) => c.id));
      for (const id of Object.keys(metadata)) {
        if (!known.has(id)) issues.push({ scope: "distribution/operations.json", message: `metadata for unknown client "${id}" ignored` });
      }
    }
  }

  const clients: PortfolioClient[] = registry.clients.map((c: Record<string, unknown>) => {
    const meta = Object.hasOwn(metadata, c.id as string) ? metadata[c.id as string] : {};
    return {
      id: c.id as string,
      name: meta.name ?? (c.id as string),
      repository: c.repository as string,
      kind: c.kind as PortfolioClient["kind"],
      ring: c.ring as PortfolioClient["ring"],
      batch: typeof c.batch === "number" ? c.batch : null,
      enabled: c.enabled as boolean,
      workflow: c.workflow as string,
      ref: c.ref as string,
      appDirectory: c.appDirectory as string,
      mergePolicy: c.autoMerge === true ? "automatic" : "manual",
      productionUrl: meta.productionUrl ?? null,
      healthUrl: meta.healthUrl ?? null,
      notes: typeof c.notes === "string" ? c.notes : null,
    };
  });
  return { owner: registry.owner || null, clients, issues, registryValid: true };
}

export function ringLabel(client: Pick<PortfolioClient, "ring" | "batch">): string {
  return client.ring === "canary" ? "Canary" : `Estável · lote ${client.batch ?? 1}`;
}

/** Order used everywhere: canary first, then stable batches ascending, then name. */
export function compareByRing(a: PortfolioClient, b: PortfolioClient): number {
  const rank = (c: PortfolioClient) => (c.ring === "canary" ? 0 : c.batch ?? 1);
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}
