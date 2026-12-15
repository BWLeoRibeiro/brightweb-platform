// Pure state derivations. Safe to import from client and server code.
import type {
  ApprovalReason,
  Delivery,
  DeliveryStage,
  DispatchState,
  HealthState,
  InstalledModules,
  PortfolioClient,
  Release,
} from "./types";

export const UPGRADE_LABELS = {
  base: "bw-upgrade",
  needsReview: "bw-upgrade:needs-review",
  autoMergeEligible: "bw-upgrade:auto-merge-eligible",
  breaking: "bw-upgrade:breaking",
  migrations: "bw-upgrade:migrations",
  authorization: "bw-upgrade:authorization",
  destructiveHeld: "bw-upgrade:destructive-held",
} as const;

const LABEL_REASONS: { label: string; reason: ApprovalReason }[] = [
  { label: UPGRADE_LABELS.destructiveHeld, reason: { code: "destructive-held", label: "Migração destrutiva retida para revisão", sensitive: true } },
  { label: UPGRADE_LABELS.authorization, reason: { code: "authorization", label: "Altera autorização (RLS, políticas ou permissões)", sensitive: true } },
  { label: UPGRADE_LABELS.migrations, reason: { code: "migrations", label: "Inclui migrações de base de dados", sensitive: true } },
  { label: UPGRADE_LABELS.breaking, reason: { code: "breaking", label: "Alteração de versão major (breaking)", sensitive: true } },
  { label: UPGRADE_LABELS.needsReview, reason: { code: "needs-review", label: "O CLI de upgrade exigiu revisão humana", sensitive: false } },
];

/**
 * Why a human must look at this delivery before it can merge. The workflow
 * can finish even if the repository has no upgrade labels.
 */
export function approvalReasons(delivery: Delivery, client: Pick<PortfolioClient, "mergePolicy">): ApprovalReason[] {
  const pr = delivery.pullRequest;
  if (!pr || pr.state !== "open") return [];
  const labels = new Set(pr.labels);
  const reasons = LABEL_REASONS.filter((entry) => labels.has(entry.label)).map((entry) => entry.reason);
  if (client.mergePolicy === "automatic" && !labels.has(UPGRADE_LABELS.autoMergeEligible) && reasons.length === 0) {
    reasons.push({ code: "needs-review", label: "Elegibilidade para merge automático por confirmar", sensitive: false });
  }
  if (delivery.review === "changes-requested") {
    reasons.push({ code: "changes-requested", label: "Foram pedidas alterações na revisão", sensitive: false });
  }
  if (client.mergePolicy === "manual") {
    reasons.push({ code: "manual-policy", label: "Política manual do cliente: merge apenas por uma pessoa", sensitive: false });
  }
  return reasons;
}

/** True when a person (not automation) must act on the PR in GitHub. */
export function needsHumanApproval(delivery: Delivery, client: Pick<PortfolioClient, "mergePolicy">): boolean {
  if (delivery.pullRequest?.state !== "open") return false;
  if (delivery.review === "approved" && client.mergePolicy === "automatic") return false;
  return approvalReasons(delivery, client).length > 0 || delivery.review === "required";
}

/**
 * Collapses the axes into one headline. Each stage claims only what was
 * observed. A successful run can also be a no-op, without a PR or checks.
 */
export function deriveStage(delivery: Delivery, client: Pick<PortfolioClient, "mergePolicy">): DeliveryStage {
  switch (delivery.dispatch) {
    case "disabled":
    case "unsupported":
      return "excluded";
    case "failed":
      return "failed";
    case "halted":
      return "halted";
    case "not-planned":
      return "not-started";
    case "planned":
      return "planned";
    case "no-op":
      return "up-to-date";
    default:
      break;
  }

  const pr = delivery.pullRequest;
  if (pr?.state === "merged") {
    if (delivery.deploy === "deployed") {
      if (delivery.health === "healthy") return "healthy";
      if (delivery.health === "degraded" || delivery.health === "down") return "unhealthy";
      return "deployed";
    }
    if (delivery.deploy === "failed") return "failed";
    return "merged";
  }
  if (pr?.state === "closed") return "failed";
  if (pr?.state === "open") {
    if (delivery.checks === "failed") return "failed";
    if (needsHumanApproval(delivery, client)) return "awaiting-review";
    if (delivery.checks === "passed") return "checks-passed";
    return "in-progress";
  }

  if (delivery.dispatch === "dispatched") return "in-progress";
  return "unknown";
}

export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "special";

export const STAGE_META: Record<DeliveryStage, { label: string; tone: Tone; description: string }> = {
  unknown: { label: "Desconhecido", tone: "neutral", description: "Sem dados suficientes para determinar o estado." },
  "not-started": { label: "Não iniciado", tone: "neutral", description: "Esta release ainda não foi planeada para o cliente." },
  "up-to-date": { label: "Já atualizado", tone: "success", description: "O CLI não encontrou alterações a aplicar." },
  planned: { label: "Planeado", tone: "info", description: "Incluído no plano; nada foi enviado." },
  "in-progress": { label: "Em curso", tone: "info", description: "Upgrade a correr ou checks do PR pendentes." },
  failed: { label: "Falhou", tone: "danger", description: "O upgrade, os checks ou o deploy falharam." },
  halted: { label: "Parado", tone: "warning", description: "Não enviado: uma onda anterior falhou." },
  excluded: { label: "Excluído", tone: "neutral", description: "Cliente desativado ou tipo não suportado." },
  "awaiting-review": { label: "Aguarda revisão", tone: "warning", description: "PR aberto que precisa de aprovação humana no GitHub." },
  "checks-passed": { label: "Checks aprovados", tone: "info", description: "Os checks observados no PR passaram. Ainda não está em produção." },
  merged: { label: "Integrado", tone: "special", description: "PR integrado. Deploy em produção não confirmado." },
  deployed: { label: "Em produção", tone: "success", description: "Deploy confirmado. Saúde ainda não verificada." },
  healthy: { label: "Saudável", tone: "success", description: "Em produção e o health check respondeu com sucesso." },
  unhealthy: { label: "Com problemas", tone: "danger", description: "Em produção, mas o health check falhou." },
};

export const TONE_TOKEN: Record<Tone, string> = {
  success: "--semantic-success",
  warning: "--semantic-warning",
  danger: "--semantic-danger",
  info: "--semantic-info",
  neutral: "--semantic-neutral",
  special: "--semantic-special",
};

export const HEALTH_META: Record<HealthState, { label: string; tone: Tone }> = {
  healthy: { label: "Saudável", tone: "success" },
  degraded: { label: "Degradado", tone: "warning" },
  down: { label: "Em baixo", tone: "danger" },
  unknown: { label: "Desconhecido", tone: "neutral" },
};

/** Stages from which nothing more happens without a person or a new run. */
export const TERMINAL_FAILURE_STAGES: ReadonlySet<DeliveryStage> = new Set(["failed", "halted"]);

export type PackageDrift = { name: string; installed: string | null; target: string; status: "current" | "behind" | "ahead" | "missing" | "unknown" };

function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10));
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i += 1) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (Number.isNaN(diff)) return 0;
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** Compares what a client has installed against a release set (BrightWeb packages only). */
export function packageDrift(installed: InstalledModules | undefined, release: Release): PackageDrift[] {
  const known = installed?.status === "known" ? new Map(installed.packages.map((p) => [p.name, p.version])) : null;
  return Object.entries(release.set.packages)
    .filter(([name]) => name !== "create-bw-app")
    .map(([name, target]) => {
      if (!known) return { name, installed: null, target, status: "unknown" as const };
      if (!known.has(name)) return { name, installed: null, target, status: "missing" as const };
      const version = known.get(name) ?? null;
      if (!version) return { name, installed: null, target, status: "unknown" as const };
      const cmp = compareVersions(version.replace(/^[~^]/, ""), target);
      return { name, installed: version, target, status: cmp === 0 ? "current" : cmp < 0 ? "behind" : "ahead" } as PackageDrift;
    })
    .filter((entry) => entry.status !== "missing");
}

/** A client is affected by a release when any installed BrightWeb package differs from it. */
export function isAffected(installed: InstalledModules | undefined, release: Release): boolean | null {
  if (installed?.status !== "known") return null;
  return packageDrift(installed, release).some((entry) => entry.status !== "current");
}

export function relativeTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `há ${hours} h`;
  return `há ${Math.round(hours / 24)} dias`;
}

export const DISPATCH_LABEL: Record<DispatchState, string> = {
  "not-planned": "Não planeado",
  planned: "Planeado",
  dispatched: "Enviado",
  succeeded: "Run com sucesso",
  "no-op": "Sem alterações",
  skipped: "Já concluído",
  failed: "Run falhou",
  halted: "Parado",
  disabled: "Desativado",
  unsupported: "Não suportado",
  unknown: "Desconhecido",
};

const ENGINE_REASONS: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^not dispatched: failure in wave (.+)$/, (m) => `Não enviado: falha na onda ${waveLabel(m[1])}.`],
  [/^already succeeded for this release$/, () => "Já concluído para esta release."],
  [/^client disabled in registry$/, () => "Cliente desativado no registo."],
  [/^workflow concluded "(.+)"$/, (m) => `O workflow terminou com "${m[1]}".`],
  [/^workflow run did not complete within (\d+)ms$/, (m) => `O workflow não terminou em ${Math.round(Number(m[1]) / 60_000)} min.`],
  [/^workflow run not found within (\d+)ms/, () => "O run do workflow não foi encontrado a tempo."],
  [/^dispatch failed: /, () => "O envio do workflow falhou."],
  [/^(.+) distribution is not supported$/, (m) => `Distribuição ${m[1]} não suportada.`],
];

function waveLabel(wave: string): string {
  if (wave === "canary") return "canary";
  const batch = wave.match(/^stable-batch-(\d+)$/);
  return batch ? `estável · lote ${batch[1]}` : wave;
}

/** Engine reasons are English strings from scripts/distribution; show known ones in pt-PT. */
export function engineReasonLabel(reason: string): string {
  for (const [pattern, label] of ENGINE_REASONS) {
    const match = reason.match(pattern);
    if (match) return label(match);
  }
  return reason;
}
