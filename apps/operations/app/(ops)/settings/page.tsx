import { DemoResetButton } from "../../../components/demo-reset";
import { PageHeader, Panel, PolicyPill, RingPill, Section, TonePill } from "../../../components/ops-ui";
import { getConfigStatus, getSnapshot } from "../../../lib/operations/server";
import { compareByRing } from "../../../lib/operations/portfolio";

export const metadata = { title: "Definições" };

function Flag({ on, onLabel = "Configurado", offLabel = "Em falta" }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return <TonePill tone={on ? "success" : "neutral"}>{on ? onLabel : offLabel}</TonePill>;
}

export default async function SettingsPage() {
  const [config, snapshot] = await Promise.all([getConfigStatus(), getSnapshot()]);
  const snippet = JSON.stringify({ id: "cliente-exemplo", repository: "org/cliente-exemplo", ring: "stable", batch: 1, enabled: true, autoMerge: false }, null, 2);

  return (
    <>
      <PageHeader title="Definições" description="Configuração e políticas mudam por PR revisto ou variáveis de ambiente do servidor, nunca a partir desta página. O único botão aqui limpa dados demo simulados." />

      <Section id="config" title="Ligações">
        <Panel className="!p-0">
          <dl className="divide-y divide-border text-body">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Modo de dados</dt><dd><TonePill tone={config.mode === "live" ? "success" : config.mode === "demo" ? "warning" : "neutral"}>{config.mode === "live" ? "Real (só leitura)" : config.mode === "demo" ? "Demo sintético" : "Não configurado"}</TonePill></dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Registo de clientes <code className="text-meta">{config.registryPath}</code></dt><dd className="text-meta">{config.registryClientCount === null ? "ilegível" : `${config.registryClientCount} cliente(s)`}</dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Credencial GitHub de leitura <code className="text-meta">BW_OPERATIONS_GITHUB_TOKEN</code></dt><dd><Flag on={config.readTokenConfigured} /></dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Repositório da plataforma <code className="text-meta">BW_OPERATIONS_PLATFORM_REPOSITORY</code></dt><dd className="text-meta">{config.platformRepository ?? "não definido"}</dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Ações em direto <code className="text-meta">BW_OPERATIONS_LIVE_ACTIONS</code></dt><dd><TonePill tone={config.liveActions === "dry-run-dispatch" ? "warning" : "neutral"}>{config.liveActions === "dry-run-dispatch" ? "Envio de dry-run autorizado" : "Desativadas"}</TonePill></dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Credencial de envio <code className="text-meta">BW_OPERATIONS_DISPATCH_TOKEN</code></dt><dd><Flag on={config.dispatchTokenConfigured} /></dd></div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><dt>Demo permitido <code className="text-meta">BW_OPERATIONS_DEMO</code></dt><dd><Flag on={config.demoAllowed} onLabel="Sim" offLabel="Não" /></dd></div>
          </dl>
        </Panel>
        <p className="mt-2 text-meta text-muted-foreground">Só se mostra se cada credencial existe; os valores nunca chegam ao navegador.</p>
      </Section>

      {snapshot.issues.length > 0 ? (
        <Section id="issues" title="Avisos de leitura">
          <ul className="space-y-2">
            {snapshot.issues.map((issue, index) => (
              <li key={`${issue.scope}-${index}`}><Panel className="!p-3"><p className="text-meta"><span className="font-medium">{issue.scope}</span>: {issue.message}</p></Panel></li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section id="policies" title="Políticas por cliente" description="Mudam em distribution/clients.json, por PR revisto. BW_UPGRADE_AUTO_MERGE no repositório do cliente prevalece.">
        <Panel className="!p-0">
          <ul className="divide-y divide-border">
            {[...snapshot.clients].sort(compareByRing).map((client) => (
              <li key={client.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"><span className="font-medium">{client.name}</span><span className="flex gap-2"><RingPill client={client} /><PolicyPill policy={client.mergePolicy} /></span></li>
            ))}
          </ul>
        </Panel>
        <details className="mt-3 rounded-xl border border-border bg-card p-4">
          <summary className="cursor-pointer text-body font-medium">Exemplo de entrada no registo</summary>
          <pre className="mt-3 overflow-x-auto rounded bg-muted p-3 text-data-sm">{snippet}</pre>
        </details>
      </Section>

      <Section id="permissions" title="Permissões mínimas no GitHub">
        <Panel>
          <ul className="list-disc space-y-1 pl-5 text-body">
            <li><strong>Leitura</strong> (credencial de leitura, GitHub App de preferência): Contents, Pull requests, Checks, Commit statuses, Actions, Deployments, Metadata, só leitura, nos repositórios de clientes e na plataforma.</li>
            <li><strong>Envio de dry-run</strong> (opcional, desativado por omissão): Actions de escrita só no repositório da plataforma. O envio força sempre <code>dry_run=true</code>.</li>
            <li>Aprovar, fazer merge e deploy real nunca são feitos por esta aplicação.</li>
          </ul>
        </Panel>
      </Section>

      {config.mode === "demo" ? (
        <Section id="demo" title="Dados demo">
          <Panel>
            <p className="mb-3 text-body text-muted-foreground">Limpa as repetições simuladas desta instância. O registo de ações mantém-se.</p>
            <DemoResetButton />
          </Panel>
        </Section>
      ) : null}
    </>
  );
}
