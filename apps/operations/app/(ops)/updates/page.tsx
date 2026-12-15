import Link from "next/link";
import { Button } from "@brightweblabs/ui";
import { axisLabel, PageHeader, Panel, PolicyPill, ReasonPills, Section, StagePill, TonePill } from "../../../components/ops-ui";
import { getSnapshot } from "../../../lib/operations/server";
import { engineReasonLabel, relativeTime } from "../../../lib/operations/states";
import { approvalInbox, currentRelease, deliveryRows } from "../../../lib/operations/view";

export const metadata = { title: "Atualizações" };

export default async function UpdatesPage() {
  const snapshot = await getSnapshot();
  const now = new Date(snapshot.generatedAt);
  const inbox = approvalInbox(snapshot);
  const needsPerson = inbox.filter((item) => item.needsApproval);
  const autoEligible = inbox.filter((item) => !item.needsApproval);
  const release = currentRelease(snapshot);
  const failed = release ? deliveryRows(snapshot, release.id).filter((row) => row.stage === "failed" || row.stage === "halted") : [];

  const card = (item: (typeof inbox)[number]) => {
    const pr = item.delivery!.pullRequest!;
    const [checksLabel, checksTone] = axisLabel.checks(item.delivery!.checks);
    const [reviewLabel, reviewTone] = axisLabel.review(item.delivery!.review);
    return (
      <li key={`${item.release.id}-${item.client.id}`}>
        <Panel>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body font-semibold"><Link href={`/clients/${item.client.id}`} className="underline-offset-4 hover:underline">{item.client.name}</Link> <span className="font-normal text-muted-foreground">· {item.client.repository}</span></p>
              <p className="mt-0.5 text-meta text-muted-foreground">PR #{pr.number} · {pr.title} · {item.release.id} · {relativeTime(item.delivery!.updatedAt, now)}</p>
            </div>
            <StagePill stage={item.stage} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-meta">
            <span>Checks</span><TonePill tone={checksTone}>{checksLabel}</TonePill>
            <span className="ml-2">Revisão</span><TonePill tone={reviewTone}>{reviewLabel}</TonePill>
            <span className="ml-2">Política</span><PolicyPill policy={item.client.mergePolicy} />
          </div>
          {item.reasons.length > 0 ? <div className="mt-3"><p className="mb-1 text-label text-muted-foreground">Motivos de aprovação</p><ReasonPills reasons={item.reasons} /></div> : null}
          <div className="mt-4">
            {pr.url ? (
              <Button asChild size="sm" variant={item.needsApproval ? "default" : "outline"}>
                <a href={pr.url} target="_blank" rel="noopener noreferrer">Rever no GitHub<span className="sr-only"> (abre numa nova janela)</span></a>
              </Button>
            ) : (
              <p className="text-meta text-muted-foreground">Link do PR indisponível: reveja o PR #{pr.number} diretamente no GitHub.</p>
            )}
          </div>
        </Panel>
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Atualizações" description="Caixa de aprovações. A aprovação e o merge acontecem sempre no GitHub, onde estão os checks e as regras de proteção." />
      <Section id="needs-review" title={`Aguardam uma pessoa (${needsPerson.length})`} description="Etiquetas sensíveis, política manual ou alterações pedidas.">
        {needsPerson.length === 0 ? <Panel><p className="text-body text-muted-foreground">Nenhum PR de upgrade aguarda revisão.</p></Panel> : <ul className="space-y-3">{needsPerson.map(card)}</ul>}
      </Section>
      <Section id="auto" title={`Elegíveis para merge automático (${autoEligible.length})`} description="Fazem merge sozinhos quando os checks obrigatórios passam; pode revê-los na mesma.">
        {autoEligible.length === 0 ? <Panel><p className="text-body text-muted-foreground">Nenhum.</p></Panel> : <ul className="space-y-3">{autoEligible.map(card)}</ul>}
      </Section>
      {failed.length > 0 && release ? (
        <Section id="failed" title={`Falhados ou parados (${failed.length})`} action={<Link href={`/releases/${release.id}#retry-heading`} className="text-meta underline underline-offset-4">Repetir em dry-run</Link>}>
          <ul className="space-y-2">
            {failed.map((row) => (
              <li key={row.client.id}><Panel className="!p-3"><div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/clients/${row.client.id}`} className="font-medium underline-offset-4 hover:underline">{row.client.name}</Link><StagePill stage={row.stage} /></div>{row.delivery?.dispatchReason ? <p className="mt-1 text-meta text-muted-foreground">{engineReasonLabel(row.delivery.dispatchReason)}</p> : null}</Panel></li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
