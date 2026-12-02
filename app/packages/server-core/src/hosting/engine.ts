/**
 * Hosting: the deploy engine's entry points.
 *
 * The API handlers (`web/src/http/domains/hosting/`) call these for anything
 * beyond plain configuration rows: deploys and the release lifecycle, the
 * router, deploy targets in connected accounts, databases, domains, logs,
 * metrics and usage. Configuration rows (projects, services, environments,
 * routes, variables, app.yml) are `./store`.
 *
 * Errors a caller can act on are `HostingError` (`./errors`), which the
 * handlers map to 400/403/404/409. Anything else is a 500.
 */
import type {
  HostingDatabase,
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingDomain,
  HostingLocation,
  HostingLocationResolution,
  HostingLogLine,
  HostingPlacement,
  HostingPreviewStrategy,
  HostingRelease,
  HostingRouteCost,
  HostingTargetLimits,
  HostingUsageMeter,
  HostingPlanLimits,
} from "@infrawrench/client-core";

const TODO = (): never => {
  throw new Error("hosting engine: not implemented yet");
};

/** Who is acting, for audit, plan limits and `createdBy`. */
export interface HostingActor {
  organizationId: string;
  userId: string | null;
  /** Shown on a release as who started it. */
  displayName: string | null;
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

export interface HostingDeployInput {
  projectId: string;
  environmentId: string;
  trigger: "manual" | "cli" | "push" | "promote";
  /** Null: the environment branch's head. */
  commitSha?: string | null;
  commitMessage?: string | null;
  branch?: string | null;
  planOnly?: boolean;
  revokePins?: boolean;
  sourceReleaseId?: string | null;
}

/** Record a release `building` and leave it to the deploy pass. Returns at once. */
export async function requestDeploy(
  actor: HostingActor,
  input: HostingDeployInput,
): Promise<HostingRelease> {
  return TODO();
}

/** Continue a `planned` release (one made with `planOnly`). */
export async function applyRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return TODO();
}

/** Stop a release before its flip. A live or settled release is a conflict. */
export async function cancelRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return TODO();
}

/** Flip the environment back to a retained release, at once. */
export async function rollbackToRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return TODO();
}

/** Deploy production from a preview release's commit. */
export async function promoteRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return TODO();
}

/** Send `weight` percent of new sessions to `releaseId`; 0 ends the split. */
export async function setCanary(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  releaseId: string,
  weight: number,
): Promise<void> {
  return TODO();
}

/** End the skew window now: every pin moves to current, older releases are pruned. */
export async function revokePins(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<void> {
  return TODO();
}

/**
 * A push to a forge repository, from the forge's event handling. Runs inside
 * the forge's Worker too, so it only reads and writes rows (no plugin, no
 * provider, no Node-only import): it records `building` releases (and
 * creates or removes a preview environment) and the deploy pass does the rest.
 */
export async function enqueuePushDeploys(input: {
  repository: string;
  branch: string;
  /** Null when the branch was deleted. */
  commitSha: string | null;
  commitMessage: string | null;
  pusher: string | null;
}): Promise<void> {
  return TODO();
}

/** Bump the environment's router version so the publish pass sends the router a new bundle. */
export async function markRouterDirty(environmentId: string): Promise<void> {
  return TODO();
}

// ---------------------------------------------------------------------------
// Placements and locations
// ---------------------------------------------------------------------------

export interface HostingPlacementOption {
  placement: HostingPlacement;
  key: string;
  label: string;
  pluginId: string | null;
  accountName: string | null;
  targetLabel: string | null;
  accepts: string[];
  limits: HostingTargetLimits;
  regions: {
    id: string;
    label: string;
    country: string | null;
    lat: number | null;
    lon: number | null;
    distanceKm: number | null;
  }[];
  memoryOptionsMb: number[];
}

/** Infrawrench plus every connected account whose plugin declares a deploy target. */
export async function listPlacementOptions(
  organizationId: string,
  location: string | null,
): Promise<HostingPlacementOption[]> {
  return TODO();
}

/** Where a location would put every placement and stateful piece of the environment. */
export async function resolveEnvironmentLocation(
  organizationId: string,
  projectId: string,
  environmentId: string,
  location: HostingLocation,
): Promise<HostingLocationResolution> {
  return TODO();
}

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------

export interface HostingDatabaseOption {
  kind: HostingDatabaseKind;
  pluginId: string;
  pluginName: string;
  resourceTypeId: string;
  resourceTypeName: string;
  sources: HostingDatabaseSource[];
  accounts: { id: string; name: string }[];
  branches: boolean;
}

export async function listDatabaseOptions(
  organizationId: string,
  projectId: string,
): Promise<HostingDatabaseOption[]> {
  return TODO();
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

/** Records the node (and its connection variable) and starts creating or attaching it. */
export async function createDatabaseNode(
  actor: HostingActor,
  projectId: string,
  input: HostingDatabaseCreateInput,
): Promise<HostingDatabase> {
  return TODO();
}

export async function deleteDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
): Promise<void> {
  return TODO();
}

export async function moveDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
  accountId: string,
): Promise<HostingDatabase> {
  return TODO();
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

export async function addCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  hostname: string,
): Promise<HostingDomain> {
  return TODO();
}

export async function verifyCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<HostingDomain> {
  return TODO();
}

export async function removeCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<void> {
  return TODO();
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

/** Mark the project deleting; the teardown pass removes what it deployed, then the row. */
export async function beginProjectTeardown(actor: HostingActor, projectId: string): Promise<void> {
  return TODO();
}

/** The same for one preview environment. Production is refused. */
export async function beginEnvironmentTeardown(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<void> {
  return TODO();
}

// ---------------------------------------------------------------------------
// Logs, metrics, costs, usage
// ---------------------------------------------------------------------------

export interface HostingLogQuery {
  after?: string;
  serviceId?: string;
  releaseId?: string;
  source?: HostingLogLine["source"];
  level?: HostingLogLine["level"];
  q?: string;
  limit?: number;
}

export async function readHostingLogs(
  organizationId: string,
  projectId: string,
  environmentId: string,
  query: HostingLogQuery,
): Promise<{ lines: HostingLogLine[]; cursor: string | null }> {
  return TODO();
}

export interface HostingMetricsResult {
  window: "1h" | "24h" | "7d" | "30d";
  services: {
    serviceId: string;
    name: string;
    requests: { at: string; value: number }[];
    errors: { at: string; value: number }[];
    p95Ms: { at: string; value: number }[];
    cpuMs: { at: string; value: number }[];
    memoryMb: { at: string; value: number }[];
    instances: { at: string; value: number }[];
  }[];
}

export async function readHostingMetrics(
  organizationId: string,
  projectId: string,
  environmentId: string,
  window: HostingMetricsResult["window"],
): Promise<HostingMetricsResult> {
  return TODO();
}

export async function readRouteCosts(
  organizationId: string,
  projectId: string,
  environmentId: string,
): Promise<{ currency: string; routes: HostingRouteCost[] }> {
  return TODO();
}

export interface HostingUsageResult {
  month: string;
  currency: string;
  meters: { meter: HostingUsageMeter; quantity: number; included: number; amount: number }[];
  limits: HostingPlanLimits;
}

export async function readHostingUsage(
  organizationId: string,
  month: string | null,
): Promise<HostingUsageResult> {
  return TODO();
}

/** A batch from our router, tail Worker or VM fleet (already authenticated). */
export async function ingestHostingBatch(batch: {
  usage?: readonly {
    environmentId: string;
    releaseId: string | null;
    routeId: string | null;
    placementKey: string;
    minute: string;
    requests: number;
    errors: number;
    durationMsTotal: number;
    p50Ms: number | null;
    p95Ms: number | null;
    cpuMs: number;
    egressBytes: number;
  }[];
  logs?: readonly { environmentId: string; line: HostingLogLine }[];
  instances?: readonly {
    environmentId: string;
    releaseId: string;
    serviceId: string;
    site: string;
    instances: number;
    cpuMs: number;
    memoryGbSeconds: number;
    at: string;
  }[];
}): Promise<void> {
  return TODO();
}
