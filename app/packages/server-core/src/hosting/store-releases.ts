/**
 * Reading releases (the engine writes them) and the two settings of a
 * database node that are plain configuration (its name and what previews
 * get). Creating, moving and deleting nodes is the engine's.
 */
import { and, desc, eq } from "drizzle-orm";
import {
  HOSTING_PREVIEW_STRATEGIES,
  validateHostingSlug,
  type HostingDatabase,
  type HostingEnvironment,
  type HostingPreviewStrategy,
  type HostingRelease,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { hostingDatabases, hostingReleases } from "../db/hosting-schema.js";
import type { HostingActor } from "./engine.js";
import {
  badRequest,
  conflict,
  notFound,
  requireEnvironment,
  requireProject,
  toHostingDatabase,
  toHostingEnvironment,
  toHostingRelease,
  type HostingReleaseRow,
} from "./store-shared.js";

export const DEFAULT_HOSTING_RELEASE_PAGE = 50;
export const MAX_HOSTING_RELEASE_PAGE = 200;

/** An environment's releases, newest first. */
export async function listHostingReleases(
  organizationId: string,
  projectId: string,
  environmentId: string,
  limit: number = DEFAULT_HOSTING_RELEASE_PAGE,
): Promise<HostingRelease[]> {
  await requireProject(organizationId, projectId);
  await requireEnvironment(projectId, environmentId);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HOSTING_RELEASE_PAGE) {
    throw badRequest(`limit is between 1 and ${MAX_HOSTING_RELEASE_PAGE}`);
  }
  const rows = await db
    .select()
    .from(hostingReleases)
    .where(eq(hostingReleases.environmentId, environmentId))
    .orderBy(desc(hostingReleases.number))
    .limit(limit);
  return rows.map(toHostingRelease);
}

/** A release of the project, or a 404. */
export async function requireRelease(
  organizationId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingReleaseRow> {
  await requireProject(organizationId, projectId);
  const [row] = await db
    .select()
    .from(hostingReleases)
    .where(and(eq(hostingReleases.id, releaseId), eq(hostingReleases.projectId, projectId)))
    .limit(1);
  if (!row) throw notFound("Release not found");
  return row;
}

export async function getHostingRelease(
  organizationId: string,
  projectId: string,
  releaseId: string,
): Promise<HostingRelease> {
  return toHostingRelease(await requireRelease(organizationId, projectId, releaseId));
}

export interface HostingDatabaseUpdateInput {
  name?: string;
  previewStrategy?: HostingPreviewStrategy;
}

/**
 * Rename a database node or change what preview environments get. The new
 * strategy applies to previews created from now on; existing branches stay.
 */
export async function updateHostingDatabase(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
  input: HostingDatabaseUpdateInput,
): Promise<HostingDatabase> {
  await requireProject(actor.organizationId, projectId);
  const patch: Partial<typeof hostingDatabases.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const name = input.name.trim();
    const problem = validateHostingSlug(name);
    if (problem) throw badRequest(`Name: ${problem}`);
    patch.name = name;
  }
  if (input.previewStrategy !== undefined) {
    if (!(HOSTING_PREVIEW_STRATEGIES as readonly string[]).includes(input.previewStrategy)) {
      throw badRequest(`Unknown preview strategy: ${String(input.previewStrategy)}`);
    }
    patch.previewStrategy = input.previewStrategy;
  }
  try {
    const [row] = await db
      .update(hostingDatabases)
      .set(patch)
      .where(and(eq(hostingDatabases.id, databaseId), eq(hostingDatabases.projectId, projectId)))
      .returning();
    if (!row) throw notFound("Database not found");
    return toHostingDatabase(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`A database named ${input.name} already exists`);
    throw err;
  }
}

/** A database node of the project, or a 404 (before the engine is asked to change it). */
export async function requireDatabase(
  organizationId: string,
  projectId: string,
  databaseId: string,
): Promise<HostingDatabase> {
  await requireProject(organizationId, projectId);
  const [row] = await db
    .select()
    .from(hostingDatabases)
    .where(and(eq(hostingDatabases.id, databaseId), eq(hostingDatabases.projectId, projectId)))
    .limit(1);
  if (!row) throw notFound("Database not found");
  return toHostingDatabase(row);
}

/** An environment of the project in this organization, as the model (for answers after engine calls). */
export async function getHostingEnvironment(
  organizationId: string,
  projectId: string,
  environmentId: string,
): Promise<HostingEnvironment> {
  await requireProject(organizationId, projectId);
  return toHostingEnvironment(await requireEnvironment(projectId, environmentId));
}
