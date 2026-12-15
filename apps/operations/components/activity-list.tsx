import { relativeTime } from "../lib/operations/states";
import type { ActivityEvent } from "../lib/operations/types";
import { ExternalLink, TonePill } from "./ops-ui";

const KIND_LABEL: Record<ActivityEvent["kind"], string> = {
  release: "Release", dispatch: "Envio", run: "Run", "pull-request": "PR", review: "Revisão", merge: "Merge", deploy: "Deploy", health: "Saúde", operator: "Operador",
};

export function ActivityList({ events, now, empty = "Sem atividade registada." }: { events: ActivityEvent[]; now: Date; empty?: string }) {
  if (events.length === 0) return <p className="text-body text-muted-foreground">{empty}</p>;
  return (
    <ol className="divide-y divide-border rounded-xl border border-border bg-card">
      {events.map((event) => (
        <li key={event.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
          <TonePill tone={event.kind === "operator" ? "special" : "neutral"}>{KIND_LABEL[event.kind]}</TonePill>
          <div className="min-w-0 flex-1">
            <p className="text-body text-foreground">
              {event.href ? <ExternalLink href={event.href}>{event.title}</ExternalLink> : event.title}
              {event.simulated ? <span className="ml-2"><TonePill tone="warning">Simulado</TonePill></span> : null}
            </p>
            {event.detail ? <p className="text-meta text-muted-foreground">{event.detail}</p> : null}
          </div>
          <time dateTime={event.at} className="text-meta text-muted-foreground" title={new Date(event.at).toLocaleString("pt-PT")}>
            {relativeTime(event.at, now)}{event.actor ? ` · ${event.actor}` : ""}
          </time>
        </li>
      ))}
    </ol>
  );
}
