import type { Credentials } from "./plugin.js";
import { attempt, runPluginEffect } from "@infrawrench/plugin-base/effect";
import type { PluginEffect } from "@infrawrench/plugin-base";
import type {
  JitAccessPresence,
  JitGrantResult,
  JitGrantSpec,
  JitIdentity,
  JitPrincipal,
  JitRole,
  JitScope,
} from "@infrawrench/plugin-base";
import {
  checkK8sJitAccess,
  grantK8sJitAccess,
  listK8sJitPrincipals,
  listK8sJitRoles,
  listK8sJitScopes,
  resolveK8sJitPrincipal,
  revokeK8sJitAccess,
} from "./jit-access.js";
import type {
  CostFetchRange,
  CostRow,
  QuotaUsage,
  DashboardStat,
  DetailViewSchema,
  HostServices,
  LogsFetchParams,
  LogsFetchResult,
  MetricSeries,
  NetworkFlowFetchRange,
  NetworkFlowFetchResult,
  PeerPaneContext,
  PeerPaneSchema,
  PluginClient,
  ResourceInstance,
  SidebarItemSchema,
  CreateResourceConfig,
  CredentialFieldOption,
} from "@infrawrench/plugin-base";

import type {
  K8sList,
  K8sNamespace,
  K8sNode,
  K8sPersistentVolumeClaim,
  K8sPod,
  ParsedKubeconfig,
} from "./types.js";
import { parseKubeconfig } from "./types.js";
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
import { kubeContext, lendKubeconfig, type InlineCredentials } from "./ci-credential.js";
import { hostFetch } from "@infrawrench/plugin-base";
import type {
  DeployInvokeDetails,
  DeployPreflightResult,
  DeploySpec,
  DeployTaggedVersion,
  DeployedVersion,
} from "@infrawrench/plugin-base";
import {
  deploymentDeployVersion,
  deploymentInvokeDetails,
  deploymentListTagged,
  deploymentPreflight,
  deploymentPromote,
  deploymentPrune,
  deploymentTeardown,
  hostingDomainOptions,
  hostingRegistryOptions,
  type KubernetesDeployCalls,
  type KubernetesDeploySettings,
} from "./deploy-deployment.js";
import {
  ciListTagged,
  ciPreflight,
  ciStart,
  ciStatus,
  ciTeardown,
  type K8sCall,
} from "./ci-executor.js";

import {
  renderClusterDetail,
  renderGenericDetail,
  renderNamespaceDetail,
  renderPodDetail,
  renderDeploymentDetail,
  renderServiceDetail,
  renderStatefulSetDetail,
  renderDaemonSetDetail,
  renderJobDetail,
  renderCronJobDetail,
  renderCertificateDetail,
  renderIngressDetail,
  renderConfigMapDetail,
  renderSecretDetail,
} from "./detail-renderers.js";

import * as listers from "./resource-listers.js";
import type { ListerContext } from "./resource-listers.js";

import { K8sFetcher, buildResourcePath } from "./shared.js";
import { fetchDashboardStats } from "./dashboard-stats.js";
import { getCreateConfig } from "./create-config.js";
import { createResource } from "./create-resource.js";
import { getLogs } from "./logs.js";
import { applyManifest, describeResource, getManifest, importYaml } from "./manifest-ops.js";
import { renderPeerPane } from "./peer-pane.js";
import { computeClusterCost, type ClusterCostResult } from "./cluster-cost.js";
import { buildCostIndex, type CostIndex } from "./cost-surface.js";
import { parseNodeRates, type NodeRateTable } from "./node-rates.js";
import { allocationToCostRows } from "./cost-data.js";
import {
  DEFAULT_NODE_LABEL_KEYS,
  DEFAULT_POD_LABEL_KEYS,
  DEFAULT_PVC_LABEL_KEYS,
  discoverLabelKeys,
  nodeAttributes,
  parseLabelKeySetting,
} from "./cost-labels.js";
import { fetchK8sQuotas } from "./quotas.js";
import { buildCostMetricSeries } from "./metric-series.js";
import { fetchKubernetesNetworkFlows } from "./network-flows.js";

/**
 * How long a cost snapshot is reused.
 *
 * One peer-pane render asks for the allocation from several places (pill
 * subtitles, dashboard stats, the namespace table) and each computation is
 * three cluster-wide list calls. 30s is long enough to collapse those into
 * one pass and short enough that a refresh after scaling a Deployment shows
 * the new number.
 */
const COST_CACHE_MS = 30_000;

/**
 * Kubernetes plugin client. This is a thin composition layer: it parses the
 * kubeconfig, owns a shared `K8sFetcher` for HTTP machinery, and delegates
 * each PluginClient method to a focused module in this package.
 */
export class KubernetesClient implements PluginClient {
  private readonly parsed: ParsedKubeconfig;
  private readonly services?: HostServices;
  private readonly fetcher: K8sFetcher;
  private readonly rates: NodeRateTable;
  /** The account's optional "GPU metrics source" (a Prometheus Service, or `none`). */
  private readonly gpuMetricsSetting: string | undefined;
  /** Node and PVC label keys written onto cost rows as tags (`cost-labels.ts`). */
  private readonly nodeLabelKeys: string[];
  private readonly pvcLabelKeys: string[];
  private readonly podLabelKeys: string[];
  /** The raw rates field, for the `network/…` transfer-rate overrides. */
  private readonly ratesField: string | undefined;
  private costCache: { at: number; promise: Promise<ClusterCostResult> } | null = null;
  /**
   * The most recent successful cost index. `renderDetail` is synchronous (it
   * cannot await an allocation) so it renders the cost table from whatever
   * the last async pass (dashboard stats, peer pane, metrics) computed, and
   * omits the table entirely on a cold client. That is why the cost sections
   * are all conditional rather than showing "loading".
   */
  private lastCostIndex: CostIndex | undefined;

  /** The kubeconfig as stored, for lending a CI job its own copy. */
  private readonly kubeconfig: string;

  /** Where Hosting pushes images and serves releases (`hostingRegistry`, `hostingDomain`). */
  private readonly deploySettings: KubernetesDeploySettings;

  constructor(credentials: Credentials, services?: HostServices) {
    const kubeconfig = credentials["kubeconfig"];
    if (!kubeconfig) throw new Error("Kubernetes plugin: missing kubeconfig credential");
    this.kubeconfig = kubeconfig;
    this.deploySettings = {
      registry: credentials["hostingRegistry"],
      domain: credentials["hostingDomain"],
    };
    // Node prices arrive from the parent cloud plugin through the peer
    // integration's credentialMappings, or from the optional field on a
    // standalone Kubernetes account. Absent means "no money", not "free".
    this.rates = parseNodeRates(credentials["nodeHourlyRates"]);
    this.gpuMetricsSetting = credentials["gpuMetricsSource"];
    this.nodeLabelKeys = parseLabelKeySetting(
      credentials["costNodeLabelKeys"],
      DEFAULT_NODE_LABEL_KEYS,
      "node",
    );
    this.pvcLabelKeys = parseLabelKeySetting(
      credentials["costPvcLabelKeys"],
      DEFAULT_PVC_LABEL_KEYS,
      "pvc",
    );
    this.podLabelKeys = parseLabelKeySetting(
      credentials["costPodLabelKeys"],
      DEFAULT_POD_LABEL_KEYS,
      "pod",
    );
    this.ratesField = credentials["nodeHourlyRates"];
    if (services) this.services = services;
    // When the host k8s driver is available it owns all auth via the
    // official SDK, so the hand-rolled parser's output is unused. Wrap the
    // parse in try/catch so kubeconfigs the hand-rolled path can't make
    // sense of (exec creds, OIDC) still work via the driver.
    try {
      this.parsed = parseKubeconfig(kubeconfig);
    } catch (err) {
      if (!this.services?.k8s) throw err;
      this.parsed = { server: "" };
    }
    this.fetcher = new K8sFetcher(this.parsed, this.services);
  }

  private k8sFetch = <T>(path: string, options?: RequestInit): Promise<T> => {
    return this.fetcher.fetch<T>(path, options);
  };

  private get listerCtx(): ListerContext {
    return { k8sFetch: this.k8sFetch };
  }

  /**
   * Label keys present on the cluster's nodes or PersistentVolumeClaims, for
   * the cost label-key pickers on the account form.
   */
  async listLabelKeyOptions(kind: "node" | "pvc" | "pod"): Promise<CredentialFieldOption[]> {
    const list =
      kind === "node"
        ? await this.k8sFetch<K8sList<K8sNode>>("/api/v1/nodes")
        : kind === "pod"
          ? await this.k8sFetch<K8sList<K8sPod>>("/api/v1/pods")
          : await this.k8sFetch<K8sList<K8sPersistentVolumeClaim>>(
              "/api/v1/persistentvolumeclaims",
            );
    return discoverLabelKeys(list.items ?? [], kind);
  }

  /** Cost allocation, cached briefly and shared by every surface. */
  private clusterCost(): Promise<ClusterCostResult> {
    const now = Date.now();
    if (this.costCache && now - this.costCache.at < COST_CACHE_MS) return this.costCache.promise;
    const promise = computeClusterCost(this.k8sFetch, this.rates, {
      fetchText: (path) => this.fetcher.fetchText(path),
      gpuMetricsSetting: this.gpuMetricsSetting,
    });
    this.costCache = { at: now, promise };
    return promise;
  }

  /**
   * Cost allocation for display. Swallows failures: a cluster whose node list
   * is forbidden, or which has no metrics-server, still renders everything
   * else. Nothing about cost is allowed to break a listing.
   */
  private async costIndex(): Promise<CostIndex | undefined> {
    try {
      const result = await this.clusterCost();
      const index = buildCostIndex(
        result.allocation,
        result.rateSource,
        result.utilization.status,
        new Date().toISOString(),
        result.gpuMetrics,
      );
      // Node shapes ride beside the index (not through `buildCostIndex`) so the
      // efficiency report can group capacity by node pool and capacity type.
      index.nodeAttributes = new Map(
        [...result.nodeLabels].map(([name, labels]) => [name, nodeAttributes(labels)]),
      );
      this.lastCostIndex = index;
      return index;
    } catch {
      this.costCache = null;
      return undefined;
    }
  }

  lendCiCredential(request: CiCredentialRequest): PluginEffect<CiLentMaterial> {
    return attempt(() => {
      const k8s = this.services?.k8s;
      return lendKubeconfig(
        {
          kubeconfig: this.kubeconfig,
          ...(k8s
            ? {
                driverCredentials: async () =>
                  (await k8s.command("credentials", {})) as InlineCredentials,
              }
            : {}),
          mintToken: async (sa, seconds) => {
            const answer = await this.k8sFetch<{
              status?: { token?: string; expirationTimestamp?: string };
            }>(
              `/api/v1/namespaces/${encodeURIComponent(sa.namespace)}/serviceaccounts/${encodeURIComponent(sa.name)}/token`,
              {
                method: "POST",
                body: JSON.stringify({
                  apiVersion: "authentication.k8s.io/v1",
                  kind: "TokenRequest",
                  spec: { expirationSeconds: seconds },
                }),
              },
            );
            const token = answer.status?.token;
            if (!token) return null;
            const expiresAt = answer.status?.expirationTimestamp;
            return expiresAt ? { token, expiresAt } : { token };
          },
        },
        request,
      );
    });
  }

  /** Kubernetes API calls for CI jobs: JSON bodies, through the driver when there is one. */
  private readonly ciCall: K8sCall = <T>(
    path: string,
    init?: { method?: string; body?: unknown },
  ) =>
    this.k8sFetch<T>(path, {
      method: init?.method ?? "GET",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

  /** The namespace of the kubeconfig's current context: where CI jobs go unless a pipeline names one. */
  private get ciNamespace(): string {
    try {
      return kubeContext(this.kubeconfig).namespace ?? "default";
    } catch {
      return "default";
    }
  }

  // -------------------------------------------------------------------------
  // Hosting: the Deployment target (`manifest.deployTarget`, deploy-deployment.ts)
  // -------------------------------------------------------------------------

  private get deployCalls(): KubernetesDeployCalls {
    const http = this.services?.http;
    return {
      k8s: <T>(path: string, init?: { method?: string; body?: unknown; contentType?: string }) =>
        this.k8sFetch<T>(path, {
          method: init?.method ?? "GET",
          headers: {
            "Content-Type": init?.contentType ?? "application/json",
            Accept: "application/json",
          },
          ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        }),
      // Registries and release hosts are the user's, so through the host's
      // service (its egress guard) when there is one.
      http: (url, init) =>
        hostFetch({ http }, url, {
          method: init.method,
          ...(init.headers ? { headers: init.headers } : {}),
          ...(init.body ? { body: init.body as BodyInit } : {}),
        }),
      download: async (url: string) => {
        // The build artifact is the host's own short-lived URL.
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Downloading the artifact failed: ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      },
    };
  }

  /** The `hostingRegistry` picker's options: registries the cluster already pulls from. */
  listHostingRegistryOptions(): Promise<CredentialFieldOption[]> {
    return hostingRegistryOptions(this.deployCalls);
  }

  /** The `hostingDomain` picker's options: wildcard domains the cluster's Ingresses serve. */
  listHostingDomainOptions(): Promise<CredentialFieldOption[]> {
    return hostingDomainOptions(this.deployCalls);
  }

  deployPreflight(target: string, _region?: string): PluginEffect<DeployPreflightResult> {
    return attempt(() => deploymentPreflight(this.deployCalls, this.deploySettings, target));
  }

  deployVersion(spec: DeploySpec): PluginEffect<DeployedVersion> {
    return attempt(() => deploymentDeployVersion(this.deployCalls, this.deploySettings, spec));
  }

  deployInvokeDetails(version: DeployedVersion): PluginEffect<DeployInvokeDetails> {
    return attempt(async () => deploymentInvokeDetails(version));
  }

  deployPromote(version: DeployedVersion): PluginEffect<void> {
    return attempt(() => deploymentPromote(this.deployCalls, version));
  }

  deployPrune(version: DeployedVersion): PluginEffect<void> {
    return attempt(() => deploymentPrune(this.deployCalls, version));
  }

  deployTeardown(target: string, region: string, name: string): PluginEffect<void> {
    return attempt(() => deploymentTeardown(this.deployCalls, target, region, name));
  }

  deployListTagged(
    tagKey: string,
    regions: readonly string[],
  ): PluginEffect<DeployTaggedVersion[]> {
    return attempt(() => deploymentListTagged(this.deployCalls, tagKey, regions));
  }

  ciPreflight(kind: CiExecutorKind, region?: string): PluginEffect<CiPreflightResult> {
    return attempt(() => ciPreflight(this.ciCall, this.ciNamespace, kind, region));
  }

  ciStart(spec: CiStartSpec): PluginEffect<CiHandle> {
    return attempt(() => ciStart(this.ciCall, this.ciNamespace, spec));
  }

  ciStatus(handle: CiHandle): PluginEffect<CiComputeStatus> {
    return attempt(() => ciStatus(this.ciCall, handle));
  }

  ciTeardown(handle: CiHandle): PluginEffect<void> {
    return attempt(() => ciTeardown(this.ciCall, handle));
  }

  ciListTagged(tagKey: string, regions: readonly string[]): PluginEffect<CiTaggedCompute[]> {
    return attempt(() => ciListTagged(this.ciCall, this.ciNamespace, tagKey, regions));
  }

  listResources(
    typeId: string,
    accountId: string,
    opts?: { regionHint?: string },
  ): PluginEffect<ResourceInstance[]> {
    return attempt(async () => {
      switch (typeId) {
        case "k8s-cluster":
          return listers.listClusters(this.listerCtx, accountId);
        case "k8s-namespace":
          return listers.listNamespaces(this.listerCtx, accountId);
        case "k8s-node":
          return listers.listNodes(this.listerCtx, accountId);
        case "k8s-pod":
          return listers.listPods(this.listerCtx, accountId);
        case "k8s-deployment":
          return listers.listDeployments(this.listerCtx, accountId);
        case "k8s-service":
          // The host passes the create-form `namespace` field as a region hint;
          // services are namespace-scoped, so use it to scope the picker.
          return listers.listServices(this.listerCtx, accountId, opts?.regionHint);
        case "k8s-statefulset":
          return listers.listStatefulSets(this.listerCtx, accountId);
        case "k8s-daemonset":
          return listers.listDaemonSets(this.listerCtx, accountId);
        case "k8s-job":
          return listers.listJobs(this.listerCtx, accountId);
        case "k8s-cronjob":
          return listers.listCronJobs(this.listerCtx, accountId);
        case "k8s-ingress":
          return listers.listIngresses(this.listerCtx, accountId);
        case "k8s-configmap":
          return listers.listConfigMaps(this.listerCtx, accountId);
        case "k8s-secret":
          return listers.listSecrets(this.listerCtx, accountId);
        case "k8s-certificate":
          return listers.listCertificates(this.listerCtx, accountId);
        default:
          throw new Error(`Kubernetes plugin: unknown resource type "${typeId}"`);
      }
    });
  }

  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const all = await runPluginEffect(this.listResources(typeId, accountId));
      const found = all.find((r) => r.id === resourceId);
      if (!found) throw new Error(`Kubernetes plugin: resource ${typeId}/${resourceId} not found`);
      return found;
    });
  }

  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    _accountId: string,
  ): PluginEffect<string> {
    return attempt(async () => {
      if (typeId === "k8s-cluster" && outputKey === "serverVersion") {
        try {
          const data = await this.k8sFetch<{ gitVersion: string }>("/version");
          return data.gitVersion;
        } catch {
          return "unknown";
        }
      }
      if (typeId === "k8s-service" && outputKey === "serviceName") {
        // Resource id is `${accountId}:k8s-service:${namespace}:${name}`.
        return resourceId.split(":").pop() ?? "";
      }
      throw new Error(
        `Kubernetes plugin: cannot resolve output "${outputKey}" for type "${typeId}"`,
      );
    });
  }

  fetchDashboardStats(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<DashboardStat[]> {
    return attempt(async () => {
      const [resource, costs] = await Promise.all([
        runPluginEffect(this.getResource(resourceTypeId, resourceId, accountId)),
        this.costIndex(),
      ]);
      return fetchDashboardStats(resource, this.k8sFetch, costs);
    });
  }

  /**
   * Time series for the Metrics tab. Also what the *cloud* cluster resource
   * shows on its own Metrics tab: the six managed-Kubernetes resource types
   * set `exposeMetricsToParent` on their kubernetes peer integration, so the
   * host calls this with the peer's credentials and merges the result into the
   * parent's chart.
   */
  fetchMetricSeries(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]> {
    return attempt(async () => {
      const costs = await this.costIndex();
      if (!costs) return [];

      // The parent cloud cluster asks with its own resource type id, which is
      // not one of ours (doks-cluster, gke-cluster, …). Treat anything we don't
      // recognise as "the whole cluster": that is what the parent is.
      const known = new Set([
        "k8s-cluster",
        "k8s-namespace",
        "k8s-pod",
        "k8s-deployment",
        "k8s-statefulset",
        "k8s-daemonset",
      ]);
      if (!known.has(resourceTypeId)) {
        return buildCostMetricSeries("k8s-cluster", {}, "cluster", costs, timeRange);
      }

      const resource = await runPluginEffect(
        this.getResource(resourceTypeId, resourceId, accountId),
      ).catch(() => null);
      if (!resource) return [];
      return buildCostMetricSeries(
        resourceTypeId,
        resource.fields,
        resource.displayName,
        costs,
        timeRange,
      );
    });
  }

  /**
   * Derived per-namespace / per-workload allocation, written as daily cost
   * rows. Not billed amounts: see `cost-data.ts`.
   */
  fetchCostData(_accountId: string, range: CostFetchRange): PluginEffect<CostRow[]> {
    return attempt(async () => {
      const result = await this.clusterCost();
      return allocationToCostRows(result.allocation, range, {
        nodeLabels: result.nodeLabels,
        claimLabels: result.claimLabels,
        podLabels: result.podLabels,
        nodeLabelKeys: this.nodeLabelKeys,
        pvcLabelKeys: this.pvcLabelKeys,
        podLabelKeys: this.podLabelKeys,
      });
    });
  }

  /**
   * Pod-level network attribution for one closed day, through the host's
   * network-flow pipeline. See `network-flows.ts` for the three sources and
   * the order they are trusted in.
   */
  fetchNetworkFlows(
    _accountId: string,
    range: NetworkFlowFetchRange,
  ): PluginEffect<NetworkFlowFetchResult> {
    return attempt(async () => {
      return fetchKubernetesNetworkFlows(
        {
          fetch: this.k8sFetch,
          fetchText: (path) => this.fetcher.fetchText(path),
          ratesField: this.ratesField,
        },
        range,
      );
    });
  }

  /**
   * Quota readings from the cluster's own `ResourceQuota` objects: one
   * unpaginated list across every namespace. See `quotas.ts` for why node
   * capacity and `LimitRange` are deliberately not in here.
   */
  private get jitCtx() {
    return { fetch: this.k8sFetch };
  }

  listJitScopes(): PluginEffect<JitScope[]> {
    return attempt(async () => {
      return listK8sJitScopes(this.jitCtx);
    });
  }

  listJitRoles(scopeId: string): PluginEffect<JitRole[]> {
    return attempt(async () => {
      return listK8sJitRoles(this.jitCtx, scopeId);
    });
  }

  resolveJitPrincipal(identity: JitIdentity): PluginEffect<JitPrincipal | null> {
    return attempt(async () => {
      return resolveK8sJitPrincipal(this.jitCtx, identity);
    });
  }

  listJitPrincipals(query?: string): PluginEffect<JitPrincipal[]> {
    return attempt(async () => {
      return listK8sJitPrincipals(this.jitCtx, query);
    });
  }

  grantJitAccess(spec: JitGrantSpec): PluginEffect<JitGrantResult> {
    return attempt(async () => {
      return grantK8sJitAccess(this.jitCtx, spec);
    });
  }

  revokeJitAccess(spec: JitGrantSpec): PluginEffect<void> {
    return attempt(async () => {
      return revokeK8sJitAccess(this.jitCtx, spec);
    });
  }

  checkJitAccess(spec: JitGrantSpec): PluginEffect<JitAccessPresence> {
    return attempt(async () => {
      return checkK8sJitAccess(this.jitCtx, spec);
    });
  }

  fetchQuotas(_accountId: string): PluginEffect<QuotaUsage[]> {
    return attempt(async () => {
      return fetchK8sQuotas({ fetch: this.k8sFetch });
    });
  }

  renderDetail(resource: ResourceInstance): DetailViewSchema {
    const costs = this.lastCostIndex;
    switch (resource.resourceTypeId) {
      case "k8s-cluster":
        return renderClusterDetail(resource, costs);
      case "k8s-namespace":
        return renderNamespaceDetail(resource, costs);
      case "k8s-pod":
        return renderPodDetail(resource, costs);
      case "k8s-deployment":
        return renderDeploymentDetail(resource, costs);
      case "k8s-service":
        return renderServiceDetail(resource);
      case "k8s-statefulset":
        return renderStatefulSetDetail(resource, costs);
      case "k8s-daemonset":
        return renderDaemonSetDetail(resource, costs);
      case "k8s-job":
        return renderJobDetail(resource);
      case "k8s-cronjob":
        return renderCronJobDetail(resource);
      case "k8s-ingress":
        return renderIngressDetail(resource);
      case "k8s-configmap":
        return renderConfigMapDetail(resource);
      case "k8s-secret":
        return renderSecretDetail(resource);
      case "k8s-certificate":
        return renderCertificateDetail(resource);
      default:
        return renderGenericDetail(resource);
    }
  }

  listNamespacesForImport(_accountId: string): PluginEffect<string[]> {
    return attempt(async () => {
      const data = await this.k8sFetch<K8sList<K8sNamespace>>("/api/v1/namespaces");
      return data.items.map((ns) => ns.metadata.name).sort();
    });
  }

  importSecret(
    _accountId: string,
    config: { namespace: string; secretName: string; data: Record<string, string> },
  ): PluginEffect<void> {
    return attempt(async () => {
      const encoded: Record<string, string> = {};
      for (const [key, value] of Object.entries(config.data)) {
        encoded[key] = btoa(value);
      }

      await this.k8sFetch(`/api/v1/namespaces/${encodeURIComponent(config.namespace)}/secrets`, {
        method: "POST",
        body: JSON.stringify({
          apiVersion: "v1",
          kind: "Secret",
          metadata: {
            name: config.secretName,
            namespace: config.namespace,
            labels: { "app.kubernetes.io/managed-by": "infrawrench" },
          },
          type: "Opaque",
          data: encoded,
        }),
      });
    });
  }

  renderPeerPane(context: PeerPaneContext): PluginEffect<PeerPaneSchema> {
    return attempt(async () => {
      // The peer pane shares the client's cost cache rather than recomputing:
      // one render touches the allocation from several places.
      return renderPeerPane(context, this.listerCtx, () => this.costIndex());
    });
  }

  getCreateConfig(typeId: string, parentResourceId?: string): PluginEffect<CreateResourceConfig> {
    return attempt(async () => {
      return getCreateConfig(typeId, parentResourceId, this.k8sFetch);
    });
  }

  createResource(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
    parentResourceId?: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      return createResource(typeId, accountId, fields, parentResourceId, this.k8sFetch);
    });
  }

  deleteResource(typeId: string, resourceId: string, _accountId: string): PluginEffect<void> {
    return attempt(async () => {
      const path = buildResourcePath(resourceId);
      await this.k8sFetch(path, { method: "DELETE" });
    });
  }

  getManifest(resourceId: string, _accountId: string): PluginEffect<string> {
    return attempt(async () => {
      return getManifest(resourceId, this.k8sFetch);
    });
  }

  applyManifest(resourceId: string, _accountId: string, manifest: string): PluginEffect<void> {
    return attempt(async () => {
      return applyManifest(resourceId, manifest, this.k8sFetch);
    });
  }

  importYaml(_accountId: string, yamlText: string): PluginEffect<{ applied: number }> {
    return attempt(async () => {
      return importYaml(yamlText, this.k8sFetch);
    });
  }

  describeResource(typeId: string, resourceId: string, _accountId: string): PluginEffect<string> {
    return attempt(async () => {
      return describeResource(typeId, resourceId, this.k8sFetch);
    });
  }

  getLogs(
    typeId: string,
    resourceId: string,
    _accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult> {
    return attempt(async () => {
      return getLogs(typeId, resourceId, params, this.fetcher);
    });
  }

  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema {
    return {
      id: resource.id,
      label: resource.displayName,
      status: { kind: "status-dot", status: "info" },
    };
  }
}
