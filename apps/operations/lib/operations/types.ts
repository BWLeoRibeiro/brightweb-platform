// Domain model for BrightWeb Operations.
//
// A delivery is one release reaching one client. Its progress is tracked on
// separate axes on purpose: a successful run can be a no-op. Approval, merge, deployment and health are each
// observed independently, and an axis we cannot observe stays "unknown".

export type DataMode = "live" | "demo" | "unconfigured";

export type ClientRing = "canary" | "stable";
export type ClientKind = "platform-app" | "standalone-site";

/** Who decides whether an upgrade PR merges once its checks pass. */
export type MergePolicy = "automatic" | "manual";

export type PortfolioClient = {
  id: string;
  name: string;
  repository: string;
  kind: ClientKind;
  ring: ClientRing;
  batch: number | null;
  enabled: boolean;
  workflow: string;
  ref: string;
  appDirectory: string;
  /** From the registry. The client repository's BW_UPGRADE_AUTO_MERGE variable wins. */
  mergePolicy: MergePolicy;
  productionUrl: string | null;
  healthUrl: string | null;
  notes: string | null;
};

export type InstalledPackage = { name: string; version: string | null };

export type InstalledModules =
  | { status: "known"; packages: InstalledPackage[]; source: string }
  | { status: "unknown"; reason: string };

export type ReleaseSet = { contractVersion: 1; packages: Record<string, string> };

export type Release = {
  id: string;
  set: ReleaseSet;
  publishedAt: string | null;
  source: "local-checkout" | "github" | "demo";
  /** Release Packages run that published this set; needed for a Distribute Release rerun. */
  releaseRunId: string | null;
  summary: string | null;
};

// ---- Delivery axes -------------------------------------------------------

/** What the dispatcher recorded for this client (distribution status document). */
export type DispatchState =
  | "not-planned"
  | "planned"
  | "dispatched"
  | "succeeded"
  | "no-op"
  | "skipped"
  | "failed"
  | "halted"
  | "disabled"
  | "unsupported"
  | "unknown";

export type PullRequestState = "none" | "open" | "merged" | "closed" | "unknown";
export type ChecksState = "pending" | "passed" | "failed" | "none" | "unknown";
export type ReviewState = "not-required" | "required" | "approved" | "changes-requested" | "unknown";
export type DeployState = "not-deployed" | "pending" | "deployed" | "failed" | "unknown";
export type HealthState = "healthy" | "degraded" | "down" | "unknown";

export type PullRequestRef = {
  number: number;
  url: string | null;
  title: string;
  state: PullRequestState;
  labels: string[];
  headSha: string | null;
  mergeCommitSha: string | null;
  mergedAt: string | null;
};

export type Delivery = {
  clientId: string;
  releaseId: string;
  wave: string | null;
  dispatch: DispatchState;
  dispatchReason: string | null;
  runUrl: string | null;
  pullRequest: PullRequestRef | null;
  checks: ChecksState;
  review: ReviewState;
  deploy: DeployState;
  deploymentUrl: string | null;
  health: HealthState;
  healthCheckedAt: string | null;
  updatedAt: string | null;
};

export type ApprovalReason = {
  code:
    | "needs-review"
    | "breaking"
    | "migrations"
    | "authorization"
    | "destructive-held"
    | "manual-policy"
    | "changes-requested";
  label: string;
  /** Sensitive reasons can never be satisfied by auto-merge. */
  sensitive: boolean;
};

/** One headline for a delivery, derived from the axes; never stronger than the evidence. */
export type DeliveryStage =
  | "unknown"
  | "not-started"
  | "up-to-date"
  | "planned"
  | "in-progress"
  | "failed"
  | "halted"
  | "excluded"
  | "awaiting-review"
  | "checks-passed"
  | "merged"
  | "deployed"
  | "healthy"
  | "unhealthy";

export type RetryAssessment =
  | { eligible: false; reason: string }
  | {
      eligible: true;
      clients: string[];
      waves: { name: string; clients: string[] }[];
      blockedBy: null;
      note: string;
    };

export type ActivityEvent = {
  id: string;
  at: string;
  kind:
    | "release"
    | "dispatch"
    | "run"
    | "pull-request"
    | "review"
    | "merge"
    | "deploy"
    | "health"
    | "operator";
  clientId: string | null;
  releaseId: string | null;
  title: string;
  detail: string | null;
  href: string | null;
  actor: string | null;
  simulated: boolean;
};

export type SourceIssue = { scope: string; message: string };

export type OperationsSnapshot = {
  mode: DataMode;
  generatedAt: string;
  owner: string | null;
  platformRepository: string | null;
  clients: PortfolioClient[];
  installed: Record<string, InstalledModules>;
  releases: Release[];
  currentReleaseId: string | null;
  /** keyed by `${releaseId}::${clientId}` */
  deliveries: Record<string, Delivery>;
  /** Distribute Release run that produced the latest status, when known. */
  distributionRunIds: Record<string, string | null>;
  activity: ActivityEvent[];
  issues: SourceIssue[];
};

export const deliveryKey = (releaseId: string, clientId: string) => `${releaseId}::${clientId}`;
