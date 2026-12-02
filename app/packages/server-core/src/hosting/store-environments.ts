/**
 * Hosting environments: preview environments (production comes with the
 * project), location and skew window, and deletion through the engine's
 * teardown.
 */
import { and, count, eq, isNull } from "drizzle-orm";
import type { HostingEnvironment, HostingLocation } from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { hostingEnvironments } from "../db/hosting-schema.js";
import { beginEnvironmentTeardown, markRouterDirty, type HostingActor } from "./engine.js";
import { checkBranch, insertEnvironment } from "./store-projects.js";
import {
  badRequest,
  checkLocation,
  checkName,
  conflict,
  forbidden,
  hostingLimitsForOrganization,
  productionEnvironment,
  requireEnvironment,
  requireProject,
  toHostingEnvironment,
} from "./store-shared.js";

/** The database's own bound on the column (`hosting_environments_skew_range`). */
const MAX_SKEW_WINDOW_HOURS = 720;

export interface HostingEnvironmentCreateInput {
  name: string;
  branch?: string | null;
  location?: HostingLocation;
}

export async function createHostingEnvironment(
  actor: HostingActor,
  projectId: string,
  input: HostingEnvironmentCreateInput,
): Promise<HostingEnvironment> {
  const project = await requireProject(actor.organizationId, projectId);
  const name = checkName(input.name, "Name", 100);
  const branch =
    input.branch === undefined || input.branch === null ? null : checkBranch(input.branch);
  if (branch !== null && branch === project.productionBranch) {
    throw conflict(`${branch} is the production branch`);
  }
  const location = input.location !== undefined ? checkLocation(input.location) : null;

  const limits = await hostingLimitsForOrganization(actor.organizationId);
  const id = await db.transaction(async (tx) => {
    const production = await productionEnvironment(projectId, tx);
    // Previews across the organization count against the plan, not per project.
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(hostingEnvironments)
      .where(
        and(
          eq(hostingEnvironments.organizationId, actor.organizationId),
          eq(hostingEnvironments.kind, "preview"),
          isNull(hostingEnvironments.deletingAt),
        ),
      );
    if (Number(n) >= limits.maxPreviewEnvironments) {
      throw forbidden(
        `This plan allows ${limits.maxPreviewEnvironments} preview environment${
          limits.maxPreviewEnvironments === 1 ? "" : "s"
        }`,
      );
    }
    if (branch !== null) {
      const [taken] = await tx
        .select({ id: hostingEnvironments.id })
        .from(hostingEnvironments)
        .where(
          and(eq(hostingEnvironments.projectId, projectId), eq(hostingEnvironments.branch, branch)),
        )
        .limit(1);
      if (taken) throw conflict(`An environment already follows ${branch}`);
    }
    try {
      return await insertEnvironment(tx, {
        organizationId: actor.organizationId,
        projectId,
        projectSlug: project.slug,
        name,
        branch,
        kind: "preview",
        location: location ?? production.location,
        skewWindowHours: Math.min(production.skewWindowHours, limits.maxSkewWindowHours),
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict(`An environment named ${name} already exists, or its address is taken`);
      }
      throw err;
    }
  });
  return toHostingEnvironment(await requireEnvironment(projectId, id));
}

export interface HostingEnvironmentUpdateInput {
  location?: HostingLocation;
  skewWindowHours?: number;
}

/**
 * A location change waits for the next deploy, whose plan lists what moves.
 * A skew window change reaches the router at once (its bundle carries it).
 */
export async function updateHostingEnvironment(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  input: HostingEnvironmentUpdateInput,
): Promise<HostingEnvironment> {
  await requireProject(actor.organizationId, projectId);
  const current = await requireEnvironment(projectId, environmentId);
  const patch: Partial<typeof hostingEnvironments.$inferInsert> = { updatedAt: new Date() };
  if (input.location !== undefined) patch.location = checkLocation(input.location);
  let skewChanged = false;
  if (input.skewWindowHours !== undefined) {
    const hours = input.skewWindowHours;
    const limits = await hostingLimitsForOrganization(actor.organizationId);
    const max = Math.min(MAX_SKEW_WINDOW_HOURS, limits.maxSkewWindowHours);
    if (!Number.isInteger(hours) || hours < 0 || hours > max) {
      throw badRequest(`The skew window is between 0 and ${max} hours on this plan`);
    }
    patch.skewWindowHours = hours;
    skewChanged = hours !== current.skewWindowHours;
  }
  const [row] = await db
    .update(hostingEnvironments)
    .set(patch)
    .where(eq(hostingEnvironments.id, environmentId))
    .returning();
  if (skewChanged) await markRouterDirty(environmentId);
  return toHostingEnvironment(row!);
}

/** Stop serving a preview environment and tear it down. Production is refused. */
export async function deleteHostingEnvironment(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<HostingEnvironment> {
  await requireProject(actor.organizationId, projectId);
  const current = await requireEnvironment(projectId, environmentId);
  if (current.kind === "production") {
    throw badRequest("Production is deleted with its project, not on its own");
  }
  await beginEnvironmentTeardown(actor, projectId, environmentId);
  await markRouterDirty(environmentId);
  return toHostingEnvironment(current);
}
