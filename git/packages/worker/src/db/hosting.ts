/**
 * Infrawrench Hosting as a branch page reads it: the app's `hosting_*` tables,
 * read here and written only by the app. Three reads, each by the owning
 * organisation: the projects naming a repository, their environments for a
 * branch, and each environment's newest release.
 *
 * Nothing here reads `hosting_variables` (a secret's sealed value lives
 * there) or a release's `variables`, `artifacts` or `plan_input`: a branch
 * page shows a URL, a status, steps and a plan, and a plan names variables
 * without values.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
} from "@infrawrench/server-core/db/schema";
import { db } from "./client";

export interface HostingProjectRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly productionBranch: string;
}

export interface HostingEnvironmentRow {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly branch: string | null;
  readonly kind: "production" | "preview";
  readonly hostname: string;
}

export type HostingReleaseRow = Pick<
  typeof hostingReleases.$inferSelect,
  | "id"
  | "environmentId"
  | "number"
  | "status"
  | "commitSha"
  | "commitMessage"
  | "createdAt"
  | "liveAt"
  | "steps"
  | "plan"
>;

/** What a branch deploys to in one organisation, as rows. */
export interface BranchHostingRows {
  readonly projects: readonly HostingProjectRow[];
  readonly environments: readonly HostingEnvironmentRow[];
  readonly releases: readonly HostingReleaseRow[];
}

const NOTHING: BranchHostingRows = { projects: [], environments: [], releases: [] };

/**
 * The projects of `organizationId` that deploy `repository` (`owner/name`,
 * compared without case as the push handler does), the environment of each
 * for `branch` (its preview, or production when `branch` is the project's
 * production branch) and each environment's newest release. A project of
 * another organisation naming the same repository is never read.
 */
export async function branchHosting(input: {
  readonly organizationId: string;
  readonly repository: string;
  readonly branch: string;
}): Promise<BranchHostingRows> {
  const projects = await db
    .select({
      id: hostingProjects.id,
      name: hostingProjects.name,
      slug: hostingProjects.slug,
      productionBranch: hostingProjects.productionBranch,
    })
    .from(hostingProjects)
    .where(
      and(
        eq(hostingProjects.organizationId, input.organizationId),
        sql`lower(${hostingProjects.repository}) = ${input.repository.toLowerCase()}`,
        isNull(hostingProjects.deletingAt),
      ),
    )
    .orderBy(hostingProjects.name);
  if (projects.length === 0) return NOTHING;

  const productionOf = projects.filter((p) => p.productionBranch === input.branch).map((p) => p.id);
  const environments = await db
    .select({
      id: hostingEnvironments.id,
      projectId: hostingEnvironments.projectId,
      name: hostingEnvironments.name,
      branch: hostingEnvironments.branch,
      kind: hostingEnvironments.kind,
      hostname: hostingEnvironments.hostname,
    })
    .from(hostingEnvironments)
    .where(
      and(
        eq(hostingEnvironments.organizationId, input.organizationId),
        inArray(
          hostingEnvironments.projectId,
          projects.map((p) => p.id),
        ),
        isNull(hostingEnvironments.deletingAt),
        or(
          and(
            eq(hostingEnvironments.kind, "preview"),
            eq(hostingEnvironments.branch, input.branch),
          ),
          productionOf.length > 0
            ? and(
                eq(hostingEnvironments.kind, "production"),
                inArray(hostingEnvironments.projectId, productionOf),
              )
            : undefined,
        ),
      ),
    );
  if (environments.length === 0) return { projects, environments: [], releases: [] };

  const releases = await db
    .selectDistinctOn([hostingReleases.environmentId], {
      id: hostingReleases.id,
      environmentId: hostingReleases.environmentId,
      number: hostingReleases.number,
      status: hostingReleases.status,
      commitSha: hostingReleases.commitSha,
      commitMessage: hostingReleases.commitMessage,
      createdAt: hostingReleases.createdAt,
      liveAt: hostingReleases.liveAt,
      steps: hostingReleases.steps,
      plan: hostingReleases.plan,
    })
    .from(hostingReleases)
    .where(
      and(
        eq(hostingReleases.organizationId, input.organizationId),
        inArray(
          hostingReleases.environmentId,
          environments.map((e) => e.id),
        ),
      ),
    )
    .orderBy(hostingReleases.environmentId, desc(hostingReleases.number));

  return { projects, environments, releases };
}
