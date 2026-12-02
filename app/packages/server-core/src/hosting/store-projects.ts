/**
 * Hosting projects: list, create (with the production environment and its
 * platform address), read whole, update, delete.
 */
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  gitNamespaceSlugProblem,
  gitNameProblemMessage,
  gitRepositoryNameProblem,
  GIT_NAME_MAX_LENGTH,
  GIT_REPOSITORY_NAME_MAX_LENGTH,
  hostingEnvironmentHostname,
  hostingSlug,
  isValidGitRefName,
  validateHostingSlug,
  type HostingDatabase,
  type HostingDomain,
  type HostingEnvironment,
  type HostingLocation,
  type HostingProject,
  type HostingRelease,
  type HostingReleaseStatus,
  type HostingRoute,
  type HostingService,
  type HostingVariable,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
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
import { beginProjectTeardown, type HostingActor } from "./engine.js";
import { repositoryOwnerOrganization } from "./push.js";
import {
  badRequest,
  checkLocation,
  checkName,
  conflict,
  forbidden,
  hostingAppDomain,
  hostingEnvironmentUrl,
  hostingLimitsForOrganization,
  newHostingId,
  requireProject,
  toHostingDatabase,
  toHostingDomain,
  toHostingEnvironment,
  toHostingProject,
  toHostingRelease,
  toHostingRoute,
  toHostingService,
  toHostingVariable,
  type HostingTx,
} from "./store-shared.js";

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
  /** Secrets masked: `{ kind: "secret", set: true }`. */
  variables: HostingVariable[];
  databases: HostingDatabase[];
  domains: HostingDomain[];
  /** The newest release of each environment. */
  latestReleases: HostingRelease[];
}

const MAX_CANVAS_NODES = 1000;

/** `owner/name` on the forge, by the forge's own name rules; null clears it. */
export function checkRepository(repository: string | null): string | null {
  if (repository === null) return null;
  const trimmed = repository.trim();
  if (!trimmed) return null;
  const parts = trimmed.split("/");
  if (parts.length !== 2) throw badRequest("Repository must be owner/name");
  const [owner, name] = parts as [string, string];
  const ownerProblem = gitNamespaceSlugProblem(owner);
  if (ownerProblem) {
    throw badRequest(
      `Repository owner: ${gitNameProblemMessage(ownerProblem, GIT_NAME_MAX_LENGTH)}`,
    );
  }
  const nameProblem = gitRepositoryNameProblem(name);
  if (nameProblem) {
    throw badRequest(
      `Repository name: ${gitNameProblemMessage(nameProblem, GIT_REPOSITORY_NAME_MAX_LENGTH)}`,
    );
  }
  return `${owner}/${name}`;
}

/**
 * `checkRepository`, and the repository's namespace must be this
 * organisation's on the forge: a project can never claim (and receive the
 * pushes of) a repository another organisation or a person owns.
 */
export async function checkOwnRepository(
  organizationId: string,
  repository: string | null,
): Promise<string | null> {
  const checked = checkRepository(repository);
  if (checked === null) return null;
  if ((await repositoryOwnerOrganization(checked)) !== organizationId) {
    throw badRequest("Repository must be in this organization's namespace on the forge");
  }
  return checked;
}

export function checkBranch(branch: string, what = "Branch"): string {
  const trimmed = branch.trim();
  if (!trimmed || !isValidGitRefName(trimmed))
    throw badRequest(`${what} is not a valid branch name`);
  return trimmed;
}

function checkCanvas(
  canvas: Record<string, { x: number; y: number }>,
): Record<string, { x: number; y: number }> {
  const entries = Object.entries(canvas);
  if (entries.length > MAX_CANVAS_NODES) {
    throw badRequest(`The canvas holds at most ${MAX_CANVAS_NODES} nodes`);
  }
  const out: Record<string, { x: number; y: number }> = {};
  for (const [id, { x, y }] of entries) {
    if (id.length > 200) throw badRequest("Canvas node ids are at most 200 characters");
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw badRequest("Canvas positions must be finite numbers");
    }
    out[id] = { x, y };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listHostingProjects(
  organizationId: string,
): Promise<HostingProjectSummary[]> {
  const projects = await db
    .select()
    .from(hostingProjects)
    .where(
      and(eq(hostingProjects.organizationId, organizationId), isNull(hostingProjects.deletingAt)),
    )
    .orderBy(asc(hostingProjects.name));
  if (projects.length === 0) return [];
  const ids = projects.map((p) => p.id);

  const [serviceCounts, environments] = await Promise.all([
    db
      .select({ projectId: hostingServices.projectId, n: count() })
      .from(hostingServices)
      .where(inArray(hostingServices.projectId, ids))
      .groupBy(hostingServices.projectId),
    db
      .select()
      .from(hostingEnvironments)
      .where(
        and(inArray(hostingEnvironments.projectId, ids), isNull(hostingEnvironments.deletingAt)),
      ),
  ]);
  const production = environments.filter((e) => e.kind === "production");
  // The newest release of each production environment, one row each.
  const newest =
    production.length === 0
      ? []
      : await db
          .selectDistinctOn([hostingReleases.environmentId])
          .from(hostingReleases)
          .where(
            inArray(
              hostingReleases.environmentId,
              production.map((e) => e.id),
            ),
          )
          .orderBy(hostingReleases.environmentId, desc(hostingReleases.number));

  const services = new Map(serviceCounts.map((r) => [r.projectId, Number(r.n)]));
  const releaseByEnv = new Map(newest.map((r) => [r.environmentId, r]));
  return projects.map((row) => {
    const prod = production.find((e) => e.projectId === row.id);
    const release = prod ? releaseByEnv.get(prod.id) : undefined;
    return {
      project: toHostingProject(row),
      serviceCount: services.get(row.id) ?? 0,
      environmentCount: environments.filter((e) => e.projectId === row.id).length,
      production: prod
        ? {
            environmentId: prod.id,
            url: hostingEnvironmentUrl(prod.hostname),
            releaseStatus: release?.status ?? null,
            releaseNumber: release?.number ?? null,
            liveAt: release?.liveAt ? release.liveAt.toISOString() : null,
          }
        : null,
    };
  });
}

/** Everything the canvas draws, with secrets masked. */
export async function getHostingProjectDetail(
  organizationId: string,
  projectId: string,
): Promise<HostingProjectDetail> {
  const project = await requireProject(organizationId, projectId);
  const [services, environments, routes, variables, databases, domains, latest] = await Promise.all(
    [
      db
        .select()
        .from(hostingServices)
        .where(eq(hostingServices.projectId, projectId))
        .orderBy(asc(hostingServices.name)),
      db
        .select()
        .from(hostingEnvironments)
        .where(
          and(eq(hostingEnvironments.projectId, projectId), isNull(hostingEnvironments.deletingAt)),
        )
        .orderBy(
          // Production first, then previews by name.
          sql`case when ${hostingEnvironments.kind} = 'production' then 0 else 1 end`,
          asc(hostingEnvironments.name),
        ),
      db
        .select()
        .from(hostingRoutes)
        .where(eq(hostingRoutes.projectId, projectId))
        .orderBy(asc(hostingRoutes.environmentId), asc(hostingRoutes.order)),
      db
        .select()
        .from(hostingVariables)
        .where(eq(hostingVariables.projectId, projectId))
        .orderBy(asc(hostingVariables.name)),
      db
        .select()
        .from(hostingDatabases)
        .where(eq(hostingDatabases.projectId, projectId))
        .orderBy(asc(hostingDatabases.name)),
      db
        .select()
        .from(hostingDomains)
        .where(eq(hostingDomains.projectId, projectId))
        .orderBy(asc(hostingDomains.hostname)),
      db
        .selectDistinctOn([hostingReleases.environmentId])
        .from(hostingReleases)
        .where(eq(hostingReleases.projectId, projectId))
        .orderBy(hostingReleases.environmentId, desc(hostingReleases.number)),
    ],
  );
  const live = new Set(environments.map((e) => e.id));
  return {
    project: toHostingProject(project),
    services: services.map(toHostingService),
    environments: environments.map(toHostingEnvironment),
    routes: routes.filter((r) => live.has(r.environmentId)).map(toHostingRoute),
    variables: variables.map(toHostingVariable),
    databases: databases.map(toHostingDatabase),
    domains: domains.filter((d) => live.has(d.environmentId)).map(toHostingDomain),
    latestReleases: latest.filter((r) => live.has(r.environmentId)).map(toHostingRelease),
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface HostingProjectCreateInput {
  name: string;
  slug?: string;
  repository?: string | null;
  productionBranch?: string;
  location: HostingLocation;
}

/** Insert an environment and its platform domain row, in `tx`. */
export async function insertEnvironment(
  tx: HostingTx,
  input: {
    organizationId: string;
    projectId: string;
    projectSlug: string;
    name: string;
    branch: string | null;
    kind: "production" | "preview";
    location: HostingLocation;
    skewWindowHours?: number;
  },
): Promise<string> {
  const id = newHostingId();
  const hostname = hostingEnvironmentHostname({
    projectSlug: input.projectSlug,
    environmentName: input.name,
    kind: input.kind,
    appDomain: hostingAppDomain(),
  });
  await tx.insert(hostingEnvironments).values({
    id,
    projectId: input.projectId,
    organizationId: input.organizationId,
    name: input.name,
    branch: input.branch,
    kind: input.kind,
    location: input.location,
    hostname,
    ...(input.skewWindowHours !== undefined ? { skewWindowHours: input.skewWindowHours } : {}),
  });
  await tx.insert(hostingDomains).values({
    id: newHostingId(),
    environmentId: id,
    projectId: input.projectId,
    organizationId: input.organizationId,
    hostname,
    kind: "platform",
    // Platform hostnames sit under the wildcard certificate of the user-app
    // domain, so they serve as soon as the router has a bundle.
    status: "active",
  });
  return id;
}

export async function createHostingProject(
  actor: HostingActor,
  input: HostingProjectCreateInput,
): Promise<HostingProjectDetail> {
  const organizationId = actor.organizationId;
  const name = checkName(input.name, "Name");
  const slug = input.slug !== undefined ? input.slug.trim() : hostingSlug(name);
  const slugProblem = validateHostingSlug(slug);
  if (slugProblem) throw badRequest(slugProblem);
  const repository = await checkOwnRepository(organizationId, input.repository ?? null);
  const productionBranch = checkBranch(input.productionBranch ?? "main", "Production branch");
  const location = checkLocation(input.location);

  const limits = await hostingLimitsForOrganization(organizationId);
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(hostingProjects)
    .where(eq(hostingProjects.organizationId, organizationId));
  if (Number(n) >= limits.maxProjects) {
    throw forbidden(
      `This plan allows ${limits.maxProjects} hosting project${limits.maxProjects === 1 ? "" : "s"}`,
    );
  }

  const id = newHostingId();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(hostingProjects).values({
        id,
        organizationId,
        name,
        slug,
        repository,
        productionBranch,
        createdByUserId: actor.userId,
      });
      await insertEnvironment(tx, {
        organizationId,
        projectId: id,
        projectSlug: slug,
        name: productionBranch,
        branch: productionBranch,
        kind: "production",
        location,
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Either the slug is this organization's already, or its address is
      // another organization's: both are a choice of another slug.
      throw conflict(`The slug "${slug}" is taken; choose another`);
    }
    throw err;
  }
  return getHostingProjectDetail(organizationId, id);
}

export interface HostingProjectUpdateInput {
  name?: string;
  repository?: string | null;
  productionBranch?: string;
  canvas?: Record<string, { x: number; y: number }>;
}

export async function updateHostingProject(
  actor: HostingActor,
  projectId: string,
  input: HostingProjectUpdateInput,
): Promise<HostingProject> {
  const current = await requireProject(actor.organizationId, projectId);
  const patch: Partial<typeof hostingProjects.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) patch.name = checkName(input.name, "Name");
  if (input.repository !== undefined) {
    patch.repository = await checkOwnRepository(actor.organizationId, input.repository);
  }
  if (input.canvas !== undefined) patch.canvas = checkCanvas(input.canvas);
  const branch =
    input.productionBranch !== undefined
      ? checkBranch(input.productionBranch, "Production branch")
      : undefined;
  if (branch !== undefined) patch.productionBranch = branch;

  const updated = await db.transaction(async (tx) => {
    if (branch !== undefined && branch !== current.productionBranch) {
      const [preview] = await tx
        .select({ id: hostingEnvironments.id })
        .from(hostingEnvironments)
        .where(
          and(
            eq(hostingEnvironments.projectId, projectId),
            eq(hostingEnvironments.kind, "preview"),
            eq(hostingEnvironments.branch, branch),
          ),
        )
        .limit(1);
      if (preview) {
        throw conflict(
          `A preview environment already follows ${branch}; delete it before making it production`,
        );
      }
      // Production follows the new branch from its next push. Its address
      // does not depend on the branch, so nothing moves on the router.
      try {
        await tx
          .update(hostingEnvironments)
          .set({ branch, name: branch, updatedAt: new Date() })
          .where(
            and(
              eq(hostingEnvironments.projectId, projectId),
              eq(hostingEnvironments.kind, "production"),
            ),
          );
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict(`An environment named ${branch} already exists`);
        }
        throw err;
      }
    }
    const [row] = await tx
      .update(hostingProjects)
      .set(patch)
      .where(eq(hostingProjects.id, projectId))
      .returning();
    return row!;
  });
  return toHostingProject(updated);
}

/** Stop serving and tear everything down; the engine's teardown pass removes the row. */
export async function deleteHostingProject(actor: HostingActor, projectId: string): Promise<void> {
  await requireProject(actor.organizationId, projectId);
  await beginProjectTeardown(actor, projectId);
}
