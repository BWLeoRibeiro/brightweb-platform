import type { ReactNode } from "react";
import { ExternalLink as ExternalLinkIcon } from "lucide-react";
import { StatusPill } from "@brightweblabs/ui";
import {
  DISPATCH_LABEL,
  HEALTH_META,
  STAGE_META,
  TONE_TOKEN,
  type Tone,
} from "../lib/operations/states";
import { ringLabel } from "../lib/operations/portfolio";
import type {
  ApprovalReason,
  ChecksState,
  DeliveryStage,
  DeployState,
  DispatchState,
  HealthState,
  MergePolicy,
  PortfolioClient,
  PullRequestState,
  ReviewState,
} from "../lib/operations/types";

export function TonePill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <StatusPill token={TONE_TOKEN[tone]} title={title}>
      {children}
    </StatusPill>
  );
}

export function StagePill({ stage }: { stage: DeliveryStage }) {
  const meta = STAGE_META[stage];
  return (
    <span data-stage={stage}>
      <TonePill tone={meta.tone} title={meta.description}>{meta.label}</TonePill>
    </span>
  );
}

export function HealthPill({ health }: { health: HealthState }) {
  const meta = HEALTH_META[health];
  return <TonePill tone={meta.tone}>{meta.label}</TonePill>;
}

export function PolicyPill({ policy }: { policy: MergePolicy }) {
  return policy === "automatic" ? (
    <TonePill tone="info" title="Faz merge automático só quando os checks passam e não há motivo sensível.">Automático</TonePill>
  ) : (
    <TonePill tone="neutral" title="Cada PR de upgrade espera por revisão humana no GitHub.">Manual</TonePill>
  );
}

export function RingPill({ client }: { client: Pick<PortfolioClient, "ring" | "batch"> }) {
  return <TonePill tone={client.ring === "canary" ? "special" : "neutral"}>{ringLabel(client)}</TonePill>;
}

export function ReasonPills({ reasons }: { reasons: ApprovalReason[] }) {
  if (reasons.length === 0) return <span className="text-meta text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {reasons.map((reason) => (
        <TonePill key={reason.code} tone={reason.sensitive ? "warning" : "neutral"} title={reason.sensitive ? "Motivo sensível: nunca é integrado automaticamente." : undefined}>
          {reason.label}
        </TonePill>
      ))}
    </span>
  );
}

export function ExternalLink({ href, children, className }: { href: string | null | undefined; children: ReactNode; className?: string }) {
  // Second layer behind the data sources: only https links are ever rendered.
  if (!href || !href.startsWith("https://")) return <span className="text-muted-foreground">—</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline ${className ?? ""}`}
    >
      {children}
      <ExternalLinkIcon aria-hidden className="size-3.5 opacity-60" />
      <span className="sr-only">(abre numa nova janela)</span>
    </a>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      {/* max-w-3xl would resolve to the 3rem spacing token in this theme. */}
      <div className="min-w-0 max-w-[48rem]">
        <h1 className="text-heading-2 text-foreground">{title}</h1>
        {description ? <p className="mt-1 text-body text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Section({ title, description, action, children, id }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; id?: string }) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section aria-labelledby={headingId} className="mb-8">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id={headingId} className="text-heading-4 text-foreground">{title}</h2>
          {description ? <p className="mt-0.5 text-meta text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-border bg-card p-4 sm:p-5 ${className ?? ""}`}>{children}</div>;
}

export function Kpi({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-label text-muted-foreground">{label}</p>
      <p className="mt-1 text-kpi text-foreground" style={tone ? { color: `var(${TONE_TOKEN[tone]}-strong, var(${TONE_TOKEN[tone]}))` } : undefined}>{value}</p>
      {hint ? <p className="mt-1 text-meta text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function TableWrap({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

// ---- Delivery axes --------------------------------------------------------

const DISPATCH_TONE: Record<DispatchState, Tone> = {
  "not-planned": "neutral", planned: "info", dispatched: "info", succeeded: "success", "no-op": "success", skipped: "success",
  failed: "danger", halted: "warning", disabled: "neutral", unsupported: "neutral", unknown: "neutral",
};
const PR_LABEL: Record<PullRequestState, [string, Tone]> = {
  none: ["Sem PR", "neutral"], open: ["Aberto", "info"], merged: ["Integrado", "special"], closed: ["Fechado sem merge", "danger"], unknown: ["Desconhecido", "neutral"],
};
const CHECKS_LABEL: Record<ChecksState, [string, Tone]> = {
  pending: ["Pendentes", "info"], passed: ["Passaram", "success"], failed: ["Falharam", "danger"], none: ["Sem checks", "neutral"], unknown: ["Desconhecido", "neutral"],
};
const REVIEW_LABEL: Record<ReviewState, [string, Tone]> = {
  "not-required": ["Não exigida", "neutral"], required: ["Pendente", "warning"], approved: ["Aprovado", "success"], "changes-requested": ["Alterações pedidas", "danger"], unknown: ["Desconhecido", "neutral"],
};
const DEPLOY_LABEL: Record<DeployState, [string, Tone]> = {
  "not-deployed": ["Não implantado", "neutral"], pending: ["Pendente", "info"], deployed: ["Em produção", "success"], failed: ["Falhou", "danger"], unknown: ["Desconhecido", "neutral"],
};

export const axisLabel = {
  dispatch: (state: DispatchState): [string, Tone] => [DISPATCH_LABEL[state], DISPATCH_TONE[state]],
  pullRequest: (state: PullRequestState) => PR_LABEL[state],
  checks: (state: ChecksState) => CHECKS_LABEL[state],
  review: (state: ReviewState) => REVIEW_LABEL[state],
  deploy: (state: DeployState) => DEPLOY_LABEL[state],
  health: (state: HealthState): [string, Tone] => [HEALTH_META[state].label, HEALTH_META[state].tone],
};
