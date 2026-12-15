// Synthetic portfolio for the local demo. Every name, repository and URL is
// fictional (example.* domains, "demo-clients" owner). Nothing here is fetched
// or sent anywhere; the UI labels this mode on every page.
import { releaseId as computeReleaseId } from "../../../../scripts/distribution/release.mjs";
import type {
  ActivityEvent,
  Delivery,
  InstalledModules,
  OperationsSnapshot,
  PortfolioClient,
  Release,
  ReleaseSet,
} from "./types";
import { deliveryKey } from "./types";

export const DEMO_OWNER = "demo-clients";
export const DEMO_PLATFORM_REPOSITORY = "demo-clients/brightweb-platform";

const set = (cli: string, overrides: Record<string, string>): ReleaseSet => ({
  contractVersion: 1,
  packages: {
    "@brightweblabs/app-shell": "0.16.5",
    "@brightweblabs/core-auth": "0.12.3",
    "@brightweblabs/infra": "0.7.0",
    "@brightweblabs/module-admin": "0.9.10",
    "@brightweblabs/module-crm": "0.18.7",
    "@brightweblabs/module-orgs": "0.7.6",
    "@brightweblabs/module-projects": "0.21.0",
    "@brightweblabs/theme": "0.8.4",
    "@brightweblabs/ui": "1.5.7",
    ...overrides,
    "create-bw-app": cli,
  },
});

const SETS = {
  current: set("0.28.0", {
    "@brightweblabs/module-projects": "0.22.0",
    "@brightweblabs/module-crm": "0.19.0",
    "@brightweblabs/module-orgs": "0.7.7",
    "@brightweblabs/ui": "1.5.8",
  }),
  previous: set("0.27.8", {}),
  older: set("0.27.6", { "@brightweblabs/module-projects": "0.20.4", "@brightweblabs/ui": "1.5.5", "@brightweblabs/app-shell": "0.16.3" }),
};

function client(partial: Partial<PortfolioClient> & Pick<PortfolioClient, "id" | "name" | "ring">): PortfolioClient {
  return {
    repository: `${DEMO_OWNER}/${partial.id}`,
    kind: "platform-app",
    batch: partial.ring === "canary" ? null : 1,
    enabled: true,
    workflow: "bw-upgrade.yml",
    ref: "main",
    appDirectory: ".",
    mergePolicy: "manual",
    productionUrl: `https://${partial.id}.example.com`,
    healthUrl: `https://${partial.id}.example.com/api/health`,
    notes: null,
    ...partial,
  };
}

export const DEMO_CLIENTS: PortfolioClient[] = [
  client({ id: "atlas-portal", name: "Atlas Logística", ring: "canary", mergePolicy: "manual", notes: "Canary interno; equipa BrightWeb revê todos os PRs." }),
  client({ id: "brisa-saude", name: "Brisa Saúde", ring: "stable", batch: 1, mergePolicy: "automatic" }),
  client({ id: "costa-imoveis", name: "Costa Imóveis", ring: "stable", batch: 1, mergePolicy: "automatic", appDirectory: "apps/portal" }),
  client({ id: "delta-engenharia", name: "Delta Engenharia", ring: "stable", batch: 1, mergePolicy: "manual" }),
  client({ id: "estrela-educacao", name: "Estrela Educação", ring: "stable", batch: 2, mergePolicy: "automatic" }),
  client({ id: "fenix-energia", name: "Fénix Energia", ring: "stable", batch: 2, mergePolicy: "manual", healthUrl: null }),
  client({ id: "gaia-retail", name: "Gaia Retail", ring: "stable", batch: 2, enabled: false, notes: "Pausado a pedido do cliente." }),
  client({ id: "horizonte-site", name: "Horizonte (site)", ring: "stable", batch: 3, kind: "standalone-site", mergePolicy: "manual" }),
];

const installedFrom = (releaseSet: ReleaseSet, source: string): InstalledModules => ({
  status: "known",
  source,
  packages: Object.entries(releaseSet.packages)
    .filter(([name]) => name !== "create-bw-app")
    .map(([name, version]) => ({ name, version })),
});

export function buildDemoSnapshot(now: Date = new Date()): OperationsSnapshot {
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  const ids = {
    current: computeReleaseId(SETS.current) as string,
    previous: computeReleaseId(SETS.previous) as string,
    older: computeReleaseId(SETS.older) as string,
  };

  const releases: Release[] = [
    { id: ids.current, set: SETS.current, publishedAt: at(190), source: "demo", releaseRunId: "9100000003", summary: "Projects 0.22: tarefas recorrentes; CRM 0.19: relatórios agregados (migração)." },
    { id: ids.previous, set: SETS.previous, publishedAt: at(60 * 24 * 9), source: "demo", releaseRunId: "9100000002", summary: "Correções de RLS em organizações e melhorias de desempenho." },
    { id: ids.older, set: SETS.older, publishedAt: at(60 * 24 * 26), source: "demo", releaseRunId: "9100000001", summary: "Base estável anterior." },
  ];

  const installed: Record<string, InstalledModules> = {
    "atlas-portal": installedFrom(SETS.current, `${DEMO_OWNER}/atlas-portal@main`),
    "brisa-saude": installedFrom(SETS.previous, `${DEMO_OWNER}/brisa-saude@main`),
    "costa-imoveis": installedFrom(SETS.current, `${DEMO_OWNER}/costa-imoveis@main`),
    "delta-engenharia": installedFrom(SETS.previous, `${DEMO_OWNER}/delta-engenharia@main`),
    "estrela-educacao": installedFrom(SETS.previous, `${DEMO_OWNER}/estrela-educacao@main`),
    "fenix-energia": installedFrom(SETS.older, `${DEMO_OWNER}/fenix-energia@main`),
    "gaia-retail": installedFrom(SETS.older, `${DEMO_OWNER}/gaia-retail@main`),
    "horizonte-site": { status: "unknown", reason: "Sites standalone não são distribuídos." },
  };

  const pr = (clientId: string, number: number, state: "open" | "merged" | "closed", labels: string[], minutesAgo: number) => ({
    number,
    url: `https://github.com/${DEMO_OWNER}/${clientId}/pull/${number}`,
    title: `BrightWeb upgrade ${ids.current}`,
    state,
    labels: ["bw-upgrade", ...labels],
    headSha: "0".repeat(40),
    mergeCommitSha: state === "merged" ? "1".repeat(40) : null,
    mergedAt: state === "merged" ? at(minutesAgo) : null,
  });
  const run = (clientId: string, id: number) => `https://github.com/${DEMO_OWNER}/${clientId}/actions/runs/${id}`;

  const base = (clientId: string, releaseId: string): Delivery => ({
    clientId,
    releaseId,
    wave: null,
    dispatch: "not-planned",
    dispatchReason: null,
    runUrl: null,
    pullRequest: null,
    checks: "unknown",
    review: "unknown",
    deploy: "unknown",
    deploymentUrl: null,
    health: "unknown",
    healthCheckedAt: null,
    updatedAt: null,
  });

  const current: Delivery[] = [
    { ...base("atlas-portal", ids.current), wave: "canary", dispatch: "succeeded", runUrl: run("atlas-portal", 7001), pullRequest: pr("atlas-portal", 214, "merged", ["bw-upgrade:needs-review", "bw-upgrade:migrations"], 120), checks: "passed", review: "approved", deploy: "deployed", deploymentUrl: "https://atlas-portal.example.com", health: "healthy", healthCheckedAt: at(2), updatedAt: at(118) },
    { ...base("brisa-saude", ids.current), wave: "stable-batch-1", dispatch: "succeeded", runUrl: run("brisa-saude", 7102), pullRequest: pr("brisa-saude", 88, "open", ["bw-upgrade:needs-review", "bw-upgrade:migrations", "bw-upgrade:authorization"], 0), checks: "passed", review: "required", updatedAt: at(64) },
    { ...base("costa-imoveis", ids.current), wave: "stable-batch-1", dispatch: "succeeded", runUrl: run("costa-imoveis", 7103), pullRequest: pr("costa-imoveis", 41, "merged", ["bw-upgrade:auto-merge-eligible"], 58), checks: "passed", review: "not-required", deploy: "pending", updatedAt: at(57) },
    { ...base("delta-engenharia", ids.current), wave: "stable-batch-1", dispatch: "failed", dispatchReason: 'workflow concluded "failure" (typecheck falhou na app do cliente)', runUrl: run("delta-engenharia", 7104), checks: "failed", updatedAt: at(70) },
    { ...base("estrela-educacao", ids.current), wave: "stable-batch-2", dispatch: "halted", dispatchReason: "not dispatched: failure in wave stable-batch-1", updatedAt: at(56) },
    { ...base("fenix-energia", ids.current), wave: "stable-batch-2", dispatch: "halted", dispatchReason: "not dispatched: failure in wave stable-batch-1", updatedAt: at(56) },
    { ...base("gaia-retail", ids.current), dispatch: "disabled", dispatchReason: "client disabled in registry", updatedAt: at(190) },
    { ...base("horizonte-site", ids.current), dispatch: "unsupported", dispatchReason: "standalone-site distribution is not supported", updatedAt: at(190) },
  ];

  const prevMerged = (clientId: string, number: number, health: Delivery["health"], deploy: Delivery["deploy"] = "deployed"): Delivery => ({
    ...base(clientId, ids.previous),
    wave: clientId === "atlas-portal" ? "canary" : "stable-batch-1",
    dispatch: "succeeded",
    runUrl: run(clientId, 6000 + number),
    pullRequest: { ...pr(clientId, number, "merged", [], 60 * 24 * 8), title: `BrightWeb upgrade ${ids.previous}` },
    checks: "passed",
    review: "approved",
    deploy,
    deploymentUrl: deploy === "deployed" ? `https://${clientId}.example.com` : null,
    health,
    healthCheckedAt: at(3),
    updatedAt: at(60 * 24 * 8),
  });
  const previous: Delivery[] = [
    prevMerged("atlas-portal", 201, "healthy"),
    prevMerged("brisa-saude", 80, "healthy"),
    prevMerged("costa-imoveis", 36, "healthy"),
    prevMerged("delta-engenharia", 52, "degraded"),
    { ...prevMerged("estrela-educacao", 19, "unknown", "unknown"), wave: "stable-batch-2" },
  ];

  const deliveries: Record<string, Delivery> = {};
  for (const d of [...current, ...previous]) deliveries[deliveryKey(d.releaseId, d.clientId)] = d;

  const event = (id: string, minutesAgo: number, e: Omit<ActivityEvent, "id" | "at" | "simulated" | "actor"> & { actor?: string | null }): ActivityEvent => ({
    id: `demo-${id}`,
    at: at(minutesAgo),
    actor: e.actor ?? null,
    simulated: true,
    ...e,
  });
  const activity: ActivityEvent[] = [
    event("1", 190, { kind: "release", clientId: null, releaseId: ids.current, title: "Release publicada no npm", detail: "create-bw-app 0.28.0 e 4 pacotes de módulos", href: null }),
    event("2", 186, { kind: "dispatch", clientId: "atlas-portal", releaseId: ids.current, title: "Canary enviado", detail: "Onda canary: atlas-portal", href: run("atlas-portal", 7001) }),
    event("3", 150, { kind: "run", clientId: "atlas-portal", releaseId: ids.current, title: "Checks obrigatórios aprovados", detail: "PR #214 com checks verdes", href: pr("atlas-portal", 214, "merged", [], 0).url }),
    event("4", 125, { kind: "review", clientId: "atlas-portal", releaseId: ids.current, title: "PR aprovado por revisor", detail: "Revisão humana (migrações)", href: pr("atlas-portal", 214, "merged", [], 0).url, actor: "revisor-demo" }),
    event("5", 120, { kind: "merge", clientId: "atlas-portal", releaseId: ids.current, title: "PR #214 integrado", detail: null, href: pr("atlas-portal", 214, "merged", [], 0).url }),
    event("6", 112, { kind: "deploy", clientId: "atlas-portal", releaseId: ids.current, title: "Deploy de produção concluído", detail: "atlas-portal.example.com", href: null }),
    event("7", 75, { kind: "dispatch", clientId: null, releaseId: ids.current, title: "Onda stable-batch-1 enviada", detail: "brisa-saude, costa-imoveis, delta-engenharia", href: null }),
    event("8", 70, { kind: "run", clientId: "delta-engenharia", releaseId: ids.current, title: "Upgrade falhou", detail: "typecheck falhou na app do cliente", href: run("delta-engenharia", 7104) }),
    event("9", 64, { kind: "pull-request", clientId: "brisa-saude", releaseId: ids.current, title: "PR #88 aberto: requer revisão", detail: "migrações + autorização", href: pr("brisa-saude", 88, "open", [], 0).url }),
    event("10", 58, { kind: "merge", clientId: "costa-imoveis", releaseId: ids.current, title: "PR #41 integrado automaticamente", detail: "Política automática; sem razões de revisão", href: pr("costa-imoveis", 41, "merged", [], 0).url }),
    event("11", 56, { kind: "dispatch", clientId: null, releaseId: ids.current, title: "Distribuição parada", detail: "stable-batch-2 não enviado: falha em stable-batch-1", href: null }),
    event("12", 3, { kind: "health", clientId: "delta-engenharia", releaseId: null, title: "Verificação de saúde degradada", detail: "HTTP 429 em /api/health", href: null }),
  ];

  return {
    mode: "demo",
    generatedAt: now.toISOString(),
    owner: DEMO_OWNER,
    platformRepository: DEMO_PLATFORM_REPOSITORY,
    clients: DEMO_CLIENTS,
    installed,
    releases,
    currentReleaseId: ids.current,
    deliveries,
    distributionRunIds: { [ids.current]: "9200000003", [ids.previous]: "9200000002", [ids.older]: null },
    activity: activity.sort((a, b) => b.at.localeCompare(a.at)),
    issues: [],
  };
}
