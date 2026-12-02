// The hosting response schemas `infrawrench hosting` reads with: each covers
// the subset of a `@infrawrench/client-core` hosting type the text rendering
// reads, checked against that type by `wire` (a field renamed or retyped
// there breaks this build, not the output). Server enums decode with
// `knownOr` and tagged unions with `openUnion`, so a value a newer server
// added renders as its own word instead of failing the command: the server
// deploys ahead of the desktop release this CLI ships in.
import { Schema } from "effect";
import type {
  HostingConfigApplyResult,
  HostingDatabase,
  HostingDeployPlan,
  HostingDeployStepState,
  HostingDomain,
  HostingEnvironment,
  HostingLogLine,
  HostingLogPage,
  HostingPlacement,
  HostingPlacementOption,
  HostingProject,
  HostingProjectDetail,
  HostingProjectSummary,
  HostingRelease,
  HostingReleaseTarget,
  HostingRoute,
  HostingRouteCostsResponse,
  HostingService,
  HostingUsageResponse,
  HostingVariable,
} from "@infrawrench/client-core" with { "resolution-mode": "import" };
import { knownOr, openUnion, wire } from "../effect/wire";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const ReleaseStatus = knownOr([
  "building",
  "planned",
  "deploying",
  "live",
  "retained",
  "pruned",
  "failed",
  "cancelled",
]);
export type ReleaseStatus = typeof ReleaseStatus.Type;

export const DeployStep = knownOr([
  "build",
  "plan",
  "provision",
  "expand",
  "upload",
  "flip",
  "retain",
]);
export type DeployStep = typeof DeployStep.Type;

export const StepStatus = knownOr(["pending", "running", "done", "failed", "skipped"]);
export type StepStatus = typeof StepStatus.Type;

export const Runtime = knownOr(["workers", "vm", "static"]);
export const PlanChange = knownOr(["add", "change", "remove", "same"]);
export type PlanChange = typeof PlanChange.Type;

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

const KnownPlacement = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("infrawrench"),
    region: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("account"),
    accountId: Schema.String,
    pluginId: Schema.String,
    target: Schema.String,
    region: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
]);
export const Placement = wire<HostingPlacement>()(
  openUnion(KnownPlacement, "kind", ["infrawrench", "account"]),
);
export type Placement = typeof Placement.Type;

const KnownLocation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("metro"),
    metro: Schema.String,
    jurisdiction: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("area"),
    area: Schema.String,
    jurisdiction: Schema.NullOr(Schema.String),
  }),
]);
const Location = openUnion(KnownLocation, "kind", ["metro", "area"]);
export type Location = typeof Location.Type;

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export const Project = wire<HostingProject>()(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    slug: Schema.String,
    repository: Schema.NullOr(Schema.String),
    productionBranch: Schema.String,
  }),
);
export type Project = typeof Project.Type;

export const ProjectSummary = wire<HostingProjectSummary>()(
  Schema.Struct({
    project: Project,
    serviceCount: Schema.Finite,
    environmentCount: Schema.Finite,
    production: Schema.NullOr(
      Schema.Struct({
        environmentId: Schema.String,
        url: Schema.String,
        releaseStatus: Schema.NullOr(ReleaseStatus),
        releaseNumber: Schema.NullOr(Schema.Finite),
        liveAt: Schema.NullOr(Schema.String),
      }),
    ),
  }),
);
export type ProjectSummary = typeof ProjectSummary.Type;

export const ProjectSummaries = Schema.Array(ProjectSummary);

export const Environment = wire<HostingEnvironment>()(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    branch: Schema.NullOr(Schema.String),
    kind: knownOr(["production", "preview"]),
    location: Location,
    currentReleaseId: Schema.NullOr(Schema.String),
    url: Schema.String,
    skewWindowHours: Schema.Finite,
  }),
);
export type Environment = typeof Environment.Type;

export const Service = wire<HostingService>()(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    shape: knownOr(["request", "always-on", "worker", "cron", "static"]),
    placement: Placement,
    scaling: Schema.Struct({
      policy: knownOr(["fluid", "persistent"]),
      minInstances: Schema.Finite,
      maxInstances: Schema.Finite,
      targetConcurrency: Schema.Finite,
      memoryMb: Schema.Finite,
      cpus: Schema.Finite,
    }),
  }),
);
export type Service = typeof Service.Type;

export const Database = wire<HostingDatabase>()(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    kind: knownOr(["postgres", "mysql", "redis", "mongodb", "sqlite", "object-storage", "queue"]),
    source: knownOr(["provisioned", "provider", "attached"]),
    region: Schema.NullOr(Schema.String),
    status: knownOr(["creating", "ready", "failed", "deleting", "moving"]),
    statusMessage: Schema.NullOr(Schema.String),
  }),
);
export type Database = typeof Database.Type;

export const Domain = wire<HostingDomain>()(
  Schema.Struct({
    id: Schema.String,
    environmentId: Schema.String,
    hostname: Schema.String,
    kind: knownOr(["platform", "custom"]),
    status: knownOr(["pending", "active", "failed"]),
  }),
);
export type Domain = typeof Domain.Type;

const KnownVariableValue = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("plain"), value: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("secret"), set: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("database"),
    databaseId: Schema.String,
    output: Schema.String,
  }),
]);

export const Variable = wire<HostingVariable>()(
  Schema.Struct({
    id: Schema.String,
    environmentId: Schema.NullOr(Schema.String),
    serviceId: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: openUnion(KnownVariableValue, "kind", ["plain", "secret", "database"]),
  }),
);
export type Variable = typeof Variable.Type;

export const Route = wire<HostingRoute>()(
  Schema.Struct({
    id: Schema.String,
    environmentId: Schema.String,
    host: Schema.NullOr(Schema.String),
    path: Schema.String,
    methods: Schema.NullOr(Schema.Array(Schema.String)),
    targets: Schema.Array(
      Schema.Struct({ serviceId: Schema.String, placement: Placement, weight: Schema.Finite }),
    ),
    fallback: Schema.NullOr(Placement),
    order: Schema.Finite,
  }),
);
export type Route = typeof Route.Type;

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

export const Step = wire<HostingDeployStepState>()(
  Schema.Struct({
    step: DeployStep,
    status: StepStatus,
    startedAt: Schema.NullOr(Schema.String),
    finishedAt: Schema.NullOr(Schema.String),
    message: Schema.NullOr(Schema.String),
  }),
);
export type Step = typeof Step.Type;

export const Target = wire<HostingReleaseTarget>()(
  Schema.Struct({
    serviceName: Schema.String,
    placementKey: Schema.String,
    placement: Placement,
    runtime: Runtime,
    region: Schema.NullOr(Schema.String),
    version: Schema.NullOr(Schema.String),
    status: knownOr(["pending", "uploading", "healthy", "unhealthy", "pruned"]),
    message: Schema.NullOr(Schema.String),
  }),
);
export type Target = typeof Target.Type;

export const Plan = wire<HostingDeployPlan>()(
  Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        change: PlanChange,
        runtime: Runtime,
        placements: Schema.Array(Schema.String),
        detail: Schema.NullOr(Schema.String),
      }),
    ),
    routes: Schema.Array(
      Schema.Struct({
        routeKey: Schema.String,
        change: PlanChange,
        detail: Schema.NullOr(Schema.String),
      }),
    ),
    variables: Schema.Array(Schema.Struct({ name: Schema.String, change: PlanChange })),
    domains: Schema.Array(Schema.Struct({ hostname: Schema.String, change: PlanChange })),
    resources: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        pluginId: Schema.String,
        change: PlanChange,
        detail: Schema.NullOr(Schema.String),
      }),
    ),
    migrations: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        phase: knownOr(["expand", "contract"]),
        held: Schema.Boolean,
      }),
    ),
    location: Schema.NullOr(
      Schema.Struct({
        metro: Schema.Struct({ id: Schema.String, name: Schema.String }),
        jurisdiction: Schema.NullOr(Schema.String),
        placements: Schema.Array(
          Schema.Struct({
            placementKey: Schema.String,
            region: Schema.NullOr(Schema.String),
            regionLabel: Schema.NullOr(Schema.String),
            distanceKm: Schema.NullOr(Schema.Finite),
            reason: knownOr(["location", "override", "anchor", "none"]),
            refused: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    ),
    issues: Schema.Array(
      Schema.Struct({
        severity: knownOr(["info", "warning", "refusal"]),
        subject: Schema.String,
        message: Schema.String,
      }),
    ),
  }),
);
export type Plan = typeof Plan.Type;

export const Release = wire<HostingRelease>()(
  Schema.Struct({
    id: Schema.String,
    environmentId: Schema.String,
    number: Schema.Finite,
    status: ReleaseStatus,
    trigger: knownOr(["push", "manual", "rollback", "cli", "promote"]),
    commitSha: Schema.NullOr(Schema.String),
    commitMessage: Schema.NullOr(Schema.String),
    branch: Schema.NullOr(Schema.String),
    createdBy: Schema.NullOr(Schema.String),
    sourceReleaseId: Schema.NullOr(Schema.String),
    steps: Schema.Array(Step),
    targets: Schema.Array(Target),
    plan: Schema.NullOr(Plan),
    liveAt: Schema.NullOr(Schema.String),
    retainedUntil: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
  }),
);
export type Release = typeof Release.Type;

export const Releases = Schema.Array(Release);

export const ProjectDetail = wire<HostingProjectDetail>()(
  Schema.Struct({
    project: Project,
    services: Schema.Array(Service),
    environments: Schema.Array(Environment),
    routes: Schema.Array(Route),
    variables: Schema.Array(Variable),
    databases: Schema.Array(Database),
    domains: Schema.Array(Domain),
    latestReleases: Schema.Array(Release),
  }),
);
export type ProjectDetail = typeof ProjectDetail.Type;

// ---------------------------------------------------------------------------
// Everything else
// ---------------------------------------------------------------------------

export const PlacementOptions = wire<HostingPlacementOption[]>()(
  Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
);

export const RouteCosts = wire<HostingRouteCostsResponse>()(
  Schema.Struct({
    currency: Schema.String,
    routes: Schema.Array(
      Schema.Struct({
        routeId: Schema.String,
        placementKey: Schema.String,
        requests: Schema.Finite,
        p50Ms: Schema.NullOr(Schema.Finite),
        p95Ms: Schema.NullOr(Schema.Finite),
        monthlyCost: Schema.NullOr(Schema.Finite),
      }),
    ),
  }),
);
export type RouteCosts = typeof RouteCosts.Type;

export const LogLine = wire<HostingLogLine>()(
  Schema.Struct({
    at: Schema.String,
    serviceName: Schema.NullOr(Schema.String),
    level: knownOr(["debug", "info", "warn", "error"]),
    source: knownOr(["request", "app", "build", "deploy"]),
    message: Schema.String,
    request: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          method: Schema.String,
          path: Schema.String,
          status: Schema.Finite,
          durationMs: Schema.Finite,
        }),
      ),
    ),
  }),
);
export type LogLine = typeof LogLine.Type;

export const LogPage = wire<HostingLogPage>()(
  Schema.Struct({ lines: Schema.Array(LogLine), cursor: Schema.NullOr(Schema.String) }),
);

export const UsageMeter = knownOr([
  "requests",
  "cpu-ms",
  "memory-gb-seconds",
  "egress-bytes",
  "retained-releases",
  "database-storage-gb-hours",
]);
export type UsageMeter = typeof UsageMeter.Type;

export const Usage = wire<HostingUsageResponse>()(
  Schema.Struct({
    month: Schema.String,
    currency: Schema.String,
    meters: Schema.Array(
      Schema.Struct({
        meter: UsageMeter,
        quantity: Schema.Finite,
        included: Schema.Finite,
        amount: Schema.Finite,
      }),
    ),
  }),
);
export type Usage = typeof Usage.Type;

export const ConfigApplyResult = wire<HostingConfigApplyResult>()(
  Schema.Struct({
    problems: Schema.Array(Schema.Struct({ path: Schema.String, message: Schema.String })),
    applied: Schema.Boolean,
    summary: Schema.Array(Schema.String),
  }),
);
export type ConfigApplyResult = typeof ConfigApplyResult.Type;
