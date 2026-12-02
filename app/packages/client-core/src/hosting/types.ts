/**
 * Hosting: the shared model.
 *
 * One model whether a service runs on our compute or in an account the team
 * connected. Every surface (web, desktop, CLI, mobile, the forge, the router
 * Worker, the Terraform provider) reads these shapes; the control plane in
 * `server-core/src/hosting/` writes them. KNOWLEDGE.md ("Hosting") has the
 * design.
 *
 * ```
 * Organization
 * └── Project
 *     ├── Environments   one per forge branch: the default branch is production
 *     │   ├── Location   a metro or an area, optionally a jurisdiction
 *     │   ├── Release    immutable; what serves the environment
 *     │   └── Routes     host + path (+ method) → service, placement
 *     └── Services       a build, a shape, a scaling policy, variables, bindings
 * ```
 *
 * Nothing here names a provider. A placement in a connected account carries
 * the plugin id and the plugin's own deploy target id, both opaque here.
 */

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

/** What a service is, which decides how it is run and reached. */
export const HOSTING_SERVICE_SHAPES = ["request", "always-on", "worker", "cron", "static"] as const;
export type HostingServiceShape = (typeof HOSTING_SERVICE_SHAPES)[number];

/**
 * How our VMs scale a service. `fluid`: minimum 0, scale on concurrency,
 * snapshot when idle, billed on active CPU plus memory. `persistent`: a
 * minimum of one or more, billed on reserved size. Switching needs no rebuild.
 */
export const HOSTING_SCALING_POLICIES = ["fluid", "persistent"] as const;
export type HostingScalingPolicy = (typeof HOSTING_SCALING_POLICIES)[number];

/**
 * Which of our tiers runs a build. Never chosen by the user: it follows from
 * what the build produced (a Workers bundle runs on Workers, assets alone are
 * static, anything else is a VM image).
 */
export const HOSTING_RUNTIMES = ["workers", "vm", "static"] as const;
export type HostingRuntime = (typeof HOSTING_RUNTIMES)[number];

/** What a build produced, which is what decides the runtime and the targets that accept it. */
export const HOSTING_ARTIFACT_KINDS = [
  "worker-bundle",
  "static-assets",
  "container-image",
  "zip",
] as const;
export type HostingArtifactKind = (typeof HOSTING_ARTIFACT_KINDS)[number];

export interface HostingScaling {
  policy: HostingScalingPolicy;
  /** Fluid: always 0. Persistent: at least 1. */
  minInstances: number;
  maxInstances: number;
  /** Requests one instance takes at once before another starts. */
  targetConcurrency: number;
  /** Memory per instance in MiB. */
  memoryMb: number;
  /** vCPUs per instance (fractions allowed, e.g. 0.5). */
  cpus: number;
}

export interface HostingBuildConfig {
  /** Directory in the repository, relative to its root. */
  path: string;
  /** Overrides the detected build command. */
  command?: string | null;
  /** Where the build writes static assets, for `static` services and Workers assets. */
  outputDir?: string | null;
  /** A Dockerfile, relative to `path`, when the service builds an image. */
  dockerfile?: string | null;
  /** The start command for VM services, when it is not the image's own. */
  start?: string | null;
}

export interface HostingHealthCheck {
  path: string;
  /** Seconds a fresh instance has to answer 2xx before the release is refused. */
  timeoutSeconds: number;
}

export interface HostingService {
  id: string;
  projectId: string;
  /** Unique in the project; `[a-z0-9-]`, as `app.yml` names it. */
  name: string;
  shape: HostingServiceShape;
  build: HostingBuildConfig;
  scaling: HostingScaling;
  /** The port a VM service listens on. */
  port: number | null;
  healthCheck: HostingHealthCheck | null;
  /** Five-field cron, for `cron` services. */
  schedule: string | null;
  /** Where the service runs unless a route says otherwise. */
  placement: HostingPlacement;
  /** Overrides the environment's location for this service. */
  location: HostingLocation | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Placement and locations
// ---------------------------------------------------------------------------

/**
 * Where code runs: on our compute, or through a plugin's `deployTarget` in a
 * connected account. The region comes from the location unless `region`
 * overrides it.
 */
export type HostingPlacement =
  | { kind: "infrawrench"; region?: string | null }
  | {
      kind: "account";
      accountId: string;
      /** The connected account's plugin. Opaque to the host. */
      pluginId: string;
      /** The plugin's deploy target id (its `deployTarget.targets[].id`). */
      target: string;
      region?: string | null;
    };

/** A stable string for a placement, for keys, maps and the router. */
export function hostingPlacementKey(placement: HostingPlacement): string {
  if (placement.kind === "infrawrench") return "infrawrench";
  return `account:${placement.accountId}:${placement.target}`;
}

/** Legal limits a location can carry. Resolution never crosses one. */
export const HOSTING_JURISDICTIONS = [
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
] as const;
export type HostingJurisdiction = (typeof HOSTING_JURISDICTIONS)[number];

/**
 * Where an environment lives, entered once. A metro is a point; an area is a
 * set of metros that resolves through an anchor so every placement lands
 * together.
 */
export type HostingLocation =
  | { kind: "metro"; metro: string; jurisdiction: HostingJurisdiction | null }
  | { kind: "area"; area: string; jurisdiction: HostingJurisdiction | null };

/** A city a location can name (`HOSTING_METROS` in `./locations`). */
export interface HostingMetro {
  id: string;
  name: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  lat: number;
  lon: number;
}

/** A set of metros, for teams that care roughly where and not which city. */
export interface HostingArea {
  id: string;
  name: string;
  metros: readonly string[];
  /** The metro inside it where the most providers have a region. */
  defaultAnchor: string;
  /** Shown as a suggestion; the team confirms it, picks another or none. */
  suggestedJurisdiction: HostingJurisdiction | null;
}

/**
 * A region a placement can resolve to, with its place. Plugins declare these
 * on `RegionOption.place`; our own fleet declares its sites the same way.
 */
export interface HostingRegionCandidate {
  /** The provider's own region id. */
  id: string;
  label: string;
  country: string;
  lat: number;
  lon: number;
  metro?: string | null;
  /** Cloudflare's placement-hint name for the region (`aws:eu-west-2`), when it has one. */
  workersPlacement?: string | null;
}

/** Why a placement resolved where it did, shown in the plan and on the canvas. */
export interface HostingResolvedPlacement {
  placementKey: string;
  region: string | null;
  regionLabel: string | null;
  distanceKm: number | null;
  /** `location`, `override` or `anchor` (an area resolved through its anchor). */
  reason: "location" | "override" | "anchor" | "none";
  /** Set when no region satisfies the jurisdiction: the placement is refused. */
  refused: string | null;
}

export interface HostingLocationResolution {
  /** The metro every placement resolved from (an area's anchor, or the metro itself). */
  metro: HostingMetro;
  /** For an area: why this anchor (`stateful` resource, or the area's `default`). */
  anchorReason: "metro" | "stateful" | "default";
  jurisdiction: HostingJurisdiction | null;
  placements: HostingResolvedPlacement[];
}

// ---------------------------------------------------------------------------
// Projects, environments, routes
// ---------------------------------------------------------------------------

export interface HostingProject {
  id: string;
  organizationId: string;
  name: string;
  /** `[a-z0-9-]`, unique in the organization; the platform hostnames start with it. */
  slug: string;
  /** The forge repository it deploys from (`owner/name`), when linked. */
  repository: string | null;
  /** The branch whose environment is production. */
  productionBranch: string;
  /** Node positions on the canvas, by node id. */
  canvas: Record<string, { x: number; y: number }>;
  createdAt: string;
  updatedAt: string;
}

export const HOSTING_ENVIRONMENT_KINDS = ["production", "preview"] as const;
export type HostingEnvironmentKind = (typeof HOSTING_ENVIRONMENT_KINDS)[number];

export interface HostingEnvironment {
  id: string;
  projectId: string;
  /** The branch name, or the name given to a manual environment. */
  name: string;
  branch: string | null;
  kind: HostingEnvironmentKind;
  location: HostingLocation;
  /** The release serving it, null before the first deploy. */
  currentReleaseId: string | null;
  /** The platform URL, `https://<project>-<env>.<user app domain>`. */
  url: string;
  /** Hours an old release stays addressable after a flip. */
  skewWindowHours: number;
  createdAt: string;
  updatedAt: string;
}

/** One weighted backend of a route: a canary or a route moving between placements. */
export interface HostingRouteTarget {
  serviceId: string;
  placement: HostingPlacement;
  /** Relative weight, 0-100; the router normalises. */
  weight: number;
}

export interface HostingRoute {
  id: string;
  environmentId: string;
  /** A custom hostname, or null for every host of the environment. */
  host: string | null;
  /** `/api/*`, `/exact`, `/*`. The most specific match wins. */
  path: string;
  /** Null: every method. */
  methods: readonly string[] | null;
  targets: readonly HostingRouteTarget[];
  /** Tried on timeout or 5xx, for safe methods only. */
  fallback: HostingPlacement | null;
  /** Lower first among equally specific routes. */
  order: number;
  /**
   * What the route needs from wherever it runs (WebSockets, streaming, a body
   * or duration over a target's limit), checked against each target's
   * declared limits before anything deploys. Null: nothing beyond plain HTTP.
   */
  requirements: HostingTargetLimits | null;
}

// ---------------------------------------------------------------------------
// Variables, databases, domains
// ---------------------------------------------------------------------------

/** A value a service gets, or a reference that resolves at release time. */
export type HostingVariableValue =
  | { kind: "plain"; value: string }
  /** Write-only: the API never returns it, release records keep only the reference. */
  | { kind: "secret"; set: boolean }
  | { kind: "database"; databaseId: string; output: string };

export interface HostingVariable {
  id: string;
  projectId: string;
  /** Null: every environment. */
  environmentId: string | null;
  /** Null: every service. */
  serviceId: string | null;
  name: string;
  value: HostingVariableValue;
  updatedAt: string;
}

export const HOSTING_DATABASE_SOURCES = ["provisioned", "provider", "attached"] as const;
/**
 * `provisioned`: we create it under our own credentials and bill it.
 * `provider`: created in the team's connected account with the plugin's form.
 * `attached`: an existing one recorded, never changed.
 */
export type HostingDatabaseSource = (typeof HOSTING_DATABASE_SOURCES)[number];

/** The equivalence categories a database node can be, from the plugins' own resource types. */
export const HOSTING_DATABASE_KINDS = [
  "postgres",
  "mysql",
  "redis",
  "mongodb",
  "sqlite",
  "object-storage",
  "queue",
] as const;
export type HostingDatabaseKind = (typeof HOSTING_DATABASE_KINDS)[number];

/** What each preview environment gets. */
export const HOSTING_PREVIEW_STRATEGIES = ["branch", "empty", "shared"] as const;
export type HostingPreviewStrategy = (typeof HOSTING_PREVIEW_STRATEGIES)[number];

export interface HostingDatabase {
  id: string;
  projectId: string;
  name: string;
  kind: HostingDatabaseKind;
  source: HostingDatabaseSource;
  pluginId: string;
  /** Null for `provisioned`: the account is ours. */
  accountId: string | null;
  resourceTypeId: string;
  /** The provider-side id, once created or attached. */
  resourceId: string | null;
  region: string | null;
  previewStrategy: HostingPreviewStrategy;
  status: "creating" | "ready" | "failed" | "deleting" | "moving";
  statusMessage: string | null;
  createdAt: string;
}

export interface HostingDomain {
  id: string;
  environmentId: string;
  hostname: string;
  kind: "platform" | "custom";
  status: "pending" | "active" | "failed";
  /** DNS records the team adds for a custom hostname (ownership and certificate). */
  verification: readonly { type: string; name: string; value: string }[];
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Releases and deploys
// ---------------------------------------------------------------------------

export const HOSTING_RELEASE_STATUSES = [
  "building",
  "planned",
  "deploying",
  "live",
  "retained",
  "pruned",
  "failed",
  "cancelled",
] as const;
/**
 * `building` → `planned` (the plan is ready to read) → `deploying` (provision,
 * expand, upload beside the old) → `live` (the flip). The previous live
 * release becomes `retained` for the skew window, then `pruned`.
 */
export type HostingReleaseStatus = (typeof HOSTING_RELEASE_STATUSES)[number];

export const HOSTING_DEPLOY_STEPS = [
  "build",
  "plan",
  "provision",
  "expand",
  "upload",
  "flip",
  "retain",
] as const;
export type HostingDeployStep = (typeof HOSTING_DEPLOY_STEPS)[number];

export interface HostingDeployStepState {
  step: HostingDeployStep;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
}

/** The version of one service on one placement, in a release. */
export interface HostingReleaseTarget {
  serviceId: string;
  serviceName: string;
  placementKey: string;
  placement: HostingPlacement;
  runtime: HostingRuntime;
  region: string | null;
  /**
   * The target's own version handle: a Workers script name, a VM snapshot id,
   * a Lambda version, a Cloud Run revision. Opaque except to whoever made it.
   */
  version: string | null;
  /**
   * The digest of the artifact this target runs, so the next deploy's plan
   * can tell an unchanged build from a new one (`hostingPlanInputOf`).
   * Absent on records written before it existed: those read as changed.
   */
  digest?: string | null;
  status: "pending" | "uploading" | "healthy" | "unhealthy" | "pruned";
  message: string | null;
}

export interface HostingRelease {
  id: string;
  environmentId: string;
  /** 1, 2, 3 ... per environment. */
  number: number;
  status: HostingReleaseStatus;
  trigger: "push" | "manual" | "rollback" | "cli" | "promote";
  commitSha: string | null;
  commitMessage: string | null;
  branch: string | null;
  createdBy: string | null;
  /** The release this one rolled back to or was promoted from. */
  sourceReleaseId: string | null;
  steps: readonly HostingDeployStepState[];
  targets: readonly HostingReleaseTarget[];
  plan: HostingDeployPlan | null;
  /** The compiled route table this release serves. */
  routeTable: HostingRouteTable | null;
  /** Variable names and references; never a secret value. */
  variables: readonly { name: string; serviceId: string | null; ref: string }[];
  liveAt: string | null;
  /** While retained: when it stops being addressable. */
  retainedUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HostingPlanIssue {
  severity: "info" | "warning" | "refusal";
  /** What it is about: a service, route, variable, domain or resource name. */
  subject: string;
  message: string;
}

export type HostingPlanChange = "add" | "change" | "remove" | "same";

export interface HostingDeployPlan {
  services: readonly {
    serviceId: string;
    name: string;
    change: HostingPlanChange;
    runtime: HostingRuntime;
    placements: readonly string[];
    detail: string | null;
  }[];
  routes: readonly { routeKey: string; change: HostingPlanChange; detail: string | null }[];
  variables: readonly { name: string; change: HostingPlanChange }[];
  domains: readonly { hostname: string; change: HostingPlanChange }[];
  resources: readonly {
    name: string;
    pluginId: string;
    change: HostingPlanChange;
    detail: string | null;
    /** The resource's configuration digest, so the next plan can diff against it. */
    digest?: string | null;
  }[];
  migrations: readonly { name: string; phase: "expand" | "contract"; held: boolean }[];
  location: HostingLocationResolution | null;
  issues: readonly HostingPlanIssue[];
}

// ---------------------------------------------------------------------------
// The router's view
// ---------------------------------------------------------------------------

/** How the router reaches one backend. Everything the Worker needs and nothing secret. */
export type HostingBackend =
  /** A user Worker in our dispatch namespace (one script per release). */
  | {
      kind: "worker";
      script: string;
      /**
       * The Worker's static assets in the shared asset store, when its build
       * had any: a GET or HEAD that names one is answered from the store (the
       * release prefix, then the project's shared prefix) and everything else
       * runs the Worker. `spa`: a document request that names no file gets
       * the release's `index.html` (Wrangler's `single-page-application`).
       */
      assets?: { prefix: string; spa?: boolean } | null;
    }
  /** Hashed and static assets of a release, from the shared asset store. */
  | { kind: "static"; prefix: string; spa: boolean }
  /** Our VM fleet, through the site's tunnel hostname. */
  | { kind: "vm"; origin: string; service: string; release: string }
  /** A plugin's target the router calls over HTTPS (Cloud Run, Fly, their Workers). */
  | { kind: "http"; origin: string; hostHeader: string | null }
  /**
   * A plugin's target the router invokes with short-lived credentials: signed
   * requests (`aws-lambda`), or a bearer token on an HTTPS origin
   * (`bearer-http`, where `endpoint` is the origin and `region`, `resource`
   * and `qualifier` are empty).
   */
  | {
      kind: "invoke";
      /** The plugin's invoke protocol, e.g. `aws-lambda`. The router implements each it knows. */
      protocol: string;
      endpoint: string;
      region: string;
      resource: string;
      qualifier: string | null;
      /** Key under which the control plane publishes short-lived credentials. */
      credentialKey: string;
      /** `bearer-http`: constant headers added to every request. Nothing secret. */
      headers?: Readonly<Record<string, string>>;
      /** `bearer-http`: the header the token goes in, lowercase; `authorization` when absent. */
      tokenHeader?: string;
    };

export interface HostingCompiledTarget {
  backend: HostingBackend;
  weight: number;
  placementKey: string;
  serviceName: string;
}

export interface HostingCompiledRoute {
  id: string;
  host: string | null;
  path: string;
  methods: readonly string[] | null;
  targets: readonly HostingCompiledTarget[];
  fallback: HostingCompiledTarget | null;
  /** From the route's placement's declared limits. */
  limits: HostingTargetLimits | null;
}

/** What the router reads for one release of one environment. */
export interface HostingRouteTable {
  version: 1;
  environmentId: string;
  releaseId: string;
  routes: readonly HostingCompiledRoute[];
}

/** Everything the router holds for an environment: the live table and the retained ones. */
export interface HostingRouterBundle {
  version: 1;
  environmentId: string;
  projectId: string;
  organizationId: string;
  /** Workers custom limits for user Workers, from the organization's plan. */
  workerLimits: { cpuMs: number; subrequests: number };
  /** Every hostname that serves the environment. */
  hosts: readonly string[];
  currentReleaseId: string;
  /** Live first, then retained releases, each addressable by `__iw_release`. */
  tables: readonly HostingRouteTable[];
  /** Release id to the epoch ms its pin stops working. */
  retainedUntil: Readonly<Record<string, number>>;
  /** Weighted release split for a canary: release id to weight. Empty: all to current. */
  releaseWeights: Readonly<Record<string, number>>;
  skewWindowSeconds: number;
  /** Ends every pin at once (a security deploy). */
  pinsRevokedBefore: number | null;
  publishedAt: number;
}

/** The cookie that pins a browser to one release for the skew window. */
export const HOSTING_RELEASE_COOKIE = "__iw_release";
/** The header form, for API clients and other subdomains. */
export const HOSTING_RELEASE_HEADER = "x-iw-release";
/** Set when a pinned release is gone and the request fell through to the current one. */
export const HOSTING_RELEASE_MISSING_HEADER = "x-iw-release-missing";

// ---------------------------------------------------------------------------
// Declared limits (deploy targets and our tiers)
// ---------------------------------------------------------------------------

export interface HostingTargetLimits {
  websockets: boolean;
  streaming: boolean;
  /** Null: no limit worth stating. */
  maxRequestBodyBytes: number | null;
  maxDurationSeconds: number | null;
}

// ---------------------------------------------------------------------------
// app.yml
// ---------------------------------------------------------------------------

/** `.infrawrench/app.yml`, as parsed (`parseHostingAppConfig` in `./app-config`). */
export interface HostingAppConfig {
  location: string | null;
  jurisdiction: HostingJurisdiction | null;
  services: Readonly<
    Record<
      string,
      {
        build: string | null;
        shape: HostingServiceShape | null;
        command: string | null;
        start: string | null;
        outputDir: string | null;
        dockerfile: string | null;
        port: number | null;
        healthCheck: string | null;
        schedule: string | null;
        scaling: Partial<HostingScaling> | null;
        on: string | null;
        location: string | null;
        /**
         * `migrate:`: the expand migration, a command run in the service's
         * build directory before the release uploads (additive changes only).
         */
        migrate?: string | null;
        /**
         * `contract:`: the contract migration (removing what older releases
         * still read), held while any older release is pinned.
         */
        contract?: string | null;
      }
    >
  >;
  routes: readonly {
    path: string;
    host: string | null;
    methods: readonly string[] | null;
    service: string;
    /** `aws/prod`: an account by its name, optionally `/target`. Null: ours. */
    on: string | null;
    weight: number | null;
    fallback: string | null;
    /** `websockets: true`: the route needs WebSockets wherever it runs. */
    websockets?: boolean | null;
    /** `streaming: true`: the route streams its responses. */
    streaming?: boolean | null;
  }[];
  databases: Readonly<
    Record<
      string,
      { kind: HostingDatabaseKind; source: HostingDatabaseSource | null; env: string | null }
    >
  >;
}

/** One problem in an `app.yml`, with where it is. */
export interface HostingConfigProblem {
  path: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Metering, limits, logs
// ---------------------------------------------------------------------------

export const HOSTING_USAGE_METERS = [
  "requests",
  "cpu-ms",
  "memory-gb-seconds",
  "egress-bytes",
  "retained-releases",
  "database-storage-gb-hours",
] as const;
export type HostingUsageMeter = (typeof HOSTING_USAGE_METERS)[number];

export interface HostingPlanLimits {
  maxProjects: number;
  maxServicesPerProject: number;
  maxPreviewEnvironments: number;
  maxCustomDomains: number;
  /** Persistent compute needs a paid plan or a verified card. */
  persistentAllowed: boolean;
  /** Workers custom limits, per request. */
  workerCpuMs: number;
  workerSubrequests: number;
  maxRetainedReleases: number;
  maxSkewWindowHours: number;
  /** Databases we provision. */
  maxProvisionedDatabases: number;
}

export interface HostingLogLine {
  at: string;
  releaseId: string | null;
  serviceName: string | null;
  placementKey: string | null;
  level: "debug" | "info" | "warn" | "error";
  /** `request` lines come from the router; `app` from the service's own output. */
  source: "request" | "app" | "build" | "deploy";
  message: string;
  /** Request lines: method, path, status, duration, the trace id. */
  request?: {
    method: string;
    path: string;
    status: number;
    durationMs: number;
    traceId: string | null;
  } | null;
}

/** Per-route request and cost figures, for the canvas and the move button. */
export interface HostingRouteCost {
  routeId: string;
  placementKey: string;
  requests: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** In the organization's currency; null where nothing prices it. */
  monthlyCost: number | null;
  /** What the same traffic would cost on each other placement the team has. */
  alternatives: readonly { placementKey: string; monthlyCost: number | null }[];
}
