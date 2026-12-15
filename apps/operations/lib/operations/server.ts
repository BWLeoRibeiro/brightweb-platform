import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { redirect } from "next/navigation";
import { cache as requestCache } from "react";
import { requireServerUserAccess } from "@brightweblabs/core-auth/server";
import type { ActionConfig, OperatorContext } from "./actions";
import { auditAsActivity } from "./audit";
import { buildDemoSnapshot } from "./demo";
import { applyDemoOverrides } from "./demo-store";
import { createReadOnlyGitHub } from "./github-readonly";
import { probeHealth } from "./health";
import { buildLiveSnapshot } from "./live-source";
import type { OperationsSnapshot } from "./types";

const REPOSITORY_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const CACHE_MS = 60_000;

/** Everything the UI may know about configuration: presence flags, never values. */
export type ConfigStatus = {
  mode: OperationsSnapshot["mode"];
  demoAllowed: boolean;
  readTokenConfigured: boolean;
  dispatchTokenConfigured: boolean;
  liveActions: ActionConfig["liveActions"];
  platformRepository: string | null;
  registryPath: string;
  metadataPath: string;
  registryClientCount: number | null;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

function repoRoot() {
  return env("BW_OPERATIONS_REPO_ROOT") ?? path.resolve(process.cwd(), "../..");
}

function readConfig() {
  const root = repoRoot();
  const platformRepository = env("BW_OPERATIONS_PLATFORM_REPOSITORY");
  const demoSetting = env("BW_OPERATIONS_DEMO");
  return {
    readToken: env("BW_OPERATIONS_GITHUB_TOKEN"),
    dispatchToken: env("BW_OPERATIONS_DISPATCH_TOKEN"),
    liveActions: env("BW_OPERATIONS_LIVE_ACTIONS") === "dry-run-dispatch" ? ("dry-run-dispatch" as const) : ("disabled" as const),
    platformRepository: platformRepository && REPOSITORY_RE.test(platformRepository) ? platformRepository : null,
    // Demo is on by default outside production and can always be forced off.
    demoAllowed: demoSetting === "false" ? false : demoSetting === "true" || process.env.NODE_ENV !== "production",
    registryPath: path.join(root, "distribution", "clients.json"),
    metadataPath: path.join(root, "distribution", "operations.json"),
    releaseSetPath: path.join(root, "brightweb-release.json"),
  };
}

async function readJson(file: string, { optional = false } = {}): Promise<unknown | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { __readError: (error as Error).message };
  }
}

// Shared via globalThis so an action's invalidateSnapshot() reaches page renders,
// which may run in a separate module instance.
type SnapshotCache = { cache: { at: number; snapshot: OperationsSnapshot } | null; inflight: Promise<OperationsSnapshot> | null };
const shared = ((globalThis as typeof globalThis & { __bwOperationsSnapshot?: SnapshotCache }).__bwOperationsSnapshot ??= { cache: null, inflight: null });

async function loadSnapshot(): Promise<OperationsSnapshot> {
  const config = readConfig();
  const [registryJson, metadataJson, releaseSetJson] = await Promise.all([
    readJson(config.registryPath),
    readJson(config.metadataPath, { optional: true }),
    readJson(config.releaseSetPath),
  ]);
  const live = await buildLiveSnapshot({
    registryJson,
    metadataJson,
    releaseSetJson,
    platformRepository: config.platformRepository,
    github: config.readToken ? createReadOnlyGitHub({ token: config.readToken }) : null,
    probe: (url) => probeHealth(url),
  });
  if (live.mode === "live" || !config.demoAllowed) return live;
  // Unconfigured: show the synthetic demo, carrying over why live is unavailable.
  const demo = buildDemoSnapshot();
  return { ...demo, issues: live.issues };
}

/**
 * Unchecked: for server actions that have already authorized the operator.
 * Pages must use getSnapshot(), which enforces the admin gate itself.
 */
export async function getSnapshotForAuthorizedAction({ fresh = false } = {}): Promise<OperationsSnapshot> {
  if (fresh || !shared.cache || Date.now() - shared.cache.at > CACHE_MS) {
    // Share one in-flight load so a burst of requests cannot fan out GitHub reads.
    shared.inflight ??= loadSnapshot().finally(() => {
      shared.inflight = null;
    });
    shared.cache = { at: Date.now(), snapshot: await shared.inflight };
  }
  const snapshot = applyDemoOverrides(shared.cache.snapshot);
  const audit = auditAsActivity();
  return audit.length === 0 ? snapshot : { ...snapshot, activity: [...audit, ...snapshot.activity].sort((a, b) => b.at.localeCompare(a.at)) };
}

/**
 * Admin-gated snapshot for pages. Layouts are not a security boundary in the
 * App Router (page segments render and stream independently), so every data
 * read for rendering checks the operator here, not only in the layout.
 */
export async function getSnapshot(): Promise<OperationsSnapshot> {
  await requireOperator();
  return getSnapshotForAuthorizedAction();
}

export function invalidateSnapshot() {
  shared.cache = null;
}

export async function getConfigStatus(): Promise<ConfigStatus> {
  await requireOperator();
  const config = readConfig();
  const snapshot = await getSnapshotForAuthorizedAction();
  const registry = await readJson(config.registryPath);
  const count = registry && typeof registry === "object" && Array.isArray((registry as { clients?: unknown }).clients)
    ? ((registry as { clients: unknown[] }).clients.length)
    : null;
  return {
    mode: snapshot.mode,
    demoAllowed: config.demoAllowed,
    readTokenConfigured: Boolean(config.readToken),
    dispatchTokenConfigured: Boolean(config.dispatchToken),
    liveActions: config.liveActions,
    platformRepository: config.platformRepository,
    registryPath: path.relative(repoRoot(), config.registryPath),
    metadataPath: path.relative(repoRoot(), config.metadataPath),
    registryClientCount: count,
  };
}

/** Flags only (no portfolio data); callers authorize the operator separately. */
export async function getActionConfig(): Promise<ActionConfig> {
  const config = readConfig();
  const snapshot = await getSnapshotForAuthorizedAction();
  return {
    mode: snapshot.mode,
    liveActions: config.liveActions,
    hasDispatchToken: Boolean(config.dispatchToken),
    platformRepository: snapshot.mode === "demo" ? snapshot.platformRepository : config.platformRepository,
  };
}

/** Server-only: the dispatch credential never leaves this module except into the GitHub request. */
export function getDispatchToken(): string | null {
  return readConfig().dispatchToken ?? null;
}

/** Resolves the signed-in operator. Never throws for unauthenticated callers. */
export const resolveOperator = requestCache(async (): Promise<(OperatorContext & { status: 200 }) | { status: 401 | 403 | 409 | 503; reason: string; email: string | null }> => {
  const access = await requireServerUserAccess();
  if (!access.ok) return { status: access.status as 401 | 409 | 503, reason: access.error, email: null };
  if (access.role !== "admin") return { status: 403, reason: "Apenas administradores BrightWeb.", email: access.user.email ?? null };
  return { status: 200, userId: access.user.id, email: access.user.email ?? null, isAdmin: true };
});

/** Redirects anyone who is not a signed-in BrightWeb admin. */
export async function requireOperator(): Promise<OperatorContext> {
  const operator = await resolveOperator();
  if (operator.status === 401) redirect("/login");
  if (operator.status !== 200) redirect("/account");
  return operator;
}
