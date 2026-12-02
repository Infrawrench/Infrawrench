/**
 * After the flip: which releases an environment keeps, and removing what
 * the others uploaded.
 *
 * Pruning goes in this order, and each part is safe to run again:
 *
 * 1. Releases past their window, or beyond the plan's `maxRetainedReleases`
 *    (`hostingReleasesToPrune`), become `pruned`, and the router gets a
 *    bundle without them **before** anything they use is removed.
 * 2. Once the router has caught up with the rows, every deployment of a
 *    pruned, failed or cancelled release is removed: its Worker script, its
 *    VM release (drained), its plugin version (`deployPrune`), its router
 *    credentials, and the release's own asset prefix. The shared prefix of
 *    content-hashed files stays: other releases serve from it.
 * 3. With no older release retained, the live release's held `contract:`
 *    migrations run.
 *
 * The retain step runs this for its environment; the upkeep pass runs it for
 * every environment, since windows end on their own.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { hostingReleasesToPrune } from "@infrawrench/client-core";
import type { DeployedVersion } from "@infrawrench/plugin-base";
import { db } from "../db/client.js";
import { ciRuns } from "../db/ci-schema.js";
import {
  hostingDeployments,
  hostingEnvironments,
  hostingReleases,
  hostingRouterCredentials,
} from "../db/hosting-schema.js";
import { accountClient, requireMethod } from "./accounts.js";
import { deleteUserWorker } from "./cloudflare.js";
import { routerConfigured } from "./config.js";
import { fleet } from "./fleet.js";
import { publishEnvironment, routerCaughtUp } from "./flip.js";
import { describeError } from "./http.js";
import { migrationDedupeKey, runMigrations } from "./migrations.js";
import { markRouterDirty } from "./push.js";
import { releaseAssetPrefix, routerAdmin, type RouterAdmin } from "./router-admin.js";
import { engineStateOf } from "./state.js";
import type { StepContext, StepOutcome } from "./steps.js";
import { hostingLimitsForOrganization, type HostingReleaseRow } from "./store-shared.js";
import type { DeploymentRow } from "./upload.js";

/** Seconds a VM release keeps serving in-flight requests before the fleet stops it. */
export const VM_DRAIN_SECONDS = 30;

/** Which of an environment's releases to prune now (ids, oldest first). */
export function pruneSelection(
  releases: readonly Pick<HostingReleaseRow, "id" | "status" | "retainedUntil" | "number">[],
  now: Date,
  maxRetained: number,
): string[] {
  return hostingReleasesToPrune(
    releases.map((r) => ({
      id: r.id,
      status: r.status,
      number: r.number,
      retainedUntil: r.retainedUntil ? r.retainedUntil.toISOString() : null,
    })),
    { now: now.getTime(), maxRetained },
  );
}

/** What removing one deployment calls, injected for tests. */
export interface RemoveDeps {
  router: Pick<RouterAdmin, "deleteAssetPrefix" | "deleteCredentials">;
  deleteWorker(script: string): Promise<void>;
  deleteFleetRelease(service: string, release: string, drainSeconds: number): Promise<void>;
  prunePluginVersion(
    organizationId: string,
    accountId: string,
    version: DeployedVersion,
  ): Promise<void>;
}

export function liveRemoveDeps(): RemoveDeps {
  return {
    router: routerAdmin(),
    deleteWorker: (script) => deleteUserWorker(script),
    deleteFleetRelease: (service, release, drain) => fleet().deleteRelease(service, release, drain),
    async prunePluginVersion(organizationId, accountId, version) {
      const account = await accountClient(organizationId, accountId);
      await requireMethod(account, "deployPrune")(version);
    },
  };
}

/**
 * Remove what one deployment put anywhere; returns the message to keep on
 * its row (null: all removed). Nothing is removed that the row does not name.
 */
export async function removeDeployment(
  row: DeploymentRow,
  projectId: string,
  deps: RemoveDeps,
): Promise<string | null> {
  const h = row.handle;
  switch (row.runtime) {
    case "workers":
      if (typeof h["script"] === "string") await deps.deleteWorker(h["script"]);
      if (h["assets"] === true)
        await deps.router.deleteAssetPrefix(releaseAssetPrefix(projectId, row.releaseId));
      return null;
    case "static":
      await deps.router.deleteAssetPrefix(releaseAssetPrefix(projectId, row.releaseId));
      return null;
    case "vm":
      if (typeof h["service"] === "string" && typeof h["release"] === "string") {
        await deps.deleteFleetRelease(h["service"], h["release"], VM_DRAIN_SECONDS);
      }
      return null;
    case "target": {
      if (typeof h["credentialKey"] === "string") {
        await deps.router.deleteCredentials(h["credentialKey"]);
        await db
          .delete(hostingRouterCredentials)
          .where(eq(hostingRouterCredentials.credentialKey, h["credentialKey"]));
      }
      const version = h["version"] as DeployedVersion | undefined;
      if (!version) return null;
      if (!row.accountId) {
        return "The connected account is gone, so its version was not removed; the reaper reports it.";
      }
      await deps.prunePluginVersion(row.organizationId, row.accountId, version);
      return null;
    }
  }
}

/** Remove every deployment of the environment's settled releases (pruned, failed, cancelled). */
export async function removeSettledDeployments(
  environmentId: string,
  projectId: string,
  deps: RemoveDeps,
  limit = 50,
): Promise<number> {
  const rows = await db
    .select({ deployment: hostingDeployments })
    .from(hostingDeployments)
    .innerJoin(hostingReleases, eq(hostingReleases.id, hostingDeployments.releaseId))
    .where(
      and(
        eq(hostingDeployments.environmentId, environmentId),
        ne(hostingDeployments.status, "pruned"),
        inArray(hostingReleases.status, ["pruned", "failed", "cancelled"]),
      ),
    )
    .limit(limit);
  let removed = 0;
  for (const { deployment } of rows) {
    await db
      .update(hostingDeployments)
      .set({ status: "pruning" })
      .where(eq(hostingDeployments.id, deployment.id));
    try {
      const message = await removeDeployment(deployment, projectId, deps);
      await db
        .update(hostingDeployments)
        .set({ status: "pruned", prunedAt: new Date(), statusMessage: message })
        .where(eq(hostingDeployments.id, deployment.id));
      removed++;
    } catch (err) {
      await db
        .update(hostingDeployments)
        .set({ statusMessage: `Removal failed, retrying: ${describeError(err)}` })
        .where(eq(hostingDeployments.id, deployment.id));
      throw err;
    }
  }
  return removed;
}

/** Run the live release's `contract:` migrations once no older release is retained. */
async function runHeldContract(environmentId: string): Promise<void> {
  const [env] = await db
    .select()
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, environmentId))
    .limit(1);
  if (!env?.currentReleaseId) return;
  const [retained] = await db
    .select({ id: hostingReleases.id })
    .from(hostingReleases)
    .where(
      and(eq(hostingReleases.environmentId, environmentId), eq(hostingReleases.status, "retained")),
    )
    .limit(1);
  if (retained) return;
  const [live] = await db
    .select()
    .from(hostingReleases)
    .where(eq(hostingReleases.id, env.currentReleaseId))
    .limit(1);
  const engine = live ? engineStateOf(live.planInput) : null;
  if (!live || !engine) return;
  const contract = engine.migrations.filter((m) => m.phase === "contract");
  if (contract.length === 0) return;
  const [run] = await db
    .select({ status: ciRuns.status })
    .from(ciRuns)
    .where(eq(ciRuns.dedupeKey, migrationDedupeKey(live.id, "contract")))
    .limit(1);
  // Ran (or failed, which the run shows): never again for this release.
  if (run && !["queued", "pending", "running", "awaiting_approval"].includes(run.status)) return;
  const outcome = await runMigrations(live, "contract", contract);
  if (outcome.kind === "fail") {
    console.error(`[hosting] contract migrations of release ${live.id}: ${outcome.message}`);
  }
}

/** Prune one environment (all three parts). */
export async function pruneEnvironment(
  environmentId: string,
  now = new Date(),
  deps: RemoveDeps = liveRemoveDeps(),
): Promise<void> {
  const [env] = await db
    .select()
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, environmentId))
    .limit(1);
  if (!env || env.deletingAt) return;
  const limits = await hostingLimitsForOrganization(env.organizationId);
  const releases = await db
    .select({
      id: hostingReleases.id,
      status: hostingReleases.status,
      retainedUntil: hostingReleases.retainedUntil,
      number: hostingReleases.number,
    })
    .from(hostingReleases)
    .where(
      and(eq(hostingReleases.environmentId, environmentId), eq(hostingReleases.status, "retained")),
    );
  const ids = pruneSelection(releases, now, limits.maxRetainedReleases);
  if (ids.length > 0) {
    await db.transaction(async (tx) => {
      await tx
        .update(hostingReleases)
        .set({ status: "pruned", updatedAt: now })
        .where(and(inArray(hostingReleases.id, ids), eq(hostingReleases.status, "retained")));
      // A pruned release's canary share goes with it.
      const weights = { ...env.releaseWeights };
      for (const id of ids) delete weights[id];
      await tx
        .update(hostingEnvironments)
        .set({ releaseWeights: weights })
        .where(eq(hostingEnvironments.id, environmentId));
      await markRouterDirty(environmentId, tx);
    });
  }
  if (!routerConfigured()) return;
  if (!(await routerCaughtUp(environmentId))) await publishEnvironment(environmentId);
  await removeSettledDeployments(environmentId, env.projectId, deps);
  await runHeldContract(environmentId);
}

/** The retain step: prune what the flip left behind. A failure is the upkeep pass's to retry. */
export async function retainStep({ release, now }: StepContext): Promise<StepOutcome> {
  try {
    await pruneEnvironment(release.environmentId, now);
    return { kind: "done", message: null };
  } catch (err) {
    console.error(`[hosting] pruning after release ${release.id}: ${describeError(err)}`);
    return { kind: "done", message: "Older releases are pruned in the background." };
  }
}

/** The upkeep pass's pruning: every environment with something live or something to remove. */
export async function runPrunePass(limit = 100, now = new Date()): Promise<number> {
  const envs = await db
    .select({ id: hostingEnvironments.id })
    .from(hostingEnvironments)
    .where(
      and(isNull(hostingEnvironments.deletingAt), isNotNull(hostingEnvironments.currentReleaseId)),
    )
    .orderBy(asc(hostingEnvironments.updatedAt))
    .limit(limit);
  const deps = liveRemoveDeps();
  let done = 0;
  for (const { id } of envs) {
    try {
      await pruneEnvironment(id, now, deps);
      done++;
    } catch (err) {
      console.error(`[hosting] pruning environment ${id}: ${describeError(err)}`);
    }
  }
  return done;
}

// ---------------------------------------------------------------------------
// Router credentials
// ---------------------------------------------------------------------------

/** How long before expiry credentials are replaced. */
export const CREDENTIALS_REFRESH_MS = 15 * 60_000;

/** Replace router credentials that expire soon; remove those whose deployment is gone. */
export async function runCredentialsPass(limit = 50, now = new Date()): Promise<number> {
  if (!routerConfigured()) return 0;
  const due = await db
    .select()
    .from(hostingRouterCredentials)
    .where(lt(hostingRouterCredentials.expiresAt, new Date(now.getTime() + CREDENTIALS_REFRESH_MS)))
    .orderBy(asc(hostingRouterCredentials.expiresAt))
    .limit(limit);
  const router = routerAdmin();
  let refreshed = 0;
  for (const row of due) {
    try {
      const [deployment] = row.deploymentId
        ? await db
            .select()
            .from(hostingDeployments)
            .where(eq(hostingDeployments.id, row.deploymentId))
            .limit(1)
        : [];
      const version = deployment?.handle["version"] as DeployedVersion | undefined;
      if (!deployment || deployment.status !== "ready" || !version || !row.accountId) {
        await router.deleteCredentials(row.credentialKey);
        await db
          .delete(hostingRouterCredentials)
          .where(eq(hostingRouterCredentials.credentialKey, row.credentialKey));
        continue;
      }
      const account = await accountClient(row.organizationId, row.accountId);
      const credentials = await requireMethod(account, "deployRouterCredentials")(version);
      await router.putCredentials(row.credentialKey, credentials);
      await db
        .update(hostingRouterCredentials)
        .set({ expiresAt: new Date(credentials.expiresAt), refreshedAt: now })
        .where(eq(hostingRouterCredentials.credentialKey, row.credentialKey));
      refreshed++;
    } catch (err) {
      console.error(
        `[hosting] refreshing router credentials ${row.credentialKey}: ${describeError(err)}`,
      );
    }
  }
  return refreshed;
}
