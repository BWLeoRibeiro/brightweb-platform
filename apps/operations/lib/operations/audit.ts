// Operator audit trail. Kept in process memory for this first version (see
// docs/internal/operations/operations-app.md) and mirrored to the server log as
// one JSON line. Entries carry ids and outcomes only, never tokens or payloads.
import type { ActivityEvent, DataMode } from "./types";

export type AuditEntry = {
  at: string;
  actor: string | null;
  action: string;
  mode: DataMode;
  outcome: "allowed" | "denied" | "failed" | "succeeded";
  detail: string;
  releaseId: string | null;
};

const MAX_ENTRIES = 200;
// Kept on globalThis so server actions and page renders share one trail even
// when the bundler evaluates this module more than once (separate layers, HMR).
const store = globalThis as typeof globalThis & { __bwOperationsAudit?: AuditEntry[] };
const entries: AuditEntry[] = (store.__bwOperationsAudit ??= []);

export function recordAudit(entry: AuditEntry, log: (line: string) => void = (line) => console.info(line)) {
  entries.unshift(entry);
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
  log(JSON.stringify({ scope: "operations.audit", ...entry }));
}

export function auditEntries(): readonly AuditEntry[] {
  return entries;
}

export function clearAudit() {
  entries.length = 0;
}

export function auditAsActivity(): ActivityEvent[] {
  return entries.map((entry, index) => ({
    id: `audit-${entries.length - index}`,
    at: entry.at,
    kind: "operator",
    clientId: null,
    releaseId: entry.releaseId,
    title: `${entry.action}: ${entry.outcome}`,
    detail: entry.detail,
    href: null,
    actor: entry.actor,
    simulated: entry.mode === "demo",
  }));
}
