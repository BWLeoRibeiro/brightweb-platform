import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ExternalLink, PageHeader, Panel, PolicyPill, ReasonPills, Section, StagePill, TableWrap, TonePill } from "../../../../components/ops-ui";
import { RetryPanel } from "../../../../components/retry-panel";
import { dispatchAvailability } from "../../../../lib/operations/page-data";
import { assessRetry, distributeWorkflowUrl, retryableClients } from "../../../../lib/operations/retry";
import { getSnapshot } from "../../../../lib/operations/server";
import { engineReasonLabel, isAffected, relativeTime } from "../../../../lib/operations/states";
import { deliveryRows, findRelease, waveGroups } from "../../../../lib/operations/view";

export default async function ReleaseDetailPage({ params }: { params: Promise<{ releaseId: string }> }) {
  const { releaseId } = await params;
  const snapshot = await getSnapshot();
  const release = findRelease(snapshot, releaseId);
  if (!release) notFound();
  const now = new Date(snapshot.generatedAt);
  const rows = deliveryRows(snapshot, release.id);
  const retryIds = retryableClients(snapshot, release.id);
  const candidates = retryIds.map((id) => ({ id, name: snapshot.clients.find((c) => c.id === id)?.name ?? id }));
  const dispatch = await dispatchAvailability(release?.releaseRunId ?? null, release ? snapshot.distributionRunIds[release.id] : null);
  const packages = Object.entries(release.set.packages);

  return (
    <>
      <Link href="/releases" className="mb-3 inline-flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-4" />Releases</Link>
      <PageHeader
        title={release.id}
        description={<>{release.summary ?? "Sem resumo."} {release.publishedAt ? `Publicada ${relativeTime(release.publishedAt, now)}.` : ""} Fonte: {release.source === "demo" ? "dados demo" : release.source === "github" ? "GitHub" : "checkout local"}.</>}
      />

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div>
          <Section id="waves" title="Clientes por onda" description="Ordem do motor de rollout: canary, depois lotes estáveis.">
            <div className="space-y-4">
              {waveGroups(rows).map((group) => (
                <div key={group.key}>
                  <h3 className="mb-2 text-label text-muted-foreground">{group.label}</h3>
                  <TableWrap label={group.label}>
                    <table className="w-full min-w-[640px] text-left text-body">
                      <thead className="border-b border-border text-label text-muted-foreground">
                        <tr><th scope="col" className="px-4 py-2.5 font-medium">Cliente</th><th scope="col" className="px-4 py-2.5 font-medium">Afetado</th><th scope="col" className="px-4 py-2.5 font-medium">Estado</th><th scope="col" className="px-4 py-2.5 font-medium">Aprovação</th><th scope="col" className="px-4 py-2.5 font-medium">PR</th></tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {group.rows.map((row) => {
                          const affected = isAffected(snapshot.installed[row.client.id], release);
                          return (
                            <tr key={row.client.id} className="align-top">
                              <td className="px-4 py-2.5"><Link href={`/clients/${row.client.id}`} className="font-medium underline-offset-4 hover:underline">{row.client.name}</Link><div className="mt-1"><PolicyPill policy={row.client.mergePolicy} /></div></td>
                              <td className="px-4 py-2.5 text-meta">{affected === null ? "Desconhecido" : affected ? "Sim" : "Não"}</td>
                              <td className="px-4 py-2.5"><StagePill stage={row.stage} />{row.delivery?.dispatchReason ? <p className="mt-1 max-w-56 text-meta text-muted-foreground">{engineReasonLabel(row.delivery.dispatchReason)}</p> : null}</td>
                              <td className="px-4 py-2.5"><ReasonPills reasons={row.reasons} /></td>
                              <td className="px-4 py-2.5 text-meta">{row.delivery?.pullRequest ? <ExternalLink href={row.delivery.pullRequest.url}>#{row.delivery.pullRequest.number}</ExternalLink> : "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </TableWrap>
                </div>
              ))}
            </div>
          </Section>
        </div>
        <div>
          <Section id="retry" title="Repetir falhas" description="Sempre em dry-run a partir daqui.">
            <Panel>
              <RetryPanel
                releaseId={release.id}
                assessment={assessRetry(snapshot, release.id)}
                candidates={candidates}
                mode={snapshot.mode}
                dispatch={dispatch}
                workflowUrl={distributeWorkflowUrl(snapshot.platformRepository)}
              />
            </Panel>
          </Section>
          <Section id="packages" title="Pacotes">
            <Panel className="!p-0">
              <ul className="divide-y divide-border">
                {packages.map(([name, version]) => (
                  <li key={name} className="flex items-center justify-between gap-2 px-4 py-2 text-data-sm"><span className="font-mono">{name}</span><TonePill tone="neutral">{version}</TonePill></li>
                ))}
              </ul>
            </Panel>
            {release.releaseRunId ? <p className="mt-2 text-meta text-muted-foreground">Run de release #{release.releaseRunId}</p> : <p className="mt-2 text-meta text-muted-foreground">Run de release desconhecido: repetições têm de ser iniciadas manualmente no GitHub.</p>}
          </Section>
        </div>
      </div>
    </>
  );
}
