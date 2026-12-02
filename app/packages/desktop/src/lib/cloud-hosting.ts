import { useUIStore } from "@infrawrench/ui";
import type {
  HostingClient,
  HostingConfigApplyResult,
  HostingDatabaseOption,
  HostingLocationCatalog,
  HostingLogPage,
  HostingMetricsReport,
  HostingPlacementOption,
  HostingProjectDetail,
  HostingProjectSummary,
  HostingRouteCostsReport,
  HostingUsageReport,
} from "@infrawrench/ui/hosting/client";
import type {
  GitForgeRepository,
  HostingDatabase,
  HostingDomain,
  HostingEnvironment,
  HostingLocationResolution,
  HostingProject,
  HostingRelease,
  HostingRoute,
  HostingService,
  HostingVariable,
} from "@infrawrench/client-core";
import type { CreateResourceConfig } from "@infrawrench/plugin-base";
import { listCloudAccountResources } from "./cloud-accounts";
import { cloudClient } from "./cloud-client";
import { getCloudCreateConfig } from "./cloud-resources";
import { runRpc } from "./rpc/client";

const hosting = () => cloudClient("hosting").hosting;

/**
 * Hosting is cloud-only. The active org is read at call time rather than
 * closed over, as `ci-client.ts` does.
 */
function requireOrgId(): string {
  const orgId = useUIStore.getState().activeCloudOrgId;
  if (!orgId) throw new Error("Hosting requires cloud mode: sign in to sync.");
  return orgId;
}

/**
 * The server's answer as the shared screens' type. `cloudClient` already
 * passes the body through untouched (a newer server's additions survive);
 * the wire types differ from client-core's only in readonly arrays and in
 * the release's route table, which the contract leaves opaque.
 */
function as<T>(promise: Promise<unknown>): Promise<T> {
  return promise as Promise<T>;
}

const P = (projectId: string) => ({ orgId: requireOrgId(), projectId });
const E = (projectId: string, environmentId: string) => ({ ...P(projectId), environmentId });
const R = (projectId: string, releaseId: string) => ({ ...P(projectId), releaseId });

/** Desktop implementation of the shared Hosting client, over the `hosting` contract domain. */
export function createDesktopHostingClient(): HostingClient {
  return {
    locations: () =>
      as<HostingLocationCatalog>(
        runRpc(hosting().locations({ params: { orgId: requireOrgId() } })),
      ),
    placements: async (location) =>
      (
        await as<{ placements: HostingPlacementOption[] }>(
          runRpc(
            hosting().placements({
              params: { orgId: requireOrgId() },
              query: location ? { location } : {},
            }),
          ),
        )
      ).placements,
    usage: (month) =>
      as<HostingUsageReport>(
        runRpc(
          hosting().usage({ params: { orgId: requireOrgId() }, query: month ? { month } : {} }),
        ),
      ),

    listProjects: async () =>
      (
        await as<{ projects: HostingProjectSummary[] }>(
          runRpc(hosting().listProjects({ params: { orgId: requireOrgId() } })),
        )
      ).projects,
    createProject: (input) =>
      as<HostingProjectDetail>(
        runRpc(hosting().createProject({ params: { orgId: requireOrgId() }, payload: input })),
      ),
    getProject: (projectId) =>
      as<HostingProjectDetail>(runRpc(hosting().getProject({ params: P(projectId) }))),
    updateProject: (projectId, input) =>
      as<HostingProject>(runRpc(hosting().updateProject({ params: P(projectId), payload: input }))),
    deleteProject: async (projectId) => {
      await runRpc(hosting().deleteProject({ params: P(projectId) }));
    },
    exportConfig: async (projectId) =>
      (await runRpc(hosting().exportConfig({ params: P(projectId) }))).yaml,
    applyConfig: (projectId, input) =>
      as<HostingConfigApplyResult>(
        runRpc(hosting().applyConfig({ params: P(projectId), payload: input })),
      ),

    createService: (projectId, input) =>
      as<HostingService>(runRpc(hosting().createService({ params: P(projectId), payload: input }))),
    updateService: (projectId, serviceId, input) =>
      as<HostingService>(
        runRpc(hosting().updateService({ params: { ...P(projectId), serviceId }, payload: input })),
      ),
    deleteService: async (projectId, serviceId) => {
      await runRpc(hosting().deleteService({ params: { ...P(projectId), serviceId } }));
    },

    createEnvironment: (projectId, input) =>
      as<HostingEnvironment>(
        runRpc(hosting().createEnvironment({ params: P(projectId), payload: input })),
      ),
    updateEnvironment: (projectId, environmentId, input) =>
      as<HostingEnvironment>(
        runRpc(
          hosting().updateEnvironment({ params: E(projectId, environmentId), payload: input }),
        ),
      ),
    deleteEnvironment: async (projectId, environmentId) => {
      await runRpc(hosting().deleteEnvironment({ params: E(projectId, environmentId) }));
    },
    resolveLocation: (projectId, environmentId, location) =>
      as<HostingLocationResolution>(
        runRpc(
          hosting().resolveLocation({ params: E(projectId, environmentId), payload: { location } }),
        ),
      ),
    replaceRoutes: async (projectId, environmentId, routes) =>
      (
        await as<{ routes: HostingRoute[] }>(
          runRpc(
            hosting().replaceRoutes({ params: E(projectId, environmentId), payload: { routes } }),
          ),
        )
      ).routes,

    upsertVariable: (projectId, input) =>
      as<HostingVariable>(
        runRpc(hosting().upsertVariable({ params: P(projectId), payload: input })),
      ),
    deleteVariable: async (projectId, variableId) => {
      await runRpc(hosting().deleteVariable({ params: { ...P(projectId), variableId } }));
    },

    databaseOptions: async (projectId) =>
      (
        await as<{ options: HostingDatabaseOption[] }>(
          runRpc(hosting().databaseOptions({ params: P(projectId) })),
        )
      ).options,
    createDatabase: (projectId, input) =>
      as<HostingDatabase>(
        runRpc(hosting().createDatabase({ params: P(projectId), payload: input })),
      ),
    updateDatabase: (projectId, databaseId, input) =>
      as<HostingDatabase>(
        runRpc(
          hosting().updateDatabase({ params: { ...P(projectId), databaseId }, payload: input }),
        ),
      ),
    deleteDatabase: async (projectId, databaseId) => {
      await runRpc(hosting().deleteDatabase({ params: { ...P(projectId), databaseId } }));
    },
    moveDatabase: (projectId, databaseId, accountId) =>
      as<HostingDatabase>(
        runRpc(
          hosting().moveDatabase({
            params: { ...P(projectId), databaseId },
            payload: { accountId },
          }),
        ),
      ),

    addDomain: (projectId, environmentId, hostname) =>
      as<HostingDomain>(
        runRpc(hosting().addDomain({ params: E(projectId, environmentId), payload: { hostname } })),
      ),
    verifyDomain: (projectId, environmentId, domainId) =>
      as<HostingDomain>(
        runRpc(hosting().verifyDomain({ params: { ...E(projectId, environmentId), domainId } })),
      ),
    removeDomain: async (projectId, environmentId, domainId) => {
      await runRpc(
        hosting().removeDomain({ params: { ...E(projectId, environmentId), domainId } }),
      );
    },

    listReleases: async (projectId, environmentId, limit) =>
      (
        await as<{ releases: HostingRelease[] }>(
          runRpc(
            hosting().listReleases({
              params: E(projectId, environmentId),
              query: limit !== undefined ? { limit } : {},
            }),
          ),
        )
      ).releases,
    deploy: (projectId, environmentId, input) =>
      as<HostingRelease>(
        runRpc(hosting().deploy({ params: E(projectId, environmentId), payload: input })),
      ),
    getRelease: (projectId, releaseId) =>
      as<HostingRelease>(runRpc(hosting().getRelease({ params: R(projectId, releaseId) }))),
    applyRelease: (projectId, releaseId) =>
      as<HostingRelease>(runRpc(hosting().applyRelease({ params: R(projectId, releaseId) }))),
    cancelRelease: (projectId, releaseId) =>
      as<HostingRelease>(runRpc(hosting().cancelRelease({ params: R(projectId, releaseId) }))),
    rollback: (projectId, releaseId) =>
      as<HostingRelease>(runRpc(hosting().rollback({ params: R(projectId, releaseId) }))),
    promote: (projectId, releaseId) =>
      as<HostingRelease>(runRpc(hosting().promote({ params: R(projectId, releaseId) }))),
    canary: (projectId, environmentId, input) =>
      as<HostingEnvironment>(
        runRpc(hosting().canary({ params: E(projectId, environmentId), payload: input })),
      ),
    revokePins: (projectId, environmentId) =>
      as<HostingEnvironment>(runRpc(hosting().revokePins({ params: E(projectId, environmentId) }))),

    logs: (projectId, environmentId, query) =>
      as<HostingLogPage>(
        runRpc(
          hosting().logs({
            params: E(projectId, environmentId),
            query: {
              ...(query.after ? { after: query.after } : {}),
              ...(query.serviceId ? { serviceId: query.serviceId } : {}),
              ...(query.releaseId ? { releaseId: query.releaseId } : {}),
              ...(query.source ? { source: query.source } : {}),
              ...(query.level ? { level: query.level } : {}),
              ...(query.q ? { q: query.q } : {}),
              ...(query.limit !== undefined ? { limit: query.limit } : {}),
            },
          }),
        ),
      ),
    metrics: (projectId, environmentId, window) =>
      as<HostingMetricsReport>(
        runRpc(hosting().metrics({ params: E(projectId, environmentId), query: { window } })),
      ),
    routeCosts: (projectId, environmentId) =>
      as<HostingRouteCostsReport>(
        runRpc(hosting().routeCosts({ params: E(projectId, environmentId) })),
      ),

    listRepositories: async () =>
      (
        await as<{ repositories: GitForgeRepository[] }>(
          runRpc(cloudClient("git").gitForge.repositories({ params: { orgId: requireOrgId() } })),
        )
      ).repositories,
    pluginLogos: async () => {
      const { loadPlugins } = await import("../plugins/loader");
      return Object.fromEntries(
        (await loadPlugins()).map((p) => [p.plugin.manifest.id, p.plugin.manifest.logoSvg]),
      );
    },
    loadCreateConfig: ({ accountId, pluginId, resourceTypeId }) =>
      as<CreateResourceConfig>(
        getCloudCreateConfig(requireOrgId(), accountId, resourceTypeId, pluginId),
      ),
    listAccountResources: async (accountId) =>
      (await listCloudAccountResources(requireOrgId(), accountId)).map((r) => ({
        // The provider's own id is what a hosting database records.
        id: r.externalId ?? r.id,
        displayName: r.displayName,
        resourceTypeId: r.resourceTypeId,
      })),
  };
}
