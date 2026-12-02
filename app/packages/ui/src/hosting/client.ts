/**
 * What the Hosting screens need from their host: one method per endpoint of
 * the contract's `hosting` domain (`api-contract/src/domains/hosting.ts`),
 * typed with client-core's hosting model. Web implements it over its API
 * transport (`web/src/lib/hosting-client.ts`), the desktop over the cloud
 * transport (`desktop/src/lib/cloud-hosting.ts`).
 *
 * The answers the model has no type for (lists, option catalogues, metrics,
 * logs, costs) are declared here, field for field as the contract sends them.
 */
import type {
  GitForgeRepository,
  HostingArea,
  HostingDatabase,
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingDomain,
  HostingEnvironment,
  HostingHealthCheck,
  HostingBuildConfig,
  HostingJurisdiction,
  HostingLocation,
  HostingLocationResolution,
  HostingLogLine,
  HostingMetro,
  HostingPlacement,
  HostingPlanLimits,
  HostingPreviewStrategy,
  HostingProject,
  HostingRelease,
  HostingReleaseStatus,
  HostingRoute,
  HostingRouteCost,
  HostingRouteTarget,
  HostingScaling,
  HostingService,
  HostingServiceShape,
  HostingTargetLimits,
  HostingUsageMeter,
  HostingVariable,
} from "@infrawrench/client-core";
import type { CreateResourceConfig } from "@infrawrench/plugin-base";

/** One row of `GET /hosting/projects`. */
export interface HostingProjectSummary {
  project: HostingProject;
  serviceCount: number;
  environmentCount: number;
  production: {
    environmentId: string;
    url: string;
    releaseStatus: HostingReleaseStatus | null;
    releaseNumber: number | null;
    liveAt: string | null;
  } | null;
}

/** `GET /hosting/projects/:projectId`: everything the canvas draws. */
export interface HostingProjectDetail {
  project: HostingProject;
  services: HostingService[];
  environments: HostingEnvironment[];
  routes: HostingRoute[];
  variables: HostingVariable[];
  databases: HostingDatabase[];
  domains: HostingDomain[];
  /** The newest release of each environment. */
  latestReleases: HostingRelease[];
}

export interface HostingLocationCatalog {
  metros: HostingMetro[];
  areas: HostingArea[];
  jurisdictions: HostingJurisdiction[];
}

export interface HostingRegionOption {
  id: string;
  label: string;
  country: string | null;
  lat: number | null;
  lon: number | null;
  /** From the location asked about, when one was given. */
  distanceKm: number | null;
}

/** One place a service can run, from `GET /hosting/placements`. */
export interface HostingPlacementOption {
  placement: HostingPlacement;
  key: string;
  /** `Infrawrench`, or the account's name and target. */
  label: string;
  pluginId: string | null;
  accountName: string | null;
  targetLabel: string | null;
  accepts: string[];
  limits: HostingTargetLimits;
  regions: HostingRegionOption[];
  memoryOptionsMb: number[];
}

export interface HostingDatabaseOption {
  kind: HostingDatabaseKind;
  pluginId: string;
  pluginName: string;
  resourceTypeId: string;
  resourceTypeName: string;
  sources: HostingDatabaseSource[];
  accounts: { id: string; name: string }[];
  /** The engine branches per preview. */
  branches: boolean;
}

export interface HostingUsageReport {
  month: string;
  currency: string;
  meters: { meter: HostingUsageMeter; quantity: number; included: number; amount: number }[];
  limits: HostingPlanLimits;
}

export interface HostingLogPage {
  lines: HostingLogLine[];
  /** Pass as `after` to read what arrived since. */
  cursor: string | null;
}

export const HOSTING_METRIC_WINDOWS = ["1h", "24h", "7d", "30d"] as const;
export type HostingMetricWindow = (typeof HOSTING_METRIC_WINDOWS)[number];

export interface HostingSeriesPoint {
  at: string;
  value: number;
}

export interface HostingServiceMetrics {
  serviceId: string;
  name: string;
  requests: HostingSeriesPoint[];
  errors: HostingSeriesPoint[];
  p95Ms: HostingSeriesPoint[];
  cpuMs: HostingSeriesPoint[];
  memoryMb: HostingSeriesPoint[];
  instances: HostingSeriesPoint[];
}

export interface HostingMetricsReport {
  window: HostingMetricWindow;
  services: HostingServiceMetrics[];
}

export interface HostingRouteCostsReport {
  currency: string;
  routes: HostingRouteCost[];
}

export interface HostingConfigApplyResult {
  problems: { path: string; message: string }[];
  applied: boolean;
  summary: string[];
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface HostingProjectCreateInput {
  name: string;
  slug?: string;
  repository?: string | null;
  productionBranch?: string;
  location: HostingLocation;
}

export interface HostingProjectUpdateInput {
  name?: string;
  repository?: string | null;
  productionBranch?: string;
  canvas?: Record<string, { x: number; y: number }>;
}

export interface HostingServiceInput {
  name?: string;
  shape?: HostingServiceShape;
  build?: HostingBuildConfig;
  scaling?: HostingScaling;
  port?: number | null;
  healthCheck?: HostingHealthCheck | null;
  schedule?: string | null;
  placement?: HostingPlacement;
  location?: HostingLocation | null;
}

export interface HostingEnvironmentCreateInput {
  name: string;
  branch?: string | null;
  location?: HostingLocation;
}

export interface HostingEnvironmentUpdateInput {
  location?: HostingLocation;
  skewWindowHours?: number;
}

/** One route as `PUT /routes` takes it: the whole table is replaced. */
export interface HostingRouteInput {
  host?: string | null;
  path: string;
  methods?: string[] | null;
  targets: HostingRouteTarget[];
  fallback?: HostingPlacement | null;
  requirements?: HostingTargetLimits | null;
}

export type HostingVariableInputValue =
  | { kind: "plain"; value: string }
  | { kind: "secret"; value: string }
  | { kind: "database"; databaseId: string; output: string };

export interface HostingVariableInput {
  name: string;
  environmentId?: string | null;
  serviceId?: string | null;
  value: HostingVariableInputValue;
}

export interface HostingDatabaseCreateInput {
  name: string;
  kind: HostingDatabaseKind;
  source: HostingDatabaseSource;
  pluginId: string;
  resourceTypeId: string;
  accountId?: string | null;
  resourceId?: string | null;
  fields?: Record<string, unknown>;
  previewStrategy?: HostingPreviewStrategy;
  variableName?: string;
}

export interface HostingDatabaseUpdateInput {
  name?: string;
  previewStrategy?: HostingPreviewStrategy;
}

export interface HostingDeployInput {
  commitSha?: string | null;
  planOnly?: boolean;
  revokePins?: boolean;
}

export interface HostingLogQuery {
  after?: string;
  serviceId?: string;
  releaseId?: string;
  source?: HostingLogLine["source"];
  level?: HostingLogLine["level"];
  q?: string;
  limit?: number;
}

/** A resource of a connected account, for the "attach existing" picker. */
export interface HostingAttachableResource {
  id: string;
  displayName: string;
  resourceTypeId: string;
}

export interface HostingClient {
  locations(): Promise<HostingLocationCatalog>;
  /** `location`: a metro or area id to measure region distances from. */
  placements(location?: string): Promise<HostingPlacementOption[]>;
  usage(month?: string): Promise<HostingUsageReport>;

  listProjects(): Promise<HostingProjectSummary[]>;
  createProject(input: HostingProjectCreateInput): Promise<HostingProjectDetail>;
  getProject(projectId: string): Promise<HostingProjectDetail>;
  updateProject(projectId: string, input: HostingProjectUpdateInput): Promise<HostingProject>;
  deleteProject(projectId: string): Promise<void>;
  exportConfig(projectId: string): Promise<string>;
  applyConfig(
    projectId: string,
    input: { yaml: string; dryRun?: boolean },
  ): Promise<HostingConfigApplyResult>;

  createService(projectId: string, input: HostingServiceInput): Promise<HostingService>;
  updateService(
    projectId: string,
    serviceId: string,
    input: HostingServiceInput,
  ): Promise<HostingService>;
  deleteService(projectId: string, serviceId: string): Promise<void>;

  createEnvironment(
    projectId: string,
    input: HostingEnvironmentCreateInput,
  ): Promise<HostingEnvironment>;
  updateEnvironment(
    projectId: string,
    environmentId: string,
    input: HostingEnvironmentUpdateInput,
  ): Promise<HostingEnvironment>;
  deleteEnvironment(projectId: string, environmentId: string): Promise<void>;
  resolveLocation(
    projectId: string,
    environmentId: string,
    location: HostingLocation,
  ): Promise<HostingLocationResolution>;
  replaceRoutes(
    projectId: string,
    environmentId: string,
    routes: HostingRouteInput[],
  ): Promise<HostingRoute[]>;

  upsertVariable(projectId: string, input: HostingVariableInput): Promise<HostingVariable>;
  deleteVariable(projectId: string, variableId: string): Promise<void>;

  databaseOptions(projectId: string): Promise<HostingDatabaseOption[]>;
  createDatabase(projectId: string, input: HostingDatabaseCreateInput): Promise<HostingDatabase>;
  updateDatabase(
    projectId: string,
    databaseId: string,
    input: HostingDatabaseUpdateInput,
  ): Promise<HostingDatabase>;
  deleteDatabase(projectId: string, databaseId: string): Promise<void>;
  moveDatabase(projectId: string, databaseId: string, accountId: string): Promise<HostingDatabase>;

  addDomain(projectId: string, environmentId: string, hostname: string): Promise<HostingDomain>;
  verifyDomain(projectId: string, environmentId: string, domainId: string): Promise<HostingDomain>;
  removeDomain(projectId: string, environmentId: string, domainId: string): Promise<void>;

  listReleases(projectId: string, environmentId: string, limit?: number): Promise<HostingRelease[]>;
  deploy(
    projectId: string,
    environmentId: string,
    input: HostingDeployInput,
  ): Promise<HostingRelease>;
  getRelease(projectId: string, releaseId: string): Promise<HostingRelease>;
  applyRelease(projectId: string, releaseId: string): Promise<HostingRelease>;
  cancelRelease(projectId: string, releaseId: string): Promise<HostingRelease>;
  rollback(projectId: string, releaseId: string): Promise<HostingRelease>;
  promote(projectId: string, releaseId: string): Promise<HostingRelease>;
  canary(
    projectId: string,
    environmentId: string,
    input: { releaseId: string; weight: number },
  ): Promise<HostingEnvironment>;
  revokePins(projectId: string, environmentId: string): Promise<HostingEnvironment>;

  logs(projectId: string, environmentId: string, query: HostingLogQuery): Promise<HostingLogPage>;
  metrics(
    projectId: string,
    environmentId: string,
    window: HostingMetricWindow,
  ): Promise<HostingMetricsReport>;
  routeCosts(projectId: string, environmentId: string): Promise<HostingRouteCostsReport>;

  // -- From elsewhere in the app, optional: each screen degrades without them.

  /** The organization's forge repositories, for the new project's repository picker. */
  listRepositories?(): Promise<GitForgeRepository[]>;
  /** Provider logos (inline SVG from each plugin's manifest) by plugin id. */
  pluginLogos?(): Promise<Record<string, string>>;
  /** A plugin's own create form, for a database created in a connected account. */
  loadCreateConfig?(input: {
    accountId: string;
    pluginId: string;
    resourceTypeId: string;
  }): Promise<CreateResourceConfig>;
  /** A connected account's resources, for attaching an existing database. */
  listAccountResources?(accountId: string): Promise<HostingAttachableResource[]>;
}
