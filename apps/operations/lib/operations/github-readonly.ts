// Read-only GitHub client for Operations. It exposes GET requests only, so a
// token handed to it can observe but never change anything, whatever its
// scopes. The token lives only in the Authorization header and is redacted
// from every error.
import { isSafePublicUrl } from "./portfolio";
import type { ChecksState, DeployState, InstalledModules, PullRequestRef, ReviewState } from "./types";

const REPOSITORY_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const WORKFLOW_RE = /^[A-Za-z0-9._-]+\.ya?ml$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const RELEASE_ID_RE = /^cba-[0-9A-Za-z.+-]+-[0-9a-f]{12}$/;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Links taken from API payloads are shown to operators: keep only real github.com pages. */
export function githubHtmlUrl(value: unknown): string | null {
  return typeof value === "string" && value.length <= 2048 && value.startsWith("https://github.com/") ? value : null;
}

export class GitHubReadError extends Error {
  status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = "GitHubReadError";
    this.status = status;
  }
}

function repoPath(repository: string) {
  if (!REPOSITORY_RE.test(repository)) throw new GitHubReadError(`invalid repository ${JSON.stringify(repository)}`, null);
  return repository.split("/").map(encodeURIComponent).join("/");
}

type WorkflowRun = {
  id: number;
  path: string;
  head_branch: string;
  repository: { full_name: string };
  head_repository: { full_name: string } | null;
  status: string;
  conclusion: string | null;
  created_at: string;
  event: string;
  html_url: string;
};

function trustedRun(run: WorkflowRun, repository: string, workflow: string) {
  return Number.isSafeInteger(run.id) && run.id > 0 && run.head_branch === "main"
    && run.path === `.github/workflows/${workflow}.yml`
    && run.repository?.full_name === repository && run.head_repository?.full_name === repository;
}

export type UpgradeRun = { id: number; url: string | null; status: string; conclusion: string | null; createdAt: string; title: string };

export function createReadOnlyGitHub({ token, fetchImpl = globalThis.fetch as FetchLike, apiUrl = "https://api.github.com" }: { token: string; fetchImpl?: FetchLike; apiUrl?: string }) {
  if (typeof token !== "string" || token.trim() === "") throw new GitHubReadError("a GitHub token is required", null);
  const base = apiUrl.replace(/\/+$/, "");
  const redact = (text: unknown) => String(text).split(token).join("***");

  async function get<T>(path: string, { allow404 = false }: { allow404?: boolean } = {}): Promise<T | null> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "brightweb-operations",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new GitHubReadError(`GET ${path} failed: ${redact(error instanceof Error ? error.message : error)}`, null);
    }
    if (response.status === 404 && allow404) return null;
    if (!response.ok) {
      // Never echo the body: it can contain request details.
      throw new GitHubReadError(`GET ${path} returned ${response.status}`, response.status);
    }
    return (await response.json()) as T;
  }

  async function successfulSteps(actions: string, id: string) {
    type Jobs = { jobs: { steps?: { name: string; conclusion: string }[] }[] };
    const response = await get<Jobs>(`${actions}/runs/${id}/jobs?filter=latest&per_page=100`);
    return (response?.jobs ?? []).flatMap((job) => job.steps ?? [])
      .filter((step) => step.conclusion === "success").map((step) => step.name);
  }

  async function hasArtifact(actions: string, id: string, name: string) {
    type Artifacts = { artifacts: { name: string; expired: boolean }[] };
    const result = await get<Artifacts>(`${actions}/runs/${id}/artifacts?name=${name}`);
    const matching = result?.artifacts.filter((artifact) => artifact.name === name && artifact.expired === false);
    return matching?.length === 1;
  }

  return {
    async findUpgradePullRequest(repository: string, releaseId: string, base: string): Promise<PullRequestRef | null> {
      if (!RELEASE_ID_RE.test(releaseId)) throw new GitHubReadError("invalid release id", null);
      const owner = repository.split("/")[0];
      const head = encodeURIComponent(`${owner}:bw-upgrade/${releaseId}`);
      const prs = await get<Array<Record<string, any>>>(`/repos/${repoPath(repository)}/pulls?state=all&head=${head}&base=${encodeURIComponent(base)}&per_page=5`);
      const pr = prs?.find((entry) => entry.base?.ref === base && entry.head?.repo?.full_name === repository);
      if (!pr) return null;
      return {
        number: pr.number,
        url: githubHtmlUrl(pr.html_url),
        title: pr.title,
        state: pr.merged_at ? "merged" : pr.state === "open" ? "open" : "closed",
        labels: Array.isArray(pr.labels) ? pr.labels.map((l: { name: string }) => l.name) : [],
        headSha: pr.head?.sha ?? null,
        mergeCommitSha: pr.merged_at ? pr.merge_commit_sha ?? null : null,
        mergedAt: pr.merged_at ?? null,
      };
    },

    async reviewState(repository: string, number: number): Promise<ReviewState> {
      if (!Number.isInteger(number) || number < 1) throw new GitHubReadError("invalid pull request number", null);
      const reviews = await get<Array<{ user?: { login?: string }; state: string }>>(`/repos/${repoPath(repository)}/pulls/${number}/reviews?per_page=100`);
      const latest = new Map<string, string>();
      for (const review of reviews ?? []) {
        if (review.state === "COMMENTED" || review.state === "PENDING") continue;
        latest.set(review.user?.login ?? "?", review.state);
      }
      const states = [...latest.values()];
      if (states.includes("CHANGES_REQUESTED")) return "changes-requested";
      if (states.includes("APPROVED")) return "approved";
      return "required";
    },

    async checksState(repository: string, sha: string): Promise<ChecksState> {
      if (!SHA_RE.test(sha)) throw new GitHubReadError("invalid commit sha", null);
      const [runs, status] = await Promise.all([
        get<{ total_count: number; check_runs: Array<{ status: string; conclusion: string | null }> }>(`/repos/${repoPath(repository)}/commits/${sha}/check-runs?per_page=100`),
        get<{ state: string; statuses: unknown[] }>(`/repos/${repoPath(repository)}/commits/${sha}/status`),
      ]);
      const checkRuns = runs?.check_runs ?? [];
      const hasStatuses = (status?.statuses?.length ?? 0) > 0;
      if (checkRuns.length === 0 && !hasStatuses) return "none";
      const failed = checkRuns.some((r) => r.status === "completed" && !["success", "neutral", "skipped"].includes(r.conclusion ?? ""))
        || (hasStatuses && (status?.state === "failure" || status?.state === "error"));
      if (failed) return "failed";
      if (runs && runs.total_count > checkRuns.length) return "unknown";
      const pending = checkRuns.some((r) => r.status !== "completed") || (hasStatuses && status?.state === "pending");
      return pending ? "pending" : "passed";
    },

    async productionDeployment(repository: string, sha: string, environment = "production"): Promise<{ state: DeployState; url: string | null }> {
      if (!SHA_RE.test(sha)) throw new GitHubReadError("invalid commit sha", null);
      const deployments = await get<Array<{ id: number }>>(
        `/repos/${repoPath(repository)}/deployments?sha=${sha}&environment=${encodeURIComponent(environment)}&per_page=5`,
      );
      const deployment = deployments?.[0];
      // No deployment record proves nothing either way: report unknown, not "not deployed".
      if (!deployment) return { state: "unknown", url: null };
      const statuses = await get<Array<{ state: string; environment_url?: string; target_url?: string }>>(
        `/repos/${repoPath(repository)}/deployments/${deployment.id}/statuses?per_page=1`,
      );
      const latest = statuses?.[0];
      // Deployment URLs are set by whoever can write deployment statuses on the client
      // repo; only public https hosts are shown.
      const rawUrl = latest?.environment_url || latest?.target_url || null;
      const url = isSafePublicUrl(rawUrl) ? rawUrl : null;
      if (!latest) return { state: "pending", url: null };
      if (latest.state === "success") return { state: "deployed", url };
      if (latest.state === "failure" || latest.state === "error") return { state: "failed", url };
      if (latest.state === "inactive") return { state: "unknown", url };
      return { state: "pending", url };
    },

    async findUpgradeRun(repository: string, workflow: string, distributionId: string): Promise<UpgradeRun | null> {
      if (!WORKFLOW_RE.test(workflow)) throw new GitHubReadError("invalid workflow", null);
      const data = await get<{ workflow_runs: Array<Record<string, any>> }>(
        `/repos/${repoPath(repository)}/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=30&event=workflow_dispatch`,
        { allow404: true },
      );
      const run = data?.workflow_runs?.find((r) => r.display_title === `bw-upgrade ${distributionId}`);
      if (!run) return null;
      return { id: run.id, url: githubHtmlUrl(run.html_url), status: run.status, conclusion: run.conclusion ?? null, createdAt: run.created_at, title: run.display_title };
    },

    async installedPackages(repository: string, appDirectory: string, ref: string): Promise<InstalledModules> {
      const dir = appDirectory === "." ? "" : `${appDirectory.split("/").map(encodeURIComponent).join("/")}/`;
      const file = await get<{ content?: string; encoding?: string }>(
        `/repos/${repoPath(repository)}/contents/${dir}package.json?ref=${encodeURIComponent(ref)}`,
        { allow404: true },
      );
      if (!file?.content || file.encoding !== "base64") return { status: "unknown", reason: "package.json não encontrado" };
      let manifest: Record<string, Record<string, string> | undefined>;
      try {
        manifest = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
      } catch {
        return { status: "unknown", reason: "package.json inválido" };
      }
      const deps = { ...(manifest.devDependencies ?? {}), ...(manifest.dependencies ?? {}) };
      const packages = Object.entries(deps)
        .filter(([name]) => name.startsWith("@brightweblabs/") || name === "create-bw-app")
        .map(([name, version]) => ({ name, version: typeof version === "string" ? version : null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { status: "known", packages, source: `${repository}@${ref}` };
    },

    async distributionRuns(platformRepository: string) {
      const data = await get<{ workflow_runs: WorkflowRun[] }>(
        `/repos/${repoPath(platformRepository)}/actions/workflows/distribute-release.yml/runs?per_page=10`,
        { allow404: true },
      );
      return (data?.workflow_runs ?? []).filter((run) =>
        trustedRun(run, platformRepository, "distribute-release") && ["workflow_dispatch", "workflow_run"].includes(run.event),
      ).map((r) => ({
        id: String(r.id),
        url: githubHtmlUrl(r.html_url),
        status: r.status,
        conclusion: r.conclusion,
        createdAt: r.created_at,
        event: r.event,
      }));
    },

    // Use the latest matching non-dry distribution. A newer unrelated run
    // or a plan cannot prove canary success for the selected release.
    async retryEvidence(repository: string, releaseId: string, runs: { id: string; status: string }[]) {
      const actions = `/repos/${repoPath(repository)}/actions`;
      const prefix = `Distributed ${releaseId} from `;
      for (const run of runs) {
        if (run.status !== "completed" || !/^[1-9]\d*$/.test(run.id)) continue;
        const steps = await successfulSteps(actions, run.id);
        const matches = steps.filter((name) => name.startsWith(prefix));
        if (matches.length === 0) continue;
        const releaseRunId = matches[0].slice(prefix.length);
        if (matches.length !== 1 || !/^[1-9]\d*$/.test(releaseRunId)) return null;
        const publication = await get<WorkflowRun>(`${actions}/runs/${releaseRunId}`);
        if (!publication || !trustedRun(publication, repository, "release") || publication.event !== "workflow_run"
          || publication.status !== "completed" || String(publication.id) !== releaseRunId) return null;
        const [published, hasPublication, hasStatus] = await Promise.all([
          successfulSteps(actions, releaseRunId),
          hasArtifact(actions, releaseRunId, "brightweb-publication"),
          hasArtifact(actions, run.id, "brightweb-distribution-status"),
        ]);
        if (!published.includes(`Published ${releaseId}`) || !hasPublication || !hasStatus) return null;
        return { releaseRunId, previousStatusRunId: run.id };
      }
      return null;
    },
  };
}

export type ReadOnlyGitHub = ReturnType<typeof createReadOnlyGitHub>;
