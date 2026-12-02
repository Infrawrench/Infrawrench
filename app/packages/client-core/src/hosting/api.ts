/**
 * Bearer fetch wrappers for `/api/org/:orgId/hosting`, typed with the
 * client-core model. Mobile and the editor extensions call these; the web
 * and desktop apps reach the same routes through the API contract. Every
 * route is in `api-contract/src/domains/hosting.ts`, whose wire shapes are
 * these types one for one.
 */
import type { CloudFetch } from "../fetch";
import type {
  HostingArea,
  HostingDatabase,
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingDomain,
  HostingEnvironment,
  HostingHealthCheck,
  HostingJurisdiction,
  HostingLocation,
  HostingLocationResolution,
  HostingLogLine,
  HostingMetro,
  HostingPlacement,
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
  HostingPlanLimits,
  HostingVariable,
  HostingBuildConfig,
} from "./types";

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export interface HostingLocationsResponse {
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
  /** From the location the list was asked for, when one was given. */
  distanceKm: number | null;
}

export interface HostingPlacementOption {
  placement: HostingPlacement;
  key: string;
  /** `Infrawrench`, or the account's name and target. */
  label: string;
  pluginId: string | null;
  accountName: string | null;
  targetLabel: string | null;
  /** Artifact kinds the target takes. */
  accepts: string[];
  limits: HostingTargetLimits;
  regions: HostingRegionOption[];
  memoryOptionsMb: number[];
}

export interface HostingUsageResponse {
  /** `YYYY-MM`. */
  month: string;
  currency: string;
  meters: { meter: HostingUsageMeter; quantity: number; included: number; amount: number }[];
  limits: HostingPlanLimits;
}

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

export interface HostingConfigApplyResult {
  problems: { path: string; message: string }[];
  /** False for a dry run or when there were problems. */
  applied: boolean;
  /** One line per change, in order. */
  summary: string[];
}

export interface HostingDatabaseOption {
  kind: HostingDatabaseKind;
  pluginId: string;
  pluginName: string;
  resourceTypeId: string;
  resourceTypeName: string;
  /** `provisioned` only where we hold credentials. */
  sources: HostingDatabaseSource[];
  accounts: { id: string; name: string }[];
  /** The engine branches per preview. */
  branches: boolean;
}

export interface HostingLogPage {
  lines: HostingLogLine[];
  /** Pass as `after` to read what arrived since. */
  cursor: string | null;
}

export type HostingMetricsWindow = "1h" | "24h" | "7d" | "30d";

export interface HostingSeriesPoint {
  at: string;
  value: number;
}

export interface HostingMetricsResponse {
  window: HostingMetricsWindow;
  services: {
    serviceId: string;
    name: string;
    requests: HostingSeriesPoint[];
    errors: HostingSeriesPoint[];
    p95Ms: HostingSeriesPoint[];
    cpuMs: HostingSeriesPoint[];
    memoryMb: HostingSeriesPoint[];
    instances: HostingSeriesPoint[];
  }[];
}

export interface HostingRouteCostsResponse {
  currency: string;
  routes: HostingRouteCost[];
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

export interface HostingRouteInput {
  host?: string | null;
  path: string;
  methods?: string[] | null;
  targets: HostingRouteTarget[];
  fallback?: HostingPlacement | null;
  requirements?: HostingTargetLimits | null;
}

export interface HostingVariableUpsertInput {
  /** `[A-Z_][A-Z0-9_]*`. */
  name: string;
  environmentId?: string | null;
  serviceId?: string | null;
  value:
    | { kind: "plain"; value: string }
    /** Write-only: never read back. */
    | { kind: "secret"; value: string }
    | { kind: "database"; databaseId: string; output: string };
}

export interface HostingDatabaseCreateInput {
  name: string;
  kind: HostingDatabaseKind;
  source: HostingDatabaseSource;
  pluginId: string;
  resourceTypeId: string;
  accountId?: string | null;
  /** `attached`: the existing resource's id, from the picker. */
  resourceId?: string | null;
  /** `provider`: the plugin's create form values (region filled from the location). */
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
  /** Stop at `planned` and wait for `applyHostingRelease`. */
  planOnly?: boolean;
  /** End every pin to older releases at once (a security fix). */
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const seg = encodeURIComponent;

function project(projectId: string): string {
  return `/hosting/projects/${seg(projectId)}`;
}

function environment(projectId: string, environmentId: string): string {
  return `${project(projectId)}/environments/${seg(environmentId)}`;
}

function query(params: Record<string, string | number | undefined | null>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    parts.push(`${seg(key)}=${seg(String(value))}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

/** A JSON endpoint answered with no body: the server broke its contract. */
function need<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`Infrawrench answered ${what} with no body.`);
  return value;
}

function send(method: string, body?: unknown): RequestInit {
  return body === undefined ? { method } : { method, body: JSON.stringify(body) };
}

// ---------------------------------------------------------------------------
// Organization-wide (`hosting:read`)
// ---------------------------------------------------------------------------

/** Metros, areas and jurisdictions, for the location picker. */
export async function fetchHostingLocations(
  api: CloudFetch,
  orgId: string,
): Promise<HostingLocationsResponse> {
  const res = await api.org<HostingLocationsResponse>(orgId, "/hosting/locations");
  return res ?? { metros: [], areas: [], jurisdictions: [] };
}

/** Where services can run, each with its limits and regions (distances from `location`). */
export async function fetchHostingPlacements(
  api: CloudFetch,
  orgId: string,
  location?: string,
): Promise<HostingPlacementOption[]> {
  const res = await api.org<{ placements: HostingPlacementOption[] }>(
    orgId,
    `/hosting/placements${query({ location })}`,
  );
  return res?.placements ?? [];
}

/** A month's metered usage and the plan's limits; `month` is `YYYY-MM`, default this one. */
export async function fetchHostingUsage(
  api: CloudFetch,
  orgId: string,
  month?: string,
): Promise<HostingUsageResponse> {
  return need(
    await api.org<HostingUsageResponse>(orgId, `/hosting/usage${query({ month })}`),
    "the usage request",
  );
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export async function listHostingProjects(
  api: CloudFetch,
  orgId: string,
): Promise<HostingProjectSummary[]> {
  const res = await api.org<{ projects: HostingProjectSummary[] }>(orgId, "/hosting/projects");
  return res?.projects ?? [];
}

/** `hosting:write`. */
export async function createHostingProject(
  api: CloudFetch,
  orgId: string,
  body: HostingProjectCreateInput,
): Promise<HostingProjectDetail> {
  return need(
    await api.org<HostingProjectDetail>(orgId, "/hosting/projects", send("POST", body)),
    "project creation",
  );
}

export async function getHostingProject(
  api: CloudFetch,
  orgId: string,
  projectId: string,
): Promise<HostingProjectDetail> {
  return need(
    await api.org<HostingProjectDetail>(orgId, project(projectId)),
    "the project request",
  );
}

/** `hosting:write`. */
export async function updateHostingProject(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: HostingProjectUpdateInput,
): Promise<HostingProject> {
  return need(
    await api.org<HostingProject>(orgId, project(projectId), send("PATCH", body)),
    "the project update",
  );
}

/** `hosting:write`. Tears down every environment. */
export async function deleteHostingProject(
  api: CloudFetch,
  orgId: string,
  projectId: string,
): Promise<void> {
  await api.org<null>(orgId, project(projectId), send("DELETE"));
}

/** The project as `.infrawrench/app.yml`. */
export async function exportHostingConfig(
  api: CloudFetch,
  orgId: string,
  projectId: string,
): Promise<string> {
  const res = await api.org<{ yaml: string }>(orgId, `${project(projectId)}/config`);
  return need(res, "the config export").yaml;
}

/** `hosting:write`. Apply an app.yml; `dryRun` reports what would change. */
export async function applyHostingConfig(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: { yaml: string; dryRun?: boolean },
): Promise<HostingConfigApplyResult> {
  return need(
    await api.org<HostingConfigApplyResult>(
      orgId,
      `${project(projectId)}/config`,
      send("POST", body),
    ),
    "the config apply",
  );
}

// ---------------------------------------------------------------------------
// Services (`hosting:write`)
// ---------------------------------------------------------------------------

export async function createHostingService(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: HostingServiceInput,
): Promise<HostingService> {
  return need(
    await api.org<HostingService>(orgId, `${project(projectId)}/services`, send("POST", body)),
    "service creation",
  );
}

export async function updateHostingService(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  serviceId: string,
  body: HostingServiceInput,
): Promise<HostingService> {
  return need(
    await api.org<HostingService>(
      orgId,
      `${project(projectId)}/services/${seg(serviceId)}`,
      send("PATCH", body),
    ),
    "the service update",
  );
}

export async function deleteHostingService(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  serviceId: string,
): Promise<void> {
  await api.org<null>(orgId, `${project(projectId)}/services/${seg(serviceId)}`, send("DELETE"));
}

// ---------------------------------------------------------------------------
// Environments (`hosting:write`)
// ---------------------------------------------------------------------------

export async function createHostingEnvironment(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: HostingEnvironmentCreateInput,
): Promise<HostingEnvironment> {
  return need(
    await api.org<HostingEnvironment>(
      orgId,
      `${project(projectId)}/environments`,
      send("POST", body),
    ),
    "environment creation",
  );
}

export async function updateHostingEnvironment(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  body: HostingEnvironmentUpdateInput,
): Promise<HostingEnvironment> {
  return need(
    await api.org<HostingEnvironment>(
      orgId,
      environment(projectId, environmentId),
      send("PATCH", body),
    ),
    "the environment update",
  );
}

export async function deleteHostingEnvironment(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
): Promise<void> {
  await api.org<null>(orgId, environment(projectId, environmentId), send("DELETE"));
}

/** Where every placement would land for `location` (`hosting:read`); changes nothing. */
export async function resolveHostingEnvironmentLocation(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  location: HostingLocation,
): Promise<HostingLocationResolution> {
  return need(
    await api.org<HostingLocationResolution>(
      orgId,
      `${environment(projectId, environmentId)}/resolve-location`,
      send("POST", { location }),
    ),
    "the location resolution",
  );
}

/** Replace the environment's whole route table (served from the next deploy). */
export async function replaceHostingRoutes(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  routes: HostingRouteInput[],
): Promise<HostingRoute[]> {
  const res = await api.org<{ routes: HostingRoute[] }>(
    orgId,
    `${environment(projectId, environmentId)}/routes`,
    send("PUT", { routes }),
  );
  return need(res, "the route update").routes;
}

// ---------------------------------------------------------------------------
// Variables (`hosting:write`)
// ---------------------------------------------------------------------------

export async function upsertHostingVariable(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: HostingVariableUpsertInput,
): Promise<HostingVariable> {
  return need(
    await api.org<HostingVariable>(orgId, `${project(projectId)}/variables`, send("POST", body)),
    "the variable update",
  );
}

export async function deleteHostingVariable(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  variableId: string,
): Promise<void> {
  await api.org<null>(orgId, `${project(projectId)}/variables/${seg(variableId)}`, send("DELETE"));
}

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------

/** The "Add a database" picker: every kind, plugin, source and account (`hosting:read`). */
export async function fetchHostingDatabaseOptions(
  api: CloudFetch,
  orgId: string,
  projectId: string,
): Promise<HostingDatabaseOption[]> {
  const res = await api.org<{ options: HostingDatabaseOption[] }>(
    orgId,
    `${project(projectId)}/database-options`,
  );
  return res?.options ?? [];
}

/** `hosting:write`. */
export async function createHostingDatabase(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  body: HostingDatabaseCreateInput,
): Promise<HostingDatabase> {
  return need(
    await api.org<HostingDatabase>(orgId, `${project(projectId)}/databases`, send("POST", body)),
    "database creation",
  );
}

/** `hosting:write`. */
export async function updateHostingDatabase(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  databaseId: string,
  body: HostingDatabaseUpdateInput,
): Promise<HostingDatabase> {
  return need(
    await api.org<HostingDatabase>(
      orgId,
      `${project(projectId)}/databases/${seg(databaseId)}`,
      send("PATCH", body),
    ),
    "the database update",
  );
}

/** `hosting:write`. One we provisioned keeps a final backup; an attached one is only detached. */
export async function deleteHostingDatabase(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  databaseId: string,
): Promise<void> {
  await api.org<null>(orgId, `${project(projectId)}/databases/${seg(databaseId)}`, send("DELETE"));
}

/** `hosting:write`. Move a database we provisioned into the team's connected account. */
export async function moveHostingDatabase(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  databaseId: string,
  accountId: string,
): Promise<HostingDatabase> {
  return need(
    await api.org<HostingDatabase>(
      orgId,
      `${project(projectId)}/databases/${seg(databaseId)}/move`,
      send("POST", { accountId }),
    ),
    "the database move",
  );
}

// ---------------------------------------------------------------------------
// Domains (`hosting:write`)
// ---------------------------------------------------------------------------

export async function addHostingDomain(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  hostname: string,
): Promise<HostingDomain> {
  return need(
    await api.org<HostingDomain>(
      orgId,
      `${environment(projectId, environmentId)}/domains`,
      send("POST", { hostname }),
    ),
    "the domain creation",
  );
}

export async function verifyHostingDomain(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<HostingDomain> {
  return need(
    await api.org<HostingDomain>(
      orgId,
      `${environment(projectId, environmentId)}/domains/${seg(domainId)}/verify`,
      send("POST"),
    ),
    "the domain check",
  );
}

export async function deleteHostingDomain(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<void> {
  await api.org<null>(
    orgId,
    `${environment(projectId, environmentId)}/domains/${seg(domainId)}`,
    send("DELETE"),
  );
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

/** Newest first (`hosting:read`). */
export async function listHostingReleases(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  limit?: number,
): Promise<HostingRelease[]> {
  const res = await api.org<{ releases: HostingRelease[] }>(
    orgId,
    `${environment(projectId, environmentId)}/releases${query({ limit })}`,
  );
  return res?.releases ?? [];
}

/** Start a release (`hosting:deploy`); `planOnly` stops at `planned`. */
export async function deployHostingEnvironment(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  body: HostingDeployInput = {},
): Promise<HostingRelease> {
  return need(
    await api.org<HostingRelease>(
      orgId,
      `${environment(projectId, environmentId)}/deploy`,
      send("POST", body),
    ),
    "the deploy",
  );
}

export async function getHostingRelease(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return need(
    await api.org<HostingRelease>(orgId, `${project(projectId)}/releases/${seg(releaseId)}`),
    "the release request",
  );
}

async function releaseAction(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
  action: "apply" | "cancel" | "rollback" | "promote",
): Promise<HostingRelease> {
  return need(
    await api.org<HostingRelease>(
      orgId,
      `${project(projectId)}/releases/${seg(releaseId)}/${action}`,
      send("POST"),
    ),
    `the release ${action}`,
  );
}

/** Go ahead with a `planned` release (`hosting:deploy`). */
export function applyHostingRelease(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return releaseAction(api, orgId, projectId, releaseId, "apply");
}

/** Stop a release that is not live yet (`hosting:deploy`). */
export function cancelHostingRelease(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return releaseAction(api, orgId, projectId, releaseId, "cancel");
}

/** Flip back to a retained release, routes and variables included (`hosting:deploy`). */
export function rollbackHostingRelease(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return releaseAction(api, orgId, projectId, releaseId, "rollback");
}

/** Deploy a preview's release to production (`hosting:deploy`). */
export function promoteHostingRelease(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return releaseAction(api, orgId, projectId, releaseId, "promote");
}

/** Send `weight` percent of new sessions to `releaseId` (`hosting:deploy`); 0 ends the canary. */
export async function setHostingCanary(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  body: { releaseId: string; weight: number },
): Promise<HostingEnvironment> {
  return need(
    await api.org<HostingEnvironment>(
      orgId,
      `${environment(projectId, environmentId)}/canary`,
      send("POST", body),
    ),
    "the canary update",
  );
}

/** Move every pinned browser to the current release and prune older ones (`hosting:deploy`). */
export async function revokeHostingPins(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
): Promise<HostingEnvironment> {
  return need(
    await api.org<HostingEnvironment>(
      orgId,
      `${environment(projectId, environmentId)}/revoke-pins`,
      send("POST"),
    ),
    "the pin revocation",
  );
}

// ---------------------------------------------------------------------------
// Logs, metrics, costs (`hosting:read`)
// ---------------------------------------------------------------------------

export async function fetchHostingLogs(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  params: HostingLogQuery = {},
): Promise<HostingLogPage> {
  const res = await api.org<HostingLogPage>(
    orgId,
    `${environment(projectId, environmentId)}/logs${query({ ...params })}`,
  );
  return res ?? { lines: [], cursor: params.after ?? null };
}

export async function fetchHostingMetrics(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
  window: HostingMetricsWindow = "24h",
): Promise<HostingMetricsResponse> {
  const res = await api.org<HostingMetricsResponse>(
    orgId,
    `${environment(projectId, environmentId)}/metrics${query({ window })}`,
  );
  return res ?? { window, services: [] };
}

export async function fetchHostingRouteCosts(
  api: CloudFetch,
  orgId: string,
  projectId: string,
  environmentId: string,
): Promise<HostingRouteCostsResponse> {
  return need(
    await api.org<HostingRouteCostsResponse>(
      orgId,
      `${environment(projectId, environmentId)}/route-costs`,
    ),
    "the route costs request",
  );
}
