/**
 * Hosting configuration store: what every `store-*` module shares. Row to
 * model conversion (the wire shapes are client-core's hosting model one for
 * one), the organization's hosting limits, ownership lookups and the input
 * checks several writers make.
 *
 * Postgres only: nothing here calls a plugin or a provider, so the edge
 * Worker can serve every reader. The one exception is reading a connected
 * account's deploy target from its plugin's manifest (`./store-placements`),
 * which only reads metadata the edge registry carries too.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  HOSTING_JURISDICTIONS,
  hostingArea,
  hostingLimitsForPlan,
  hostingMetro,
  type HostingDatabase,
  type HostingDomain,
  type HostingEnvironment,
  type HostingLocation,
  type HostingPlanLimits,
  type HostingProject,
  type HostingRelease,
  type HostingRoute,
  type HostingService,
  type HostingVariable,
} from "@infrawrench/client-core";
import { db, type Db } from "../db/client.js";
import {
  hostingDatabases,
  hostingDomains,
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
  hostingRoutes,
  hostingServices,
  hostingVariables,
} from "../db/hosting-schema.js";
import { planAccess } from "../entitlements.js";
import { appDomain } from "./config.js";
import { HostingError } from "./errors.js";

/** The database handle or a transaction on it: every writer takes either. */
export type HostingTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export type HostingProjectRow = typeof hostingProjects.$inferSelect;
export type HostingServiceRow = typeof hostingServices.$inferSelect;
export type HostingEnvironmentRow = typeof hostingEnvironments.$inferSelect;
export type HostingRouteRow = typeof hostingRoutes.$inferSelect;
export type HostingVariableRow = typeof hostingVariables.$inferSelect;
export type HostingDatabaseRow = typeof hostingDatabases.$inferSelect;
export type HostingDomainRow = typeof hostingDomains.$inferSelect;
export type HostingReleaseRow = typeof hostingReleases.$inferSelect;

export const badRequest = (message: string) => new HostingError("bad-request", message);
export const forbidden = (message: string) => new HostingError("forbidden", message);
export const notFound = (message: string) => new HostingError("not-found", message);
export const conflict = (message: string) => new HostingError("conflict", message);

/** A new row id. The contract documents every hosting id as a UUID. */
export const newHostingId = (): string => crypto.randomUUID();

const iso = (d: Date): string => d.toISOString();
const isoOrNull = (d: Date | null): string | null => (d ? d.toISOString() : null);

// ---------------------------------------------------------------------------
// Rows to the model
// ---------------------------------------------------------------------------

export function toHostingProject(row: HostingProjectRow): HostingProject {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    slug: row.slug,
    repository: row.repository,
    productionBranch: row.productionBranch,
    canvas: row.canvas,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toHostingService(row: HostingServiceRow): HostingService {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    shape: row.shape,
    build: row.build,
    scaling: row.scaling,
    port: row.port,
    healthCheck: row.healthCheck ?? null,
    schedule: row.schedule,
    placement: row.placement,
    location: row.location ?? null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** The environment's platform URL, from its stored hostname. */
export const hostingEnvironmentUrl = (hostname: string): string => `https://${hostname}`;

export function toHostingEnvironment(row: HostingEnvironmentRow): HostingEnvironment {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    branch: row.branch,
    kind: row.kind,
    location: row.location,
    currentReleaseId: row.currentReleaseId,
    url: hostingEnvironmentUrl(row.hostname),
    skewWindowHours: row.skewWindowHours,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toHostingRoute(row: HostingRouteRow): HostingRoute {
  return {
    id: row.id,
    environmentId: row.environmentId,
    host: row.host,
    path: row.path,
    methods: row.methods ?? null,
    targets: row.targets,
    fallback: row.fallback ?? null,
    order: row.order,
    requirements: row.requirements ?? null,
  };
}

/**
 * A variable as every reader sees it. A secret is `{ kind: "secret", set:
 * true }` and nothing else: the sealed value never leaves the store.
 */
export function toHostingVariable(row: HostingVariableRow): HostingVariable {
  const value: HostingVariable["value"] =
    row.kind === "secret"
      ? { kind: "secret", set: row.sealedValue !== null }
      : row.kind === "database"
        ? { kind: "database", databaseId: row.databaseId ?? "", output: row.databaseOutput ?? "" }
        : { kind: "plain", value: row.plainValue ?? "" };
  return {
    id: row.id,
    projectId: row.projectId,
    environmentId: row.environmentId,
    serviceId: row.serviceId,
    name: row.name,
    value,
    updatedAt: iso(row.updatedAt),
  };
}

export function toHostingDatabase(row: HostingDatabaseRow): HostingDatabase {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    kind: row.kind,
    source: row.source,
    pluginId: row.pluginId,
    accountId: row.accountId,
    resourceTypeId: row.resourceTypeId,
    resourceId: row.resourceId,
    region: row.region,
    previewStrategy: row.previewStrategy,
    status: row.status,
    statusMessage: row.statusMessage,
    createdAt: iso(row.createdAt),
  };
}

export function toHostingDomain(row: HostingDomainRow): HostingDomain {
  return {
    id: row.id,
    environmentId: row.environmentId,
    hostname: row.hostname,
    kind: row.kind,
    status: row.status,
    verification: row.verification,
    createdAt: iso(row.createdAt),
  };
}

export function toHostingRelease(row: HostingReleaseRow): HostingRelease {
  return {
    id: row.id,
    environmentId: row.environmentId,
    number: row.number,
    status: row.status,
    trigger: row.trigger,
    commitSha: row.commitSha,
    commitMessage: row.commitMessage,
    branch: row.branch,
    createdBy: row.createdBy,
    sourceReleaseId: row.sourceReleaseId,
    steps: row.steps,
    targets: row.targets,
    plan: row.plan ?? null,
    routeTable: row.routeTable ?? null,
    variables: row.variables,
    liveAt: isoOrNull(row.liveAt),
    retainedUntil: isoOrNull(row.retainedUntil),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

// ---------------------------------------------------------------------------
// Plan limits
// ---------------------------------------------------------------------------

/**
 * The organization's hosting limits. Hosting reads the plan the way CI and
 * the forge do (`planAccess`): free or paid, keyed as client-core's
 * `HOSTING_PLAN_LIMITS` names them.
 */
export async function hostingLimitsForOrganization(
  organizationId: string,
): Promise<HostingPlanLimits> {
  const access = await planAccess(organizationId);
  return hostingLimitsForPlan(access.paid ? "paid" : "free");
}

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

/**
 * The project, when it is this organization's and not being torn down. A
 * project of another organization is a 404, never a 403: its existence is
 * not the caller's business.
 */
export async function requireProject(
  organizationId: string,
  projectId: string,
  tx: HostingTx = db,
): Promise<HostingProjectRow> {
  const [row] = await tx
    .select()
    .from(hostingProjects)
    .where(
      and(
        eq(hostingProjects.id, projectId),
        eq(hostingProjects.organizationId, organizationId),
        isNull(hostingProjects.deletingAt),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Project not found");
  return row;
}

/** An environment of the project, not being torn down. */
export async function requireEnvironment(
  projectId: string,
  environmentId: string,
  tx: HostingTx = db,
): Promise<HostingEnvironmentRow> {
  const [row] = await tx
    .select()
    .from(hostingEnvironments)
    .where(
      and(
        eq(hostingEnvironments.id, environmentId),
        eq(hostingEnvironments.projectId, projectId),
        isNull(hostingEnvironments.deletingAt),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Environment not found");
  return row;
}

export async function requireService(
  projectId: string,
  serviceId: string,
  tx: HostingTx = db,
): Promise<HostingServiceRow> {
  const [row] = await tx
    .select()
    .from(hostingServices)
    .where(and(eq(hostingServices.id, serviceId), eq(hostingServices.projectId, projectId)))
    .limit(1);
  if (!row) throw notFound("Service not found");
  return row;
}

/** The project's production environment. Every project has one from its creation. */
export async function productionEnvironment(
  projectId: string,
  tx: HostingTx = db,
): Promise<HostingEnvironmentRow> {
  const [row] = await tx
    .select()
    .from(hostingEnvironments)
    .where(
      and(eq(hostingEnvironments.projectId, projectId), eq(hostingEnvironments.kind, "production")),
    )
    .limit(1);
  if (!row) throw new Error(`hosting: project ${projectId} has no production environment`);
  return row;
}

// ---------------------------------------------------------------------------
// Input checks
// ---------------------------------------------------------------------------

/** A location naming a metro or an area that exists, with a known jurisdiction. */
export function checkLocation(location: HostingLocation): HostingLocation {
  if (location.kind === "metro") {
    if (!hostingMetro(location.metro)) throw badRequest(`Unknown metro: ${location.metro}`);
  } else if (!hostingArea(location.area)) {
    throw badRequest(`Unknown area: ${location.area}`);
  }
  if (
    location.jurisdiction !== null &&
    !(HOSTING_JURISDICTIONS as readonly string[]).includes(location.jurisdiction)
  ) {
    throw badRequest(`Unknown jurisdiction: ${String(location.jurisdiction)}`);
  }
  return location;
}

/**
 * A location from `app.yml`'s words: a metro or an area id, with an
 * optional jurisdiction. Null when the id names neither.
 */
export function locationFromId(
  id: string,
  jurisdiction: HostingLocation["jurisdiction"],
): HostingLocation | null {
  if (hostingMetro(id)) return { kind: "metro", metro: id, jurisdiction };
  if (hostingArea(id)) return { kind: "area", area: id, jurisdiction };
  return null;
}

/**
 * The user-app domain every platform hostname sits under. Unset, creating a
 * project or an environment is a 409 naming the variable (`./config`).
 */
export function hostingAppDomain(): string {
  return appDomain();
}

/** A display name of at most `max` characters, trimmed; refused when empty. */
export function checkName(name: string, what: string, max = 100): string {
  const trimmed = name.trim();
  if (!trimmed) throw badRequest(`${what} is required`);
  if (trimmed.length > max) throw badRequest(`${what} is longer than ${max} characters`);
  return trimmed;
}
