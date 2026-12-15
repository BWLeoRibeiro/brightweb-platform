// Live snapshot assembled from the registry and read-only GitHub observations.
// Every axis that cannot be observed is reported as unknown, with the reason
// recorded as a source issue, never guessed.
import { releaseId as computeReleaseId, parseReleaseSet } from "../../../../scripts/distribution/release.mjs";
import type { ReadOnlyGitHub } from "./github-readonly";
import type { HealthResult } from "./health";
import { buildPortfolio } from "./portfolio";
import type {
  ActivityEvent,
  Delivery,
  InstalledModules,
  OperationsSnapshot,
  PortfolioClient,
  Release,
  ReleaseSet,
  SourceIssue,
} from "./types";
import { deliveryKey } from "./types";

export type LiveInputs = {
  registryJson: unknown;
  metadataJson: unknown | null;
  releaseSetJson: unknown;
  platformRepository: string | null;
  github: ReadOnlyGitHub | null;
  probe: (url: string | null) => Promise<HealthResult>;
  now?: Date;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function emptyDelivery(clientId: string, releaseId: string): Delivery {
  return {
    clientId,
    releaseId,
    wave: null,
    dispatch: "unknown",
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
  };
}

async function observeClient(client: PortfolioClient, releaseId: string, inputs: LiveInputs, issues: SourceIssue[]) {
  const delivery = emptyDelivery(client.id, releaseId);
  delivery.wave = client.ring === "canary" ? "canary" : `stable-batch-${client.batch ?? 1}`;
  let installed: InstalledModules = { status: "unknown", reason: "Sem leitura do GitHub." };

  const health = await inputs.probe(client.healthUrl);
  delivery.health = health.state;
  delivery.healthCheckedAt = health.checkedAt;

  if (!client.enabled) {
    delivery.dispatch = "disabled";
    delivery.dispatchReason = "client disabled in registry";
  } else if (client.kind !== "platform-app") {
    delivery.dispatch = "unsupported";
    delivery.dispatchReason = `${client.kind} distribution is not supported`;
  }
  const github = inputs.github;
  if (!github) return { delivery, installed };

  const scope = `github:${client.repository}`;
  try {
    installed = await github.installedPackages(client.repository, client.appDirectory, client.ref);
  } catch (error) {
    installed = { status: "unknown", reason: "Leitura do package.json falhou." };
    issues.push({ scope, message: `package.json: ${errorMessage(error)}` });
  }
  if (delivery.dispatch === "disabled" || delivery.dispatch === "unsupported") return { delivery, installed };

  async function observe<T>(axis: string, read: () => Promise<T>) {
    try {
      return await read();
    } catch (error) {
      issues.push({ scope, message: `${axis}: ${errorMessage(error)}` });
      return null;
    }
  }

  const [run, pr] = await Promise.all([
    observe("run", () => github.findUpgradeRun(client.repository, client.workflow, `${releaseId}--${client.id}`)),
    observe("PR", () => github.findUpgradePullRequest(client.repository, releaseId, client.ref)),
  ]);
  if (run) {
    delivery.runUrl = run.url;
    delivery.updatedAt = run.createdAt;
    if (run.status !== "completed") delivery.dispatch = "dispatched";
    else if (run.conclusion === "success") delivery.dispatch = "succeeded";
    else {
      delivery.dispatch = "failed";
      delivery.dispatchReason = `workflow concluded "${run.conclusion}"`;
    }
  }
  delivery.pullRequest = pr;
  if (pr) {
    delivery.updatedAt = pr.mergedAt ?? delivery.updatedAt;
    const [checks, review, deployment] = await Promise.all([
      pr.headSha ? observe("checks", () => github.checksState(client.repository, pr.headSha!)) : null,
      pr.state !== "closed" ? observe("review", () => github.reviewState(client.repository, pr.number)) : null,
      pr.state === "merged" && pr.mergeCommitSha
        ? observe("deploy", () => github.productionDeployment(client.repository, pr.mergeCommitSha!)) : null,
    ]);
    delivery.checks = checks ?? "unknown";
    delivery.review = review ?? "unknown";
    if (review === "required" && pr.labels.includes("bw-upgrade:auto-merge-eligible")
        && !pr.labels.includes("bw-upgrade:needs-review") && client.mergePolicy === "automatic") {
      delivery.review = "not-required";
    }
    delivery.deploy = deployment?.state ?? (pr.state === "open" ? "not-deployed" : "unknown");
    delivery.deploymentUrl = deployment?.url ?? null;
  }
  return { delivery, installed };
}

function deriveActivity(snapshot: Pick<OperationsSnapshot, "deliveries" | "clients">): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  const name = (id: string) => snapshot.clients.find((c) => c.id === id)?.name ?? id;
  for (const d of Object.values(snapshot.deliveries)) {
    if (d.pullRequest?.mergedAt) {
      events.push({ id: `merge-${d.clientId}-${d.pullRequest.number}`, at: d.pullRequest.mergedAt, kind: "merge", clientId: d.clientId, releaseId: d.releaseId, title: `${name(d.clientId)}: PR #${d.pullRequest.number} merged`, detail: null, href: d.pullRequest.url, actor: null, simulated: false });
    }
    if (d.runUrl && d.updatedAt && d.dispatch !== "unknown") {
      events.push({ id: `run-${d.clientId}-${d.releaseId}`, at: d.updatedAt, kind: "run", clientId: d.clientId, releaseId: d.releaseId, title: `${name(d.clientId)}: upgrade ${d.dispatch}`, detail: d.dispatchReason, href: d.runUrl, actor: null, simulated: false });
    }
  }
  return events.sort((a, b) => b.at.localeCompare(a.at));
}

export async function buildLiveSnapshot(inputs: LiveInputs): Promise<OperationsSnapshot> {
  const now = inputs.now ?? new Date();
  const portfolio = buildPortfolio(inputs.registryJson, inputs.metadataJson);
  const issues: SourceIssue[] = [...portfolio.issues];

  let release: Release | null = null;
  try {
    const set = parseReleaseSet(inputs.releaseSetJson) as ReleaseSet;
    release = { id: computeReleaseId(set), set, publishedAt: null, source: "local-checkout", releaseRunId: null, summary: "Release set atual do checkout (brightweb-release.json)." };
  } catch (error) {
    issues.push({ scope: "brightweb-release.json", message: errorMessage(error) });
  }

  const configured = portfolio.registryValid && portfolio.clients.length > 0 && inputs.github !== null;
  const snapshot: OperationsSnapshot = {
    mode: configured ? "live" : "unconfigured",
    generatedAt: now.toISOString(),
    owner: portfolio.owner,
    platformRepository: inputs.platformRepository,
    clients: portfolio.clients,
    installed: {},
    releases: release ? [release] : [],
    currentReleaseId: release?.id ?? null,
    deliveries: {},
    distributionRunIds: release ? { [release.id]: null } : {},
    activity: [],
    issues,
  };
  if (!configured || !release) return snapshot;

  if (inputs.platformRepository && inputs.github) {
    try {
      const runs = await inputs.github.distributionRuns(inputs.platformRepository);
      for (const r of runs) {
        snapshot.activity.push({ id: `dist-${r.id}`, at: r.createdAt, kind: "dispatch", clientId: null, releaseId: null, title: `Distribute Release ${r.conclusion ?? r.status}`, detail: `evento: ${r.event}`, href: r.url, actor: null, simulated: false });
      }
      const evidence = await inputs.github.retryEvidence(inputs.platformRepository, release.id, runs);
      if (evidence) {
        release.releaseRunId = evidence.releaseRunId;
        snapshot.distributionRunIds[release.id] = evidence.previousStatusRunId;
      }
    } catch (error) {
      issues.push({ scope: `github:${inputs.platformRepository}`, message: errorMessage(error) });
    }
  }

  const results = await Promise.all(portfolio.clients.map((client) => observeClient(client, release.id, inputs, issues)));
  for (const { delivery, installed } of results) {
    snapshot.deliveries[deliveryKey(release.id, delivery.clientId)] = delivery;
    snapshot.installed[delivery.clientId] = installed;
  }
  snapshot.activity = [...snapshot.activity, ...deriveActivity(snapshot)].sort((a, b) => b.at.localeCompare(a.at));
  return snapshot;
}
