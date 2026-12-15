import Link from "next/link";
import { PageHeader, StagePill, TableWrap, TonePill } from "../../../components/ops-ui";
import { getSnapshot } from "../../../lib/operations/server";
import { isAffected, relativeTime } from "../../../lib/operations/states";
import { deliveryRows, stageCounts } from "../../../lib/operations/view";

export const metadata = { title: "Releases" };

export default async function ReleasesPage() {
  const snapshot = await getSnapshot();
  const now = new Date(snapshot.generatedAt);
  return (
    <>
      <PageHeader title="Releases" description="Conjuntos de pacotes publicados e o seu progresso em cada cliente." />
      {snapshot.releases.length === 0 ? (
        <p className="text-body text-muted-foreground">Nenhuma release conhecida. O conjunto atual é lido de <code>brightweb-release.json</code>.</p>
      ) : (
        <TableWrap label="Releases">
          <table className="w-full min-w-[760px] text-left text-body">
            <thead className="border-b border-border text-label text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Release</th>
                <th scope="col" className="px-4 py-3 font-medium">Publicada</th>
                <th scope="col" className="px-4 py-3 font-medium">Clientes afetados</th>
                <th scope="col" className="px-4 py-3 font-medium">Progresso</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {snapshot.releases.map((release) => {
                const rows = deliveryRows(snapshot, release.id);
                const counts = stageCounts(rows);
                const affected = snapshot.clients.filter((client) => isAffected(snapshot.installed[client.id], release) === true).length;
                return (
                  <tr key={release.id} className="align-top">
                    <td className="px-4 py-3">
                      <Link href={`/releases/${release.id}`} className="font-mono text-data-sm font-medium underline-offset-4 hover:underline">{release.id}</Link>
                      {release.id === snapshot.currentReleaseId ? <span className="ml-2"><TonePill tone="info">Atual</TonePill></span> : null}
                      {release.summary ? <p className="mt-1 max-w-md text-meta text-muted-foreground">{release.summary}</p> : null}
                    </td>
                    <td className="px-4 py-3 text-meta text-muted-foreground">{relativeTime(release.publishedAt, now)}</td>
                    <td className="px-4 py-3 text-meta">{affected}</td>
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        {(Object.entries(counts) as [Parameters<typeof StagePill>[0]["stage"], number][]).map(([stage, count]) => (
                          <span key={stage} className="inline-flex items-center gap-1"><StagePill stage={stage} /><span className="text-meta">{count}</span></span>
                        ))}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}
