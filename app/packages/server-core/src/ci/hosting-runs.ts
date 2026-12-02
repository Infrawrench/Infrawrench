/**
 * Hosting's runs: the build of a release (`hosting/build.ts`, dedupe key
 * `hosting:<releaseId>`) and its schema migrations (`hosting/migrations.ts`,
 * `hosting-migrate:<phase>:<releaseId>`) are ordinary CI runs of the
 * repository, recorded and dispatched like any other, with four differences
 * that all hang off the dedupe key:
 *
 * - They say nothing on the commit: no GitHub check, no commit status, no
 *   job statuses and no notes on the branch page (`checks.ts`, `status.ts`,
 *   `job-checks.ts`, `git-notes.ts`). A build is not the repository's CI,
 *   and a protected branch must never read a deploy's build as CI passing.
 * - They are gated by hosting's plan, not CI's: an organization whose plan
 *   includes hosting builds its releases whether or not its plan includes
 *   CI (`hostingRunPlanRefusal`).
 * - A migration run carries the service's variables as run secrets, from
 *   the engine (`hostingDispatchSecrets`), and no other run ever does.
 * - They are not retried from CI: the engine follows its run by id, so a
 *   retry would build something no release reads. Deploying again does it.
 *
 * Worker-safe: the forge's Worker dispatches runs too. The engine's secrets
 * reach plugin code (database outputs), so they load behind the same
 * build-time ternary as lending (`runs.ts` `lendingCode`).
 */
import { hostingLimitsForPlan } from "@infrawrench/client-core";
import { planAccess } from "../entitlements.js";

/** The dedupe key prefix of a release's build run. */
export const HOSTING_BUILD_RUN_PREFIX = "hosting:";
/** The dedupe key prefix of a release's migration runs. */
export const HOSTING_MIGRATION_RUN_PREFIX = "hosting-migrate:";

type Keyed = { dedupeKey?: string | null | undefined };

/** A hosting build or migration run. */
export function isHostingRun(run: Keyed): boolean {
  const key = run.dedupeKey ?? "";
  return key.startsWith(HOSTING_BUILD_RUN_PREFIX) || key.startsWith(HOSTING_MIGRATION_RUN_PREFIX);
}

/** A hosting migration run: the only kind that gets the engine's secrets. */
export function isHostingMigrationRun(run: Keyed): boolean {
  return (run.dedupeKey ?? "").startsWith(HOSTING_MIGRATION_RUN_PREFIX);
}

/** Why a hosting run is not retried from CI. */
export const HOSTING_RUN_RETRY_REFUSAL =
  "This run belongs to a hosting release. Deploy again to build it again.";

/** Why a hosting run is not sent: the organization's plan has no hosting. */
export const HOSTING_PLAN_REFUSAL = "Hosting is not part of this organization's plan.";

/**
 * Why a hosting run of this organization must not be sent, or null. Hosting
 * reads the plan the way its store does (`hostingLimitsForOrganization`):
 * a plan allows hosting while its limits allow a project at all.
 */
export async function hostingRunPlanRefusal(organizationId: string): Promise<string | null> {
  const access = await planAccess(organizationId);
  const limits = hostingLimitsForPlan(access.paid ? "paid" : "free");
  return limits.maxProjects > 0 ? null : HOSTING_PLAN_REFUSAL;
}

/**
 * The engine's `hostingDispatchSecrets`, or null in a Worker built without
 * plugin code. The ternary is load-bearing (see `runs.ts` `lendingCode`):
 * esbuild drops the import() the constant rules out.
 */
export function hostingSecretsCode(): Promise<
  typeof import("../hosting/migrations.js").hostingDispatchSecrets | null
> {
  return globalThis.__INFRAWRENCH_EDGE_PLUGINS__
    ? Promise.resolve(null)
    : import("../hosting/migrations.js").then((m) => m.hostingDispatchSecrets);
}
