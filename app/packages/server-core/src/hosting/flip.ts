/**
 * Switching what an environment serves: the flip at the end of a deploy, a
 * rollback to a retained release, a canary split, revoking pins, and the
 * publish pass that sends the router whatever changed since.
 *
 * A switch is **one bundle publish, then one transaction**: the router gets
 * the whole new bundle in a single `PUT /__iw/admin/bundles/:env`, and only
 * then do the rows say so (the environment's current release, the release
 * live, the one before it retained with its window). A crash between the two
 * is repaired by running the switch again (the flip step retries; a rollback
 * is asked again), and a transaction that finds the environment moved under
 * it marks the router dirty so the publish pass sends what the rows say.
 *
 * Storage and the router are injected (`SwitchDeps`), so tests count
 * publishes without a database.
 */
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import {
  hostingReleaseCanRollback,
  hostingRetainedUntil,
  type HostingRelease,
  type HostingRouteTable,
  type HostingRouterBundle,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { hostingEnvironments, hostingReleases } from "../db/hosting-schema.js";
import type { HostingActor } from "./engine.js";
import {
  bundleFor,
  bundleSnapshot,
  currentBundle,
  releaseRouteTable,
  type BundleSnapshot,
} from "./bundle.js";
import { routerConfigured } from "./config.js";
import { describeError } from "./http.js";
import { markRouterDirty } from "./push.js";
import { routerAdmin, type RouterAdmin } from "./router-admin.js";
import { releaseScope, updateRelease } from "./scope.js";
import { engineStateOf } from "./state.js";
import type { StepContext, StepOutcome } from "./steps.js";
import {
  badRequest,
  conflict,
  notFound,
  requireEnvironment,
  requireProject,
  toHostingRelease,
} from "./store-shared.js";
import { releaseBackends } from "./upload.js";

/** What a switch writes, in one transaction. */
export interface SwitchCommit {
  environmentId: string;
  /** The release live when the snapshot was read; the commit refuses if it moved. */
  fromReleaseId: string | null;
  toReleaseId: string;
  /** The window of `fromReleaseId`, now retained. */
  previousRetainedUntil: Date | null;
  revokePins: boolean;
  /** The router version the published bundle reflects. */
  routerVersion: number;
  now: Date;
}

export interface SwitchStore {
  snapshot(environmentId: string): Promise<BundleSnapshot | null>;
  /** False when the environment moved since the snapshot (nothing written). */
  commit(change: SwitchCommit): Promise<boolean>;
  /** Mark the router dirty (after a commit that lost a race). */
  markDirty(environmentId: string): Promise<void>;
}

export interface SwitchDeps {
  router: Pick<RouterAdmin, "putBundle">;
  store: SwitchStore;
}

export const dbSwitchStore: SwitchStore = {
  snapshot: bundleSnapshot,
  markDirty: (environmentId) => markRouterDirty(environmentId),
  commit: (c) =>
    db.transaction(async (tx) => {
      const [env] = await tx
        .select()
        .from(hostingEnvironments)
        .where(eq(hostingEnvironments.id, c.environmentId))
        .for("update");
      if (!env || env.currentReleaseId !== c.fromReleaseId) return false;
      // The published bundle is the rows' state only if nothing else marked the router since.
      const next = env.routerVersion + 1;
      await tx
        .update(hostingEnvironments)
        .set({
          currentReleaseId: c.toReleaseId,
          releaseWeights: {},
          pinsRevokedBefore: c.revokePins ? c.now : env.pinsRevokedBefore,
          routerVersion: next,
          publishedRouterVersion:
            env.routerVersion === c.routerVersion ? next : env.publishedRouterVersion,
          updatedAt: c.now,
        })
        .where(eq(hostingEnvironments.id, c.environmentId));
      if (c.fromReleaseId && c.fromReleaseId !== c.toReleaseId) {
        await tx
          .update(hostingReleases)
          .set({
            status: "retained",
            liveEndedAt: c.now,
            retainedUntil: c.previousRetainedUntil ?? c.now,
            updatedAt: c.now,
          })
          .where(and(eq(hostingReleases.id, c.fromReleaseId), eq(hostingReleases.status, "live")));
      }
      if (c.revokePins) {
        await tx
          .update(hostingReleases)
          .set({ retainedUntil: c.now, updatedAt: c.now })
          .where(
            and(
              eq(hostingReleases.environmentId, c.environmentId),
              eq(hostingReleases.status, "retained"),
            ),
          );
      }
      await tx
        .update(hostingReleases)
        .set({
          status: "live",
          liveAt: c.now,
          liveEndedAt: null,
          retainedUntil: null,
          updatedAt: c.now,
        })
        .where(eq(hostingReleases.id, c.toReleaseId));
      return true;
    }),
};

export type SwitchResult =
  | { kind: "switched"; bundle: HostingRouterBundle }
  | { kind: "already" }
  | { kind: "moved" }
  | { kind: "gone" };

/**
 * Make `table`'s release current: one bundle publish, then one commit.
 * Already current: nothing is published.
 */
export async function switchEnvironment(
  deps: SwitchDeps,
  input: { environmentId: string; table: HostingRouteTable; revokePins: boolean; now: Date },
): Promise<SwitchResult> {
  const snapshot = await deps.store.snapshot(input.environmentId);
  if (!snapshot) return { kind: "gone" };
  const env = snapshot.environment;
  const toReleaseId = input.table.releaseId;
  if (env.currentReleaseId === toReleaseId && !input.revokePins) return { kind: "already" };
  const now = input.now.getTime();
  const previousRetainedUntil =
    env.currentReleaseId && env.currentReleaseId !== toReleaseId
      ? input.revokePins
        ? now
        : hostingRetainedUntil(now, env.skewWindowHours)
      : null;
  // The rows the commit writes, as the bundle sees them.
  const after: BundleSnapshot = input.revokePins
    ? {
        ...snapshot,
        releases: snapshot.releases.map((r) =>
          r.status === "retained" ? { ...r, retainedUntil: input.now } : r,
        ),
      }
    : snapshot;
  const bundle = bundleFor(after, {
    current: input.table,
    previousRetainedUntil,
    releaseWeights: {},
    pinsRevokedBefore: input.revokePins ? now : (env.pinsRevokedBefore?.getTime() ?? null),
    now,
  });
  await deps.router.putBundle(input.environmentId, bundle);
  const committed = await deps.store.commit({
    environmentId: input.environmentId,
    fromReleaseId: env.currentReleaseId,
    toReleaseId,
    previousRetainedUntil: previousRetainedUntil === null ? null : new Date(previousRetainedUntil),
    revokePins: input.revokePins,
    routerVersion: env.routerVersion,
    now: input.now,
  });
  if (!committed) {
    await deps.store.markDirty(input.environmentId);
    return { kind: "moved" };
  }
  return { kind: "switched", bundle };
}

const liveDeps = (): SwitchDeps => ({ router: routerAdmin(), store: dbSwitchStore });

// ---------------------------------------------------------------------------
// The flip step
// ---------------------------------------------------------------------------

export async function flipStep(
  { release, now }: StepContext,
  deps: SwitchDeps = liveDeps(),
): Promise<StepOutcome> {
  const engine = engineStateOf(release.planInput);
  if (!engine) return { kind: "fail", message: "The release has no build record." };
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  if (scope.environment.deletingAt)
    return { kind: "fail", message: "The environment is being removed." };
  if (scope.environment.currentReleaseId === release.id) return { kind: "done", message: null };
  if (scope.environment.currentReleaseId) {
    const [current] = await db
      .select({ number: hostingReleases.number })
      .from(hostingReleases)
      .where(eq(hostingReleases.id, scope.environment.currentReleaseId))
      .limit(1);
    if (current && current.number > release.number) {
      return {
        kind: "fail",
        message: `Release ${current.number} went live first; this one is superseded.`,
      };
    }
  }
  if (!routerConfigured())
    return { kind: "fail", message: "This server has no hosting router configured." };

  const { table, issues } = releaseRouteTable({
    projectId: release.projectId,
    environmentId: release.environmentId,
    releaseId: release.id,
    engine,
    backends: await releaseBackends(release.id),
    at: now,
  });
  const refusals = issues.filter((i) => i.severity === "refusal");
  if (refusals.length > 0) {
    return { kind: "fail", message: refusals.map((i) => `${i.subject}: ${i.message}`).join("; ") };
  }
  if (table.routes.length === 0)
    return { kind: "fail", message: "Nothing in this release can serve a route." };
  await updateRelease(release.id, { routeTable: table });
  release.routeTable = table;

  const result = await switchEnvironment(deps, {
    environmentId: release.environmentId,
    table,
    revokePins: release.revokePins,
    now,
  });
  switch (result.kind) {
    case "gone":
      return { kind: "fail", message: "The environment is gone." };
    case "moved":
      // Another release went live while this one published; look again.
      return { kind: "wait", afterMs: 1_000, message: "The environment changed during the flip" };
    case "already":
    case "switched":
      release.status = "live";
      return { kind: "done", message: null };
  }
}

// ---------------------------------------------------------------------------
// Rollback, canary, revoke
// ---------------------------------------------------------------------------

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

/** Flip back to a retained release's stored route table: one publish, one transaction, no rebuild. */
export async function rollbackToRelease(
  actor: HostingActor,
  projectId: string,
  releaseId: string,
  deps: SwitchDeps = liveDeps(),
  now = new Date(),
): Promise<HostingRelease> {
  const { project, release } = await projectRelease(actor.organizationId, projectId, releaseId);
  await requireEnvironment(project.id, release.environmentId);
  if (release.status === "live") return toHostingRelease(release);
  if (!hostingReleaseCanRollback(toHostingRelease(release), now.getTime())) {
    throw conflict("Only a retained release inside its window can be rolled back to.");
  }
  if (!release.routeTable) throw conflict("The release has no route table to serve.");
  if (!routerConfigured()) throw conflict("This server has no hosting router configured.");
  const result = await switchEnvironment(deps, {
    environmentId: release.environmentId,
    table: release.routeTable,
    revokePins: false,
    now,
  });
  if (result.kind === "moved")
    throw conflict("The environment changed during the rollback; try again.");
  if (result.kind === "gone") throw notFound("Environment not found");
  const [row] = await db
    .select()
    .from(hostingReleases)
    .where(eq(hostingReleases.id, release.id))
    .limit(1);
  return toHostingRelease(row ?? release);
}

/** Send `weight` percent of new sessions to a retained release; 0 ends its share. */
export async function setCanary(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  releaseId: string,
  weight: number,
  now = new Date(),
): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
    throw badRequest("The weight is a whole percent from 0 to 100.");
  }
  const [release] = await db
    .select()
    .from(hostingReleases)
    .where(
      and(eq(hostingReleases.id, releaseId), eq(hostingReleases.environmentId, environment.id)),
    )
    .limit(1);
  if (!release) throw notFound("Release not found");
  if (weight > 0) {
    if (release.id === environment.currentReleaseId) {
      throw badRequest(
        "The current release gets what the others do not; give the weight to a retained release.",
      );
    }
    if (
      !hostingReleaseCanRollback(toHostingRelease(release), now.getTime()) ||
      !release.routeTable
    ) {
      throw conflict("Only a retained release inside its window can take a share of sessions.");
    }
  }
  await db.transaction(async (tx) => {
    const [env] = await tx
      .select()
      .from(hostingEnvironments)
      .where(eq(hostingEnvironments.id, environment.id))
      .for("update");
    if (!env) throw notFound("Environment not found");
    const weights = { ...env.releaseWeights };
    if (weight > 0) weights[releaseId] = weight;
    else delete weights[releaseId];
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    if (total > 100)
      throw badRequest("The shares of retained releases add up to more than 100 percent.");
    await tx
      .update(hostingEnvironments)
      .set({ releaseWeights: weights, updatedAt: now })
      .where(eq(hostingEnvironments.id, env.id));
    await markRouterDirty(env.id, tx);
  });
}

/** End the skew window now: pins stop working, older releases fall out and are pruned. */
export async function revokePins(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  now = new Date(),
): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  await db.transaction(async (tx) => {
    await tx
      .update(hostingEnvironments)
      .set({ pinsRevokedBefore: now, releaseWeights: {}, updatedAt: now })
      .where(eq(hostingEnvironments.id, environment.id));
    await tx
      .update(hostingReleases)
      .set({ retainedUntil: now, updatedAt: now })
      .where(
        and(
          eq(hostingReleases.environmentId, environment.id),
          eq(hostingReleases.status, "retained"),
        ),
      );
    await markRouterDirty(environment.id, tx);
  });
}

// ---------------------------------------------------------------------------
// The publish pass
// ---------------------------------------------------------------------------

/**
 * Send one environment's bundle as the rows have it, and record the version
 * sent. With nothing live there is nothing to send; the version is recorded.
 */
export async function publishEnvironment(
  environmentId: string,
  router: Pick<RouterAdmin, "putBundle"> = routerAdmin(),
  now = new Date(),
): Promise<"published" | "nothing-live" | "gone"> {
  const snapshot = await bundleSnapshot(environmentId);
  if (!snapshot) return "gone";
  const bundle = currentBundle(snapshot, now.getTime());
  if (bundle) await router.putBundle(environmentId, bundle);
  await db
    .update(hostingEnvironments)
    .set({ publishedRouterVersion: snapshot.environment.routerVersion })
    .where(
      and(
        eq(hostingEnvironments.id, environmentId),
        lt(hostingEnvironments.publishedRouterVersion, snapshot.environment.routerVersion),
      ),
    );
  return bundle ? "published" : "nothing-live";
}

/** Every environment whose router version is ahead of what was published. */
export async function runPublishPass(limit = 50): Promise<{ published: number; failed: number }> {
  if (!routerConfigured()) return { published: 0, failed: 0 };
  const due = await db
    .select({ id: hostingEnvironments.id })
    .from(hostingEnvironments)
    .where(
      and(
        gt(hostingEnvironments.routerVersion, hostingEnvironments.publishedRouterVersion),
        isNull(hostingEnvironments.deletingAt),
      ),
    )
    .limit(limit);
  const router = routerAdmin();
  let published = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      await publishEnvironment(id, router);
      published++;
    } catch (err) {
      failed++;
      console.error(`[hosting] publishing environment ${id} failed: ${describeError(err)}`);
    }
  }
  return { published, failed };
}

/** Whether the router has everything the rows say (nothing marked since the last publish). */
export async function routerCaughtUp(environmentId: string): Promise<boolean> {
  const [row] = await db
    .select({
      ok: sql<boolean>`${hostingEnvironments.publishedRouterVersion} >= ${hostingEnvironments.routerVersion}`,
    })
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, environmentId))
    .limit(1);
  return row?.ok === true;
}
