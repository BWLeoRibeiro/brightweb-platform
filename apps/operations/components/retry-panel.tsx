"use client";

import { useActionState, useState } from "react";
import { RotateCcw, Send } from "lucide-react";
import { Button } from "@brightweblabs/ui";
import { dispatchDryRun, prepareRetry, type ActionResult } from "../app/(ops)/actions";
import type { DataMode, RetryAssessment } from "../lib/operations/types";

const IDLE: ActionResult = { status: "idle" };

export function RetryPanel({
  releaseId,
  assessment,
  candidates,
  mode,
  dispatch,
  workflowUrl,
}: {
  releaseId: string;
  assessment: RetryAssessment;
  /** Retryable clients for this release; the operator may narrow the selection. */
  candidates: { id: string; name: string }[];
  mode: DataMode;
  dispatch: { allowed: boolean; reason: string | null };
  workflowUrl: string | null;
}) {
  const [selected, setSelected] = useState<string[]>(candidates.map((c) => c.id));
  const [prepared, prepareAction, preparing] = useActionState(prepareRetry, IDLE);
  const [dispatched, dispatchAction, dispatching] = useActionState(dispatchDryRun, IDLE);
  const result = dispatched.status !== "idle" ? dispatched : prepared;

  const resultView = (
    <div aria-live="polite">
      {result.status !== "idle" ? (
        <div className={`rounded-lg border p-3 text-meta ${result.status === "ok" ? "border-border" : "border-[color:var(--semantic-danger)]"}`} data-testid="retry-result" data-status={result.status} data-execution={result.execution ?? ""}>
          <p className="font-medium text-foreground">{result.message}</p>
          {result.inputs ? (
            <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-data-sm">{JSON.stringify(result.inputs, null, 2)}</pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (candidates.length === 0) {
    // A successful send can empty the candidate list on revalidation: keep its confirmation visible.
    return (
      <div className="space-y-3">
        <p className="text-body text-muted-foreground">Nada a repetir: nenhum cliente falhou ou ficou parado nesta release.</p>
        {resultView}
      </div>
    );
  }

  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  const hidden = (
    <>
      <input type="hidden" name="releaseId" value={releaseId} />
      {selected.map((id) => <input key={id} type="hidden" name="clientId" value={id} />)}
    </>
  );

  return (
    <div className="space-y-4" data-testid="retry-panel">
      <fieldset>
        <legend className="text-label text-muted-foreground">Clientes a repetir</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {candidates.map((candidate) => (
            <label key={candidate.id} className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-body has-[:checked]:border-foreground/40">
              <input type="checkbox" className="size-4 accent-current" checked={selected.includes(candidate.id)} onChange={() => toggle(candidate.id)} />
              {candidate.name}
            </label>
          ))}
        </div>
      </fieldset>

      {assessment.eligible ? (
        <div className="rounded-lg border border-border bg-background p-3 text-meta">
          <p className="font-semibold text-foreground">Plano do motor de rollout (todos os clientes falhados)</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">
            {assessment.waves.map((wave) => <li key={wave.name}><span className="font-medium text-foreground">{wave.name}</span>: {wave.clients.join(", ")}</li>)}
          </ul>
          <p className="mt-2 text-muted-foreground">{assessment.note}</p>
        </div>
      ) : (
        <p role="note" className="rounded-lg border border-[color:var(--semantic-warning)] p-3 text-meta">{assessment.reason}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <form action={prepareAction}>
          {hidden}
          <Button type="submit" variant="outline" size="sm" disabled={preparing || selected.length === 0}>
            <RotateCcw aria-hidden className="size-4" />
            Preparar repetição (dry-run)
          </Button>
        </form>
        <form action={dispatchAction}>
          {hidden}
          <Button type="submit" size="sm" disabled={dispatching || selected.length === 0 || !dispatch.allowed} aria-describedby={!dispatch.allowed ? "dispatch-disabled-reason" : undefined}>
            <Send aria-hidden className="size-4" />
            {mode === "demo" ? "Simular envio do dry-run" : "Iniciar dry-run no GitHub"}
          </Button>
        </form>
        {workflowUrl ? (
          <Button asChild variant="ghost" size="sm">
            <a href={workflowUrl} target="_blank" rel="noopener noreferrer">Abrir workflow no GitHub</a>
          </Button>
        ) : null}
      </div>
      {!dispatch.allowed && dispatch.reason ? <p id="dispatch-disabled-reason" className="text-meta text-muted-foreground">Envio indisponível: {dispatch.reason}</p> : null}

      {resultView}
      <p className="text-micro text-muted-foreground">Envio real (dry_run=false) só no GitHub, com aprovação do ambiente protegido client-distribution.</p>
    </div>
  );
}
