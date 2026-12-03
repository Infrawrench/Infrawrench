/**
 * Azure plugin client facade.
 *
 * This class is intentionally thin: it owns the long-lived per-account state
 * (credentials, token caches, pricing rate cache) and the low-level
 * AAD-authenticated HTTP helpers, and delegates everything else to the
 * co-located per-service modules:
 *
 *   - storage-client.ts            blob storage operations
 *   - container-registry-client.ts ACR artifact listing
 *   - app-registration.ts          Graph-based app registration listing
 *   - output-resolver.ts           resolveOutput per type
 *   - dashboard-stats.ts           fetchDashboardStats per type
 *   - metrics.ts / logs.ts         Azure Monitor series, container log tails
 *   - renderers.ts                 renderDetail / renderSidebarItem
 *   - delete-handlers.ts           deleteResource
 *   - attach-handlers.ts           attachResource (disk/nsg → vm)
 *   - manifest.ts                  get/applyManifest
 *   - export-credential.ts         exportCredential
 *   - create-config-dispatch.ts    getCreateConfig dispatch
 *   - create-dispatch.ts           createResource dispatch
 *   - pricing-estimates.ts         per-type cost estimation
 *   - resource-listers.ts          listResources per type
 *   - create-handlers.ts           per-type create flows
 *   - shared.ts                    common types/constants
 */
import type { Credentials } from "./plugin.js";
import { attempt, runPluginEffect } from "@infrawrench/plugin-base/effect";
import type { PluginEffect } from "@infrawrench/plugin-base";
import type {
  CommitmentRecord,
  CostEstimate,
  CostFetchRange,
  CostFetchResult,
  HostServices,
  PluginClient,
  ResourceInstance,
  DetailViewSchema,
  SidebarItemSchema,
  ResourceTypeDefinition,
  StorageObject,
  ArtifactEntry,
  CreateResourceConfig,
  CreateSizePricingRequest,
  DashboardStat,
  CredentialExport,
  LogsFetchParams,
  LogsFetchResult,
  MetricSeries,
  PublishMessagePayload,
  PublishMessageResult,
  VulnerabilityFinding,
  IdleFindingRecord,
  IdleScanRequest,
} from "@infrawrench/plugin-base";
import { azureMonitorReader, fetchAzureIdleFindings, retailPriceReader } from "./idle-findings.js";
import {
  reportUnreadListPart,
  withAiCostTags,
  withMetricsCapability,
} from "@infrawrench/plugin-base";
import { isAccessRefused } from "./arm-list.js";
import {
  fetchAccessToken,
  fetchAksAccessToken,
  fetchGraphAccessToken,
  fetchServiceBusAccessToken,
  fetchStorageAccessToken,
  type AzureCredentials,
} from "./auth.js";
import { publishServiceBus, publishEventHub } from "./publish-handlers.js";
import type { ListerContext } from "./resource-listers.js";
import * as listers from "./resource-listers.js";
import {
  fetchAzurePricingRates,
  type AzurePricingRates,
  type AzurePricingCacheEntry,
} from "./pricing.js";
import { type AzureCreateContext } from "./create-handlers.js";
import { ARM, type AzureHttpContext } from "./shared.js";
import { azureRequest } from "./http.js";
import type {
  CiComputeStatus,
  CiCredentialRequest,
  CiExecutorKind,
  CiHandle,
  CiLentMaterial,
  CiPreflightResult,
  CiStartSpec,
  CiTaggedCompute,
} from "@infrawrench/plugin-base";
import {
  azureCiListTagged,
  azureCiPreflight,
  azureCiStart,
  azureCiStatus,
  azureCiTeardown,
} from "./ci-executor.js";
import { lendServicePrincipal } from "./ci-credential.js";
import type { AzureCiCalls } from "./ci-shared.js";
import {
  deleteStorageObject,
  listStorageObjects,
  makeStorageFolder,
  uploadStorageObject,
} from "./storage-client.js";
import { listAcrArtifacts } from "./container-registry-client.js";
import { listAppRegistrations } from "./app-registration.js";
import { makeGraphClient } from "./graph-client.js";
import { resolveAzureOutput } from "./output-resolver.js";
import { buildAzureDashboardStats } from "./dashboard-stats.js";
import { fetchAzureMetricSeries } from "./metrics.js";
import { fetchAzureLogs } from "./logs.js";
import { renderAzureDetail, renderAzureSidebarItem } from "./renderers.js";
import { azureInstancePricing } from "./instance-pricing.js";
import { fetchAzureCostData } from "./cost-data.js";
import { fetchAzureCommitments } from "./commitments.js";
import { fetchAzureVulnerabilityFindings } from "./vulnerabilities.js";
import { deleteAzureResource } from "./delete-handlers.js";
import { invokeAzureAction, supportsAzureAction } from "./actions.js";
import { updateContainerApp } from "./container-app-create-handlers.js";
import { updateFrontDoorDomain } from "./front-door-update.js";
import { attachAzureResource } from "./attach-handlers.js";
import { applyAzureManifest, getAzureManifest } from "./manifest.js";
import { exportAzureCredential } from "./export-credential.js";
import { getAzureCreateConfig } from "./create-config-dispatch.js";
import { createAzureResource } from "./create-dispatch.js";
import {
  azureSupportsSizePricing,
  estimateAzureCost,
  getAzureCreateSizePricing,
} from "./pricing-estimates.js";

interface TokenCache {
  token: string;
  expiresAt: number;
}

export class AzureClient implements PluginClient {
  private readonly creds: AzureCredentials;
  private readonly resourceTypes: ResourceTypeDefinition[];
  /**
   * Host services, when the host provides them. Every Azure request this
   * client makes (ARM, the AAD token endpoint, Blob Storage, ACR, the
   * Service Bus / Event Hubs data plane, Retail Prices, Microsoft Graph) goes
   * through `services.http` when it is present, which is what makes per-account
   * bastion routing and custom CA trust reach Azure. See `http.ts`.
   */
  private readonly services: HostServices | undefined;
  private tokenCache: TokenCache | null = null;
  private storageTokenCache: TokenCache | null = null;
  private graphTokenCache: TokenCache | null = null;
  private serviceBusTokenCache: TokenCache | null = null;
  private pricingRateCache = new Map<string, AzurePricingCacheEntry>();
  private pricingRateInFlight = new Map<string, Promise<AzurePricingRates>>();

  constructor(
    credentials: Credentials,
    resourceTypes: ResourceTypeDefinition[] = [],
    services?: HostServices,
  ) {
    this.resourceTypes = resourceTypes;
    this.services = services;
    const tenantId = credentials["tenantId"];
    const clientId = credentials["clientId"];
    const clientSecret = credentials["clientSecret"];
    const subscriptionId = credentials["subscriptionId"];
    if (!tenantId || !clientId || !clientSecret || !subscriptionId) {
      throw new Error("Azure plugin: missing tenantId, clientId, clientSecret, or subscriptionId");
    }
    this.creds = { tenantId, clientId, clientSecret, subscriptionId };
  }

  // ─── Token caches ──────────────────────────────────────────────────────

  private async token(): Promise<string> {
    const now = Date.now();
    if (this.tokenCache && this.tokenCache.expiresAt > now + 60_000) {
      return this.tokenCache.token;
    }
    const t = await fetchAccessToken(this.creds, this.http);
    this.tokenCache = { token: t, expiresAt: now + 3_600_000 };
    return t;
  }

  private async storageToken(): Promise<string> {
    const now = Date.now();
    if (this.storageTokenCache && this.storageTokenCache.expiresAt > now + 60_000) {
      return this.storageTokenCache.token;
    }
    const t = await fetchStorageAccessToken(this.creds, this.http);
    this.storageTokenCache = { token: t, expiresAt: now + 3_600_000 };
    return t;
  }

  /** Service Bus / Event Hubs data-plane token: separate audience from ARM. */
  private async serviceBusToken(): Promise<string> {
    const now = Date.now();
    if (this.serviceBusTokenCache && this.serviceBusTokenCache.expiresAt > now + 60_000) {
      return this.serviceBusTokenCache.token;
    }
    const t = await fetchServiceBusAccessToken(this.creds, this.http);
    this.serviceBusTokenCache = { token: t, expiresAt: now + 3_600_000 };
    return t;
  }

  /** Microsoft Graph access token: separate audience from ARM. */
  private async graphToken(): Promise<string> {
    const now = Date.now();
    if (this.graphTokenCache && this.graphTokenCache.expiresAt > now + 60_000) {
      return this.graphTokenCache.token;
    }
    const t = await fetchGraphAccessToken(this.creds, this.http);
    this.graphTokenCache = { token: t, expiresAt: now + 3_600_000 };
    return t;
  }

  // ─── Pricing rate cache (shared across estimate calls) ─────────────────

  private async getPricingRatesForRegion(region: string): Promise<AzurePricingRates> {
    const cached = this.pricingRateCache.get(region);
    if (cached && cached.expiresAt > Date.now()) {
      const { expiresAt: _expiresAt, ...rates } = cached;
      return rates;
    }
    const inFlight = this.pricingRateInFlight.get(region);
    if (inFlight) return inFlight;

    const promise = (async () => {
      const rates = await fetchAzurePricingRates(region, this.http);
      this.pricingRateCache.set(region, {
        ...rates,
        expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      });
      return rates;
    })();
    this.pricingRateInFlight.set(region, promise);
    try {
      return await promise;
    } finally {
      this.pricingRateInFlight.delete(region);
    }
  }

  // ─── Low-level HTTP helpers ────────────────────────────────────────────

  /** Host HTTP service when the host supplied one; `undefined` → direct fetch. */
  private get http() {
    return this.services?.http;
  }

  private async get<T>(url: string): Promise<T> {
    const tok = await this.token();
    const res = await azureRequest(this.http, url, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (!res.ok) throw new Error(`Azure API ${res.status}: ${await res.text()}`);
    return res.json<T>();
  }

  /** POST/PUT/PATCH differ only in the verb and the word in the error text. */
  private async write<T>(method: "POST" | "PUT" | "PATCH", url: string, body: unknown): Promise<T> {
    const tok = await this.token();
    const res = await azureRequest(this.http, url, {
      method,
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Azure API ${method} ${res.status}: ${await res.text()}`);
    // ARM answers a good few writes with an empty body (204, or 200 with no
    // content): those are successes with nothing to parse.
    if (res.status === 204 || res.headers.get("content-length") === "0") return {} as T;
    // 202 is ARM's "accepted, running asynchronously" (stop/start/restart
    // and most PATCHes answer with it) and usually has no body at all, often
    // without a content-length header to say so.
    if (res.status === 202) {
      const text = await res.text();
      return (text ? JSON.parse(text) : {}) as T;
    }
    return res.json<T>();
  }

  private post<T>(url: string, body: unknown): Promise<T> {
    return this.write<T>("POST", url, body);
  }

  private put<T>(url: string, body: unknown): Promise<T> {
    return this.write<T>("PUT", url, body);
  }

  private patch<T>(url: string, body: unknown): Promise<T> {
    return this.write<T>("PATCH", url, body);
  }

  private async del(url: string): Promise<void> {
    const tok = await this.token();
    const res = await azureRequest(this.http, url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tok}` },
    });
    // 202 is ARM's "accepted, deleting asynchronously" and 204 its "already
    // gone": both are the outcome the caller asked for.
    if (!res.ok && res.status !== 204 && res.status !== 202) {
      throw new Error(`Azure API DELETE ${res.status}: ${await res.text()}`);
    }
  }

  /**
   * Microsoft Graph SDK client: defers token acquisition to `graphToken()`,
   * which already caches/refreshes via `fetchGraphAccessToken`. We mint a
   * fresh `Client` each access (the SDK is stateless aside from the auth
   * provider, so this matches the lifecycle of the previous helper).
   */
  private get graphClient() {
    return makeGraphClient({ graphToken: () => this.graphToken() }, this.http);
  }

  // ─── CI executor ───────────────────────────────────────────────────────

  /** ARM requests for the CI executors, which read every status themselves. */
  private get ciCalls(): AzureCiCalls {
    return {
      subscriptionId: this.creds.subscriptionId,
      arm: async (method, path, body) => {
        const tok = await this.token();
        const res = await azureRequest(this.http, `${ARM}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${tok}`,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = { error: { message: text.slice(0, 500) } };
        }
        return { status: res.status, body: parsed };
      },
      // The ARM token's `oid` claim is the service principal's object id.
      principalId: async () => {
        const payload = (await this.token()).split(".")[1] ?? "";
        const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
        const oid = (JSON.parse(json) as { oid?: unknown }).oid;
        if (typeof oid !== "string") throw new Error("The Azure token names no object id");
        return oid;
      },
    };
  }

  ciPreflight(kind: CiExecutorKind, region?: string): PluginEffect<CiPreflightResult> {
    return attempt(() => azureCiPreflight(this.ciCalls, kind, region));
  }

  ciStart(spec: CiStartSpec): PluginEffect<CiHandle> {
    return attempt(() => azureCiStart(this.ciCalls, spec));
  }

  ciStatus(handle: CiHandle): PluginEffect<CiComputeStatus> {
    return attempt(() => azureCiStatus(this.ciCalls, handle));
  }

  ciTeardown(handle: CiHandle): PluginEffect<void> {
    return attempt(() => azureCiTeardown(this.ciCalls, handle));
  }

  ciListTagged(tagKey: string, regions: readonly string[]): PluginEffect<CiTaggedCompute[]> {
    return attempt(() => azureCiListTagged(this.ciCalls, tagKey, regions));
  }

  /** The service principal for a CI job (`manifest.ciCredential`, `ci-credential.ts`). */
  lendCiCredential(_request: CiCredentialRequest): PluginEffect<CiLentMaterial> {
    return attempt(async () => lendServicePrincipal(this.creds));
  }

  // ─── Context builders ──────────────────────────────────────────────────

  private makeId(accountId: string, typeId: string, externalId: string): string {
    return `${accountId}:${typeId}:${externalId}`;
  }

  private get httpCtx(): AzureHttpContext {
    return {
      get: <T>(url: string) => this.get<T>(url),
      post: <T>(url: string, body: unknown) => this.post<T>(url, body),
      put: <T>(url: string, body: unknown) => this.put<T>(url, body),
      patch: <T>(url: string, body: unknown) => this.patch<T>(url, body),
      del: (url: string) => this.del(url),
      http: this.http,
      subscriptionId: this.creds.subscriptionId,
      tenantId: this.creds.tenantId,
    };
  }

  private get listerCtx(): ListerContext {
    return {
      get: <T>(url: string) => this.get<T>(url),
      post: <T>(url: string, body: unknown) => this.post<T>(url, body),
      put: <T>(url: string, body: unknown) => this.put<T>(url, body),
      del: (url: string) => this.del(url),
      id: (accountId, typeId, externalId) => this.makeId(accountId, typeId, externalId),
      now: () => new Date().toISOString(),
      subscriptionId: this.creds.subscriptionId,
    };
  }

  private get createCtx(): AzureCreateContext {
    return {
      get: <T>(url: string) => this.get<T>(url),
      post: <T>(url: string, body: unknown) => this.post<T>(url, body),
      put: <T>(url: string, body: unknown) => this.put<T>(url, body),
      patch: <T>(url: string, body: unknown) => this.patch<T>(url, body),
      del: (url: string) => this.del(url),
      makeId: (accountId, typeId, externalId) => this.makeId(accountId, typeId, externalId),
      graphClient: this.graphClient,
      http: this.http,
      subscriptionId: this.creds.subscriptionId,
      tenantId: this.creds.tenantId,
      clientId: this.creds.clientId,
      clientSecret: this.creds.clientSecret,
    };
  }

  // ─── Lister dispatch ───────────────────────────────────────────────────

  private static readonly LISTERS: Record<
    string,
    (ctx: ListerContext, accountId: string) => Promise<ResourceInstance[]>
  > = {
    "azure-resource-group": listers.listResourceGroups,
    "azure-vm": listers.listVMs,
    "azure-disk": listers.listDisks,
    "azure-vnet": listers.listVNets,
    "azure-subnet": listers.listSubnets,
    "azure-route-table": listers.listRouteTables,
    "azure-nat-gateway": listers.listNatGateways,
    "azure-aks-cluster": listers.listAKSClusters,
    "azure-sql-database": listers.listSQLDatabases,
    "azure-cosmos-db": listers.listCosmosDBAccounts,
    "azure-storage-account": listers.listStorageAccounts,
    "azure-function-app": listers.listFunctionApps,
    "azure-app-service": listers.listAppServices,
    "azure-app-service-plan": listers.listAppServicePlans,
    "azure-container-instance": listers.listContainerInstances,
    "azure-key-vault": listers.listKeyVaults,
    "azure-key-vault-key": listers.listKeyVaultKeys,
    "azure-redis-cache": listers.listRedisCaches,
    "azure-service-bus": listers.listServiceBusNamespaces,
    "azure-container-registry": listers.listContainerRegistries,
    "azure-load-balancer": listers.listLoadBalancers,
    "azure-dns-zone": listers.listDNSZones,
    "azure-private-dns-zone": listers.listPrivateDNSZones,
    "azure-nsg": listers.listNSGs,
    "azure-public-ip": listers.listPublicIPs,
    "azure-postgres-flexible": listers.listPostgresFlexibleServers,
    "azure-mysql-flexible": listers.listMySQLFlexibleServers,
    "azure-event-hub": listers.listEventHubNamespaces,
    "azure-app-gateway": listers.listAppGateways,
    "azure-front-door": listers.listFrontDoorProfiles,
    "azure-front-door-endpoint": listers.listFrontDoorEndpoints,
    "azure-front-door-domain": listers.listFrontDoorDomains,
    "azure-log-analytics": listers.listLogAnalyticsWorkspaces,
    "azure-managed-identity": listers.listManagedIdentities,
    "azure-firewall": listers.listFirewalls,
    "azure-container-app": listers.listContainerApps,
    "azure-container-app-environment": listers.listContainerAppEnvironments,
    "azure-container-app-job": listers.listContainerAppJobs,
    "azure-managed-redis": listers.listManagedRedis,
    "azure-ai-services": listers.listAIServicesAccounts,
  };

  listResources(typeId: string, accountId: string): PluginEffect<ResourceInstance[]> {
    return attempt(async () => {
      try {
        return await this.listType(typeId, accountId);
      } catch (err) {
        // A role that does not cover this type: keep its stored rows rather than fail
        // on every poll. Where nobody keeps them (the desktop) the refusal still shows.
        if (!isAccessRefused(err) || !reportUnreadListPart({ idPrefixes: [""] })) throw err;
        return [];
      }
    });
  }

  private async listType(typeId: string, accountId: string): Promise<ResourceInstance[]> {
    if (typeId === "azure-app-registration") {
      return listAppRegistrations(
        {
          graphClient: this.graphClient,
          makeId: (a, t, e) => this.makeId(a, t, e),
          now: () => new Date().toISOString(),
          tenantId: this.creds.tenantId,
        },
        accountId,
      );
    }
    const lister = AzureClient.LISTERS[typeId];
    if (!lister) throw new Error(`Azure plugin: unknown resource type "${typeId}"`);
    return lister(this.listerCtx, accountId);
  }

  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const all = await runPluginEffect(this.listResources(typeId, accountId));
      const found = all.find((r) => r.id === resourceId);
      if (!found) throw new Error(`Azure plugin: resource ${typeId}/${resourceId} not found`);
      return found;
    });
  }

  // ─── Delegations ───────────────────────────────────────────────────────

  /**
   * Pay-as-you-go hourly price of an AKS cluster's node VM size, handed to the
   * Kubernetes peer so it can derive per-namespace and per-workload cost.
   *
   * Retail list price, not a billed amount (reservations and Spot move the
   * real number) so the payload is marked `list-price`. Never throws: the
   * host resolves every credentialMapping before building the peer client.
   *
   * Shape is the JSON that `kubernetes/src/node-rates.ts` parses.
   */
  private async aksNodeHourlyRates(resourceId: string, accountId: string): Promise<string> {
    const cluster = await runPluginEffect(
      this.getResource("azure-aks-cluster", resourceId, accountId),
    );
    // Every agent pool, not just the first: GPU node pools are almost always
    // separate user pools, and pricing only the system pool left them unpriced.
    const sizes = String(cluster.fields["vmSizes"] ?? cluster.fields["vmSize"] ?? "")
      .split(",")
      .map((size) => size.trim())
      .filter(Boolean);
    const location = String(cluster.fields["location"] ?? "").trim();
    if (sizes.length === 0 || !location) return "";

    const rates = await this.getPricingRatesForRegion(location);
    const byInstanceType: Record<string, number> = {};
    for (const size of sizes) {
      const hourly = rates.vmHourlyUsd[size];
      if (hourly != null && hourly > 0) byInstanceType[size] = hourly;
    }
    if (Object.keys(byInstanceType).length === 0) return "";

    return JSON.stringify({
      currency: "USD",
      source: "list-price",
      byInstanceType,
      byNodeName: {},
    });
  }

  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<string> {
    return attempt(async () => {
      if (outputKey === "nodeHourlyRates") {
        if (typeId !== "azure-aks-cluster") return "";
        return this.aksNodeHourlyRates(resourceId, accountId).catch(() => "");
      }
      return resolveAzureOutput(
        {
          ctx: this.httpCtx,
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
          exportAppRegistrationSecret: async (t, r, a) => {
            const exp = await runPluginEffect(this.exportCredential(t, r, a, "client-secret"));
            return exp.content;
          },
          aksAccessToken: () => fetchAksAccessToken(this.creds, this.http),
        },
        typeId,
        resourceId,
        outputKey,
        accountId,
      );
    });
  }

  fetchDashboardStats(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<DashboardStat[]> {
    return attempt(async () => {
      const resource = await runPluginEffect(
        this.getResource(resourceTypeId, resourceId, accountId),
      );
      return buildAzureDashboardStats(resource);
    });
  }

  fetchIdleFindings(
    _accountId: string,
    request: IdleScanRequest,
  ): PluginEffect<IdleFindingRecord[]> {
    return attempt(async () => {
      return fetchAzureIdleFindings(request, {
        subscriptionId: this.creds.subscriptionId,
        read: azureMonitorReader((url) => this.get(url)),
        prices: retailPriceReader(this.http),
      });
    });
  }

  fetchMetricSeries(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]> {
    return attempt(async () => {
      const resource = await runPluginEffect(
        this.getResource(resourceTypeId, resourceId, accountId),
      );
      return fetchAzureMetricSeries(this.httpCtx, resourceTypeId, resource, timeRange);
    });
  }

  getLogs(
    typeId: string,
    resourceId: string,
    _accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult> {
    return attempt(async () => {
      return fetchAzureLogs(this.httpCtx, typeId, resourceId, params);
    });
  }

  fetchCostData(_accountId: string, range: CostFetchRange): PluginEffect<CostFetchResult> {
    return attempt(async () => {
      const result = await fetchAzureCostData(this.httpCtx, range);
      // Normalized AI dimensions on Azure OpenAI lines (provider level), so
      // request logs routed to Azure OpenAI can be reconciled against them.
      return {
        ...result,
        rows: withAiCostTags(result.rows, (row) =>
          row.service && /openai/i.test(row.service) ? { provider: "azure-openai" } : null,
        ),
      };
    });
  }

  fetchCommitments(_accountId: string): PluginEffect<CommitmentRecord[]> {
    return attempt(async () => {
      // `get` is itself host-routed now, so commitments no longer need their own
      // copy of the host-HTTP shim.
      return fetchAzureCommitments({ getJson: <T>(url: string) => this.get<T>(url) });
    });
  }

  /**
   * Open container image findings from Defender for Cloud's individual
   * recommendations, read through Azure Resource Graph. See
   * `vulnerabilities.ts` for the data model, bounds and access errors.
   */
  listVulnerabilityFindings(_accountId: string): PluginEffect<VulnerabilityFinding[]> {
    return attempt(async () => {
      return fetchAzureVulnerabilityFindings({
        subscriptionId: this.creds.subscriptionId,
        request: async (method, url, body) => {
          const tok = await this.token();
          return azureRequest(this.http, url, {
            method,
            headers: {
              Authorization: `Bearer ${tok}`,
              ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });
        },
      });
    });
  }

  renderDetail(resource: ResourceInstance): DetailViewSchema {
    // Azure Monitor's default window (see `metrics.ts`) is the last hour;
    // AKS additionally merges the Kubernetes peer's cost series.
    const detail = withMetricsCapability(
      renderAzureDetail(resource, this.resourceTypes),
      this.resourceTypes,
      resource.resourceTypeId,
      3_600_000,
    );
    const instancePricing = azureInstancePricing(resource);
    return instancePricing ? { ...detail, instancePricing } : detail;
  }

  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema {
    return renderAzureSidebarItem(resource);
  }

  // ─── Storage ──────────────────────────────────────────────────────────

  private get storageCtx() {
    return { storageToken: () => this.storageToken(), http: this.http };
  }

  listStorageObjects(bucket: string, prefix: string): PluginEffect<StorageObject[]> {
    return attempt(async () => {
      return listStorageObjects(this.storageCtx, bucket, prefix);
    });
  }

  uploadStorageObject(bucket: string, key: string, file: File): PluginEffect<void> {
    return attempt(async () => {
      return uploadStorageObject(this.storageCtx, bucket, key, file);
    });
  }

  makeStorageFolder(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      return makeStorageFolder(this.storageCtx, bucket, key);
    });
  }

  deleteStorageObject(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      return deleteStorageObject(this.storageCtx, bucket, key);
    });
  }

  getStorageAccessToken(): PluginEffect<string> {
    return attempt(async () => {
      return this.storageToken();
    });
  }

  // ─── Container Registry / artifacts ───────────────────────────────────

  listArtifacts(
    typeId: string,
    resourceId: string,
    accountId: string,
    params?: { pageToken?: string; prefix?: string },
  ): PluginEffect<{ items: ArtifactEntry[]; nextPageToken?: string }> {
    return attempt(async () => {
      return listAcrArtifacts(this.httpCtx, this.creds, typeId, resourceId, accountId, params);
    });
  }

  // ─── Pricing ──────────────────────────────────────────────────────────

  getCreateSizePricing(
    typeId: string,
    request: CreateSizePricingRequest,
  ): PluginEffect<Record<string, number>> {
    return attempt(async () => {
      if (!azureSupportsSizePricing(typeId)) return {};
      const region = request.regionId ?? "eastus";
      const rates = await this.getPricingRatesForRegion(region);
      return getAzureCreateSizePricing(rates, request);
    });
  }

  /**
   * Monthly estimate with line items, priced from the region's Retail Prices
   * rates. `location` is the lister's spelling of the form's `region`, so the
   * same call prices an existing resource from its stored fields.
   */
  estimateCost(typeId: string, fields: Record<string, string>): PluginEffect<CostEstimate | null> {
    return attempt(async () => {
      const region = fields["region"] || fields["location"] || "eastus";
      const rates = await this.getPricingRatesForRegion(region);
      return estimateAzureCost(typeId, fields, rates);
    });
  }

  // ─── Create / attach / delete / manifest / export ─────────────────────

  getCreateConfig(typeId: string): PluginEffect<CreateResourceConfig> {
    return attempt(async () => {
      return getAzureCreateConfig(this.createCtx, typeId);
    });
  }

  createResource(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      return createAzureResource(this.createCtx, typeId, accountId, fields);
    });
  }

  attachResource(
    sourceTypeId: string,
    sourceResourceId: string,
    targetTypeId: string,
    targetResourceId: string,
    accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      return attachAzureResource(
        { ...this.httpCtx, getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)) },
        sourceTypeId,
        sourceResourceId,
        targetTypeId,
        targetResourceId,
        accountId,
      );
    });
  }

  deleteResource(typeId: string, resourceId: string, accountId: string): PluginEffect<void> {
    return attempt(async () => {
      return deleteAzureResource(
        {
          ...this.httpCtx,
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
          graphClient: this.graphClient,
        },
        typeId,
        resourceId,
        accountId,
      );
    });
  }

  invokeAction(
    typeId: string,
    resourceId: string,
    actionId: string,
    accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      if (!supportsAzureAction(typeId, actionId)) {
        throw new Error(
          `Azure plugin: invokeAction "${actionId}" not supported for type "${typeId}"`,
        );
      }
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      await invokeAzureAction(this.httpCtx, resource, actionId);
    });
  }

  /**
   * Edit a container app (image, CPU/memory, replica bounds: see
   * `updateContainerApp`), a Front Door custom domain's key exchange policy
   * (`updateFrontDoorDomain`) or a VM.
   *
   * VM: change its size (`vmSize`); the right-sizing apply path.
   * ARM PATCH on `hardwareProfile.vmSize`; Azure accepts it on a running VM
   * but restarts it during the change, and rejects sizes unavailable on the
   * current hardware cluster (deallocate first to widen the choice). VM
   * names are immutable in Azure, so nothing else is editable.
   */
  updateResource(
    typeId: string,
    resourceId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      if (typeId === "azure-container-app") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        await updateContainerApp(this.httpCtx, resource, fields);
        return runPluginEffect(this.getResource(typeId, resourceId, accountId));
      }
      if (typeId === "azure-front-door-domain") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        await updateFrontDoorDomain(this.httpCtx, resource, fields);
        return runPluginEffect(this.getResource(typeId, resourceId, accountId));
      }
      if (typeId !== "azure-vm") {
        throw new Error(`Azure plugin: updateResource not supported for type "${typeId}"`);
      }
      const vmSize = fields["vmSize"];
      if (!vmSize) throw new Error("Azure plugin: vmSize is the only editable VM field");
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      // externalId is rg/name: the same two-part form deleteResource splits.
      const [rg, name] = String(resource.externalId ?? "").split("/");
      if (!rg || !name) throw new Error("Cannot determine resource group/name for VM");
      await this.patch(
        `${ARM}/subscriptions/${this.creds.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.Compute/virtualMachines/${name}?api-version=2024-03-01`,
        { properties: { hardwareProfile: { vmSize } } },
      );
      return runPluginEffect(this.getResource(typeId, resourceId, accountId));
    });
  }

  publishMessage(
    typeId: string,
    resourceId: string,
    accountId: string,
    payload: PublishMessagePayload,
  ): PluginEffect<PublishMessageResult> {
    return attempt(async () => {
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const ctx = { serviceBusToken: () => this.serviceBusToken(), http: this.http };
      if (typeId === "azure-service-bus") return publishServiceBus(ctx, resource, payload);
      if (typeId === "azure-event-hub") return publishEventHub(ctx, resource, payload);
      throw new Error(`Azure plugin: publishMessage not supported for type "${typeId}"`);
    });
  }

  exportCredential(
    typeId: string,
    resourceId: string,
    accountId: string,
    formatId: string,
  ): PluginEffect<CredentialExport> {
    return attempt(async () => {
      return exportAzureCredential(
        {
          ...this.httpCtx,
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
          graphClient: this.graphClient,
          creds: this.creds,
        },
        typeId,
        resourceId,
        accountId,
        formatId,
      );
    });
  }

  getManifest(resourceId: string, _accountId: string): PluginEffect<string> {
    return attempt(async () => {
      return getAzureManifest(this.httpCtx, resourceId);
    });
  }

  applyManifest(resourceId: string, _accountId: string, manifest: string): PluginEffect<void> {
    return attempt(async () => {
      return applyAzureManifest(this.httpCtx, resourceId, manifest);
    });
  }
}
