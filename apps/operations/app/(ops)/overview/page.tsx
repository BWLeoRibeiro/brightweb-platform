import Link from "next/link";
import { ActivityList } from "../../../components/activity-list";
import { ExternalLink, Kpi, PageHeader, Panel, ReasonPills, Section, StagePill } from "../../../components/ops-ui";
import { getSnapshot } from "../../../lib/operations/server";
import { engineReasonLabel, relativeTime } from "../../../lib/operations/states";
import { attentionRows, currentRelease, deliveryRows, stageCounts, waveGroups } from "../../../lib/operations/view";

export const metadata = { title: "Visão geral" };

export default async function OverviewPage() {
  const snapshot = await getSnapshot();
  const now = new Date(snapshot.generatedAt);
  const release = currentRelease(snapshot);
  const rows = release ? deliveryRows(snapshot, release.id) : [];
  const counts = stageCounts(rows);
  const attention = attentionRows(rows);
  const active = snapshot.clients.filter((client) => client.enabled).length;

  if (snapshot.clients.length === 0) {
    return (
      <>
        <PageHeader title="Visão geral" />
        <Panel>
          <h2 className="text-heading-4">Ainda não há clientes no registo</h2>
          <p className="mt-1 text-body text-muted-foreground">Adicione clientes em <code>distribution/clients.json</code> através de um PR revisto e configure a credencial GitHub de leitura. Veja <Link className="underline" href="/settings">Definições</Link>.</p>
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Visão geral"
        description={release ? <>Release atual <Link className="font-medium text-foreground underline-offset-4 hover:underline" href={`/releases/${release.id}`}>{release.id}</Link>{release.publishedAt ? `, publicada ${relativeTime(release.publishedAt, now)}` : ""}.</> : "Sem release conhecida."}
      />
      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Clientes ativos" value={active} hint={`${snapshot.clients.length} no registo`} />
        <Kpi label="Aguardam revisão" value={counts["awaiting-review"] ?? 0} tone={(counts["awaiting-review"] ?? 0) > 0 ? "warning" : undefined} hint="PRs à espera no GitHub" />
        <Kpi label="Falhados ou parados" value={(counts.failed ?? 0) + (counts.halted ?? 0)} tone={(counts.failed ?? 0) + (counts.halted ?? 0) > 0 ? "danger" : undefined} hint="Podem ser repetidos" />
        <Kpi label="Checks aprovados" value={counts["checks-passed"] ?? 0} hint="Ainda não em produção" />
        <Kpi label="Saudáveis" value={counts.healthy ?? 0} tone="success" hint="Em produção e verificados" />
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div>
          {release ? (
            <Section id="waves" title="Rollout da release atual" description="Canary primeiro; lotes estáveis só depois de o canary ter sucesso.">
              <div className="space-y-3">
                {waveGroups(rows).map((group) => (
                  <Panel key={group.key}>
                    <h3 className="text-label text-muted-foreground">{group.label}</h3>
                    <ul className="mt-2 divide-y divide-border">
                      {group.rows.map((row) => (
                        <li key={row.client.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <Link href={`/clients/${row.client.id}`} className="font-medium text-foreground underline-offset-4 hover:underline">{row.client.name}</Link>
                          <span className="flex items-center gap-2">
                            {row.delivery?.pullRequest ? <ExternalLink href={row.delivery.pullRequest.url} className="text-meta">PR #{row.delivery.pullRequest.number}</ExternalLink> : null}
                            <StagePill stage={row.stage} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Panel>
                ))}
              </div>
            </Section>
          ) : null}
        </div>
        <div>
          <Section id="attention" title="Precisa de atenção" action={<Link href="/updates" className="text-meta underline underline-offset-4">Caixa de aprovações</Link>}>
            {attention.length === 0 ? (
              <Panel><p className="text-body text-muted-foreground">Nada pendente nesta release.</p></Panel>
            ) : (
              <ul className="space-y-2">
                {attention.map((row) => (
                  <li key={row.client.id}>
                    <Panel className="!p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link href={`/clients/${row.client.id}`} className="font-medium underline-offset-4 hover:underline">{row.client.name}</Link>
                        <StagePill stage={row.stage} />
                      </div>
                      {row.reasons.length > 0 ? <div className="mt-2"><ReasonPills reasons={row.reasons} /></div> : null}
                      {row.delivery?.dispatchReason ? <p className="mt-1 text-meta text-muted-foreground">{engineReasonLabel(row.delivery.dispatchReason)}</p> : null}
                    </Panel>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section id="recent" title="Atividade recente" action={<Link href="/activity" className="text-meta underline underline-offset-4">Ver tudo</Link>}>
            <ActivityList events={snapshot.activity.slice(0, 6)} now={now} />
          </Section>
        </div>
      </div>
    </>
  );
}
