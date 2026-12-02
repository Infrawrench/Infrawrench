/**
 * Rows a step reads around its release: the project, the environment and
 * the configuration rows, plus small conversions the steps share.
 */
import { and, asc, eq, isNull, or } from "drizzle-orm";
import type { HostingService } from "@infrawrench/client-core";
import { db } from "../db/client.js";
import {
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
  hostingRoutes,
  hostingServices,
  hostingVariables,
} from "../db/hosting-schema.js";
import type { DesiredService } from "./desired.js";
import type {
  HostingEnvironmentRow,
  HostingProjectRow,
  HostingReleaseRow,
  HostingVariableRow,
} from "./store-shared.js";

export interface ReleaseScope {
  project: HostingProjectRow;
  environment: HostingEnvironmentRow;
}

/** The release's project and environment; null when either is gone. */
export async function releaseScope(release: HostingReleaseRow): Promise<ReleaseScope | null> {
  const [project] = await db
    .select()
    .from(hostingProjects)
    .where(eq(hostingProjects.id, release.projectId))
    .limit(1);
  const [environment] = await db
    .select()
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, release.environmentId))
    .limit(1);
  if (!project || !environment) return null;
  return { project, environment };
}

export async function projectServices(projectId: string) {
  return db
    .select()
    .from(hostingServices)
    .where(eq(hostingServices.projectId, projectId))
    .orderBy(asc(hostingServices.name));
}

export async function environmentRoutes(environmentId: string) {
  return db
    .select()
    .from(hostingRoutes)
    .where(eq(hostingRoutes.environmentId, environmentId))
    .orderBy(asc(hostingRoutes.order));
}

/** Every variable that can reach a service of this environment (project-wide or the environment's). */
export async function environmentVariables(
  projectId: string,
  environmentId: string,
): Promise<HostingVariableRow[]> {
  return db
    .select()
    .from(hostingVariables)
    .where(
      and(
        eq(hostingVariables.projectId, projectId),
        or(
          isNull(hostingVariables.environmentId),
          eq(hostingVariables.environmentId, environmentId),
        ),
      ),
    );
}

/**
 * The variables one service gets, by name: the most specific wins
 * (environment and service, then service, then environment, then project).
 */
export function variablesForService(
  rows: readonly HostingVariableRow[],
  serviceId: string,
): Map<string, HostingVariableRow> {
  const rank = (v: HostingVariableRow) =>
    (v.serviceId !== null ? 2 : 0) + (v.environmentId !== null ? 1 : 0);
  const out = new Map<string, HostingVariableRow>();
  for (const row of rows) {
    if (row.serviceId !== null && row.serviceId !== serviceId) continue;
    const prior = out.get(row.name);
    if (!prior || rank(row) > rank(prior)) out.set(row.name, row);
  }
  return out;
}

/** A desired service as the model's service, for client-core's compile and validate. */
export function asModelService(
  projectId: string,
  service: DesiredService,
  at: Date,
): HostingService {
  return {
    id: service.id,
    projectId,
    name: service.name,
    shape: service.shape,
    build: service.build,
    scaling: service.scaling,
    port: service.port,
    healthCheck: service.healthCheck,
    schedule: service.schedule,
    placement: service.placement,
    location: service.location,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
  };
}

/** Save fields on a release (the step's own records; the machine owns status and steps). */
export async function updateRelease(
  id: string,
  patch: Partial<typeof hostingReleases.$inferInsert>,
): Promise<void> {
  await db
    .update(hostingReleases)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(hostingReleases.id, id));
}
