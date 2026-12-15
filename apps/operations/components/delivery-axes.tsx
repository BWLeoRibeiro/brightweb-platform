import { axisLabel, ExternalLink, TonePill } from "./ops-ui";
import { engineReasonLabel, TONE_TOKEN, type Tone } from "../lib/operations/states";
import type { Delivery } from "../lib/operations/types";

type Step = { key: string; title: string; value: [string, Tone]; detail?: React.ReactNode };

/**
 * The six independent facts about a delivery, in order. Each is shown as
 * observed: a successful run does not imply approval, merge, deploy or health.
 */
export function DeliveryAxes({ delivery }: { delivery: Delivery }) {
  const pr = delivery.pullRequest;
  const steps: Step[] = [
    { key: "dispatch", title: "Run de upgrade", value: axisLabel.dispatch(delivery.dispatch), detail: delivery.runUrl ? <ExternalLink href={delivery.runUrl}>Ver run</ExternalLink> : delivery.dispatchReason ? engineReasonLabel(delivery.dispatchReason) : null },
    { key: "checks", title: "Checks do PR", value: axisLabel.checks(delivery.checks) },
    { key: "review", title: "Revisão humana", value: axisLabel.review(delivery.review) },
    {
      key: "merge",
      title: "Pull request",
      value: axisLabel.pullRequest(pr?.state ?? "none"),
      detail: pr ? <ExternalLink href={pr.url}>PR #{pr.number}</ExternalLink> : null,
    },
    { key: "deploy", title: "Deploy em produção", value: axisLabel.deploy(delivery.deploy), detail: delivery.deploymentUrl ? <ExternalLink href={delivery.deploymentUrl}>Ver deploy</ExternalLink> : null },
    { key: "health", title: "Saúde", value: axisLabel.health(delivery.health) },
  ];
  return (
    <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6" aria-label="Estado por etapa">
      {steps.map((step, index) => (
        <li key={step.key} className="relative rounded-lg border border-border bg-background p-3" data-axis={step.key}>
          <span aria-hidden className="absolute inset-x-0 top-0 h-1 rounded-t-lg" style={{ background: `var(${TONE_TOKEN[step.value[1]]})` }} />
          <p className="text-micro uppercase tracking-wide text-muted-foreground">{index + 1}. {step.title}</p>
          <div className="mt-2"><TonePill tone={step.value[1]}>{step.value[0]}</TonePill></div>
          {step.detail ? <div className="mt-2 text-meta text-muted-foreground">{step.detail}</div> : null}
        </li>
      ))}
    </ol>
  );
}
