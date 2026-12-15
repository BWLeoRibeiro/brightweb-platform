import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActivityList } from "../../../../components/activity-list";
import { DeliveryAxes } from "../../../../components/delivery-axes";
import { ExternalLink, PageHeader, Panel, PolicyPill, ReasonPills, RingPill, Section, StagePill, TableWrap, TonePill } from "../../../../components/ops-ui";
import { RetryPanel } from "../../../../components/retry-panel";
import { dispatchAvailability } from "../../../../lib/operations/page-data";
import { assessRetry, distributeWorkflowUrl, retryableClients } from "../../../../lib/operations/retry";
import { getSnapshot } from "../../../../lib/operations/server";
import { STAGE_META, packageDrift, relativeTime, type Tone } from "../../../../lib/operations/states";
import { currentRelease, deliveryRow, findClient } from "../../../../lib/operations/view";

const DRIFT: Record<string, [string, Tone]> = { current: ["Atual", "success"], behind: ["Desatualizado", "warning"], ahead: ["À frente", "info"], unknown: ["Desconhecido", "neutral"] };

export default async function ClientDetailPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const snapshot = await getSnapshot();
  const client = findClient(snapshot, clientId);
  if (!client) notFound();
  const now = new Date(snapshot.generatedAt);
  const release = currentRelease(snapshot);
  const row = release ? deliveryRow(snapshot, release.id, client) : null;
  const installed = snapshot.installed[client.id];
  const drift = release ? packageDrift(installed, release) : [];
  const retryable = release ? retryableClients(snapshot, release.id).includes(client.id) : false;
  const dispatch = await dispatchAvailability(release?.releaseRunId ?? null, release ? snapshot.distributionRunIds[release.id] : null);
  const history = snapshot.releases.map((entry) => ({ release: entry, row: deliveryRow(snapshot, entry.id, client) }));

  return (
    <>
      <Link href="/clients" className="mb-3 inline-flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-4" />Clientes</Link>
      <PageHeader
        title={client.name}
        description={<span className="flex flex-wrap items-center gap-2"><RingPill client={client} /><PolicyPill policy={client.mergePolicy} />{client.enabled ? null : <TonePill tone="neutral">Desativado</TonePill>}{client.kind === "standalone-site" ? <TonePill tone="neutral">Site independente</TonePill> : null}</span>}
      />

      <div className="mb-8 grid gap-3 md:grid-cols-3">
        <Panel>
          <p className="text-label text-muted-foreground">Repositório</p>
          <p className="mt-1"><ExternalLink href={`https://github.com/${client.repository}`}>{client.repository}</ExternalLink></p>
          <p className="mt-2 text-meta text-muted-foreground">Workflow <code>{client.workflow}</code> em <code>{client.ref}</code>{client.appDirectory !== "." ? <> · app em <code>{client.appDirectory}</code></> : null}</p>
        </Panel>
        <Panel>
          <p className="text-label text-muted-foreground">Produção</p>
          <p className="mt-1"><ExternalLink href={client.productionUrl}>{client.productionUrl ?? ""}</ExternalLink></p>
          <p className="mt-2 text-meta text-muted-foreground">Health check: {client.healthUrl ? <code>{new URL(client.healthUrl).pathname}</code> : "não configurado (saúde fica desconhecida)"}</p>
        </Panel>
        <Panel>
          <p className="text-label text-muted-foreground">Política de merge</p>
          <p className="mt-1 text-body">{client.mergePolicy === "automatic" ? "Automática: merge só quando os checks passam e não há motivo sensível." : "Manual: cada PR de upgrade espera por revisão humana."}</p>
          <p className="mt-2 text-meta text-muted-foreground">A variável BW_UPGRADE_AUTO_MERGE no repositório do cliente prevalece sobre o registo.</p>
        </Panel>
      </div>

      {release && row ? (
        <Section id="current" title="Release atual" description={<>{release.id} · <span title={STAGE_META[row.stage].description}>{STAGE_META[row.stage].description}</span></>} action={<StagePill stage={row.stage} />}>
          {row.delivery ? (
            <div className="space-y-4">
              <DeliveryAxes delivery={row.delivery} />
              {row.reasons.length > 0 ? (
                <Panel>
                  <p className="text-label text-muted-foreground">Porque precisa de aprovação humana</p>
                  <div className="mt-2"><ReasonPills reasons={row.reasons} /></div>
                  {row.delivery.pullRequest?.state === "open" ? <p className="mt-3 text-meta">Aprovar e fazer merge é feito no GitHub: <ExternalLink href={row.delivery.pullRequest.url}>rever PR #{row.delivery.pullRequest.number}</ExternalLink></p> : null}
                </Panel>
              ) : null}
              {retryable ? (
                <Panel>
                  <h3 className="mb-3 text-heading-4">Repetir com segurança</h3>
                  <RetryPanel
                    releaseId={release.id}
                    assessment={assessRetry(snapshot, release.id, [client.id])}
                    candidates={[{ id: client.id, name: client.name }]}
                    mode={snapshot.mode}
                    dispatch={dispatch}
                    workflowUrl={distributeWorkflowUrl(snapshot.platformRepository)}
                  />
                </Panel>
              ) : null}
            </div>
          ) : (
            <Panel><p className="text-body text-muted-foreground">{STAGE_META[row.stage].description}</p></Panel>
          )}
        </Section>
      ) : null}

      <Section id="modules" title="Módulos instalados" description={installed?.status === "known" ? `Lido de ${installed.source}.` : installed?.reason ?? "Ainda não lido."}>
        {drift.length === 0 ? (
          <Panel><p className="text-body text-muted-foreground">Versões instaladas desconhecidas.</p></Panel>
        ) : (
          <TableWrap label="Módulos instalados">
            <table className="w-full min-w-[520px] text-left text-body">
              <thead className="border-b border-border text-label text-muted-foreground">
                <tr><th scope="col" className="px-4 py-3 font-medium">Pacote</th><th scope="col" className="px-4 py-3 font-medium">Instalado</th><th scope="col" className="px-4 py-3 font-medium">Release atual</th><th scope="col" className="px-4 py-3 font-medium">Estado</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {drift.map((entry) => (
                  <tr key={entry.name}>
                    <td className="px-4 py-2.5 font-mono text-data-sm">{entry.name}</td>
                    <td className="px-4 py-2.5 text-data-sm">{entry.installed ?? "—"}</td>
                    <td className="px-4 py-2.5 text-data-sm">{entry.target}</td>
                    <td className="px-4 py-2.5"><TonePill tone={DRIFT[entry.status][1]}>{DRIFT[entry.status][0]}</TonePill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="history" title="Histórico de releases">
        <TableWrap label="Histórico de releases">
          <table className="w-full min-w-[620px] text-left text-body">
            <thead className="border-b border-border text-label text-muted-foreground">
              <tr><th scope="col" className="px-4 py-3 font-medium">Release</th><th scope="col" className="px-4 py-3 font-medium">Estado</th><th scope="col" className="px-4 py-3 font-medium">PR</th><th scope="col" className="px-4 py-3 font-medium">Atualizado</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {history.map(({ release: entry, row: past }) => (
                <tr key={entry.id}>
                  <td className="px-4 py-2.5"><Link className="font-mono text-data-sm underline-offset-4 hover:underline" href={`/releases/${entry.id}`}>{entry.id}</Link></td>
                  <td className="px-4 py-2.5"><StagePill stage={past.stage} /></td>
                  <td className="px-4 py-2.5 text-meta">{past.delivery?.pullRequest ? <ExternalLink href={past.delivery.pullRequest.url}>#{past.delivery.pullRequest.number}</ExternalLink> : "—"}</td>
                  <td className="px-4 py-2.5 text-meta text-muted-foreground">{relativeTime(past.delivery?.updatedAt ?? null, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Section>

      <Section id="client-activity" title="Atividade">
        <ActivityList events={snapshot.activity.filter((event) => event.clientId === client.id).slice(0, 10)} now={now} />
      </Section>
      {client.notes ? <p className="text-meta text-muted-foreground">Notas: {client.notes}</p> : null}
    </>
  );
}
