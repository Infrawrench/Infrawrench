/**
 * The half of the engine that only writes rows: recording a release for the
 * deploy pass, pushes from the forge, the router's dirty mark, and marking a
 * project or environment for teardown. Everything slow (builds, plugins,
 * Cloudflare, the fleet) is a pass's, which picks the rows up.
 *
 * **This module runs inside the forge's Worker** (`enqueuePushDeploys`, from
 * its push handling), so it imports drizzle, `db`, client-core and the
 * store's shared helpers and nothing else: no plugin loader, no provider SDK,
 * no Node-only module. The forge imports `@infrawrench/server-core/hosting/push`,
 * never `./engine`, whose lazy imports would bring the rest of the engine
 * into its bundle.
 */
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  hostingEnvironmentHostname,
  initialHostingSteps,
  type HostingRelease,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { gitNamespaces } from "../db/git-schema.js";
import {
  hostingDomains,
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
} from "../db/hosting-schema.js";
import type { HostingActor, HostingDeployInput } from "./engine.js";
import {
  badRequest,
  conflict,
  hostingAppDomain,
  hostingLimitsForOrganization,
  newHostingId,
  notFound,
  requireEnvironment,
  requireProject,
  toHostingRelease,
  type HostingEnvironmentRow,
  type HostingReleaseRow,
  type HostingTx,
} from "./store-shared.js";

/** Statuses a release is still on its way to live in. */
export const IN_FLIGHT_STATUSES = ["building", "planned", "deploying"] as const;

const SHA = /^[0-9a-f]{40}$/;

// ---------------------------------------------------------------------------
// The router's dirty mark
// ---------------------------------------------------------------------------

/** Bump the environment's router version so the publish pass sends the router a new bundle. */
export async function markRouterDirty(environmentId: string, tx: HostingTx = db): Promise<void> {
  await tx
    .update(hostingEnvironments)
    .set({ routerVersion: sql`${hostingEnvironments.routerVersion} + 1`, updatedAt: new Date() })
    .where(eq(hostingEnvironments.id, environmentId));
}

// ---------------------------------------------------------------------------
// Recording a release
// ---------------------------------------------------------------------------

export interface NewRelease {
  organizationId: string;
  projectId: string;
  environmentId: string;
  trigger: HostingReleaseRow["trigger"];
  commitSha: string | null;
  commitMessage: string | null;
  branch: string | null;
  createdByUserId: string | null;
  createdBy: string | null;
  sourceReleaseId: string | null;
  planOnly: boolean;
  revokePins: boolean;
}

/**
 * Insert a `building` release, numbered after the environment's last, due
 * now. The environment row is locked for the numbering. A release that is
 * not plan-only supersedes the environment's releases that have not started
 * deploying: they are cancelled, so a burst of pushes builds the last one.
 */
export async function insertRelease(tx: HostingTx, input: NewRelease): Promise<HostingReleaseRow> {
  await tx
    .select({ id: hostingEnvironments.id })
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, input.environmentId))
    .for("update");
  const [last] = await tx
    .select({ number: sql<number>`coalesce(max(${hostingReleases.number}), 0)` })
    .from(hostingReleases)
    .where(eq(hostingReleases.environmentId, input.environmentId));
  const number = Number(last?.number ?? 0) + 1;
  const now = new Date();
  if (!input.planOnly) {
    await tx
      .update(hostingReleases)
      .set({
        status: "cancelled",
        error: `Superseded by release ${number}`,
        nextStepAt: null,
        claimedUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(hostingReleases.environmentId, input.environmentId),
          inArray(hostingReleases.status, ["building", "planned"]),
          eq(hostingReleases.planOnly, false),
        ),
      );
  }
  const [row] = await tx
    .insert(hostingReleases)
    .values({
      id: newHostingId(),
      environmentId: input.environmentId,
      projectId: input.projectId,
      organizationId: input.organizationId,
      number,
      status: "building",
      trigger: input.trigger,
      commitSha: input.commitSha,
      commitMessage: input.commitMessage,
      branch: input.branch,
      createdByUserId: input.createdByUserId,
      createdBy: input.createdBy,
      sourceReleaseId: input.sourceReleaseId,
      planOnly: input.planOnly,
      revokePins: input.revokePins,
      steps: initialHostingSteps(),
      targets: [],
      nextStepAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row!;
}

function commitMessageLine(message: string | null | undefined): string | null {
  if (!message) return null;
  const line = message.split("\n", 1)[0]!.trim();
  return line ? line.slice(0, 500) : null;
}

/** Record a release `building` and leave it to the deploy pass. Returns at once. */
export async function requestDeploy(
  actor: HostingActor,
  input: HostingDeployInput,
): Promise<HostingRelease> {
  const project = await requireProject(actor.organizationId, input.projectId);
  const environment = await requireEnvironment(project.id, input.environmentId);
  if (!project.repository) {
    throw badRequest("Connect the project to a repository before deploying it.");
  }
  const commitSha = input.commitSha?.trim().toLowerCase() || null;
  if (commitSha !== null && !SHA.test(commitSha)) {
    throw badRequest("A commit is its full 40-character id.");
  }
  let sourceReleaseId: string | null = null;
  if (input.sourceReleaseId) {
    const [source] = await db
      .select({ id: hostingReleases.id })
      .from(hostingReleases)
      .where(
        and(
          eq(hostingReleases.id, input.sourceReleaseId),
          eq(hostingReleases.projectId, project.id),
        ),
      )
      .limit(1);
    if (!source) throw notFound("Release not found");
    sourceReleaseId = source.id;
  }
  const branch =
    input.branch?.trim() ||
    environment.branch ||
    (environment.kind === "production" ? project.productionBranch : null);
  const row = await db.transaction((tx) =>
    insertRelease(tx, {
      organizationId: actor.organizationId,
      projectId: project.id,
      environmentId: environment.id,
      trigger: input.trigger,
      commitSha,
      commitMessage: commitMessageLine(input.commitMessage),
      branch,
      createdByUserId: actor.userId,
      createdBy: actor.displayName,
      sourceReleaseId,
      planOnly: input.planOnly ?? false,
      revokePins: input.revokePins ?? false,
    }),
  );
  return toHostingRelease(row);
}

// ---------------------------------------------------------------------------
// Teardown marks
// ---------------------------------------------------------------------------

/** Cancel the environments' releases that have not gone live. */
async function cancelInFlight(tx: HostingTx, environmentIds: readonly string[], why: string) {
  if (environmentIds.length === 0) return;
  await tx
    .update(hostingReleases)
    .set({
      status: "cancelled",
      error: why,
      nextStepAt: null,
      claimedUntil: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(hostingReleases.environmentId, [...environmentIds]),
        inArray(hostingReleases.status, [...IN_FLIGHT_STATUSES]),
      ),
    );
}

/** Mark the project deleting; the teardown pass removes what it deployed, then the row. */
export async function beginProjectTeardown(actor: HostingActor, projectId: string): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  await db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .update(hostingProjects)
      .set({ deletingAt: now, updatedAt: now })
      .where(and(eq(hostingProjects.id, project.id), isNull(hostingProjects.deletingAt)));
    const envs = await tx
      .update(hostingEnvironments)
      .set({ deletingAt: now, updatedAt: now })
      .where(
        and(eq(hostingEnvironments.projectId, project.id), isNull(hostingEnvironments.deletingAt)),
      )
      .returning({ id: hostingEnvironments.id });
    await cancelInFlight(
      tx,
      envs.map((e) => e.id),
      "The project is being deleted",
    );
  });
}

async function markEnvironmentDeleting(tx: HostingTx, environment: HostingEnvironmentRow) {
  const now = new Date();
  await tx
    .update(hostingEnvironments)
    .set({ deletingAt: now, updatedAt: now })
    .where(and(eq(hostingEnvironments.id, environment.id), isNull(hostingEnvironments.deletingAt)));
  await cancelInFlight(tx, [environment.id], "The environment is being deleted");
}

/** The same for one preview environment. Production is refused. */
export async function beginEnvironmentTeardown(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  if (environment.kind === "production") {
    throw conflict("The production environment goes with its project.");
  }
  await db.transaction((tx) => markEnvironmentDeleting(tx, environment));
}

// ---------------------------------------------------------------------------
// Pushes from the forge
// ---------------------------------------------------------------------------

/** What a push does to one project: the pure decision, for tests. */
export type PushAction =
  | { kind: "deploy"; environment: "production" }
  | { kind: "deploy"; environment: "preview"; create: boolean }
  | { kind: "teardown"; environmentId: string }
  | { kind: "none"; reason: string };

export function pushAction(input: {
  productionBranch: string;
  branch: string;
  commitSha: string | null;
  /** The live preview environment of this branch, if any. */
  preview: { id: string } | null;
  /** Live preview environments the project has. */
  previewCount: number;
  maxPreviewEnvironments: number;
}): PushAction {
  if (input.branch === input.productionBranch) {
    return input.commitSha === null
      ? { kind: "none", reason: "the production branch was deleted; production keeps serving" }
      : { kind: "deploy", environment: "production" };
  }
  if (input.commitSha === null) {
    return input.preview
      ? { kind: "teardown", environmentId: input.preview.id }
      : { kind: "none", reason: "no preview environment for a deleted branch" };
  }
  if (input.preview) return { kind: "deploy", environment: "preview", create: false };
  if (input.previewCount >= input.maxPreviewEnvironments) {
    return { kind: "none", reason: "the plan's preview environments are all in use" };
  }
  return { kind: "deploy", environment: "preview", create: true };
}

const MAX_BRANCH_LENGTH = 200;

/**
 * The Infrawrench organisation that owns a forge repository's namespace
 * (`owner` of `owner/name`), or null when the namespace is a person's or does
 * not exist. Hosting only ever deploys a repository into the organisation
 * that owns it.
 */
export async function repositoryOwnerOrganization(
  repository: string,
  tx: HostingTx = db,
): Promise<string | null> {
  const owner = repository.split("/")[0]?.toLowerCase();
  if (!owner) return null;
  const [row] = await tx
    .select({ organizationId: gitNamespaces.organizationId })
    .from(gitNamespaces)
    .where(and(eq(gitNamespaces.slugLower, owner), eq(gitNamespaces.kind, "org")))
    .limit(1);
  return row?.organizationId ?? null;
}

/**
 * A push to a forge repository, from the forge's event handling. Runs inside
 * the forge's Worker too, so it only reads and writes rows: it records
 * `building` releases (and creates or removes a preview environment) and the
 * deploy pass does the rest. A push already recorded for a commit (a
 * redelivered event) records nothing again.
 */
export async function enqueuePushDeploys(input: {
  repository: string;
  branch: string;
  commitSha: string | null;
  commitMessage: string | null;
  pusher: string | null;
}): Promise<void> {
  const branch = input.branch.replace(/^refs\/heads\//, "");
  if (!branch || branch.length > MAX_BRANCH_LENGTH) return;
  const commitSha = input.commitSha?.toLowerCase() ?? null;
  if (commitSha !== null && !SHA.test(commitSha)) return;
  // Only the organisation that owns the repository's namespace deploys it: a
  // project anywhere else naming the same `owner/name` gets nothing.
  const owner = await repositoryOwnerOrganization(input.repository);
  if (owner === null) return;
  const projects = await db
    .select()
    .from(hostingProjects)
    .where(
      and(
        eq(hostingProjects.organizationId, owner),
        sql`lower(${hostingProjects.repository}) = ${input.repository.toLowerCase()}`,
        isNull(hostingProjects.deletingAt),
      ),
    );
  for (const project of projects) {
    try {
      await pushToProject(project, { ...input, branch, commitSha });
    } catch (err) {
      // One project's failure never stops the next one's deploy.
      console.error(
        `[hosting] push to ${project.id} not recorded: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

async function pushToProject(
  project: typeof hostingProjects.$inferSelect,
  push: {
    branch: string;
    commitSha: string | null;
    commitMessage: string | null;
    pusher: string | null;
  },
): Promise<void> {
  const environments = await db
    .select()
    .from(hostingEnvironments)
    .where(
      and(eq(hostingEnvironments.projectId, project.id), isNull(hostingEnvironments.deletingAt)),
    );
  const production = environments.find((e) => e.kind === "production");
  if (!production) return;
  const previews = environments.filter((e) => e.kind === "preview");
  const preview = previews.find((e) => e.branch === push.branch) ?? null;
  const limits = await hostingLimitsForOrganization(project.organizationId);
  const action = pushAction({
    productionBranch: project.productionBranch,
    branch: push.branch,
    commitSha: push.commitSha,
    preview,
    previewCount: previews.length,
    maxPreviewEnvironments: limits.maxPreviewEnvironments,
  });
  if (action.kind === "none") return;
  if (action.kind === "teardown") {
    await db.transaction((tx) => markEnvironmentDeleting(tx, preview!));
    return;
  }

  await db.transaction(async (tx) => {
    let environmentId: string;
    if (action.environment === "production") environmentId = production.id;
    else if (!action.create) environmentId = preview!.id;
    else environmentId = await insertPreview(tx, project, production, push.branch);

    // A redelivered push: the commit already has a release here that did not fail.
    const [already] = await tx
      .select({ id: hostingReleases.id })
      .from(hostingReleases)
      .where(
        and(
          eq(hostingReleases.environmentId, environmentId),
          eq(hostingReleases.commitSha, push.commitSha!),
          ne(hostingReleases.status, "failed"),
          ne(hostingReleases.status, "cancelled"),
        ),
      )
      .orderBy(desc(hostingReleases.number))
      .limit(1);
    if (already) return;
    await insertRelease(tx, {
      organizationId: project.organizationId,
      projectId: project.id,
      environmentId,
      trigger: "push",
      commitSha: push.commitSha,
      commitMessage: commitMessageLine(push.commitMessage),
      branch: push.branch,
      createdByUserId: null,
      createdBy: push.pusher,
      sourceReleaseId: null,
      planOnly: false,
      revokePins: false,
    });
  });
}

/** A preview environment for a branch, at production's location, with its platform hostname. */
async function insertPreview(
  tx: HostingTx,
  project: typeof hostingProjects.$inferSelect,
  production: HostingEnvironmentRow,
  branch: string,
): Promise<string> {
  const id = newHostingId();
  const hostname = hostingEnvironmentHostname({
    projectSlug: project.slug,
    environmentName: branch,
    kind: "preview",
    appDomain: hostingAppDomain(),
  });
  try {
    await tx.insert(hostingEnvironments).values({
      id,
      projectId: project.id,
      organizationId: project.organizationId,
      name: branch,
      branch,
      kind: "preview",
      location: production.location,
      hostname,
      skewWindowHours: production.skewWindowHours,
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new Error(`a preview environment for ${branch} would reuse a name or hostname`);
    }
    throw err;
  }
  await tx.insert(hostingDomains).values({
    id: newHostingId(),
    environmentId: id,
    projectId: project.id,
    organizationId: project.organizationId,
    hostname,
    kind: "platform",
    status: "active",
  });
  return id;
}
