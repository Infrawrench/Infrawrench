/**
 * Infrawrench Hosting on a branch page: the environment a branch deploys to,
 * its URL, its newest release and that release's plan. Read from the app's
 * `hosting_*` tables; deploying, rolling back and promoting happen in the app
 * (`appUrl`), or by merging, which deploys production.
 *
 * The status lists repeat client-core's `hosting/types.ts`, as `ci.ts` repeats
 * its CI lists: a status added there is added here.
 */
import { Schema } from "effect";
import { IsoDateTime } from "./common";

export const DEPLOY_RELEASE_STATUSES = [
  "building",
  "planned",
  "deploying",
  "live",
  "retained",
  "pruned",
  "failed",
  "cancelled",
] as const;
export const DeployReleaseStatus = Schema.Literals(DEPLOY_RELEASE_STATUSES).annotate({
  identifier: "DeployReleaseStatus",
  description:
    "`building` and `planned`: before anything is uploaded. `deploying`: uploading beside the current release. `live`: serving. `retained`: replaced, still reachable for its skew window.",
});
export type DeployReleaseStatus = typeof DeployReleaseStatus.Type;

export const DEPLOY_STEP_STATUSES = ["pending", "running", "done", "failed", "skipped"] as const;
export const HostingDeployStepStatus = Schema.Literals(DEPLOY_STEP_STATUSES).annotate({
  identifier: "HostingDeployStepStatus",
});
export type HostingDeployStepStatus = typeof HostingDeployStepStatus.Type;

export const HostingDeployStep = Schema.Struct({
  step: Schema.String.annotate({
    description: "`build`, `plan`, `provision`, `expand`, `upload`, `flip` or `retain`.",
  }),
  label: Schema.String.annotate({ description: "The step in words, for display." }),
  status: HostingDeployStepStatus,
  message: Schema.NullOr(Schema.String),
}).annotate({ identifier: "HostingDeployStep" });
export type HostingDeployStep = typeof HostingDeployStep.Type;

export const BranchRelease = Schema.Struct({
  number: Schema.Int.annotate({ description: "1, 2, 3... per environment." }),
  status: DeployReleaseStatus,
  statusLabel: Schema.String,
  commitSha: Schema.NullOr(Schema.String),
  commitMessage: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  liveAt: Schema.NullOr(IsoDateTime),
  steps: Schema.Array(HostingDeployStep),
  planSummary: Schema.NullOr(Schema.String).annotate({
    description: "`2 services changed, 1 route added`, or null before the plan is made.",
  }),
  planLines: Schema.NullOr(Schema.Array(Schema.String)).annotate({
    description:
      "One line per change, refusals first. Null before the plan is made, and for a caller without `write` on the repository: a plan names services, routes, variables and resources, and a public repository is read by everyone.",
  }),
}).annotate({ identifier: "BranchRelease" });
export type BranchRelease = typeof BranchRelease.Type;

export const BranchDeployment = Schema.Struct({
  projectName: Schema.String,
  projectSlug: Schema.String,
  environmentName: Schema.String,
  environmentKind: Schema.Literals(["production", "preview"]),
  url: Schema.String.annotate({ description: "The environment's address." }),
  productionBranch: Schema.String.annotate({
    description: "The branch whose pushes deploy production; merging into it promotes.",
  }),
  release: Schema.NullOr(BranchRelease).annotate({
    description: "The environment's newest release, or null before its first.",
  }),
  appUrl: Schema.NullOr(Schema.String).annotate({
    description:
      "The project in the app, for a member of the organisation that owns the repository; null for anyone else.",
  }),
}).annotate({ identifier: "BranchDeployment" });
export type BranchDeployment = typeof BranchDeployment.Type;

export const BranchDeployments = Schema.Struct({
  deployments: Schema.Array(BranchDeployment),
}).annotate({ identifier: "BranchDeployments" });
export type BranchDeployments = typeof BranchDeployments.Type;
