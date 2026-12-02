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

import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { hostingReleases } from "../db/hosting-schema.js";
import { GatewayOnlyError } from "../runtime/gateway-only.js";
import * as push from "./push.js";
import { engineStateOf } from "./state.js";
import {
  badRequest,
  conflict,
  notFound,
  productionEnvironment,
  requireProject,
  toHostingRelease,
} from "./store-shared.js";

/*
 * Only `./push` (rows and SQL, Worker-safe) and the store helpers load with
 * this module; the rest is imported on first use, so the forge's Worker and
 * the API's edge Worker can import this module for `enqueuePushDeploys`,
 * `markRouterDirty` and the reads without bundling the gateway's work.
 *
 * `./flip` (through the upload step), `./placements` and `./databases` reach
 * the plugin loader, so they sit behind the `__INFRAWRENCH_EDGE_PLUGINS__`
 * ternary as `ci/runs.ts` `lendingCode` does: esbuild drops the ruled-out
 * branch with its import(), and on the edge the call throws
 * `GatewayOnlyError`, which hands the request to the gateway. `./domains`
 * (fetch to Cloudflare) and `./telemetry` (SQL) are Worker-safe and load
 * anywhere, so ingest and the reads answer on the edge.
 */
const flip = () =>
  globalThis.__INFRAWRENCH_EDGE_PLUGINS__
    ? Promise.reject(new GatewayOnlyError("Switching what an environment serves"))
    : import("./flip.js");
const placements = () =>
  globalThis.__INFRAWRENCH_EDGE_PLUGINS__
    ? Promise.reject(new GatewayOnlyError("Hosting placements"))
    : import("./placements.js");
const databases = () =>
  globalThis.__INFRAWRENCH_EDGE_PLUGINS__
    ? Promise.reject(new GatewayOnlyError("Hosting databases"))
    : import("./databases.js");
const domains = () => import("./domains.js");
const telemetry = () => import("./telemetry.js");

async function projectRelease(organizationId: string, projectId: string, releaseId: string) {
  const project = await requireProject(organizationId, projectId);
  const [row] = await db
    .select()
    .from(hostingReleases)
    .where(and(eq(hostingReleases.id, releaseId), eq(hostingReleases.projectId, project.id)))
    .limit(1);
  if (!row) throw notFound("Release not found");
  return { project, release: row };
}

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
  return push.requestDeploy(actor, input);
}

/** Continue a `planned` release (one made with `planOnly`). */
export async function applyRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  const { release } = await projectRelease(actor.organizationId, projectId, releaseId);
  if (release.status !== "planned") throw conflict("Only a planned release can be applied.");
  const [row] = await db
    .update(hostingReleases)
    .set({
      status: "deploying",
      planOnly: false,
      nextStepAt: new Date(),
      claimedUntil: null,
      attempts: 0,
      updatedAt: new Date(),
    })
    .where(and(eq(hostingReleases.id, release.id), eq(hostingReleases.status, "planned")))
    .returning();
  if (!row) throw conflict("The release changed; reload it.");
  return toHostingRelease(row);
}

/** Stop a release before its flip. A live or settled release is a conflict. */
export async function cancelRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  const { release } = await projectRelease(actor.organizationId, projectId, releaseId);
  if (!(push.IN_FLIGHT_STATUSES as readonly string[]).includes(release.status)) {
    throw conflict("Only a release that has not gone live can be cancelled.");
  }
  const now = new Date();
  const [row] = await db
    .update(hostingReleases)
    .set({
      status: "cancelled",
      error: `Cancelled${actor.displayName ? ` by ${actor.displayName}` : ""}`,
      nextStepAt: null,
      claimedUntil: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(hostingReleases.id, release.id),
        inArray(hostingReleases.status, [...push.IN_FLIGHT_STATUSES]),
      ),
    )
    .returning();
  if (!row) throw conflict("The release changed; reload it.");
  // Its build and its expand migrations stop too (each an ordinary CI run of
  // this organization, `ci/hosting-runs.ts`); what it uploaded is removed by
  // the prune pass.
  const runIds = [release.buildRunId, engineStateOf(release.planInput)?.expandRunId].filter(
    (id): id is string => typeof id === "string" && id.length > 0,
  );
  if (runIds.length > 0) {
    const { cancelRun } = await import("../ci/runs.js");
    for (const runId of runIds) {
      try {
        await cancelRun(actor.organizationId, runId);
      } catch {
        // Already finished, or not cancellable: nothing to stop.
      }
    }
  }
  return toHostingRelease(row);
}

/** Flip the environment back to a retained release, at once. */
export async function rollbackToRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return (await flip()).rollbackToRelease(actor, projectId, releaseId);
}

/** Deploy production from a preview release's commit. */
export async function promoteRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  const { project, release } = await projectRelease(actor.organizationId, projectId, releaseId);
  const production = await productionEnvironment(project.id);
  if (release.environmentId === production.id)
    throw badRequest("The release is already production's.");
  if (!release.commitSha) throw conflict("The release has no commit to promote.");
  if (!["live", "retained"].includes(release.status)) {
    throw conflict("Only a release that went live can be promoted.");
  }
  return push.requestDeploy(actor, {
    projectId: project.id,
    environmentId: production.id,
    trigger: "promote",
    commitSha: release.commitSha,
    commitMessage: release.commitMessage,
    branch: release.branch,
    sourceReleaseId: release.id,
  });
}

/** Send `weight` percent of new sessions to `releaseId`; 0 ends the split. */
export async function setCanary(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  releaseId: string,
  weight: number,
): Promise<void> {
  return (await flip()).setCanary(actor, projectId, environmentId, releaseId, weight);
}

/** End the skew window now: every pin moves to current, older releases are pruned. */
export async function revokePins(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<void> {
  return (await flip()).revokePins(actor, projectId, environmentId);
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
  return push.enqueuePushDeploys(input);
}

/** Bump the environment's router version so the publish pass sends the router a new bundle. */
export async function markRouterDirty(environmentId: string): Promise<void> {
  return push.markRouterDirty(environmentId);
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
  return (await placements()).listPlacementOptions(organizationId, location);
}

/** Where a location would put every placement and stateful piece of the environment. */
export async function resolveEnvironmentLocation(
  organizationId: string,
  projectId: string,
  environmentId: string,
  location: HostingLocation,
): Promise<HostingLocationResolution> {
  return (await placements()).resolveEnvironmentLocation(
    organizationId,
    projectId,
    environmentId,
    location,
  );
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
  return (await databases()).listDatabaseOptions(organizationId, projectId);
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
  return (await databases()).createDatabaseNode(actor, projectId, input);
}

export async function deleteDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
): Promise<void> {
  return (await databases()).deleteDatabaseNode(actor, projectId, databaseId);
}

export async function moveDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
  accountId: string,
): Promise<HostingDatabase> {
  return (await databases()).moveDatabaseNode(actor, projectId, databaseId, accountId);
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
  return (await domains()).addCustomDomain(actor, projectId, environmentId, hostname);
}

export async function verifyCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<HostingDomain> {
  return (await domains()).verifyCustomDomain(actor, projectId, environmentId, domainId);
}

export async function removeCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<void> {
  return (await domains()).removeCustomDomain(actor, projectId, environmentId, domainId);
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

/** Mark the project deleting; the teardown pass removes what it deployed, then the row. */
export async function beginProjectTeardown(actor: HostingActor, projectId: string): Promise<void> {
  return push.beginProjectTeardown(actor, projectId);
}

/** The same for one preview environment. Production is refused. */
export async function beginEnvironmentTeardown(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<void> {
  return push.beginEnvironmentTeardown(actor, projectId, environmentId);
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
  return (await telemetry()).readHostingLogs(organizationId, projectId, environmentId, query);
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
  return (await telemetry()).readHostingMetrics(organizationId, projectId, environmentId, window);
}

export async function readRouteCosts(
  organizationId: string,
  projectId: string,
  environmentId: string,
): Promise<{ currency: string; routes: HostingRouteCost[] }> {
  return (await telemetry()).readRouteCosts(organizationId, projectId, environmentId);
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
  return (await telemetry()).readHostingUsage(organizationId, month);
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
    /** What the site's Workers fetched (router `outbound` points); billed as egress. */
    outboundBytes?: number | undefined;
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
  return (await telemetry()).ingestHostingBatch(batch);
}
