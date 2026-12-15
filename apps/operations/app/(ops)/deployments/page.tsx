import Link from "next/link";
import { axisLabel, ExternalLink, HealthPill, PageHeader, TableWrap, TonePill } from "../../../components/ops-ui";
import { getSnapshot } from "../../../lib/operations/server";
import { relativeTime } from "../../../lib/operations/states";
import { latestDeliveryFor } from "../../../lib/operations/view";
import { compareByRing } from "../../../lib/operations/portfolio";

export const metadata = { title: "Deploy e saúde" };

export default async function DeploymentsPage() {
  const snapshot = await getSnapshot();
  const now = new Date(snapshot.generatedAt);
  const rows = [...snapshot.clients].sort(compareByRing).map((client) => latestDeliveryFor(snapshot, client));
  return (
    <>
      <PageHeader title="Deploy e saúde" description="Merge, deploy em produção e saúde são factos separados. Sem registo de deploy ou sem health check, o estado fica desconhecido." />
      <TableWrap label="Deploy e saúde por cliente">
        <table className="w-full min-w-[880px] text-left text-body">
          <thead className="border-b border-border text-label text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">Cliente</th>
              <th scope="col" className="px-4 py-3 font-medium">Última release</th>
              <th scope="col" className="px-4 py-3 font-medium">Merge</th>
              <th scope="col" className="px-4 py-3 font-medium">Deploy</th>
              <th scope="col" className="px-4 py-3 font-medium">Saúde</th>
              <th scope="col" className="px-4 py-3 font-medium">Produção</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => {
              const delivery = row.delivery;
              const [prLabel, prTone] = axisLabel.pullRequest(delivery?.pullRequest?.state ?? "none");
              const [deployLabel, deployTone] = axisLabel.deploy(delivery?.deploy ?? "unknown");
              return (
                <tr key={row.client.id} className="align-top">
                  <td className="px-4 py-3"><Link href={`/clients/${row.client.id}`} className="font-medium underline-offset-4 hover:underline">{row.client.name}</Link></td>
                  <td className="px-4 py-3 font-mono text-data-sm">{row.release && delivery ? <Link className="underline-offset-4 hover:underline" href={`/releases/${row.release.id}`}>{row.release.id}</Link> : "—"}</td>
                  <td className="px-4 py-3"><TonePill tone={prTone}>{prLabel}</TonePill>{delivery?.pullRequest?.mergedAt ? <p className="mt-1 text-meta text-muted-foreground">{relativeTime(delivery.pullRequest.mergedAt, now)}</p> : null}</td>
                  <td className="px-4 py-3"><TonePill tone={deployTone}>{deployLabel}</TonePill>{delivery?.deploymentUrl ? <p className="mt-1 text-meta"><ExternalLink href={delivery.deploymentUrl}>Ver deploy</ExternalLink></p> : null}</td>
                  <td className="px-4 py-3"><HealthPill health={delivery?.health ?? "unknown"} /><p className="mt-1 text-meta text-muted-foreground">{row.client.healthUrl ? (delivery?.healthCheckedAt ? `verificado ${relativeTime(delivery.healthCheckedAt, now)}` : "ainda não verificado") : "sem health check"}</p></td>
                  <td className="px-4 py-3 text-meta"><ExternalLink href={row.client.productionUrl}>{row.client.productionUrl ? new URL(row.client.productionUrl).host : ""}</ExternalLink></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}
