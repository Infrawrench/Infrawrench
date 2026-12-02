/**
 * Removing what a deleted environment or project deployed, then its rows;
 * and the reaper, which removes what carries our tags but no row owns.
 *
 * An environment is torn down in this order, each part safe to repeat: the
 * router forgets it (its bundle), every deployment is removed (scripts,
 * fleet releases, plugin versions and credentials, asset prefixes), each
 * connected-account target is asked to remove everything under the
 * environment's deploy names (`deployTeardown`), its preview database
 * copies and custom hostnames go, and then the row (which takes its
 * releases, deployments and domains with it).
 *
 * A project waits for its environments, then for its databases: a team's
 * are detached at once, ours are kept for their retention window and then
 * deleted by the database pass. Only then do its asset prefix and its row go.
 *
 * Nothing is removed that a row, or our tags in our own namespace and fleet,
 * do not prove is ours; anything else the reaper finds is reported.
 */
import { and, eq, gt, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { hostingDeployName } from "@infrawrench/client-core";
import { DEPLOY_RELEASE_TAG, DEPLOY_TAG, type DeployedVersion } from "@infrawrench/plugin-base";
import { db } from "../db/client.js";
import {
  hostingDatabaseBranches,
  hostingDatabases,
  hostingDeployments,
  hostingDomains,
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
} from "../db/hosting-schema.js";
import { accountClient, requireMethod } from "./accounts.js";
import {
  WORKER_HOSTING_TAG,
  deleteCustomHostname,
  deleteUserWorker,
  listUserWorkersByTag,
  workerTagValue,
} from "./cloudflare.js";
import {
  cloudflareWorkersConfig,
  fleetConfigured,
  provisioningOrganizationId,
  routerConfigured,
} from "./config.js";
import { PROVISIONED_RETENTION_MS } from "./databases.js";
import { fleet } from "./fleet.js";
import { describeError } from "./http.js";
import { liveRemoveDeps, removeDeployment, VM_DRAIN_SECONDS, type RemoveDeps } from "./retain.js";
import { projectAssetPrefix, routerAdmin } from "./router-admin.js";
import { engineStateOf } from "./state.js";
import type { HostingEnvironmentRow, HostingProjectRow } from "./store-shared.js";

/** `account:<accountId>:<target>` back to its parts. */
export function parseAccountPlacementKey(
  key: string,
): { accountId: string; target: string } | null {
  const m = /^account:([^:]+):(.+)$/.exec(key);
  return m ? { accountId: m[1]!, target: m[2]! } : null;
}

/** Whether a release of the environment is mid-step (its claim not yet expired). */
async function stepRunning(environmentId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: hostingReleases.id })
    .from(hostingReleases)
    .where(
      and(eq(hostingReleases.environmentId, environmentId), gt(hostingReleases.claimedUntil, now)),
    )
    .limit(1);
  return Boolean(row);
}

/** Tear one environment down. True once its row is gone. */
export async function teardownEnvironment(
  environment: HostingEnvironmentRow,
  project: HostingProjectRow,
  deps: RemoveDeps = liveRemoveDeps(),
  now = new Date(),
): Promise<boolean> {
  if (await stepRunning(environment.id, now)) return false;
  if (routerConfigured()) await routerAdmin().deleteBundle(environment.id);

  const deployments = await db
    .select()
    .from(hostingDeployments)
    .where(eq(hostingDeployments.environmentId, environment.id));
  for (const deployment of deployments) {
    if (deployment.status === "pruned") continue;
    await removeDeployment(deployment, project.id, deps);
    await db
      .update(hostingDeployments)
      .set({ status: "pruned", prunedAt: now })
      .where(eq(hostingDeployments.id, deployment.id));
  }

  // Everything else a target holds under the environment's deploy names.
  const releases = await db
    .select({ planInput: hostingReleases.planInput })
    .from(hostingReleases)
    .where(eq(hostingReleases.environmentId, environment.id));
  const names = new Map<string, string>();
  for (const release of releases) {
    for (const service of engineStateOf(release.planInput)?.desired.services ?? [])
      names.set(service.id, service.name);
  }
  const done = new Set<string>();
  for (const deployment of deployments) {
    if (deployment.runtime !== "target" || !deployment.accountId || !deployment.region) continue;
    const placement = parseAccountPlacementKey(deployment.placementKey);
    const serviceName = names.get(deployment.serviceId);
    if (!placement || !serviceName) continue;
    const name = hostingDeployName({
      projectSlug: project.slug,
      environmentName: environment.name,
      serviceName,
    });
    const key = `${deployment.accountId}\u0000${placement.target}\u0000${deployment.region}\u0000${name}`;
    if (done.has(key)) continue;
    done.add(key);
    const account = await accountClient(environment.organizationId, deployment.accountId);
    await requireMethod(account, "deployTeardown")(placement.target, deployment.region, name);
  }

  // A preview's own database copies: made for it, so removed with it.
  const branches = await db
    .select({ branch: hostingDatabaseBranches, database: hostingDatabases })
    .from(hostingDatabaseBranches)
    .innerJoin(hostingDatabases, eq(hostingDatabases.id, hostingDatabaseBranches.databaseId))
    .where(eq(hostingDatabaseBranches.environmentId, environment.id));
  for (const { branch, database } of branches) {
    if (!branch.resourceId) continue;
    const holderAccount =
      database.source === "provisioned" ? database.provisioningAccountId : database.accountId;
    if (!holderAccount) continue;
    const account = await accountClient(
      database.source === "provisioned"
        ? (provisioningOrganizationId() ?? "")
        : database.organizationId,
      holderAccount,
    );
    await requireMethod(account, "deleteResource")(
      database.resourceTypeId,
      branch.resourceId,
      account.accountId,
    );
  }

  const domains = await db
    .select()
    .from(hostingDomains)
    .where(
      and(eq(hostingDomains.environmentId, environment.id), isNotNull(hostingDomains.providerId)),
    );
  for (const domain of domains) await deleteCustomHostname(domain.providerId!);

  await db.delete(hostingEnvironments).where(eq(hostingEnvironments.id, environment.id));
  return true;
}

/** Tear one project down. True once its row is gone. */
export async function teardownProject(
  project: HostingProjectRow,
  deps: RemoveDeps = liveRemoveDeps(),
  now = new Date(),
): Promise<boolean> {
  const environments = await db
    .select()
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.projectId, project.id));
  let left = 0;
  for (const environment of environments) {
    if (!(await teardownEnvironment(environment, project, deps, now))) left++;
  }
  if (left > 0) return false;

  // Databases: a team's are detached; ours wait out their retention in the database pass.
  await db
    .delete(hostingDatabases)
    .where(
      and(eq(hostingDatabases.projectId, project.id), ne(hostingDatabases.source, "provisioned")),
    );
  const ours = await db
    .select()
    .from(hostingDatabases)
    .where(eq(hostingDatabases.projectId, project.id));
  for (const database of ours) {
    if (database.status === "deleting") continue;
    // A creation that never recorded a resource holds nothing.
    if (!database.resourceId) {
      await db.delete(hostingDatabases).where(eq(hostingDatabases.id, database.id));
      continue;
    }
    await db
      .update(hostingDatabases)
      .set({
        status: "deleting",
        finalBackupUntil: new Date(now.getTime() + PROVISIONED_RETENTION_MS),
        statusMessage:
          "The project was deleted. The database is kept for 7 days before it is removed.",
        nextCheckAt: new Date(now.getTime() + PROVISIONED_RETENTION_MS),
        updatedAt: now,
      })
      .where(eq(hostingDatabases.id, database.id));
  }
  const [remaining] = await db
    .select({ id: hostingDatabases.id })
    .from(hostingDatabases)
    .where(eq(hostingDatabases.projectId, project.id))
    .limit(1);
  if (remaining) return false;

  if (routerConfigured()) await routerAdmin().deleteAssetPrefix(projectAssetPrefix(project.id));
  await db.delete(hostingProjects).where(eq(hostingProjects.id, project.id));
  return true;
}

/** The teardown pass: deleting environments (of live projects) and deleting projects. */
export async function runTeardownPass(limit = 10, now = new Date()): Promise<number> {
  const deps = liveRemoveDeps();
  let finished = 0;
  const projects = await db
    .select()
    .from(hostingProjects)
    .where(isNotNull(hostingProjects.deletingAt))
    .limit(limit);
  for (const project of projects) {
    try {
      if (await teardownProject(project, deps, now)) finished++;
    } catch (err) {
      console.error(`[hosting] tearing down project ${project.id}: ${describeError(err)}`);
    }
  }
  const environments = await db
    .select({ environment: hostingEnvironments, project: hostingProjects })
    .from(hostingEnvironments)
    .innerJoin(hostingProjects, eq(hostingProjects.id, hostingEnvironments.projectId))
    .where(and(isNotNull(hostingEnvironments.deletingAt), isNull(hostingProjects.deletingAt)))
    .limit(limit);
  for (const { environment, project } of environments) {
    try {
      if (await teardownEnvironment(environment, project, deps, now)) finished++;
    } catch (err) {
      console.error(`[hosting] tearing down environment ${environment.id}: ${describeError(err)}`);
    }
  }
  return finished;
}

// ---------------------------------------------------------------------------
// The reaper
// ---------------------------------------------------------------------------

export interface ReapReport {
  removed: string[];
  /** Tagged as ours but not provably ours to remove; for a person to look at. */
  reported: string[];
}

/** Releases (of those ids) that still own something: a deployment not yet pruned. */
async function owningReleases(releaseIds: readonly string[]): Promise<Set<string>> {
  if (releaseIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ releaseId: hostingDeployments.releaseId })
    .from(hostingDeployments)
    .where(
      and(
        inArray(hostingDeployments.releaseId, [...releaseIds]),
        ne(hostingDeployments.status, "pruned"),
      ),
    );
  return new Set(rows.map((r) => r.releaseId));
}

/**
 * Remove what carries our tags and has no row that owns it: user Workers in
 * our namespace, releases on our fleet, and versions a connected account's
 * plugin lists under `DEPLOY_TAG` for the organization that connected it.
 */
export async function runReaper(): Promise<ReapReport> {
  const report: ReapReport = { removed: [], reported: [] };

  let workersReady = false;
  try {
    cloudflareWorkersConfig();
    workersReady = true;
  } catch {
    // No namespace configured: nothing of ours can be there.
  }
  if (workersReady) {
    const scripts = await listUserWorkersByTag(WORKER_HOSTING_TAG);
    const owning = await owningReleases(
      scripts.flatMap((s) => {
        const release = workerTagValue(s.tags, "releaseId");
        return release ? [release] : [];
      }),
    );
    for (const script of scripts) {
      const release = workerTagValue(script.tags, "releaseId");
      if (!release) {
        report.reported.push(`Worker ${script.id} carries our tag but no release`);
        continue;
      }
      if (owning.has(release)) continue;
      await deleteUserWorker(script.id);
      report.removed.push(`Worker ${script.id}`);
    }
  }

  if (fleetConfigured()) {
    const f = fleet();
    const running = await f.releases();
    const owning = await owningReleases(running.map((r) => r.release));
    for (const r of running) {
      if (owning.has(r.release) || r.state === "gone" || r.state === "draining") continue;
      await f.deleteRelease(r.service, r.release, VM_DRAIN_SECONDS);
      report.removed.push(`fleet ${r.service}/${r.release} on ${r.site}`);
    }
  }

  // Accounts that ever held a deployment, with every region used there.
  const used = await db
    .selectDistinct({
      organizationId: hostingDeployments.organizationId,
      accountId: hostingDeployments.accountId,
      region: hostingDeployments.region,
    })
    .from(hostingDeployments)
    .where(and(eq(hostingDeployments.runtime, "target"), isNotNull(hostingDeployments.accountId)));
  const byAccount = new Map<string, { organizationId: string; regions: Set<string> }>();
  for (const u of used) {
    if (!u.accountId) continue;
    const entry = byAccount.get(u.accountId) ?? {
      organizationId: u.organizationId,
      regions: new Set<string>(),
    };
    if (u.region) entry.regions.add(u.region);
    byAccount.set(u.accountId, entry);
  }
  for (const [accountId, { organizationId, regions }] of byAccount) {
    try {
      const account = await accountClient(organizationId, accountId);
      if (!account.client.deployListTagged || !account.client.deployPrune) continue;
      const tagged = await account.client.deployListTagged(DEPLOY_TAG, [...regions]);
      const owning = await owningReleases(
        tagged.flatMap((t) => (t.tags[DEPLOY_RELEASE_TAG] ? [t.tags[DEPLOY_RELEASE_TAG]] : [])),
      );
      for (const item of tagged) {
        const release = item.tags[DEPLOY_RELEASE_TAG];
        if (item.tags[DEPLOY_TAG] !== organizationId || !release) {
          report.reported.push(
            `${account.pluginId} ${item.handle.label} in account ${accountId} is tagged for hosting but not by this organization's releases`,
          );
          continue;
        }
        if (owning.has(release)) continue;
        await account.client.deployPrune(item.handle as DeployedVersion);
        report.removed.push(`${account.pluginId} ${item.handle.label}`);
      }
    } catch (err) {
      report.reported.push(`account ${accountId} could not be checked: ${describeError(err)}`);
    }
  }
  return report;
}
