/**
 * Hosting: the endpoint definitions.
 *
 * `/api/org/:orgId/hosting` manages projects, their services, environments,
 * routes, variables, databases and domains, and drives releases (deploy,
 * promote, roll back, canary). The wire shapes are client-core's hosting model
 * (`client-core/src/hosting/types.ts`) one for one, so every surface reads the
 * same thing.
 *
 * Permissions: reads `hosting:read`; configuration `hosting:write`; anything
 * that changes what an environment serves (deploy, roll back, canary, revoke
 * pins) `hosting:deploy`.
 *
 * `HostingIngestApi` (`/api/hosting-ingest`) is what our own router Worker,
 * its tail Worker and the VM fleet call back with: request usage, log lines
 * and instance reports. They authenticate with a shared bearer of their own
 * (`HOSTING_INGEST_TOKEN`), so it is left out of the published spec.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { RequiredPermission, Security, SuccessDescription } from "../http/annotations";
import { withApiDefaults } from "../http/api-defaults";
import { BadRequest, Conflict, Forbidden, NotFound } from "../http/errors";
import { OrgAuth } from "../http/middleware-tags";
import { IsoDateTime, OrgId, OrgParams, Uuid } from "../http/schemas/common";

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const Str = Schema.String;
const NullStr = Schema.NullOr(Schema.String);
const Int = Schema.Int;
const Num = Schema.Finite;

const HostingServiceShape = Schema.Literals([
  "request",
  "always-on",
  "worker",
  "cron",
  "static",
]).annotate({
  description:
    "`request`: serves HTTP and scales on requests. `always-on`: serves HTTP and never scales " +
    "to zero. `worker`: a background process with no route. `cron`: runs on `schedule`. " +
    "`static`: built assets only.",
});

const HostingScalingPolicy = Schema.Literals(["fluid", "persistent"]).annotate({
  description:
    "`fluid`: minimum 0, scales on concurrency, snapshot when idle, billed on active CPU plus " +
    "memory. `persistent`: always at least `minInstances`, billed on reserved size. Switching " +
    "needs no rebuild.",
});

const HostingRuntime = Schema.Literals(["workers", "vm", "static"]).annotate({
  description:
    "Which of our tiers runs a build, from what it produced: a Workers bundle runs on Workers, " +
    "assets alone are static, anything else is a VM.",
});

const HostingJurisdiction = Schema.Literals([
  "EU",
  "UK",
  "CH",
  "US",
  "CA",
  "AU",
  "JP",
  "SG",
  "IN",
  "BR",
]).annotate({ description: "A legal limit resolution never crosses." });

export const HostingLocationWire = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("metro"),
    metro: Str.annotate({ description: "A metro id from `GET /hosting/locations`." }),
    jurisdiction: Schema.NullOr(HostingJurisdiction),
  }),
  Schema.Struct({
    kind: Schema.Literal("area"),
    area: Str.annotate({ description: "An area id from `GET /hosting/locations`." }),
    jurisdiction: Schema.NullOr(HostingJurisdiction),
  }),
]).annotate({ identifier: "HostingLocation" });

export const HostingPlacementWire = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("infrawrench"),
    region: Schema.optionalKey(NullStr),
  }),
  Schema.Struct({
    kind: Schema.Literal("account"),
    accountId: Uuid,
    pluginId: Str,
    target: Str.annotate({ description: "The plugin's deploy target id, e.g. `lambda`." }),
    region: Schema.optionalKey(NullStr),
  }),
]).annotate({
  identifier: "HostingPlacement",
  description:
    "Where code runs: our compute, or a connected account's deploy target. The region follows " +
    "the environment's location unless `region` overrides it.",
});

const HostingScalingWire = Schema.Struct({
  policy: HostingScalingPolicy,
  minInstances: Int,
  maxInstances: Int,
  targetConcurrency: Int,
  memoryMb: Int,
  cpus: Num,
}).annotate({ identifier: "HostingScaling" });

const HostingBuildWire = Schema.Struct({
  path: Str,
  command: Schema.optionalKey(NullStr),
  outputDir: Schema.optionalKey(NullStr),
  dockerfile: Schema.optionalKey(NullStr),
  start: Schema.optionalKey(NullStr),
}).annotate({ identifier: "HostingBuildConfig" });

const HostingHealthCheckWire = Schema.Struct({
  path: Str,
  timeoutSeconds: Int,
}).annotate({ identifier: "HostingHealthCheck" });

export const HostingServiceWire = Schema.Struct({
  id: Uuid,
  projectId: Uuid,
  name: Str,
  shape: HostingServiceShape,
  build: HostingBuildWire,
  scaling: HostingScalingWire,
  port: Schema.NullOr(Int),
  healthCheck: Schema.NullOr(HostingHealthCheckWire),
  schedule: NullStr,
  placement: HostingPlacementWire,
  location: Schema.NullOr(HostingLocationWire),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingService" });

export const HostingProjectWire = Schema.Struct({
  id: Uuid,
  organizationId: Uuid,
  name: Str,
  slug: Str,
  repository: NullStr.annotate({ description: "The forge repository, `owner/name`." }),
  productionBranch: Str,
  canvas: Schema.Record(Str, Schema.Struct({ x: Num, y: Num })).annotate({
    description: "Node positions on the canvas, by node id.",
  }),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingProject" });

export const HostingEnvironmentWire = Schema.Struct({
  id: Uuid,
  projectId: Uuid,
  name: Str,
  branch: NullStr,
  kind: Schema.Literals(["production", "preview"]),
  location: HostingLocationWire,
  currentReleaseId: Schema.NullOr(Uuid),
  url: Str,
  skewWindowHours: Int,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingEnvironment" });

const HostingTargetLimitsWire = Schema.Struct({
  websockets: Schema.Boolean,
  streaming: Schema.Boolean,
  maxRequestBodyBytes: Schema.NullOr(Int),
  maxDurationSeconds: Schema.NullOr(Int),
}).annotate({ identifier: "HostingTargetLimits" });

const HostingRouteTargetWire = Schema.Struct({
  serviceId: Uuid,
  placement: HostingPlacementWire,
  weight: Int.annotate({ description: "0-100; the router normalises across targets." }),
}).annotate({ identifier: "HostingRouteTarget" });

export const HostingRouteWire = Schema.Struct({
  id: Uuid,
  environmentId: Uuid,
  host: NullStr,
  path: Str.annotate({ description: "`/api/*`, `/exact`, `/*`. The most specific match wins." }),
  methods: Schema.NullOr(Schema.Array(Str)),
  targets: Schema.Array(HostingRouteTargetWire),
  fallback: Schema.NullOr(HostingPlacementWire).annotate({
    description: "Tried on timeout or 5xx, for safe methods only.",
  }),
  order: Int,
  requirements: Schema.NullOr(HostingTargetLimitsWire).annotate({
    description:
      "What the route needs (WebSockets, streaming, body size, duration), checked against " +
      "each target's declared limits before anything deploys.",
  }),
}).annotate({ identifier: "HostingRoute" });

const HostingVariableValueWire = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("plain"), value: Str }),
  Schema.Struct({
    kind: Schema.Literal("secret"),
    set: Schema.Boolean.annotate({ description: "Secrets are write-only." }),
  }),
  Schema.Struct({ kind: Schema.Literal("database"), databaseId: Uuid, output: Str }),
]).annotate({ identifier: "HostingVariableValue" });

export const HostingVariableWire = Schema.Struct({
  id: Uuid,
  projectId: Uuid,
  environmentId: Schema.NullOr(Uuid),
  serviceId: Schema.NullOr(Uuid),
  name: Str,
  value: HostingVariableValueWire,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingVariable" });

const HostingDatabaseKind = Schema.Literals([
  "postgres",
  "mysql",
  "redis",
  "mongodb",
  "sqlite",
  "object-storage",
  "queue",
]);
const HostingDatabaseSource = Schema.Literals(["provisioned", "provider", "attached"]).annotate({
  description:
    "`provisioned`: created under our credentials and billed through us. `provider`: created " +
    "in a connected account with the plugin's own form. `attached`: an existing one, recorded " +
    "and never changed.",
});
const HostingPreviewStrategy = Schema.Literals(["branch", "empty", "shared"]);

export const HostingDatabaseWire = Schema.Struct({
  id: Uuid,
  projectId: Uuid,
  name: Str,
  kind: HostingDatabaseKind,
  source: HostingDatabaseSource,
  pluginId: Str,
  accountId: Schema.NullOr(Uuid),
  resourceTypeId: Str,
  resourceId: NullStr,
  region: NullStr,
  previewStrategy: HostingPreviewStrategy,
  status: Schema.Literals(["creating", "ready", "failed", "deleting", "moving"]),
  statusMessage: NullStr,
  createdAt: IsoDateTime,
}).annotate({ identifier: "HostingDatabase" });

export const HostingDomainWire = Schema.Struct({
  id: Uuid,
  environmentId: Uuid,
  hostname: Str,
  kind: Schema.Literals(["platform", "custom"]),
  status: Schema.Literals(["pending", "active", "failed"]),
  verification: Schema.Array(Schema.Struct({ type: Str, name: Str, value: Str })),
  createdAt: IsoDateTime,
}).annotate({ identifier: "HostingDomain" });

const HostingPlanChange = Schema.Literals(["add", "change", "remove", "same"]);

const HostingResolvedPlacementWire = Schema.Struct({
  placementKey: Str,
  region: NullStr,
  regionLabel: NullStr,
  distanceKm: Schema.NullOr(Num),
  reason: Schema.Literals(["location", "override", "anchor", "none"]),
  refused: NullStr,
}).annotate({ identifier: "HostingResolvedPlacement" });

const HostingMetroWire = Schema.Struct({
  id: Str,
  name: Str,
  country: Str,
  lat: Num,
  lon: Num,
}).annotate({ identifier: "HostingMetro" });

export const HostingLocationResolutionWire = Schema.Struct({
  metro: HostingMetroWire,
  anchorReason: Schema.Literals(["metro", "stateful", "default"]),
  jurisdiction: Schema.NullOr(HostingJurisdiction),
  placements: Schema.Array(HostingResolvedPlacementWire),
}).annotate({ identifier: "HostingLocationResolution" });

const HostingPlanIssueWire = Schema.Struct({
  severity: Schema.Literals(["info", "warning", "refusal"]),
  subject: Str,
  message: Str,
}).annotate({ identifier: "HostingPlanIssue" });

export const HostingDeployPlanWire = Schema.Struct({
  services: Schema.Array(
    Schema.Struct({
      serviceId: Uuid,
      name: Str,
      change: HostingPlanChange,
      runtime: HostingRuntime,
      placements: Schema.Array(Str),
      detail: NullStr,
    }),
  ),
  routes: Schema.Array(
    Schema.Struct({ routeKey: Str, change: HostingPlanChange, detail: NullStr }),
  ),
  variables: Schema.Array(Schema.Struct({ name: Str, change: HostingPlanChange })),
  domains: Schema.Array(Schema.Struct({ hostname: Str, change: HostingPlanChange })),
  resources: Schema.Array(
    Schema.Struct({ name: Str, pluginId: Str, change: HostingPlanChange, detail: NullStr }),
  ),
  migrations: Schema.Array(
    Schema.Struct({
      name: Str,
      phase: Schema.Literals(["expand", "contract"]),
      held: Schema.Boolean.annotate({
        description: "A contract step held until older releases' skew window closes.",
      }),
    }),
  ),
  location: Schema.NullOr(HostingLocationResolutionWire),
  issues: Schema.Array(HostingPlanIssueWire),
}).annotate({ identifier: "HostingDeployPlan" });

const HostingDeployStepWire = Schema.Struct({
  step: Schema.Literals(["build", "plan", "provision", "expand", "upload", "flip", "retain"]),
  status: Schema.Literals(["pending", "running", "done", "failed", "skipped"]),
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  message: NullStr,
}).annotate({ identifier: "HostingDeployStepState" });

const HostingReleaseTargetWire = Schema.Struct({
  serviceId: Uuid,
  serviceName: Str,
  placementKey: Str,
  placement: HostingPlacementWire,
  runtime: HostingRuntime,
  region: NullStr,
  version: NullStr,
  status: Schema.Literals(["pending", "uploading", "healthy", "unhealthy", "pruned"]),
  message: NullStr,
}).annotate({ identifier: "HostingReleaseTarget" });

const HostingReleaseStatus = Schema.Literals([
  "building",
  "planned",
  "deploying",
  "live",
  "retained",
  "pruned",
  "failed",
  "cancelled",
]);

export const HostingReleaseWire = Schema.Struct({
  id: Uuid,
  environmentId: Uuid,
  number: Int,
  status: HostingReleaseStatus,
  trigger: Schema.Literals(["push", "manual", "rollback", "cli", "promote"]),
  commitSha: NullStr,
  commitMessage: NullStr,
  branch: NullStr,
  createdBy: NullStr,
  sourceReleaseId: Schema.NullOr(Uuid),
  steps: Schema.Array(HostingDeployStepWire),
  targets: Schema.Array(HostingReleaseTargetWire),
  plan: Schema.NullOr(HostingDeployPlanWire),
  routeTable: Schema.NullOr(Schema.Unknown).annotate({
    description: "The compiled route table the router reads for this release.",
  }),
  variables: Schema.Array(
    Schema.Struct({ name: Str, serviceId: Schema.NullOr(Uuid), ref: Str }).annotate({
      description: "Names and references only; never a secret value.",
    }),
  ),
  liveAt: Schema.NullOr(IsoDateTime),
  retainedUntil: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingRelease" });

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const HostingProjectSummary = Schema.Struct({
  project: HostingProjectWire,
  serviceCount: Int,
  environmentCount: Int,
  production: Schema.NullOr(
    Schema.Struct({
      environmentId: Uuid,
      url: Str,
      releaseStatus: Schema.NullOr(HostingReleaseStatus),
      releaseNumber: Schema.NullOr(Int),
      liveAt: Schema.NullOr(IsoDateTime),
    }),
  ),
}).annotate({ identifier: "HostingProjectSummary" });

export const HostingProjectList = Schema.Struct({
  projects: Schema.Array(HostingProjectSummary),
}).annotate({ identifier: "HostingProjectList" });

export const HostingProjectDetail = Schema.Struct({
  project: HostingProjectWire,
  services: Schema.Array(HostingServiceWire),
  environments: Schema.Array(HostingEnvironmentWire),
  routes: Schema.Array(HostingRouteWire),
  variables: Schema.Array(HostingVariableWire),
  databases: Schema.Array(HostingDatabaseWire),
  domains: Schema.Array(HostingDomainWire),
  /** The newest release of each environment. */
  latestReleases: Schema.Array(HostingReleaseWire),
}).annotate({ identifier: "HostingProjectDetail" });

export const HostingReleaseList = Schema.Struct({
  releases: Schema.Array(HostingReleaseWire),
}).annotate({ identifier: "HostingReleaseList" });

const HostingLogLineWire = Schema.Struct({
  at: IsoDateTime,
  releaseId: Schema.NullOr(Uuid),
  serviceName: NullStr,
  placementKey: NullStr,
  level: Schema.Literals(["debug", "info", "warn", "error"]),
  source: Schema.Literals(["request", "app", "build", "deploy"]),
  message: Str,
  request: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        method: Str,
        path: Str,
        status: Int,
        durationMs: Num,
        traceId: NullStr,
      }),
    ),
  ),
}).annotate({ identifier: "HostingLogLine" });

export const HostingLogPage = Schema.Struct({
  lines: Schema.Array(HostingLogLineWire),
  /** Pass as `after` to read what arrived since. */
  cursor: NullStr,
}).annotate({ identifier: "HostingLogPage" });

const HostingSeriesPoint = Schema.Struct({ at: IsoDateTime, value: Num });

export const HostingMetrics = Schema.Struct({
  window: Schema.Literals(["1h", "24h", "7d", "30d"]),
  services: Schema.Array(
    Schema.Struct({
      serviceId: Uuid,
      name: Str,
      requests: Schema.Array(HostingSeriesPoint),
      errors: Schema.Array(HostingSeriesPoint),
      p95Ms: Schema.Array(HostingSeriesPoint),
      cpuMs: Schema.Array(HostingSeriesPoint),
      memoryMb: Schema.Array(HostingSeriesPoint),
      instances: Schema.Array(HostingSeriesPoint),
    }),
  ),
}).annotate({ identifier: "HostingMetrics" });

export const HostingRouteCosts = Schema.Struct({
  currency: Str,
  routes: Schema.Array(
    Schema.Struct({
      routeId: Uuid,
      placementKey: Str,
      requests: Int,
      p50Ms: Schema.NullOr(Num),
      p95Ms: Schema.NullOr(Num),
      monthlyCost: Schema.NullOr(Num),
      alternatives: Schema.Array(
        Schema.Struct({ placementKey: Str, monthlyCost: Schema.NullOr(Num) }),
      ),
    }),
  ),
}).annotate({ identifier: "HostingRouteCosts" });

const HostingAreaWire = Schema.Struct({
  id: Str,
  name: Str,
  metros: Schema.Array(Str),
  defaultAnchor: Str,
  suggestedJurisdiction: Schema.NullOr(HostingJurisdiction),
}).annotate({ identifier: "HostingArea" });

export const HostingLocations = Schema.Struct({
  metros: Schema.Array(HostingMetroWire),
  areas: Schema.Array(HostingAreaWire),
  jurisdictions: Schema.Array(HostingJurisdiction),
}).annotate({ identifier: "HostingLocations" });

const HostingRegionWire = Schema.Struct({
  id: Str,
  label: Str,
  country: NullStr,
  lat: Schema.NullOr(Num),
  lon: Schema.NullOr(Num),
  /** From the environment's location, when one was given. */
  distanceKm: Schema.NullOr(Num),
}).annotate({ identifier: "HostingRegion" });

export const HostingPlacementOptions = Schema.Struct({
  placements: Schema.Array(
    Schema.Struct({
      placement: HostingPlacementWire,
      key: Str,
      label: Str.annotate({ description: "`Infrawrench`, or the account's name and target." }),
      pluginId: NullStr,
      accountName: NullStr,
      targetLabel: NullStr,
      accepts: Schema.Array(Str),
      limits: HostingTargetLimitsWire,
      regions: Schema.Array(HostingRegionWire),
      memoryOptionsMb: Schema.Array(Int),
    }),
  ),
}).annotate({ identifier: "HostingPlacementOptions" });

export const HostingDatabaseOptions = Schema.Struct({
  options: Schema.Array(
    Schema.Struct({
      kind: HostingDatabaseKind,
      pluginId: Str,
      pluginName: Str,
      resourceTypeId: Str,
      resourceTypeName: Str,
      /** Sources this plugin offers for this kind: `provisioned` only where we hold credentials. */
      sources: Schema.Array(HostingDatabaseSource),
      /** Connected accounts of this plugin, for `provider` and `attached`. */
      accounts: Schema.Array(Schema.Struct({ id: Uuid, name: Str })),
      branches: Schema.Boolean.annotate({ description: "The engine branches per preview." }),
    }),
  ),
}).annotate({ identifier: "HostingDatabaseOptions" });

export const HostingUsage = Schema.Struct({
  month: Str.annotate({ description: "`YYYY-MM`." }),
  currency: Str,
  meters: Schema.Array(
    Schema.Struct({
      meter: Schema.Literals([
        "requests",
        "cpu-ms",
        "memory-gb-seconds",
        "egress-bytes",
        "retained-releases",
        "database-storage-gb-hours",
      ]),
      quantity: Num,
      included: Num,
      amount: Num,
    }),
  ),
  limits: Schema.Struct({
    maxProjects: Int,
    maxServicesPerProject: Int,
    maxPreviewEnvironments: Int,
    maxCustomDomains: Int,
    persistentAllowed: Schema.Boolean,
    workerCpuMs: Int,
    workerSubrequests: Int,
    maxRetainedReleases: Int,
    maxSkewWindowHours: Int,
    maxProvisionedDatabases: Int,
  }),
}).annotate({ identifier: "HostingUsage" });

export const HostingAppConfigDocument = Schema.Struct({
  yaml: Str.annotate({ description: "`.infrawrench/app.yml` for the project as it stands." }),
}).annotate({ identifier: "HostingAppConfigDocument" });

export const HostingConfigApplyResult = Schema.Struct({
  problems: Schema.Array(Schema.Struct({ path: Str, message: Str })),
  /** False for a dry run or when there were problems. */
  applied: Schema.Boolean,
  summary: Schema.Array(Str).annotate({ description: "One line per change, in order." }),
}).annotate({ identifier: "HostingConfigApplyResult" });

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const Slug = Str.annotate({
  description: "Lowercase letters, digits and dashes, 1-40 characters.",
  examples: ["shop"],
});

export const HostingProjectCreate = Schema.Struct({
  name: Str,
  slug: Schema.optionalKey(Slug),
  repository: Schema.optionalKey(NullStr),
  productionBranch: Schema.optionalKey(Str),
  location: HostingLocationWire,
}).annotate({ identifier: "HostingProjectCreate" });

export const HostingProjectUpdate = Schema.Struct({
  name: Schema.optionalKey(Str),
  repository: Schema.optionalKey(NullStr),
  productionBranch: Schema.optionalKey(Str),
  canvas: Schema.optionalKey(Schema.Record(Str, Schema.Struct({ x: Num, y: Num }))),
}).annotate({ identifier: "HostingProjectUpdate" });

export const HostingServiceInput = Schema.Struct({
  name: Schema.optionalKey(Slug),
  shape: Schema.optionalKey(HostingServiceShape),
  build: Schema.optionalKey(HostingBuildWire),
  scaling: Schema.optionalKey(HostingScalingWire),
  port: Schema.optionalKey(Schema.NullOr(Int)),
  healthCheck: Schema.optionalKey(Schema.NullOr(HostingHealthCheckWire)),
  schedule: Schema.optionalKey(NullStr),
  placement: Schema.optionalKey(HostingPlacementWire),
  location: Schema.optionalKey(Schema.NullOr(HostingLocationWire)),
}).annotate({ identifier: "HostingServiceInput" });

export const HostingEnvironmentCreate = Schema.Struct({
  name: Str,
  branch: Schema.optionalKey(NullStr),
  location: Schema.optionalKey(HostingLocationWire),
}).annotate({ identifier: "HostingEnvironmentCreate" });

export const HostingEnvironmentUpdate = Schema.Struct({
  location: Schema.optionalKey(HostingLocationWire),
  skewWindowHours: Schema.optionalKey(Int),
}).annotate({ identifier: "HostingEnvironmentUpdate" });

export const HostingRoutesReplace = Schema.Struct({
  routes: Schema.Array(
    Schema.Struct({
      host: Schema.optionalKey(NullStr),
      path: Str,
      methods: Schema.optionalKey(Schema.NullOr(Schema.Array(Str))),
      targets: Schema.Array(HostingRouteTargetWire),
      fallback: Schema.optionalKey(Schema.NullOr(HostingPlacementWire)),
      requirements: Schema.optionalKey(Schema.NullOr(HostingTargetLimitsWire)),
    }),
  ),
}).annotate({ identifier: "HostingRoutesReplace" });

export const HostingVariableUpsert = Schema.Struct({
  name: Str.annotate({ description: "`[A-Z_][A-Z0-9_]*`." }),
  environmentId: Schema.optionalKey(Schema.NullOr(Uuid)),
  serviceId: Schema.optionalKey(Schema.NullOr(Uuid)),
  value: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("plain"), value: Str }),
    Schema.Struct({ kind: Schema.Literal("secret"), value: Str }),
    Schema.Struct({ kind: Schema.Literal("database"), databaseId: Uuid, output: Str }),
  ]),
}).annotate({ identifier: "HostingVariableUpsert" });

export const HostingDatabaseCreate = Schema.Struct({
  name: Slug,
  kind: HostingDatabaseKind,
  source: HostingDatabaseSource,
  pluginId: Str,
  resourceTypeId: Str,
  accountId: Schema.optionalKey(Schema.NullOr(Uuid)),
  /** `attached`: the existing resource's id, from the picker. */
  resourceId: Schema.optionalKey(NullStr),
  /** `provider`: the plugin's create form values (region filled from the location). */
  fields: Schema.optionalKey(Schema.Record(Str, Schema.Unknown)),
  previewStrategy: Schema.optionalKey(HostingPreviewStrategy),
  /** The variable services get, default `DATABASE_URL` (or the kind's usual name). */
  variableName: Schema.optionalKey(Str),
}).annotate({ identifier: "HostingDatabaseCreate" });

export const HostingDatabaseUpdate = Schema.Struct({
  name: Schema.optionalKey(Slug),
  previewStrategy: Schema.optionalKey(HostingPreviewStrategy),
}).annotate({ identifier: "HostingDatabaseUpdate" });

export const HostingDatabaseMove = Schema.Struct({
  accountId: Uuid.annotate({ description: "The team's connected account to move it into." }),
}).annotate({ identifier: "HostingDatabaseMove" });

export const HostingDomainCreate = Schema.Struct({
  hostname: Str,
}).annotate({ identifier: "HostingDomainCreate" });

export const HostingDeployRequest = Schema.Struct({
  commitSha: Schema.optionalKey(NullStr),
  /** Stop at `planned` and wait for `POST /releases/:id/apply`. */
  planOnly: Schema.optionalKey(Schema.Boolean),
  /** End every pin to older releases at once (a security fix). */
  revokePins: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "HostingDeployRequest" });

export const HostingCanaryRequest = Schema.Struct({
  releaseId: Uuid,
  weight: Int.annotate({ description: "Percent of new sessions to send to `releaseId`, 0-100." }),
}).annotate({ identifier: "HostingCanaryRequest" });

export const HostingConfigApply = Schema.Struct({
  yaml: Str,
  dryRun: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "HostingConfigApply" });

export const HostingResolveLocation = Schema.Struct({
  location: HostingLocationWire,
}).annotate({ identifier: "HostingResolveLocation" });

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

const ProjectParams = { orgId: OrgId, projectId: Uuid } as const;
const ServiceParams = { orgId: OrgId, projectId: Uuid, serviceId: Uuid } as const;
const EnvParams = { orgId: OrgId, projectId: Uuid, environmentId: Uuid } as const;
const DomainParams = { ...EnvParams, domainId: Uuid } as const;
const VariableParams = { orgId: OrgId, projectId: Uuid, variableId: Uuid } as const;
const DatabaseParams = { orgId: OrgId, projectId: Uuid, databaseId: Uuid } as const;
const ReleaseParams = { orgId: OrgId, projectId: Uuid, releaseId: Uuid } as const;

const read = "hosting:read" as const;
const write = "hosting:write" as const;
const deploy = "hosting:deploy" as const;
const errs = [BadRequest, NotFound, Conflict] as const;

export class HostingGroup extends HttpApiGroup.make("hosting")
  .add(
    HttpApiEndpoint.get("locations", "/locations", { params: OrgParams, success: HostingLocations })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "List hosting locations")
      .annotate(
        OpenApi.Description,
        "The metros and areas an environment's location can name, and the jurisdictions it can " +
          "carry. A published dataset keyed by geography.",
      )
      .annotate(SuccessDescription, "Metros, areas and jurisdictions"),
    HttpApiEndpoint.get("placements", "/placements", {
      params: OrgParams,
      query: {
        location: Schema.optionalKey(
          Str.annotate({ description: "A metro or area id to measure region distances from." }),
        ),
      },
      success: HostingPlacementOptions,
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "List where services can run")
      .annotate(
        OpenApi.Description,
        "Infrawrench, plus every connected account whose plugin declares a deploy target, with " +
          "each target's limits and its regions (and their distance from `location`).",
      )
      .annotate(SuccessDescription, "Placements"),
    HttpApiEndpoint.get("usage", "/usage", {
      params: OrgParams,
      query: { month: Schema.optionalKey(Str) },
      success: HostingUsage,
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Read hosting usage and limits")
      .annotate(SuccessDescription, "Metered usage this month and the plan's limits"),
    HttpApiEndpoint.get("listProjects", "/projects", {
      params: OrgParams,
      success: HostingProjectList,
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "List hosting projects")
      .annotate(SuccessDescription, "Projects with their production status"),
    HttpApiEndpoint.post("createProject", "/projects", {
      params: OrgParams,
      payload: HostingProjectCreate,
      success: HostingProjectDetail.pipe(HttpApiSchema.status(201)),
      error: [BadRequest, Conflict, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Create a hosting project")
      .annotate(
        OpenApi.Description,
        "Creates the project and its production environment. Linking a forge repository makes " +
          "every push deploy its branch's environment. Audit-logged.",
      )
      .annotate(SuccessDescription, "The new project"),
    HttpApiEndpoint.get("getProject", "/projects/:projectId", {
      params: ProjectParams,
      success: HostingProjectDetail,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Read a hosting project")
      .annotate(
        OpenApi.Description,
        "Everything the canvas draws: services, environments, routes, variables (secrets " +
          "masked), databases, domains and each environment's newest release.",
      )
      .annotate(SuccessDescription, "The project"),
    HttpApiEndpoint.patch("updateProject", "/projects/:projectId", {
      params: ProjectParams,
      payload: HostingProjectUpdate,
      success: HostingProjectWire,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Update a hosting project")
      .annotate(SuccessDescription, "The project"),
    HttpApiEndpoint.delete("deleteProject", "/projects/:projectId", {
      params: ProjectParams,
      success: HttpApiSchema.NoContent,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Delete a hosting project")
      .annotate(
        OpenApi.Description,
        "Stops serving every environment, tears down what it deployed and releases what it " +
          "provisioned (keeping a final backup of each database we provisioned). Databases in " +
          "the team's accounts are detached, never deleted. Audit-logged.",
      )
      .annotate(SuccessDescription, "Deleted"),
    HttpApiEndpoint.get("exportConfig", "/projects/:projectId/config", {
      params: ProjectParams,
      success: HostingAppConfigDocument,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Export the project as app.yml")
      .annotate(SuccessDescription, "The YAML document"),
    HttpApiEndpoint.post("applyConfig", "/projects/:projectId/config", {
      params: ProjectParams,
      payload: HostingConfigApply,
      success: HostingConfigApplyResult,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Apply an app.yml to the project")
      .annotate(
        OpenApi.Description,
        "Creates, updates and removes services, routes and databases to match the document. " +
          "`dryRun` reports what would change. Takes effect on the next deploy.",
      )
      .annotate(SuccessDescription, "Problems, or what changed"),
    HttpApiEndpoint.post("createService", "/projects/:projectId/services", {
      params: ProjectParams,
      payload: HostingServiceInput,
      success: HostingServiceWire.pipe(HttpApiSchema.status(201)),
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Add a service")
      .annotate(SuccessDescription, "The service"),
    HttpApiEndpoint.patch("updateService", "/projects/:projectId/services/:serviceId", {
      params: ServiceParams,
      payload: HostingServiceInput,
      success: HostingServiceWire,
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Update a service")
      .annotate(
        OpenApi.Description,
        "Shape, build, scaling, placement and location. Takes effect on the next deploy; a " +
          "scaling policy change needs no rebuild.",
      )
      .annotate(SuccessDescription, "The service"),
    HttpApiEndpoint.delete("deleteService", "/projects/:projectId/services/:serviceId", {
      params: ServiceParams,
      success: HttpApiSchema.NoContent,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Remove a service")
      .annotate(
        OpenApi.Description,
        "Refused while a route still points at it. Its deployments are removed by the next deploy.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("createEnvironment", "/projects/:projectId/environments", {
      params: ProjectParams,
      payload: HostingEnvironmentCreate,
      success: HostingEnvironmentWire.pipe(HttpApiSchema.status(201)),
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Add an environment")
      .annotate(
        OpenApi.Description,
        "A preview environment, usually for a branch; pushes to the branch deploy it. The " +
          "location defaults to production's.",
      )
      .annotate(SuccessDescription, "The environment"),
    HttpApiEndpoint.patch("updateEnvironment", "/projects/:projectId/environments/:environmentId", {
      params: EnvParams,
      payload: HostingEnvironmentUpdate,
      success: HostingEnvironmentWire,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Update an environment")
      .annotate(
        OpenApi.Description,
        "A location change is a deploy like any other: the next plan lists what moves, and " +
          "stateful pieces stay where they are.",
      )
      .annotate(SuccessDescription, "The environment"),
    HttpApiEndpoint.delete(
      "deleteEnvironment",
      "/projects/:projectId/environments/:environmentId",
      { params: EnvParams, success: HttpApiSchema.NoContent, error: errs },
    )
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Delete a preview environment")
      .annotate(
        OpenApi.Description,
        "Stops serving it and tears down its deployments and preview database branches. " +
          "Production cannot be deleted on its own.",
      )
      .annotate(SuccessDescription, "Deleted"),
    HttpApiEndpoint.post(
      "resolveLocation",
      "/projects/:projectId/environments/:environmentId/resolve-location",
      {
        params: EnvParams,
        payload: HostingResolveLocation,
        success: HostingLocationResolutionWire,
        error: errs,
      },
    )
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Preview where a location resolves")
      .annotate(
        OpenApi.Description,
        "Which region every placement and stateful resource of the environment would land in, " +
          "and why. Changes nothing.",
      )
      .annotate(SuccessDescription, "The resolution"),
    HttpApiEndpoint.put(
      "replaceRoutes",
      "/projects/:projectId/environments/:environmentId/routes",
      {
        params: EnvParams,
        payload: HostingRoutesReplace,
        success: Schema.Struct({ routes: Schema.Array(HostingRouteWire) }),
        error: errs,
      },
    )
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Replace an environment's routes")
      .annotate(
        OpenApi.Description,
        "The whole route table, validated against each placement's declared limits " +
          "(WebSockets, body size, duration, streaming). Served from the next deploy.",
      )
      .annotate(SuccessDescription, "The routes"),
    HttpApiEndpoint.post("upsertVariable", "/projects/:projectId/variables", {
      params: ProjectParams,
      payload: HostingVariableUpsert,
      success: HostingVariableWire,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Set a variable")
      .annotate(
        OpenApi.Description,
        "By name, environment and service. A secret is stored sealed and never returned; a " +
          "database reference resolves at each release, so a credential reroll reaches every " +
          "service in the next one.",
      )
      .annotate(SuccessDescription, "The variable"),
    HttpApiEndpoint.delete("deleteVariable", "/projects/:projectId/variables/:variableId", {
      params: VariableParams,
      success: HttpApiSchema.NoContent,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Remove a variable")
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.get("databaseOptions", "/projects/:projectId/database-options", {
      params: ProjectParams,
      success: HostingDatabaseOptions,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "List what a database node can be")
      .annotate(
        OpenApi.Description,
        "Every plugin whose resource type is a managed database, cache, queue or bucket, with " +
          "the sources it offers and the connected accounts that can hold one.",
      )
      .annotate(SuccessDescription, "Options"),
    HttpApiEndpoint.post("createDatabase", "/projects/:projectId/databases", {
      params: ProjectParams,
      payload: HostingDatabaseCreate,
      success: HostingDatabaseWire.pipe(HttpApiSchema.status(201)),
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Add a database")
      .annotate(
        OpenApi.Description,
        "Provisioned by us, created in a connected account with its plugin, or attached. Adds " +
          "a connection variable referencing it. Audit-logged.",
      )
      .annotate(SuccessDescription, "The database node"),
    HttpApiEndpoint.patch("updateDatabase", "/projects/:projectId/databases/:databaseId", {
      params: DatabaseParams,
      payload: HostingDatabaseUpdate,
      success: HostingDatabaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Update a database node")
      .annotate(SuccessDescription, "The database node"),
    HttpApiEndpoint.delete("deleteDatabase", "/projects/:projectId/databases/:databaseId", {
      params: DatabaseParams,
      success: HttpApiSchema.NoContent,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Remove a database node")
      .annotate(
        OpenApi.Description,
        "One we provisioned is deleted after a final backup kept for the retention window; one " +
          "in the team's account or attached is only detached.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("moveDatabase", "/projects/:projectId/databases/:databaseId/move", {
      params: DatabaseParams,
      payload: HostingDatabaseMove,
      success: HostingDatabaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Move a database we provisioned into your account")
      .annotate(
        OpenApi.Description,
        "By the provider's project transfer where it has one, otherwise a managed dump and " +
          "restore with a short write freeze. Audit-logged.",
      )
      .annotate(SuccessDescription, "The database node, `moving`"),
    HttpApiEndpoint.post("addDomain", "/projects/:projectId/environments/:environmentId/domains", {
      params: EnvParams,
      payload: HostingDomainCreate,
      success: HostingDomainWire.pipe(HttpApiSchema.status(201)),
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Add a custom domain")
      .annotate(SuccessDescription, "The domain with the DNS records to add"),
    HttpApiEndpoint.post(
      "verifyDomain",
      "/projects/:projectId/environments/:environmentId/domains/:domainId/verify",
      { params: DomainParams, success: HostingDomainWire, error: errs },
    )
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Check a custom domain's DNS")
      .annotate(SuccessDescription, "The domain"),
    HttpApiEndpoint.delete(
      "removeDomain",
      "/projects/:projectId/environments/:environmentId/domains/:domainId",
      { params: DomainParams, success: HttpApiSchema.NoContent, error: errs },
    )
      .annotate(RequiredPermission, write)
      .annotate(OpenApi.Summary, "Remove a custom domain")
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.get(
      "listReleases",
      "/projects/:projectId/environments/:environmentId/releases",
      {
        params: EnvParams,
        query: { limit: Schema.optionalKey(Schema.NumberFromString.check(Schema.isInt())) },
        success: HostingReleaseList,
        error: [NotFound],
      },
    )
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "List an environment's releases")
      .annotate(SuccessDescription, "Releases, newest first"),
    HttpApiEndpoint.post("deploy", "/projects/:projectId/environments/:environmentId/deploy", {
      params: EnvParams,
      payload: HostingDeployRequest,
      success: HostingReleaseWire.pipe(HttpApiSchema.status(201)),
      error: [...errs, Forbidden],
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Deploy an environment")
      .annotate(
        OpenApi.Description,
        "Builds the environment's branch (or `commitSha`) once, plans the whole diff, then " +
          "provisions, expands migrations, uploads every target beside the old, and flips the " +
          "route table in one write. `planOnly` stops at the plan. Follow it on the `hosting` " +
          "live topic.",
      )
      .annotate(SuccessDescription, "The new release"),
    HttpApiEndpoint.get("getRelease", "/projects/:projectId/releases/:releaseId", {
      params: ReleaseParams,
      success: HostingReleaseWire,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Read a release")
      .annotate(SuccessDescription, "The release with its plan and steps"),
    HttpApiEndpoint.post("applyRelease", "/projects/:projectId/releases/:releaseId/apply", {
      params: ReleaseParams,
      success: HostingReleaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Apply a planned release")
      .annotate(SuccessDescription, "The release, `deploying`"),
    HttpApiEndpoint.post("cancelRelease", "/projects/:projectId/releases/:releaseId/cancel", {
      params: ReleaseParams,
      success: HostingReleaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Cancel a release before it flips")
      .annotate(SuccessDescription, "The release, `cancelled`"),
    HttpApiEndpoint.post("rollback", "/projects/:projectId/releases/:releaseId/rollback", {
      params: ReleaseParams,
      success: HostingReleaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Roll back to a retained release")
      .annotate(
        OpenApi.Description,
        "A flip to `releaseId`, which must still be retained: instant, and it brings back that " +
          "release's routes and variables too. Audit-logged.",
      )
      .annotate(SuccessDescription, "The release now live"),
    HttpApiEndpoint.post("promote", "/projects/:projectId/releases/:releaseId/promote", {
      params: ReleaseParams,
      success: HostingReleaseWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Promote a preview release to production")
      .annotate(
        OpenApi.Description,
        "Deploys production from the same commit as this preview release. Merging the branch " +
          "on the forge does the same.",
      )
      .annotate(SuccessDescription, "The new production release"),
    HttpApiEndpoint.post("canary", "/projects/:projectId/environments/:environmentId/canary", {
      params: EnvParams,
      payload: HostingCanaryRequest,
      success: HostingEnvironmentWire,
      error: errs,
    })
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "Split traffic between releases")
      .annotate(
        OpenApi.Description,
        "Sends `weight` percent of new sessions to a retained or planned release, sticky by the " +
          "release cookie. `weight` 0 ends the split.",
      )
      .annotate(SuccessDescription, "The environment"),
    HttpApiEndpoint.post(
      "revokePins",
      "/projects/:projectId/environments/:environmentId/revoke-pins",
      { params: EnvParams, success: HostingEnvironmentWire, error: errs },
    )
      .annotate(RequiredPermission, deploy)
      .annotate(OpenApi.Summary, "End the skew window now")
      .annotate(
        OpenApi.Description,
        "Every pinned browser moves to the current release and older releases are pruned. For " +
          "a security fix. Audit-logged.",
      )
      .annotate(SuccessDescription, "The environment"),
    HttpApiEndpoint.get("logs", "/projects/:projectId/environments/:environmentId/logs", {
      params: EnvParams,
      query: {
        after: Schema.optionalKey(Str.annotate({ description: "A cursor from a previous page." })),
        serviceId: Schema.optionalKey(Uuid),
        releaseId: Schema.optionalKey(Uuid),
        source: Schema.optionalKey(Schema.Literals(["request", "app", "build", "deploy"])),
        level: Schema.optionalKey(Schema.Literals(["debug", "info", "warn", "error"])),
        q: Schema.optionalKey(Str.annotate({ description: "Substring to match." })),
        limit: Schema.optionalKey(Schema.NumberFromString.check(Schema.isInt())),
      },
      success: HostingLogPage,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Read an environment's logs")
      .annotate(
        OpenApi.Description,
        "Request lines from the router, app output, build and deploy lines, newest last. Kept " +
          "for 7 days.",
      )
      .annotate(SuccessDescription, "Log lines and a cursor"),
    HttpApiEndpoint.get("metrics", "/projects/:projectId/environments/:environmentId/metrics", {
      params: EnvParams,
      query: { window: Schema.optionalKey(Schema.Literals(["1h", "24h", "7d", "30d"])) },
      success: HostingMetrics,
      error: [NotFound],
    })
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "Read an environment's metrics")
      .annotate(SuccessDescription, "Per-service series"),
    HttpApiEndpoint.get(
      "routeCosts",
      "/projects/:projectId/environments/:environmentId/route-costs",
      { params: EnvParams, success: HostingRouteCosts, error: [NotFound] },
    )
      .annotate(RequiredPermission, read)
      .annotate(OpenApi.Summary, "What each route costs where it runs")
      .annotate(
        OpenApi.Description,
        "Request count and duration from the router, priced on its placement and on every " +
          "other placement the team has, for the move button.",
      )
      .annotate(SuccessDescription, "Per-route costs"),
  )
  .prefix("/api/org/:orgId/hosting")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "Hosting") {}

export class HostingApi extends withApiDefaults(HttpApi.make("hosting").add(HostingGroup)) {}

// ---------------------------------------------------------------------------
// Callbacks from our own router, tail Worker and VM fleet
// ---------------------------------------------------------------------------

export const HostingIngestBatch = Schema.Struct({
  /** Request records from the router, aggregated per minute, route and placement. */
  usage: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: Uuid,
        releaseId: Schema.NullOr(Uuid),
        routeId: Schema.NullOr(Str),
        placementKey: Str,
        minute: IsoDateTime,
        requests: Int,
        errors: Int,
        durationMsTotal: Num,
        p50Ms: Schema.NullOr(Num),
        p95Ms: Schema.NullOr(Num),
        cpuMs: Num,
        /** Bytes of the responses the router sent to the internet. */
        egressBytes: Num,
        /**
         * Bytes of the requests the site's Workers made to the internet,
         * through the outbound Worker (sent and received, by content length).
         * Optional: a router from before it sends none. Billed on the
         * `egress-bytes` meter with `egressBytes`.
         */
        outboundBytes: Schema.optionalKey(Num),
      }),
    ),
  ),
  logs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: Uuid,
        line: HostingLogLineWire,
      }),
    ),
  ),
  /** Instance reports from the VM fleet: what is running and what it used. */
  instances: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: Uuid,
        releaseId: Uuid,
        serviceId: Uuid,
        site: Str,
        instances: Int,
        cpuMs: Num,
        memoryGbSeconds: Num,
        at: IsoDateTime,
      }),
    ),
  ),
}).annotate({ identifier: "HostingIngestBatch" });

export class HostingIngestGroup extends HttpApiGroup.make("hostingIngest")
  .add(
    HttpApiEndpoint.post("ingest", "/api/hosting-ingest", {
      payload: HostingIngestBatch,
      success: HttpApiSchema.NoContent,
      error: [BadRequest, Forbidden],
    })
      .annotate(OpenApi.Summary, "Usage, logs and instance reports from the hosting edge")
      .annotate(Security, []),
  )
  .annotate(OpenApi.Exclude, true) {}

export class HostingIngestApi extends withApiDefaults(
  HttpApi.make("hostingIngest").add(HostingIngestGroup),
) {}
