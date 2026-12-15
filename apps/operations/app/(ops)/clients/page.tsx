import Link from "next/link";
import { Button } from "@brightweblabs/ui";
import { ExternalLink, PageHeader, PolicyPill, RingPill, StagePill, TableWrap, TonePill } from "../../../components/ops-ui";
import { FilterSelect } from "../../../components/filter-select";
import { getSnapshot } from "../../../lib/operations/server";
import { STAGE_META, packageDrift } from "../../../lib/operations/states";
import { compareByRing } from "../../../lib/operations/portfolio";
import { currentRelease, deliveryRow } from "../../../lib/operations/view";

export const metadata = { title: "Clientes" };

type Search = { ring?: string; policy?: string; q?: string };

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const snapshot = await getSnapshot();
  const release = currentRelease(snapshot);
  const q = (params.q ?? "").trim().toLowerCase();
  const clients = [...snapshot.clients]
    .sort(compareByRing)
    .filter((client) => !params.ring || client.ring === params.ring)
    .filter((client) => !params.policy || client.mergePolicy === params.policy)
    .filter((client) => !q || client.name.toLowerCase().includes(q) || client.id.includes(q) || client.repository.toLowerCase().includes(q));

  return (
    <>
      <PageHeader title="Clientes e aplicações" description="Repositório, produção, módulos instalados, anel de rollout e política de merge de cada cliente." />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" role="search" aria-label="Filtrar clientes">
        <label className="flex flex-col gap-1 text-label text-muted-foreground">
          Pesquisar
          <input name="q" defaultValue={params.q ?? ""} className="h-9 w-56 rounded-md border border-border bg-background px-3 text-body text-foreground" placeholder="Nome ou repositório" />
        </label>
        <FilterSelect
          id="filter-ring"
          name="ring"
          label="Anel"
          defaultValue={params.ring ?? ""}
          options={[{ value: "", label: "Todos" }, { value: "canary", label: "Canary" }, { value: "stable", label: "Estável" }]}
        />
        <FilterSelect
          id="filter-policy"
          name="policy"
          label="Política"
          defaultValue={params.policy ?? ""}
          options={[{ value: "", label: "Todas" }, { value: "automatic", label: "Automática" }, { value: "manual", label: "Manual" }]}
        />
        <Button type="submit" variant="outline" size="sm">Filtrar</Button>
        {params.q || params.ring || params.policy ? <Link href="/clients" className="text-meta underline underline-offset-4">Limpar</Link> : null}
      </form>

      {clients.length === 0 ? (
        <p className="text-body text-muted-foreground">Nenhum cliente corresponde aos filtros.</p>
      ) : (
        <TableWrap label="Clientes">
          <table className="w-full min-w-[860px] text-left text-body">
            <thead className="border-b border-border text-label text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Cliente</th>
                <th scope="col" className="px-4 py-3 font-medium">Anel</th>
                <th scope="col" className="px-4 py-3 font-medium">Política</th>
                <th scope="col" className="px-4 py-3 font-medium">Módulos</th>
                <th scope="col" className="px-4 py-3 font-medium">Release atual</th>
                <th scope="col" className="px-4 py-3 font-medium">Produção</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {clients.map((client) => {
                const row = release ? deliveryRow(snapshot, release.id, client) : null;
                const installed = snapshot.installed[client.id];
                const drift = release ? packageDrift(installed, release) : [];
                const behind = drift.filter((entry) => entry.status === "behind").length;
                return (
                  <tr key={client.id} className="align-top">
                    <td className="px-4 py-3">
                      <Link href={`/clients/${client.id}`} className="font-medium text-foreground underline-offset-4 hover:underline">{client.name}</Link>
                      <p className="text-meta text-muted-foreground">{client.repository}{client.enabled ? "" : " · desativado"}{client.kind === "standalone-site" ? " · site independente" : ""}</p>
                    </td>
                    <td className="px-4 py-3"><RingPill client={client} /></td>
                    <td className="px-4 py-3"><PolicyPill policy={client.mergePolicy} /></td>
                    <td className="px-4 py-3 text-meta">
                      {installed?.status === "known"
                        ? <>{installed.packages.filter((p) => p.name !== "create-bw-app").length} pacotes{behind > 0 ? <span className="ml-2"><TonePill tone="warning">{behind} desatualizado(s)</TonePill></span> : null}</>
                        : <span className="text-muted-foreground" title={installed?.status === "unknown" ? installed.reason : undefined}>Desconhecido</span>}
                    </td>
                    <td className="px-4 py-3">{row ? <span title={STAGE_META[row.stage].description}><StagePill stage={row.stage} /></span> : "—"}</td>
                    <td className="px-4 py-3 text-meta"><ExternalLink href={client.productionUrl}>{client.productionUrl ? new URL(client.productionUrl).host : ""}</ExternalLink></td>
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
