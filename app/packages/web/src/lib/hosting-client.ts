import type {
  HostingClient,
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
  GitForgeRepositoryList,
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
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "./api";
import { fetchPluginCatalog } from "./plugin-catalog";

function query(values: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") q.set(key, String(value));
  }
  const text = q.toString();
  return text ? `?${text}` : "";
}

/** Web implementation of the shared Hosting client, per org, over the `hosting` API. */
export function createWebHostingClient(orgId: string): HostingClient {
  const org = encodeURIComponent(orgId);
  const base = `/api/org/${org}/hosting`;
  const project = (projectId: string) => `${base}/projects/${encodeURIComponent(projectId)}`;
  const env = (projectId: string, environmentId: string) =>
    `${project(projectId)}/environments/${encodeURIComponent(environmentId)}`;
  const release = (projectId: string, releaseId: string) =>
    `${project(projectId)}/releases/${encodeURIComponent(releaseId)}`;

  return {
    locations: () => apiGet<HostingLocationCatalog>(`${base}/locations`),
    placements: async (location) =>
      (
        await apiGet<{ placements: HostingPlacementOption[] }>(
          `${base}/placements${query({ location })}`,
        )
      ).placements,
    usage: (month) => apiGet<HostingUsageReport>(`${base}/usage${query({ month })}`),

    listProjects: async () =>
      (await apiGet<{ projects: HostingProjectSummary[] }>(`${base}/projects`)).projects,
    createProject: (input) => apiPost<HostingProjectDetail>(`${base}/projects`, input),
    getProject: (projectId) => apiGet<HostingProjectDetail>(project(projectId)),
    updateProject: (projectId, input) => apiPatch<HostingProject>(project(projectId), input),
    deleteProject: async (projectId) => {
      await apiDelete(project(projectId));
    },
    exportConfig: async (projectId) =>
      (await apiGet<{ yaml: string }>(`${project(projectId)}/config`)).yaml,
    applyConfig: (projectId, input) => apiPost(`${project(projectId)}/config`, input),

    createService: (projectId, input) =>
      apiPost<HostingService>(`${project(projectId)}/services`, input),
    updateService: (projectId, serviceId, input) =>
      apiPatch<HostingService>(
        `${project(projectId)}/services/${encodeURIComponent(serviceId)}`,
        input,
      ),
    deleteService: async (projectId, serviceId) => {
      await apiDelete(`${project(projectId)}/services/${encodeURIComponent(serviceId)}`);
    },

    createEnvironment: (projectId, input) =>
      apiPost<HostingEnvironment>(`${project(projectId)}/environments`, input),
    updateEnvironment: (projectId, environmentId, input) =>
      apiPatch<HostingEnvironment>(env(projectId, environmentId), input),
    deleteEnvironment: async (projectId, environmentId) => {
      await apiDelete(env(projectId, environmentId));
    },
    resolveLocation: (projectId, environmentId, location) =>
      apiPost<HostingLocationResolution>(`${env(projectId, environmentId)}/resolve-location`, {
        location,
      }),
    replaceRoutes: async (projectId, environmentId, routes) =>
      (
        await apiPut<{ routes: HostingRoute[] }>(`${env(projectId, environmentId)}/routes`, {
          routes,
        })
      ).routes,

    upsertVariable: (projectId, input) =>
      apiPost<HostingVariable>(`${project(projectId)}/variables`, input),
    deleteVariable: async (projectId, variableId) => {
      await apiDelete(`${project(projectId)}/variables/${encodeURIComponent(variableId)}`);
    },

    databaseOptions: async (projectId) =>
      (await apiGet<{ options: HostingDatabaseOption[] }>(`${project(projectId)}/database-options`))
        .options,
    createDatabase: (projectId, input) =>
      apiPost<HostingDatabase>(`${project(projectId)}/databases`, input),
    updateDatabase: (projectId, databaseId, input) =>
      apiPatch<HostingDatabase>(
        `${project(projectId)}/databases/${encodeURIComponent(databaseId)}`,
        input,
      ),
    deleteDatabase: async (projectId, databaseId) => {
      await apiDelete(`${project(projectId)}/databases/${encodeURIComponent(databaseId)}`);
    },
    moveDatabase: (projectId, databaseId, accountId) =>
      apiPost<HostingDatabase>(
        `${project(projectId)}/databases/${encodeURIComponent(databaseId)}/move`,
        { accountId },
      ),

    addDomain: (projectId, environmentId, hostname) =>
      apiPost<HostingDomain>(`${env(projectId, environmentId)}/domains`, { hostname }),
    verifyDomain: (projectId, environmentId, domainId) =>
      apiPost<HostingDomain>(
        `${env(projectId, environmentId)}/domains/${encodeURIComponent(domainId)}/verify`,
      ),
    removeDomain: async (projectId, environmentId, domainId) => {
      await apiDelete(`${env(projectId, environmentId)}/domains/${encodeURIComponent(domainId)}`);
    },

    listReleases: async (projectId, environmentId, limit) =>
      (
        await apiGet<{ releases: HostingRelease[] }>(
          `${env(projectId, environmentId)}/releases${query({ limit })}`,
        )
      ).releases,
    deploy: (projectId, environmentId, input) =>
      apiPost<HostingRelease>(`${env(projectId, environmentId)}/deploy`, input),
    getRelease: (projectId, releaseId) => apiGet<HostingRelease>(release(projectId, releaseId)),
    applyRelease: (projectId, releaseId) =>
      apiPost<HostingRelease>(`${release(projectId, releaseId)}/apply`),
    cancelRelease: (projectId, releaseId) =>
      apiPost<HostingRelease>(`${release(projectId, releaseId)}/cancel`),
    rollback: (projectId, releaseId) =>
      apiPost<HostingRelease>(`${release(projectId, releaseId)}/rollback`),
    promote: (projectId, releaseId) =>
      apiPost<HostingRelease>(`${release(projectId, releaseId)}/promote`),
    canary: (projectId, environmentId, input) =>
      apiPost<HostingEnvironment>(`${env(projectId, environmentId)}/canary`, input),
    revokePins: (projectId, environmentId) =>
      apiPost<HostingEnvironment>(`${env(projectId, environmentId)}/revoke-pins`),

    logs: (projectId, environmentId, q) =>
      apiGet<HostingLogPage>(
        `${env(projectId, environmentId)}/logs${query({
          after: q.after,
          serviceId: q.serviceId,
          releaseId: q.releaseId,
          source: q.source,
          level: q.level,
          q: q.q,
          limit: q.limit,
        })}`,
      ),
    metrics: (projectId, environmentId, window) =>
      apiGet<HostingMetricsReport>(`${env(projectId, environmentId)}/metrics${query({ window })}`),
    routeCosts: (projectId, environmentId) =>
      apiGet<HostingRouteCostsReport>(`${env(projectId, environmentId)}/route-costs`),

    listRepositories: async () =>
      (await apiGet<GitForgeRepositoryList>(`/api/org/${org}/git/repositories`)).repositories,
    pluginLogos: async () =>
      Object.fromEntries((await fetchPluginCatalog(orgId)).map((p) => [p.id, p.logoSvg])),
    loadCreateConfig: ({ accountId, pluginId, resourceTypeId }) =>
      apiPost<CreateResourceConfig>(`/api/org/${org}/resources/create-config`, {
        accountId,
        resourceTypeId,
        pluginId,
      }),
    listAccountResources: async (accountId) =>
      (
        await apiGet<
          Array<{
            id: string;
            externalId: string | null;
            displayName: string;
            resourceTypeId: string;
          }>
        >(`/api/org/${org}/accounts/${encodeURIComponent(accountId)}/resources`)
      ).map((r) => ({
        // The provider's own id is what a hosting database records.
        id: r.externalId ?? r.id,
        displayName: r.displayName,
        resourceTypeId: r.resourceTypeId,
      })),
  };
}
