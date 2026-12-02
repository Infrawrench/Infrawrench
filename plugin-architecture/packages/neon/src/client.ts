import type { Credentials } from "./plugin.js";
import { lendNeonKey } from "./ci-credential.js";
import { attempt, runPluginEffect } from "@infrawrench/plugin-base/effect";
import type {
  CiCredentialRequest,
  CiLentMaterial,
  PluginEffect,
  RegionPlace,
} from "@infrawrench/plugin-base";
import type {
  PluginClient,
  HostServices,
  HttpHostServices,
  ResourceInstance,
  DetailViewSchema,
  SidebarItemSchema,
  CreateResourceConfig,
  ResourceStatus,
  DashboardStat,
  LogsFetchParams,
  LogsFetchResult,
  MetricSeries,
  StorageObject,
  CostFetchRange,
  CostRow,
} from "@infrawrench/plugin-base";
import {
  decodePromptArgs,
  joinSubtitle,
  externalIdOf,
  reportUnreadListPart,
  requireListPage,
} from "@infrawrench/plugin-base";
import {
  createApiClient,
  type Api,
  type Branch,
  type Database,
  type DataAPIReponse,
  type Endpoint,
  type Project,
  type ProjectListItem,
  type ProjectQuota,
  type Role,
  EndpointType,
  BucketAccessLevel,
  CredentialScope,
  NeonAuthOauthProviderId,
  NeonAuthSupportedAuthProvider,
} from "@neondatabase/api-client";
import { fetchNeonCostData } from "./cost-data.js";
import { hostAdapter } from "./host-adapter.js";
import { fetchBranchLogs } from "./logs.js";
import { fetchBranchUsageSeries, fetchProjectUsageSeries } from "./metrics.js";
import { PollBudget, SharedRead } from "./pool.js";
import { COMPUTE_UNITS } from "./resources/endpoint.js";
import {
  httpStatus,
  isPermissionRefused,
  isSettledRefusal,
  listAllProjects,
  listBranchesOfProject,
  parseBranchExternalId,
  type BranchRef,
} from "./services/common.js";
import {
  branchUnread,
  collectChildren,
  ListRun,
  projectUnread,
  readChildren,
  reportUnread,
  UnkeptReadError,
  type ChildRead,
} from "./services/list-run.js";
import {
  listAllSnapshots,
  createSnapshot as createSnapshotResource,
  restoreSnapshot,
} from "./services/snapshots.js";
import {
  BucketLocator,
  buildBucketResource,
  buildCredentialResource,
  deleteBucketObject,
  fetchBranchStorage,
  listAllBuckets,
  listAllCredentials,
  listBucketObjects,
  locateBucket,
  uploadBucketObject,
} from "./services/storage.js";
import { listAllAiGateways, listAllFunctions } from "./services/functions.js";
import {
  buildAuthResource,
  buildDomainResource,
  buildOauthProviderResource,
  fetchAuthSnapshot,
  listAllAuth,
  listAllAuthDomains,
  listAllOauthProviders,
} from "./services/auth.js";

/**
 * Fallback region table, used when `GET /regions` can't be read, and the
 * place (city, and the cloud region as a Workers placement hint) for the ids it knows.
 */
const NEON_REGIONS: Record<string, { location: string; flag: string; place: RegionPlace }> = {
  "aws-us-east-1": {
    location: "Virginia, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 39.0438,
      lon: -77.4874,
      metro: "ashburn",
      workersPlacement: "aws:us-east-1",
    },
  },
  "aws-us-east-2": {
    location: "Ohio, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 39.9612,
      lon: -82.9988,
      metro: "columbus",
      workersPlacement: "aws:us-east-2",
    },
  },
  "aws-us-west-2": {
    location: "Oregon, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 45.8399,
      lon: -119.7006,
      metro: "portland",
      workersPlacement: "aws:us-west-2",
    },
  },
  "aws-eu-central-1": {
    location: "Frankfurt, Germany",
    flag: "🇩🇪",
    place: {
      country: "DE",
      lat: 50.1109,
      lon: 8.6821,
      metro: "frankfurt",
      workersPlacement: "aws:eu-central-1",
    },
  },
  "aws-eu-west-1": {
    location: "Ireland",
    flag: "🇮🇪",
    place: {
      country: "IE",
      lat: 53.3498,
      lon: -6.2603,
      metro: "dublin",
      workersPlacement: "aws:eu-west-1",
    },
  },
  "aws-eu-west-2": {
    location: "London, UK",
    flag: "🇬🇧",
    place: {
      country: "GB",
      lat: 51.5074,
      lon: -0.1278,
      metro: "london",
      workersPlacement: "aws:eu-west-2",
    },
  },
  "aws-ap-southeast-1": {
    location: "Singapore",
    flag: "🇸🇬",
    place: {
      country: "SG",
      lat: 1.3521,
      lon: 103.8198,
      metro: "singapore",
      workersPlacement: "aws:ap-southeast-1",
    },
  },
  "aws-ap-southeast-2": {
    location: "Sydney, Australia",
    flag: "🇦🇺",
    place: {
      country: "AU",
      lat: -33.8688,
      lon: 151.2093,
      metro: "sydney",
      workersPlacement: "aws:ap-southeast-2",
    },
  },
  "aws-ap-northeast-1": {
    location: "Tokyo, Japan",
    flag: "🇯🇵",
    place: {
      country: "JP",
      lat: 35.6762,
      lon: 139.6503,
      metro: "tokyo",
      workersPlacement: "aws:ap-northeast-1",
    },
  },
  "aws-sa-east-1": {
    location: "São Paulo, Brazil",
    flag: "🇧🇷",
    place: {
      country: "BR",
      lat: -23.5505,
      lon: -46.6333,
      metro: "sao-paulo",
      workersPlacement: "aws:sa-east-1",
    },
  },
  "azure-eastus2": {
    location: "East US 2 (Azure)",
    flag: "🇺🇸",
    place: { country: "US", lat: 36.6676, lon: -78.3875, workersPlacement: "azure:eastus2" },
  },
  "azure-westeurope": {
    location: "West Europe (Azure)",
    flag: "🇪🇺",
    place: {
      country: "NL",
      lat: 52.3676,
      lon: 4.9041,
      metro: "amsterdam",
      workersPlacement: "azure:westeurope",
    },
  },
};

/** Scale-to-zero choices; Free plans can't change it and Launch can only toggle it. */
const SUSPEND_OPTIONS = [
  { id: "", label: "Plan default" },
  { id: "300", label: "5 minutes" },
  { id: "900", label: "15 minutes" },
  { id: "3600", label: "1 hour" },
  { id: "86400", label: "1 day" },
  { id: "-1", label: "Never (always on)" },
];

/** Postgres versions Neon offers for new projects; 18 is the API default. */
const PG_VERSIONS = ["18", "17", "16", "15", "14"];

/**
 * `fetchMetricSeries` asks Neon's consumption API for the last 24 hours when
 * the host does not pass a range, so that is what the chart's time-range label
 * has to say.
 */
const NEON_METRICS = { defaultTimeRangeMs: 24 * 3_600_000 };

/**
 * Neon's credential scopes are fine-grained, but users pick a job to do rather
 * than a scope list, so the create form offers bundles and we expand them here.
 */
const SCOPE_BUNDLES: Array<{ id: string; label: string; scopes: CredentialScope[] }> = [
  {
    id: "storage-rw",
    label: "Object Storage: read & write",
    scopes: [CredentialScope.StorageRead, CredentialScope.StorageWrite],
  },
  {
    id: "storage-ro",
    label: "Object Storage: read only",
    scopes: [CredentialScope.StorageRead],
  },
  {
    id: "ai-gateway",
    label: "AI Gateway: invoke models",
    scopes: [CredentialScope.AiGatewayInvoke],
  },
  {
    id: "functions",
    label: "Functions: invoke",
    scopes: [CredentialScope.FunctionsInvoke],
  },
  {
    id: "all",
    label: "All branch services",
    scopes: [
      CredentialScope.StorageRead,
      CredentialScope.StorageWrite,
      CredentialScope.AiGatewayInvoke,
      CredentialScope.FunctionsInvoke,
    ],
  },
];

/**
 * Neon plugin client.
 * Manages Neon serverless Postgres projects, branches, endpoints, databases, and roles
 * via the official Neon control-plane SDK (@neondatabase/api-client).
 */
export class NeonClient implements PluginClient {
  private readonly api: Api<unknown>;
  /** Maps bucket name → branch, since the host's storage browser passes only a name. */
  private readonly bucketLocator = new BucketLocator();

  private readonly http: HttpHostServices | undefined;

  /** The connection's key, which is what a CI job is lent (ci-credential.ts). */
  private readonly apiKey: string;

  /** What `listResources` reads through. A sync calls it once per type, all at once. */
  private readonly pollRun: ListRun;

  constructor(credentials: Credentials, services?: HostServices) {
    const key = credentials["apiKey"];
    if (!key) throw new Error("Neon plugin: missing apiKey credential");
    this.apiKey = key;
    this.http = services?.http;
    this.api = createApiClient({
      apiKey: key,
      ...(services?.http ? { adapter: hostAdapter(services.http, () => this.api) } : {}),
    });
    this.pollRun = new ListRun(this.api, PollBudget.forPoll());
  }

  listResources(typeId: string, accountId: string): PluginEffect<ResourceInstance[]> {
    return attempt(() => this.listType(this.pollRun, typeId, accountId));
  }

  /** `NEON_API_KEY` for a CI job (`manifest.ciCredential`, ci-credential.ts). */
  lendCiCredential(_request: CiCredentialRequest): PluginEffect<CiLentMaterial> {
    return attempt(async () => lendNeonKey(this.apiKey));
  }

  private async listType(
    run: ListRun,
    typeId: string,
    accountId: string,
  ): Promise<ResourceInstance[]> {
    try {
      return await this.readType(run, typeId, accountId);
    } catch (err) {
      // A host that keeps no track of what a poll's budget left: it reads them all instead.
      if (err instanceof UnkeptReadError) {
        if (err.refusal !== undefined || !run.budget.bounded) throw err.refusal ?? err;
        return this.listType(new ListRun(this.api, PollBudget.unbounded()), typeId, accountId);
      }
      // A restricted key is normal: its rows stay, and the type does not go red. A host
      // that keeps no track (the desktop) answers false, and there the refusal shows.
      if (!isPermissionRefused(err)) throw err;
      if (!reportUnreadListPart({ idPrefixes: [""] })) throw err;
      return [];
    }
  }

  private readType(run: ListRun, typeId: string, accountId: string): Promise<ResourceInstance[]> {
    switch (typeId) {
      case "neon-project":
        return this.listProjects(run, accountId);
      case "neon-branch":
        return this.listAllBranches(run, accountId);
      case "neon-endpoint":
        return this.listAllEndpoints(run, accountId);
      case "neon-database":
        return this.listAllDatabases(run, accountId);
      case "neon-role":
        return this.listAllRoles(run, accountId);
      case "neon-data-api":
        return this.listAllDataApis(run, accountId);
      case "neon-snapshot":
        return listAllSnapshots(run, accountId);
      case "neon-bucket":
        return listAllBuckets(run, accountId, this.bucketLocator);
      case "neon-credential":
        return listAllCredentials(run, accountId);
      case "neon-function":
        return listAllFunctions(run, accountId);
      case "neon-ai-gateway":
        return listAllAiGateways(run, accountId);
      case "neon-auth":
        return listAllAuth(run, accountId);
      case "neon-auth-oauth-provider":
        return listAllOauthProviders(run, accountId);
      case "neon-auth-domain":
        return listAllAuthDomains(run, accountId);
      default:
        throw new Error(`Neon plugin: unknown resource type "${typeId}"`);
    }
  }

  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const all = await this.listType(this.runForOne(typeId, resourceId), typeId, accountId);
      const found = all.find((r) => r.id === resourceId);
      if (!found) throw new Error(`Neon plugin: resource ${typeId}/${resourceId} not found`);
      return found;
    });
  }

  /**
   * A read to find one resource has to find it wherever a poll's budget stopped, and
   * every child type's id starts with its project, so that is all it needs to read.
   */
  private runForOne(typeId: string, resourceId: string): ListRun {
    if (typeId === "neon-project") {
      return new ListRun(this.api, PollBudget.forLookup(), undefined, externalIdOf(resourceId));
    }
    const projectId = externalIdOf(resourceId).split("/")[0];
    return new ListRun(this.api, PollBudget.forLookup(), projectId || undefined);
  }

  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<string> {
    return attempt(async () => {
      if (typeId === "neon-project") {
        if (outputKey === "connectionString") {
          return this.resolveProjectConnectionString(resourceId, accountId);
        }
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        if (outputKey === "projectId") return String(resource.externalId ?? "");
        if (outputKey === "region") return String(resource.fields["region"] ?? "");
        if (outputKey === "pgVersion") return String(resource.fields["pgVersion"] ?? "");
      }

      if (typeId === "neon-branch") {
        if (outputKey === "connectionString") {
          return this.resolveBranchConnectionString(resourceId, accountId);
        }
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        if (outputKey === "branchId") return String(resource.externalId ?? "");
        if (outputKey === "projectId") return String(resource.fields["projectId"] ?? "");
      }

      if (typeId === "neon-endpoint") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        if (outputKey === "host") return String(resource.fields["host"] ?? "");
        if (outputKey === "endpointId") return String(resource.externalId ?? "");
      }

      if (typeId === "neon-database") {
        if (outputKey === "connectionString") {
          return this.resolveDatabaseConnectionString(resourceId, accountId);
        }
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        if (outputKey === "host") return String(resource.fields["host"] ?? "");
        if (outputKey === "database") return String(resource.fields["name"] ?? "");
      }

      if (typeId === "neon-role") {
        if (outputKey === "password") {
          return this.resolveRolePassword(resourceId, accountId);
        }
      }

      if (typeId === "neon-data-api") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        if (outputKey === "url") return String(resource.fields["url"] ?? "");
      }

      if (
        typeId === "neon-credential" &&
        (outputKey === "apiToken" || outputKey === "s3SecretAccessKey")
      ) {
        // Neon returns the token and S3 secret only in the create response and has
        // no endpoint to read them back, so there is nothing to resolve later.
        throw new Error(
          "Neon plugin: credential secrets are shown only once, when the credential is created. Create a new credential to get fresh values.",
        );
      }

      // The remaining new types resolve straight from values captured at list time.
      if (
        typeId === "neon-snapshot" ||
        typeId === "neon-bucket" ||
        typeId === "neon-credential" ||
        typeId === "neon-function" ||
        typeId === "neon-ai-gateway" ||
        typeId === "neon-auth"
      ) {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const value = resource.resolvedOutputs[outputKey];
        if (typeof value === "string" && value) return value;
      }

      throw new Error(`Neon plugin: cannot resolve output "${outputKey}" for type "${typeId}"`);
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
      const f = resource.fields;

      switch (resourceTypeId) {
        case "neon-project": {
          const regionInfo = NEON_REGIONS[String(f["region"] ?? "")];
          return [
            {
              label: "Region",
              value: regionInfo
                ? `${regionInfo.flag} ${String(f["region"])}`
                : String(f["region"] ?? ""),
            },
            { label: "PG Version", value: String(f["pgVersion"] ?? "") },
          ];
        }
        case "neon-endpoint": {
          const state = String(f["currentState"] ?? "unknown");
          const variant =
            state === "active"
              ? "status-healthy"
              : state === "idle"
                ? "status-degraded"
                : "default";
          return [
            { label: "State", value: state, variant },
            { label: "Type", value: String(f["type"] ?? "") },
            {
              label: "Compute",
              value: `${String(f["autoscalingMinCu"])}–${String(f["autoscalingMaxCu"])} CU`,
            },
          ];
        }
        case "neon-branch": {
          const state = String(f["currentState"] ?? "unknown");
          const variant = state === "ready" ? "status-healthy" : "status-degraded";
          return [
            { label: "State", value: state, variant },
            ...(f["primary"] ? [{ label: "Primary", value: "Yes" }] : []),
          ];
        }
        default:
          return [];
      }
    });
  }

  fetchMetricSeries(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]> {
    return attempt(async () => {
      // Neon meters usage per project, and per branch on the v2 API. Both need
      // the owning organization.
      let projectId: string;
      let branchId = "";
      if (resourceTypeId === "neon-project") {
        projectId = resourceId.split(":").pop() ?? "";
      } else {
        const resource = await runPluginEffect(
          this.getResource(resourceTypeId, resourceId, accountId),
        );
        projectId = String(resource.fields["projectId"] ?? resourceId.split(":")[2] ?? "");
        if (resourceTypeId === "neon-branch") branchId = String(resource.externalId ?? "");
      }
      if (!projectId) return [];

      const orgId = await this.resolveOrgId(projectId);
      return branchId
        ? fetchBranchUsageSeries(this.api, orgId, projectId, branchId, timeRange)
        : fetchProjectUsageSeries(this.api, orgId, projectId, timeRange);
    });
  }

  /** Branch Logs tab: OpenTelemetry records from the branch's services. */
  getLogs(
    typeId: string,
    resourceId: string,
    accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult> {
    return attempt(async () => {
      if (typeId !== "neon-branch") return { text: "", containers: [], activeContainer: "" };
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const projectId = String(resource.fields["projectId"] ?? "");
      const branchId = String(resource.externalId ?? "");
      if (!projectId || !branchId) return { text: "", containers: [], activeContainer: "" };
      return fetchBranchLogs(this.api, projectId, branchId, params);
    });
  }

  /** The organization a project belongs to; empty when it can't be read. */
  private async resolveOrgId(projectId: string): Promise<string> {
    try {
      const resp = await this.api.getProject(projectId);
      return resp.data.project.org_id ?? "";
    } catch {
      return "";
    }
  }

  fetchCostData(_accountId: string, range: CostFetchRange): PluginEffect<CostRow[]> {
    return attempt(async () => {
      return fetchNeonCostData(this.api, range);
    });
  }

  renderDetail(resource: ResourceInstance): DetailViewSchema {
    switch (resource.resourceTypeId) {
      case "neon-project":
        return this.renderProjectDetail(resource);
      case "neon-branch":
        return this.renderBranchDetail(resource);
      case "neon-endpoint":
        return this.renderEndpointDetail(resource);
      case "neon-database":
        return this.renderDatabaseDetail(resource);
      case "neon-role":
        return this.renderRoleDetail(resource);
      case "neon-data-api":
        return this.renderDataApiDetail(resource);
      case "neon-snapshot":
        return this.renderSnapshotDetail(resource);
      case "neon-bucket":
        return this.renderBucketDetail(resource);
      default:
        return this.renderGenericDetail(resource);
    }
  }

  private renderSnapshotDetail(resource: ResourceInstance): DetailViewSchema {
    const detail = this.renderGenericDetail(resource);
    detail.headerActions = [
      {
        kind: "action",
        label: "Restore",
        action: {
          type: "plugin-action",
          actionId: "restore",
          confirmMessage:
            "Restore this snapshot into a new branch? The branch is created unfinalized so you can inspect the data before moving computes onto it.",
          successMessage: "Restore started. A new branch is being created.",
        },
      },
    ];
    // A snapshot is immutable data, not a running thing with a lifecycle state.
    delete detail.status;
    return detail;
  }

  private renderBucketDetail(resource: ResourceInstance): DetailViewSchema {
    const detail = this.renderGenericDetail(resource);
    const bucketName = String(resource.fields["name"] ?? resource.displayName);
    if (bucketName) detail.storageBrowser = { bucketName };
    delete detail.status;
    return detail;
  }

  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema {
    const stateField = resource.fields["currentState"];
    const status = typeof stateField === "string" ? mapNeonState(stateField) : ("info" as const);

    return {
      id: resource.id,
      label: resource.displayName,
      status: { kind: "status-dot", status },
    };
  }

  /**
   * Project + branch pickers for the branch-scoped types. Returns nothing when the
   * user is already creating from inside a branch (or a branch-scoped parent such
   * as `neon-auth`), since the scope is implied.
   */
  private async branchScopedCreateFields(
    parentResourceId?: string,
  ): Promise<CreateResourceConfig["fields"]> {
    if (parentResourceId) return [];

    const projects = await this.fetchAllProjects();
    const projectOptions = projects.map((p) => ({ id: p.id, label: p.name }));

    let branchOptions: Array<{ id: string; label: string }> = [];
    const firstProject = projectOptions[0];
    if (firstProject) {
      const branches = await this.api.listProjectBranches({ projectId: firstProject.id });
      branchOptions = branches.data.branches.map((b) => ({
        id: b.id,
        label: `${b.name}${isDefaultBranch(b) ? " (primary)" : ""}`,
      }));
    }

    return [
      {
        key: "projectId",
        label: "Project",
        kind: "select",
        required: true,
        options: projectOptions,
        ...(firstProject ? { defaultValue: firstProject.id } : {}),
      },
      {
        key: "branchId",
        label: "Branch",
        kind: "select",
        required: true,
        options: branchOptions,
        ...(branchOptions[0] ? { defaultValue: branchOptions[0].id } : {}),
      },
    ];
  }

  /** Resolve the branch a create targets, from the parent resource or the form fields. */
  private resolveCreateBranchRef(
    fields: Record<string, string>,
    parentResourceId?: string,
  ): BranchRef {
    if (parentResourceId) {
      const ref = parseBranchExternalId(externalIdOf(parentResourceId));
      if (ref.projectId && ref.branchId) return ref;
    }
    const projectId = fields["projectId"] ?? "";
    const branchId = fields["branchId"] ?? "";
    if (!projectId || !branchId) {
      throw new Error("Neon plugin: a project and branch are required");
    }
    return { projectId, branchId };
  }

  getCreateConfig(typeId: string, parentResourceId?: string): PluginEffect<CreateResourceConfig> {
    return attempt(async () => {
      if (typeId === "neon-snapshot") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push({
          key: "name",
          label: "Snapshot Name",
          kind: "text",
          required: false,
          placeholder: "Leave blank to let Neon name it",
        });
        return { fields };
      }

      if (typeId === "neon-bucket") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push(
          { key: "name", label: "Bucket Name", kind: "text", required: true },
          {
            key: "accessLevel",
            label: "Access Level",
            kind: "select",
            required: true,
            options: [
              { id: "private", label: "Private: all access requires credentials" },
              { id: "public_read", label: "Public read: anyone can read objects" },
            ],
            defaultValue: "private",
          },
        );
        return { fields };
      }

      if (typeId === "neon-credential") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push(
          { key: "name", label: "Name", kind: "text", required: false },
          {
            key: "scopes",
            label: "Grants",
            kind: "select",
            required: true,
            description: "What this credential is allowed to do on the branch.",
            options: SCOPE_BUNDLES.map((b) => ({ id: b.id, label: b.label })),
            defaultValue: "storage-rw",
          },
        );
        return { fields };
      }

      if (typeId === "neon-auth") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push({
          key: "databaseName",
          label: "Database",
          kind: "text",
          required: false,
          description:
            "Database to hold the neon_auth schema. Defaults to the branch's own default.",
        });
        return { fields };
      }

      if (typeId === "neon-auth-oauth-provider") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push(
          {
            key: "providerId",
            label: "Provider",
            kind: "select",
            required: true,
            options: [
              { id: "google", label: "Google" },
              { id: "github", label: "GitHub" },
              { id: "microsoft", label: "Microsoft" },
              { id: "vercel", label: "Vercel" },
            ],
            defaultValue: "google",
          },
          {
            key: "clientId",
            label: "Client ID",
            kind: "text",
            required: false,
            description: "Leave blank to use Neon's shared development credentials.",
          },
          { key: "clientSecret", label: "Client Secret", kind: "password", required: false },
          {
            key: "microsoftTenantId",
            label: "Microsoft Tenant ID",
            kind: "text",
            required: false,
            showWhen: { fieldKey: "providerId", fieldValue: "microsoft" },
          },
        );
        return { fields };
      }

      if (typeId === "neon-auth-domain") {
        const fields = await this.branchScopedCreateFields(parentResourceId);
        fields.push({
          key: "domain",
          label: "Domain",
          kind: "text",
          required: true,
          placeholder: "https://app.example.com",
        });
        return { fields };
      }

      if (typeId === "neon-project") {
        const regions = await this.fetchRegionOptions();
        const defaultRegion =
          regions.find((r) => r.id === "aws-us-east-2")?.id ?? regions[0]?.id ?? "aws-us-east-2";

        return {
          fields: [
            { key: "name", label: "Project Name", kind: "text", required: true },
            {
              key: "region",
              label: "Region",
              kind: "region-picker",
              required: true,
              regions,
              defaultValue: defaultRegion,
            },
            {
              key: "pgVersion",
              label: "PostgreSQL Version",
              kind: "select",
              required: true,
              options: PG_VERSIONS.map((v) => ({ id: v, label: `PostgreSQL ${v}` })),
              defaultValue: "18",
            },
            {
              key: "historyRetentionSeconds",
              label: "Restore Window",
              kind: "select",
              required: false,
              description: "How far back branches can be restored. Your plan caps the maximum.",
              options: [
                { id: "", label: "Plan default" },
                { id: "21600", label: "6 hours" },
                { id: "86400", label: "1 day" },
                { id: "604800", label: "7 days" },
                { id: "1209600", label: "14 days" },
                { id: "2592000", label: "30 days" },
              ],
              defaultValue: "",
            },
          ],
        };
      }

      if (typeId === "neon-branch") {
        const fields: CreateResourceConfig["fields"] = [];
        let scopedProjectId = parentResourceId ? externalIdOf(parentResourceId) : "";
        if (!parentResourceId) {
          // List projects so the user can pick which one to branch from
          const projects = await this.fetchAllProjects();
          const projectOptions = projects.map((p) => ({
            id: p.id,
            label: p.name,
          }));
          fields.push({
            key: "projectId",
            label: "Project",
            kind: "select",
            required: true,
            options: projectOptions,
            ...(projectOptions[0] ? { defaultValue: projectOptions[0].id } : {}),
          });
          scopedProjectId = projectOptions[0]?.id ?? "";
        }

        // Branch-from picker for the scoped project; the empty choice lets Neon
        // use the project's default branch, which is right for any project.
        let parentOptions: Array<{ id: string; label: string }> = [];
        if (scopedProjectId) {
          try {
            const branches = await this.api.listProjectBranches({ projectId: scopedProjectId });
            parentOptions = branches.data.branches.map((b) => ({
              id: b.id,
              label: `${b.name}${isDefaultBranch(b) ? " (default)" : ""}`,
            }));
          } catch {
            /* the default-branch choice still works */
          }
        }

        fields.push(
          { key: "name", label: "Branch Name", kind: "text", required: true },
          {
            key: "parentId",
            label: "Branch From",
            kind: "select",
            required: false,
            options: [{ id: "", label: "Default branch" }, ...parentOptions],
            defaultValue: "",
          },
          {
            key: "initSource",
            label: "Contents",
            kind: "select",
            required: false,
            options: [
              { id: "parent-data", label: "Schema and data" },
              { id: "schema-only", label: "Schema only (no data)" },
            ],
            defaultValue: "parent-data",
          },
          {
            key: "parentTimestamp",
            label: "As Of",
            kind: "datetime",
            required: false,
            description:
              "Branch from the parent's state at this moment instead of now. Must fall inside the project's restore window.",
            showWhen: { fieldKey: "initSource", fieldValue: "parent-data" },
          },
          {
            key: "expiresAt",
            label: "Delete Automatically At",
            kind: "datetime",
            required: false,
            description: "Neon deletes the branch at this time (at most 30 days ahead).",
          },
          {
            key: "protected",
            label: "Protected",
            kind: "select",
            required: false,
            options: [
              { id: "false", label: "No" },
              { id: "true", label: "Yes (paid plans)" },
            ],
            defaultValue: "false",
          },
        );
        return { fields };
      }

      if (typeId === "neon-database") {
        // Parent is neon-branch; its resource ID is `{accountId}:neon-branch:{projectId}/{branchId}`.
        const parentExternalId = parentResourceId
          ? parentResourceId.split(":").slice(2).join(":")
          : "";
        const [parentProjectId, parentBranchId] = parentExternalId.split("/");

        const fields: CreateResourceConfig["fields"] = [];
        let scopedProjectId = parentProjectId ?? "";
        let scopedBranchId = parentBranchId ?? "";

        if (!parentResourceId) {
          // List projects so the user can pick project → branch → create database
          const projects = await this.fetchAllProjects();
          const projectOptions = projects.map((p) => ({
            id: p.id,
            label: p.name,
          }));

          // Pre-fetch branches for the first project if available
          let branchOptions: Array<{ id: string; label: string }> = [];
          if (projectOptions[0]) {
            const firstProjectId = projectOptions[0].id;
            const branches = await this.api.listProjectBranches({ projectId: firstProjectId });
            branchOptions = branches.data.branches.map((b) => ({
              id: b.id,
              label: `${b.name}${isDefaultBranch(b) ? " (primary)" : ""}`,
            }));
          }

          fields.push({
            key: "projectId",
            label: "Project",
            kind: "select",
            required: true,
            options: projectOptions,
            ...(projectOptions[0] ? { defaultValue: projectOptions[0].id } : {}),
          });
          fields.push({
            key: "branchId",
            label: "Branch",
            kind: "select",
            required: true,
            options: branchOptions,
            ...(branchOptions[0] ? { defaultValue: branchOptions[0].id } : {}),
          });

          scopedProjectId = projectOptions[0]?.id ?? "";
          scopedBranchId = branchOptions[0]?.id ?? "";
        }

        // List roles from the scoped project/branch for the owner field
        let roleOptions: Array<{ id: string; label: string }> = [];
        if (scopedProjectId && scopedBranchId) {
          try {
            const roles = await this.api.listProjectBranchRoles(scopedProjectId, scopedBranchId);
            roleOptions = roles.data.roles.map((r) => ({ id: r.name, label: r.name }));
          } catch {
            /* some branches may not have roles accessible */
          }
        }

        fields.push({ key: "name", label: "Database Name", kind: "text", required: true });
        fields.push({
          key: "ownerName",
          label: "Owner Role",
          kind: "select",
          required: true,
          options:
            roleOptions.length > 0 ? roleOptions : [{ id: "neondb_owner", label: "neondb_owner" }],
          defaultValue: roleOptions[0]?.id ?? "neondb_owner",
        });

        return { fields };
      }

      if (typeId === "neon-role") {
        const fields: CreateResourceConfig["fields"] = [];
        if (!parentResourceId) {
          const projects = await this.fetchAllProjects();
          const branchOptions: { id: string; label: string }[] = [];
          for (const p of projects) {
            try {
              const branches = await this.api.listProjectBranches({ projectId: p.id });
              for (const b of branches.data.branches) {
                branchOptions.push({ id: `${p.id}/${b.id}`, label: `${p.name} / ${b.name}` });
              }
            } catch {
              /* skip */
            }
          }
          fields.push({
            key: "projectBranch",
            label: "Project / Branch",
            kind: "select",
            required: true,
            options: branchOptions,
            ...(branchOptions[0] ? { defaultValue: branchOptions[0].id } : {}),
          });
        }
        fields.push({ key: "name", label: "Role Name", kind: "text", required: true });
        return { fields };
      }

      if (typeId === "neon-endpoint") {
        const fields: CreateResourceConfig["fields"] = [];
        if (!parentResourceId) {
          const projects = await this.fetchAllProjects();
          const branchOptions: { id: string; label: string }[] = [];
          for (const p of projects) {
            try {
              const branches = await this.api.listProjectBranches({ projectId: p.id });
              for (const b of branches.data.branches) {
                branchOptions.push({ id: `${p.id}/${b.id}`, label: `${p.name} / ${b.name}` });
              }
            } catch {
              /* skip */
            }
          }
          fields.push({
            key: "projectBranch",
            label: "Project / Branch",
            kind: "select",
            required: true,
            options: branchOptions,
            ...(branchOptions[0] ? { defaultValue: branchOptions[0].id } : {}),
          });
        }
        fields.push({
          key: "type",
          label: "Endpoint Type",
          kind: "select",
          required: true,
          options: [
            { id: "read_write", label: "Read-Write" },
            { id: "read_only", label: "Read-Only" },
          ],
          defaultValue: "read_write",
        });
        const cuOptions = COMPUTE_UNITS.map((cu) => ({ id: cu, label: `${cu} CU` }));
        fields.push(
          {
            key: "autoscalingMinCu",
            label: "Min Compute",
            kind: "select",
            required: false,
            options: [{ id: "", label: "Project default" }, ...cuOptions],
            defaultValue: "",
          },
          {
            key: "autoscalingMaxCu",
            label: "Max Compute",
            kind: "select",
            required: false,
            description: "At most 8 CU above the minimum; sizes above 16 CU are fixed.",
            options: [{ id: "", label: "Project default" }, ...cuOptions],
            defaultValue: "",
          },
          {
            key: "suspendTimeout",
            label: "Scale to Zero After",
            kind: "select",
            required: false,
            options: SUSPEND_OPTIONS,
            defaultValue: "",
          },
        );
        return { fields };
      }

      if (typeId === "neon-data-api") {
        const fields: CreateResourceConfig["fields"] = [];
        if (!parentResourceId) {
          const run = new ListRun(this.api, PollBudget.forLookup());
          const databases = await this.listAllDatabases(run, "create");
          const options = databases.map((db) => ({
            id: `${String(db.fields["projectId"])}/${String(db.fields["branchId"])}/${String(
              db.fields["name"],
            )}`,
            label: `${String(db.fields["projectId"])} / ${String(
              db.fields["branchId"],
            )} / ${String(db.fields["name"])}`,
          }));
          fields.push({
            key: "databaseRef",
            label: "Database",
            kind: "select",
            required: true,
            options,
            ...(options[0] ? { defaultValue: options[0].id } : {}),
          });
        }
        fields.push({
          key: "authProvider",
          label: "Auth Provider",
          kind: "select",
          required: false,
          options: [
            { id: "", label: "Default" },
            { id: "external", label: "External JWT" },
            { id: "neon_auth", label: "Neon Auth" },
          ],
          defaultValue: "",
        });
        fields.push({ key: "providerName", label: "Provider Name", kind: "text", required: false });
        fields.push({ key: "jwksUrl", label: "JWKS URL", kind: "text", required: false });
        fields.push({ key: "jwtAudience", label: "JWT Audience", kind: "text", required: false });
        fields.push({
          key: "anonymousRole",
          label: "Anonymous Role",
          kind: "text",
          required: false,
          defaultValue: "anonymous",
        });
        fields.push({
          key: "schemas",
          label: "Schemas",
          kind: "string-list",
          required: false,
          defaultValue: "public",
        });
        fields.push({
          key: "corsAllowedOrigins",
          label: "CORS Allowed Origins",
          kind: "text",
          required: false,
        });
        return { fields };
      }

      throw new Error(`Neon plugin: no create config for type "${typeId}"`);
    });
  }

  createResource(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
    parentResourceId?: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      if (typeId === "neon-snapshot") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        return createSnapshotResource(this.api, accountId, ref, fields["name"] ?? "");
      }

      if (typeId === "neon-bucket") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        const name = fields["name"] ?? "";
        const accessLevel =
          fields["accessLevel"] === "public_read"
            ? BucketAccessLevel.PublicRead
            : BucketAccessLevel.Private;

        const resp = await this.api.createProjectBranchBucket(ref.projectId, ref.branchId, {
          name,
          access_level: accessLevel,
        });
        const storage = await fetchBranchStorage(this.api, ref);
        this.bucketLocator.remember(name, ref);
        return buildBucketResource(accountId, ref, resp.data.bucket, storage);
      }

      if (typeId === "neon-credential") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        const bundle = SCOPE_BUNDLES.find((b) => b.id === fields["scopes"]) ?? SCOPE_BUNDLES[0]!;
        const name = fields["name"] ?? "";

        const resp = await this.api.createCredential(ref.projectId, ref.branchId, {
          ...(name ? { name } : {}),
          scopes: bundle.scopes,
          principal_type: "user",
        });

        // This is the only moment the token and S3 secret exist in a response;
        // surface them as resolved outputs so the host can store them now.
        const created = resp.data;
        const resource = buildCredentialResource(accountId, ref, {
          token_id: created.token_id,
          token_id_short: created.token_id_short,
          ...(created.name ? { name: created.name } : {}),
          scopes: created.scopes,
          principal_type: "user",
          created_at: created.created_at,
          ...(created.expires_at ? { expires_at: created.expires_at } : {}),
        });
        resource.resolvedOutputs = {
          ...resource.resolvedOutputs,
          apiToken: created.api_token,
          s3SecretAccessKey: created.s3_secret_access_key,
        };
        return resource;
      }

      if (typeId === "neon-auth") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        const databaseName = fields["databaseName"] ?? "";
        await this.api.createNeonAuth(ref.projectId, ref.branchId, {
          auth_provider: NeonAuthSupportedAuthProvider.BetterAuth,
          ...(databaseName ? { database_name: databaseName } : {}),
        });

        // Re-read so the resource carries the same shape as a listed one.
        const snapshot = await fetchAuthSnapshot(this.api, ref);
        if (!snapshot) throw new Error("Neon plugin: auth was enabled but could not be read back");
        return buildAuthResource(accountId, ref, snapshot);
      }

      if (typeId === "neon-auth-oauth-provider") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        const clientId = fields["clientId"] ?? "";
        const clientSecret = fields["clientSecret"] ?? "";
        const tenantId = fields["microsoftTenantId"] ?? "";

        const resp = await this.api.addBranchNeonAuthOauthProvider(ref.projectId, ref.branchId, {
          id: (fields["providerId"] ?? "google") as NeonAuthOauthProviderId,
          ...(clientId ? { client_id: clientId } : {}),
          ...(clientSecret ? { client_secret: clientSecret } : {}),
          ...(tenantId ? { microsoft_tenant_id: tenantId } : {}),
        });
        return buildOauthProviderResource(accountId, ref, resp.data);
      }

      if (typeId === "neon-auth-domain") {
        const ref = this.resolveCreateBranchRef(fields, parentResourceId);
        const domain = fields["domain"] ?? "";
        await this.api.addBranchNeonAuthTrustedDomain(ref.projectId, ref.branchId, {
          domain,
          auth_provider: NeonAuthSupportedAuthProvider.BetterAuth,
        });
        return buildDomainResource(accountId, ref, {
          domain,
          auth_provider: NeonAuthSupportedAuthProvider.BetterAuth,
        });
      }

      // Parent resource IDs:
      //   neon-project → `{accountId}:neon-project:{projectId}`
      //   neon-branch  → `{accountId}:neon-branch:{projectId}/{branchId}`
      const parentExternalId = parentResourceId
        ? parentResourceId.split(":").slice(2).join(":")
        : "";
      if (typeId === "neon-project") {
        const pgVersion = Number(fields["pgVersion"] || 18);
        const retention = fields["historyRetentionSeconds"];
        const response = await this.api.createProject({
          project: {
            name: fields["name"] ?? "",
            region_id: fields["region"] ?? "",
            pg_version: pgVersion,
            ...(retention ? { history_retention_seconds: Number(retention) } : {}),
          },
        });
        return this.buildProjectResource(accountId, response.data.project, response.data.project);
      }

      if (typeId === "neon-branch") {
        // Parent is neon-project; recover its externalId (the projectId) when the
        // form was opened from the project detail page.
        const projectId = fields["projectId"] || parentExternalId;
        if (!projectId) throw new Error("Neon plugin: projectId is required to create a branch");

        const schemaOnly = fields["initSource"] === "schema-only";
        const parentTimestamp = schemaOnly ? "" : (fields["parentTimestamp"] ?? "");
        const response = await this.api.createProjectBranch(projectId, {
          branch: {
            name: fields["name"] ?? "",
            ...(fields["parentId"] ? { parent_id: fields["parentId"] } : {}),
            ...(schemaOnly ? { init_source: "schema-only" } : {}),
            ...(parentTimestamp ? { parent_timestamp: parentTimestamp } : {}),
            ...(fields["expiresAt"] ? { expires_at: fields["expiresAt"] } : {}),
            ...(fields["protected"] === "true" ? { protected: true } : {}),
          },
          endpoints: [{ type: EndpointType.ReadWrite }],
        });
        return this.buildBranchResource(accountId, projectId, response.data.branch);
      }

      if (typeId === "neon-database") {
        // Parent is neon-branch; its externalId is `{projectId}/{branchId}`.
        const [parentProjectId, parentBranchId] = parentExternalId.split("/");
        const projectId = fields["projectId"] || parentProjectId || "";
        const branchId = fields["branchId"] || parentBranchId || "";
        if (!projectId || !branchId)
          throw new Error("Neon plugin: projectId and branchId are required to create a database");

        const response = await this.api.createProjectBranchDatabase(projectId, branchId, {
          database: {
            name: fields["name"] ?? "",
            owner_name: fields["ownerName"] ?? "neondb_owner",
          },
        });
        const db = response.data.database;
        return {
          id: `${accountId}:neon-database:${projectId}/${branchId}/${db.name}`,
          pluginId: "neon",
          resourceTypeId: "neon-database",
          accountId,
          displayName: db.name,
          fields: {
            name: db.name,
            projectId,
            branchId: db.branch_id,
            ownerName: db.owner_name,
          },
          resolvedOutputs: {},
          secretStates: [],
          externalId: String(db.id),
          parentResourceId: `${accountId}:neon-branch:${projectId}/${branchId}`,
          createdAt: db.created_at,
          updatedAt: db.updated_at,
        };
      }

      if (typeId === "neon-role") {
        // Parent is neon-branch; its externalId is `{projectId}/{branchId}`.
        const pb = (fields["projectBranch"] || parentExternalId).split("/");
        const projectId = pb[0] ?? "";
        const branchId = pb[1] ?? "";
        if (!projectId || !branchId)
          throw new Error("Neon plugin: projectBranch is required to create a role");
        const response = await this.api.createProjectBranchRole(projectId, branchId, {
          role: { name: fields["name"] ?? "" },
        });
        const r = response.data.role;
        return {
          id: `${accountId}:neon-role:${projectId}/${branchId}/${r.name}`,
          pluginId: "neon",
          resourceTypeId: "neon-role",
          accountId,
          displayName: r.name,
          fields: {
            name: r.name,
            projectId,
            branchId,
            protected: r.protected ?? false,
          },
          resolvedOutputs: {},
          secretStates: [],
          externalId: r.name,
          parentResourceId: `${accountId}:neon-branch:${projectId}/${branchId}`,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      }

      if (typeId === "neon-endpoint") {
        // Parent is neon-branch; its externalId is `{projectId}/{branchId}`.
        const pb = (fields["projectBranch"] || parentExternalId).split("/");
        const projectId = pb[0] ?? "";
        const branchId = pb[1] ?? "";
        if (!projectId || !branchId)
          throw new Error("Neon plugin: projectBranch is required to create an endpoint");
        const endpointType =
          fields["type"] === "read_only" ? EndpointType.ReadOnly : EndpointType.ReadWrite;
        const response = await this.api.createProjectEndpoint(projectId, {
          endpoint: {
            branch_id: branchId,
            type: endpointType,
            ...endpointSettings(fields),
          },
        });
        return this.buildEndpointResource(accountId, projectId, response.data.endpoint);
      }

      if (typeId === "neon-data-api") {
        const [parentProjectId, parentBranchId, ...parentDbParts] = parentExternalId.split("/");
        const selected = fields["databaseRef"]?.split("/") ?? [];
        const projectId = fields["projectId"] || parentProjectId || selected[0] || "";
        const branchId = fields["branchId"] || parentBranchId || selected[1] || "";
        const databaseName =
          fields["databaseName"] || parentDbParts.join("/") || selected.slice(2).join("/") || "";
        if (!projectId || !branchId || !databaseName) {
          throw new Error("Neon plugin: project, branch, and database are required for Data API");
        }

        const schemas = parseCsv(fields["schemas"]);
        const settings: NonNullable<
          Parameters<typeof this.api.createProjectBranchDataApi>[3]
        >["settings"] = {};
        if (fields["anonymousRole"]) settings.db_anon_role = fields["anonymousRole"];
        if (schemas.length > 0) settings.db_schemas = schemas;
        if (fields["corsAllowedOrigins"]) {
          settings.server_cors_allowed_origins = fields["corsAllowedOrigins"];
        }

        const body: Parameters<typeof this.api.createProjectBranchDataApi>[3] = {};
        if (fields["authProvider"]) {
          body.auth_provider = fields["authProvider"] === "neon_auth" ? "neon_auth" : "external";
        }
        if (fields["providerName"]) body.provider_name = fields["providerName"];
        if (fields["jwksUrl"]) body.jwks_url = fields["jwksUrl"];
        if (fields["jwtAudience"]) body.jwt_audience = fields["jwtAudience"];
        if (Object.keys(settings).length > 0) body.settings = settings;

        const response = await this.api.createProjectBranchDataApi(
          projectId,
          branchId,
          databaseName,
          body,
        );
        const dataApi = {
          url: response.data.url,
          status: "created",
          settings: body.settings ?? null,
        };
        return this.buildDataApiResource(accountId, projectId, branchId, databaseName, dataApi);
      }

      throw new Error(`Neon plugin: createResource not supported for type "${typeId}"`);
    });
  }

  deleteResource(typeId: string, resourceId: string, accountId: string): PluginEffect<void> {
    return attempt(async () => {
      if (typeId === "neon-snapshot") {
        // externalId: {projectId}/{snapshotId}
        const [projectId, snapshotId] = externalIdOf(resourceId).split("/");
        if (!projectId || !snapshotId) throw new Error("Neon plugin: cannot parse snapshot ID");
        await this.api.deleteSnapshot(projectId, snapshotId);
        return;
      }

      if (typeId === "neon-bucket") {
        const { ref, name } = this.parseBranchScoped(resourceId, "bucket");
        await this.api.deleteProjectBranchBucket(ref.projectId, ref.branchId, name);
        return;
      }

      if (typeId === "neon-credential") {
        const { ref, name } = this.parseBranchScoped(resourceId, "credential");
        await this.api.revokeCredential(ref.projectId, ref.branchId, name);
        return;
      }

      if (typeId === "neon-function") {
        const { ref, name } = this.parseBranchScoped(resourceId, "function");
        await this.api.deleteProjectBranchFunction(ref.projectId, ref.branchId, name);
        return;
      }

      if (typeId === "neon-auth") {
        const ref = parseBranchExternalId(externalIdOf(resourceId));
        if (!ref.projectId || !ref.branchId) throw new Error("Neon plugin: cannot parse auth ID");
        // Leave the neon_auth schema in place: disabling the integration shouldn't
        // drop the user's auth tables.
        await this.api.disableNeonAuth(ref.projectId, ref.branchId, { delete_data: false });
        return;
      }

      if (typeId === "neon-auth-oauth-provider") {
        const { ref, name } = this.parseBranchScoped(resourceId, "OAuth provider");
        await this.api.deleteBranchNeonAuthOauthProvider(
          ref.projectId,
          ref.branchId,
          name as NeonAuthOauthProviderId,
        );
        return;
      }

      if (typeId === "neon-auth-domain") {
        const { ref, name } = this.parseBranchScoped(resourceId, "trusted domain");
        // Neon keys the delete by auth provider, which we captured when listing.
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const authProvider = String(
          resource.fields["authProvider"] ?? NeonAuthSupportedAuthProvider.BetterAuth,
        ) as NeonAuthSupportedAuthProvider;
        await this.api.deleteBranchNeonAuthTrustedDomain(ref.projectId, ref.branchId, {
          auth_provider: authProvider,
          domains: [{ domain: name }],
        });
        return;
      }

      if (typeId === "neon-project") {
        const projectId = resourceId.split(":").pop();
        if (!projectId) throw new Error("Neon plugin: cannot parse project ID");
        await this.api.deleteProject(projectId);
        return;
      }

      if (typeId === "neon-branch") {
        // externalId format: branchId, resource ID format: {accountId}:neon-branch:{projectId}/{branchId}
        const compound = resourceId.split(":").pop();
        if (!compound) throw new Error("Neon plugin: cannot parse branch ID");
        const [projectId, branchId] = compound.split("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse branch ID");
        await this.api.deleteProjectBranch({ projectId, branchId });
        return;
      }

      if (typeId === "neon-database") {
        // resource ID format: {accountId}:neon-database:{projectId}/{branchId}/{dbName}
        const compound = resourceId.split(":").pop();
        if (!compound) throw new Error("Neon plugin: cannot parse database ID");
        const parts = compound.split("/");
        if (parts.length < 3) throw new Error("Neon plugin: cannot parse database ID");
        const [projectId, branchId, ...dbParts] = parts;
        const dbName = dbParts.join("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse database ID");
        await this.api.deleteProjectBranchDatabase(projectId, branchId, dbName);
        return;
      }

      if (typeId === "neon-endpoint") {
        // resource ID format: {accountId}:neon-endpoint:{projectId}/{endpointId}
        const compound = resourceId.split(":").pop();
        if (!compound) throw new Error("Neon plugin: cannot parse endpoint ID");
        const [projectId, endpointId] = compound.split("/");
        if (!projectId || !endpointId) throw new Error("Neon plugin: cannot parse endpoint ID");
        await this.api.deleteProjectEndpoint(projectId, endpointId);
        return;
      }

      if (typeId === "neon-role") {
        // resource ID format: {accountId}:neon-role:{projectId}/{branchId}/{roleName}
        const compound = resourceId.split(":").pop();
        if (!compound) throw new Error("Neon plugin: cannot parse role ID");
        const parts = compound.split("/");
        if (parts.length < 3) throw new Error("Neon plugin: cannot parse role ID");
        const [projectId, branchId, ...roleParts] = parts;
        const roleName = roleParts.join("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse role ID");
        await this.api.deleteProjectBranchRole(projectId, branchId, roleName);
        return;
      }

      if (typeId === "neon-data-api") {
        const compound = resourceId.split(":").pop();
        if (!compound) throw new Error("Neon plugin: cannot parse Data API ID");
        const parts = compound.split("/");
        if (parts.length < 3) throw new Error("Neon plugin: cannot parse Data API ID");
        const [projectId, branchId, ...dbParts] = parts;
        const databaseName = dbParts.join("/");
        if (!projectId || !branchId || !databaseName) {
          throw new Error("Neon plugin: cannot parse Data API ID");
        }
        await this.api.deleteProjectBranchDataApi(projectId, branchId, databaseName);
        return;
      }

      throw new Error(`Neon plugin: deleteResource not supported for type "${typeId}"`);
    });
  }

  /**
   * Split a `{accountId}:{typeId}:{projectId}/{branchId}/{name}` id, where `name`
   * may itself contain slashes.
   */
  private parseBranchScoped(
    resourceIdValue: string,
    label: string,
  ): { ref: BranchRef; name: string } {
    const parts = externalIdOf(resourceIdValue).split("/");
    const [projectId, branchId, ...rest] = parts;
    const name = rest.join("/");
    if (!projectId || !branchId || !name) {
      throw new Error(`Neon plugin: cannot parse ${label} ID`);
    }
    return { ref: { projectId, branchId }, name };
  }

  listStorageObjects(bucket: string, prefix: string): PluginEffect<StorageObject[]> {
    return attempt(async () => {
      const ref = await this.resolveBucketRef(bucket);
      return listBucketObjects(this.api, ref, bucket, prefix);
    });
  }

  uploadStorageObject(bucket: string, key: string, file: File): PluginEffect<void> {
    return attempt(async () => {
      const ref = await this.resolveBucketRef(bucket);
      await uploadBucketObject(this.api, ref, bucket, key, file, file.type || undefined, this.http);
    });
  }

  makeStorageFolder(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      const ref = await this.resolveBucketRef(bucket);
      // S3 has no folders; a zero-byte object with a trailing slash is the marker.
      const folderKey = key.endsWith("/") ? key : `${key}/`;
      await uploadBucketObject(
        this.api,
        ref,
        bucket,
        folderKey,
        new Blob([]),
        undefined,
        this.http,
      );
    });
  }

  deleteStorageObject(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      const ref = await this.resolveBucketRef(bucket);
      await deleteBucketObject(this.api, ref, bucket, key);
    });
  }

  /** The host's storage browser knows only a bucket name, so map it back to a branch. */
  private async resolveBucketRef(bucket: string): Promise<BranchRef> {
    const cached = this.bucketLocator.lookup(bucket);
    if (cached) return cached;
    const run = new ListRun(this.api, PollBudget.unbounded());
    return locateBucket(run, "", this.bucketLocator, bucket);
  }

  /**
   * Parameterised branch actions, posted by `prompt-nosql-command` forms as a
   * single JSON-encoded record.
   */
  executeNoSqlCommand(
    typeId: string,
    resourceId: string,
    _accountId: string,
    command: string,
    args: (string | number)[],
  ): PluginEffect<unknown> {
    return attempt(async () => {
      if (typeId === "neon-branch" && command === "restore") {
        const [projectId, branchId] = externalIdOf(resourceId).split("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse branch ID");
        const values = decodePromptArgs(args);
        const timestamp = (values["timestamp"] ?? "").trim();
        if (!timestamp) throw new Error("Neon plugin: pick the moment to restore to");
        // Restoring a branch onto its own history requires keeping the current
        // state as a backup branch.
        const preserveName =
          (values["preserveUnderName"] ?? "").trim() ||
          `${branchId}-before-restore-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
        await this.api.restoreProjectBranch(projectId, branchId, {
          source_branch_id: branchId,
          source_timestamp: timestamp,
          preserve_under_name: preserveName,
        });
        return null;
      }
      throw new Error(`Neon plugin: unknown command "${command}" for type "${typeId}"`);
    });
  }

  updateResource(
    typeId: string,
    resourceId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      if (typeId === "neon-project") {
        const projectId = externalIdOf(resourceId);
        const retention = fields["historyRetentionSeconds"];
        const resp = await this.api.updateProject(projectId, {
          project: {
            ...(fields["name"] ? { name: fields["name"] } : {}),
            ...(retention !== undefined && retention !== ""
              ? { history_retention_seconds: Number(retention) }
              : {}),
          },
        });
        return this.buildProjectResource(accountId, resp.data.project, resp.data.project);
      }

      if (typeId === "neon-branch") {
        const [projectId, branchId] = externalIdOf(resourceId).split("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse branch ID");
        const branch: { name?: string; protected?: boolean; expires_at?: string | null } = {};
        if (fields["name"]) branch.name = fields["name"];
        if (fields["protected"] !== undefined && fields["protected"] !== "") {
          branch.protected = fields["protected"] === "true";
        }
        if (fields["expiresAt"] !== undefined) {
          // An emptied field removes the expiry.
          branch.expires_at = fields["expiresAt"].trim() || null;
        }
        const resp = await this.api.updateProjectBranch(projectId, branchId, { branch });
        return this.buildBranchResource(accountId, projectId, resp.data.branch);
      }

      if (typeId === "neon-endpoint") {
        const [projectId, endpointId] = externalIdOf(resourceId).split("/");
        if (!projectId || !endpointId) throw new Error("Neon plugin: cannot parse endpoint ID");
        const settings = endpointSettings(fields);
        const resp = await this.api.updateProjectEndpoint(projectId, endpointId, {
          endpoint: {
            ...settings,
            ...(fields["name"] !== undefined && fields["name"] !== ""
              ? { name: fields["name"] }
              : {}),
          },
        });
        return this.buildEndpointResource(accountId, projectId, resp.data.endpoint);
      }

      if (typeId === "neon-database") {
        const parts = externalIdOf(resourceId).split("/");
        const [projectId, branchId, ...dbParts] = parts;
        const databaseName = dbParts.join("/");
        if (!projectId || !branchId || !databaseName) {
          throw new Error("Neon plugin: cannot parse database ID");
        }
        const owner = fields["ownerName"]?.trim();
        if (!owner) throw new Error("Neon plugin: a database needs an owner role");
        const resp = await this.api.updateProjectBranchDatabase(projectId, branchId, databaseName, {
          database: { owner_name: owner },
        });
        return this.buildDatabaseResource(accountId, projectId, branchId, resp.data.database);
      }

      throw new Error(`Neon plugin: updateResource not supported for type "${typeId}"`);
    });
  }

  /** Active regions from Neon, falling back to the static table. */
  private async fetchRegionOptions(): Promise<
    Array<{ id: string; label: string; location: string; flag?: string; place?: RegionPlace }>
  > {
    try {
      const resp = await this.api.getActiveRegions({});
      const regions = resp.data.regions ?? [];
      if (regions.length > 0) {
        return regions.map((r) => ({
          id: r.region_id,
          label: r.region_id,
          location: NEON_REGIONS[r.region_id]?.location ?? r.name,
          ...(NEON_REGIONS[r.region_id]
            ? { flag: NEON_REGIONS[r.region_id]!.flag, place: NEON_REGIONS[r.region_id]!.place }
            : {}),
        }));
      }
    } catch {
      /* fall back below */
    }
    return Object.entries(NEON_REGIONS).map(([id, info]) => ({
      id,
      label: id,
      location: info.location,
      flag: info.flag,
      place: info.place,
    }));
  }

  invokeAction(
    typeId: string,
    resourceId: string,
    actionId: string,
    _accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      if (typeId === "neon-snapshot" && actionId === "restore") {
        const [projectId, snapshotId] = externalIdOf(resourceId).split("/");
        if (!projectId || !snapshotId) throw new Error("Neon plugin: cannot parse snapshot ID");
        await restoreSnapshot(this.api, projectId, snapshotId);
        return;
      }

      if (
        typeId === "neon-endpoint" &&
        (actionId === "start" || actionId === "suspend" || actionId === "restart")
      ) {
        // resource ID format: {accountId}:neon-endpoint:{projectId}/{endpointId}
        const [projectId, endpointId] = externalIdOf(resourceId).split("/");
        if (!projectId || !endpointId) throw new Error("Neon plugin: cannot parse endpoint ID");
        if (actionId === "start") await this.api.startProjectEndpoint(projectId, endpointId);
        else if (actionId === "suspend")
          await this.api.suspendProjectEndpoint(projectId, endpointId);
        else await this.api.restartProjectEndpoint(projectId, endpointId);
        return;
      }

      if (typeId === "neon-branch") {
        const [projectId, branchId] = externalIdOf(resourceId).split("/");
        if (!projectId || !branchId) throw new Error("Neon plugin: cannot parse branch ID");
        if (actionId === "set-default") {
          await this.api.setDefaultProjectBranch(projectId, branchId);
          return;
        }
        if (actionId === "reset-from-parent") {
          // Neon has no separate reset endpoint: restoring from the parent's
          // head is the documented way to reset a branch to its parent.
          const branch = await this.api.getProjectBranch(projectId, branchId);
          const parentId = branch.data.branch.parent_id;
          if (!parentId) throw new Error("Neon plugin: a root branch has no parent to reset from");
          await this.api.restoreProjectBranch(projectId, branchId, { source_branch_id: parentId });
          return;
        }
      }

      throw new Error(`Neon plugin: unknown action "${actionId}" for type "${typeId}"`);
    });
  }

  private fetchAllProjects(): Promise<ProjectListItem[]> {
    return listAllProjects(this.api);
  }

  private async listProjects(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    const projects = await run.projectList();
    const details = await run.projectDetails(projects);
    return projects.map((p) => this.buildProjectResource(accountId, p, details.get(p.id)));
  }

  private buildProjectResource(
    accountId: string,
    p: Pick<
      ProjectListItem,
      "id" | "name" | "region_id" | "pg_version" | "created_at" | "updated_at"
    > &
      Partial<
        Pick<
          ProjectListItem,
          | "org_id"
          | "proxy_host"
          | "compute_last_active_at"
          | "history_retention_seconds"
          | "settings"
        >
      >,
    detail?: Project,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-project:${p.id}`,
      pluginId: "neon",
      resourceTypeId: "neon-project",
      accountId,
      displayName: p.name,
      fields: {
        name: p.name,
        region: p.region_id,
        pgVersion: String(p.pg_version),
        orgId: p.org_id ?? "",
        proxyHost: p.proxy_host ?? "",
        computeLastActiveAt: p.compute_last_active_at ?? "",
        ...(p.history_retention_seconds !== undefined
          ? { historyRetentionSeconds: p.history_retention_seconds }
          : {}),
        ...projectConsumptionFields(p.settings?.quota, detail),
        createdAt: p.created_at,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: p.id,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    };
  }

  private async listAllBranches(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    const branches = await run.branches(accountId);
    return branches.map((b) =>
      this.buildBranchResource(accountId, b.projectId, b.branch, b.logicalSizeLimitBytes),
    );
  }

  private buildBranchResource(
    accountId: string,
    projectId: string,
    b: Branch,
    logicalSizeLimitBytes?: number,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-branch:${projectId}/${b.id}`,
      pluginId: "neon",
      resourceTypeId: "neon-branch",
      accountId,
      displayName: b.name,
      fields: {
        name: b.name,
        projectId: b.project_id ?? projectId,
        parentId: b.parent_id ?? "",
        primary: isDefaultBranch(b),
        currentState: b.current_state,
        ...(b.logical_size !== undefined ? { logicalSize: b.logical_size } : {}),
        ...(logicalSizeLimitBytes !== undefined ? { logicalSizeLimit: logicalSizeLimitBytes } : {}),
        initSource: b.init_source ?? "",
        lastResetAt: b.last_reset_at ?? "",
        protected: b.protected === true,
        expiresAt: b.expires_at ?? "",
        createdAt: b.created_at,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: b.id,
      parentResourceId: `${accountId}:neon-project:${projectId}`,
      createdAt: b.created_at,
      updatedAt: b.updated_at,
    };
  }

  private async listAllEndpoints(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    return readChildren(
      await run.projectsToReadChildrenOf(),
      run.budget,
      async (p) => {
        const path = `/projects/${p.id}/endpoints`;
        const resp = await run.api.listProjectEndpoints(p.id);
        return requireListPage(resp.data.endpoints, {
          vendor: "Neon",
          path,
          key: "endpoints",
        }).map((ep) => this.buildEndpointResource(accountId, p.id, ep));
      },
      (p) => projectUnread(accountId, p),
    );
  }

  private buildEndpointResource(
    accountId: string,
    projectId: string,
    ep: Endpoint,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-endpoint:${projectId}/${ep.id}`,
      pluginId: "neon",
      resourceTypeId: "neon-endpoint",
      accountId,
      displayName: ep.host,
      fields: {
        host: ep.host,
        name: ep.name ?? "",
        projectId: ep.project_id,
        branchId: ep.branch_id,
        currentState: ep.current_state,
        type: ep.type,
        regionId: ep.region_id ?? "",
        lastActive: ep.last_active ?? "",
        autoscalingMinCu: String(ep.autoscaling_limit_min_cu),
        autoscalingMaxCu: String(ep.autoscaling_limit_max_cu),
        suspendTimeout: String(ep.suspend_timeout_seconds),
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: ep.id,
      parentResourceId: `${accountId}:neon-branch:${projectId}/${ep.branch_id}`,
      createdAt: ep.created_at,
      updatedAt: ep.updated_at,
    };
  }

  private async listAllDatabases(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    const read = await this.readDatabases(run, accountId);
    reportUnread(read, run.budget);
    return read.rows;
  }

  /** Shared because the Data API type reads one thing per database this finds. */
  private readDatabases(run: ListRun, accountId: string): Promise<ChildRead<ResourceInstance>> {
    return run.databases.run(async () => {
      const branches = await run.readBranches(accountId);
      const databases = await collectChildren(
        branches.rows,
        run.budget,
        async ({ projectId, branchId }) => {
          const dbResp = await run.api.listProjectBranchDatabases(projectId, branchId);
          return requireListPage(dbResp.data.databases, {
            vendor: "Neon",
            path: `/projects/${projectId}/branches/${branchId}/databases`,
            key: "databases",
          }).map((db) => this.buildDatabaseResource(accountId, projectId, branchId, db));
        },
        (ref) => branchUnread(accountId, ref),
      );
      const refusal = branches.refusal ?? databases.refusal;
      return {
        rows: databases.rows,
        unread: [...branches.unread, ...databases.unread],
        ...(refusal !== undefined ? { refusal } : {}),
      };
    });
  }

  private buildDatabaseResource(
    accountId: string,
    projectId: string,
    branchId: string,
    db: Database,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-database:${projectId}/${branchId}/${db.name}`,
      pluginId: "neon",
      resourceTypeId: "neon-database",
      accountId,
      displayName: db.name,
      fields: {
        name: db.name,
        projectId,
        branchId: db.branch_id,
        ownerName: db.owner_name,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: String(db.id),
      parentResourceId: `${accountId}:neon-branch:${projectId}/${branchId}`,
      createdAt: db.created_at,
      updatedAt: db.updated_at,
    };
  }

  private async listAllRoles(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    return readChildren(
      await run.branches(accountId),
      run.budget,
      async ({ projectId, branchId }) => {
        const roleResp = await run.api.listProjectBranchRoles(projectId, branchId);
        return requireListPage(roleResp.data.roles, {
          vendor: "Neon",
          path: `/projects/${projectId}/branches/${branchId}/roles`,
          key: "roles",
        }).map((r) => this.buildRoleResource(accountId, projectId, branchId, r));
      },
      (ref) => branchUnread(accountId, ref),
    );
  }

  private async listAllDataApis(run: ListRun, accountId: string): Promise<ResourceInstance[]> {
    const databases = await this.readDatabases(run, accountId);
    // A database this poll did not reach leaves its Data API row unread too.
    reportUnread(databases, run.budget);
    return readChildren(
      databases.rows,
      run.budget,
      async (db) => {
        const projectId = String(db.fields["projectId"] ?? "");
        const branchId = String(db.fields["branchId"] ?? "");
        const databaseName = String(db.fields["name"] ?? "");
        if (!projectId || !branchId || !databaseName) return [];
        const resp = await run.api.getProjectBranchDataApi(projectId, branchId, databaseName);
        return [this.buildDataApiResource(accountId, projectId, branchId, databaseName, resp.data)];
      },
      (db) => ({ parentResourceIds: [db.id] }),
      // A database without the Data API enabled answers 404. The document names no status
      // for it, so any settled refusal reads the same; a rejected key is not one of them.
      { isNone: (err) => httpStatus(err) !== 401 && isSettledRefusal(err), late: true },
    );
  }

  private buildDataApiResource(
    accountId: string,
    projectId: string,
    branchId: string,
    databaseName: string,
    dataApi: Pick<DataAPIReponse, "url" | "status" | "settings" | "available_schemas">,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-data-api:${projectId}/${branchId}/${databaseName}`,
      pluginId: "neon",
      resourceTypeId: "neon-data-api",
      accountId,
      displayName: databaseName,
      fields: {
        url: dataApi.url,
        status: dataApi.status,
        projectId,
        branchId,
        database: databaseName,
        schemas: (dataApi.available_schemas ?? dataApi.settings?.db_schemas ?? []).join(", "),
        anonymousRole: dataApi.settings?.db_anon_role ?? "",
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: databaseName,
      parentResourceId: `${accountId}:neon-database:${projectId}/${branchId}/${databaseName}`,
      createdAt: "",
      updatedAt: "",
    };
  }

  private buildRoleResource(
    accountId: string,
    projectId: string,
    branchId: string,
    r: Role,
  ): ResourceInstance {
    return {
      id: `${accountId}:neon-role:${projectId}/${branchId}/${r.name}`,
      pluginId: "neon",
      resourceTypeId: "neon-role",
      accountId,
      displayName: r.name,
      fields: {
        name: r.name,
        projectId,
        branchId,
        protected: r.protected ?? false,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: r.name,
      parentResourceId: `${accountId}:neon-branch:${projectId}/${branchId}`,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private async resolveDatabaseConnectionString(
    resourceId: string,
    accountId: string,
  ): Promise<string> {
    const resource = await runPluginEffect(
      this.getResource("neon-database", resourceId, accountId),
    );
    const projectId = String(resource.fields["projectId"] ?? "");
    const branchId = String(resource.fields["branchId"] ?? "");
    const dbName = String(resource.fields["name"] ?? "");

    const roleName = String(resource.fields["ownerName"] ?? "neondb_owner");

    const resp = await this.api.getConnectionUri({
      projectId,
      branch_id: branchId,
      database_name: dbName,
      role_name: roleName,
    });
    return resp.data.uri;
  }

  /**
   * Resolve a connection string for a project by finding the primary branch's
   * default database and returning its connection URI.
   */
  private async resolveProjectConnectionString(
    resourceId: string,
    accountId: string,
  ): Promise<string> {
    const resource = await runPluginEffect(this.getResource("neon-project", resourceId, accountId));
    const projectId = String(resource.externalId ?? "");

    const branches = await listBranchesOfProject(this.api, projectId);
    const primary = branches.find((b) => isDefaultBranch(b)) ?? branches[0];
    if (!primary) throw new Error("Neon plugin: no branches found on project");

    const dbResp = await this.api.listProjectBranchDatabases(projectId, primary.id);
    const db = dbResp.data.databases[0];
    if (!db) throw new Error("Neon plugin: no databases found on primary branch");

    const resp = await this.api.getConnectionUri({
      projectId,
      branch_id: primary.id,
      database_name: db.name,
      role_name: db.owner_name,
    });
    return resp.data.uri;
  }

  /**
   * Resolve a connection string for a branch by finding the first database
   * on that branch and returning its connection URI.
   */
  private async resolveBranchConnectionString(
    resourceId: string,
    accountId: string,
  ): Promise<string> {
    const resource = await runPluginEffect(this.getResource("neon-branch", resourceId, accountId));
    const projectId = String(resource.fields["projectId"] ?? "");
    const branchId = String(resource.externalId ?? "");

    const dbResp = await this.api.listProjectBranchDatabases(projectId, branchId);
    const db = dbResp.data.databases[0];
    if (!db) throw new Error("Neon plugin: no databases found on this branch");

    const resp = await this.api.getConnectionUri({
      projectId,
      branch_id: branchId,
      database_name: db.name,
      role_name: db.owner_name,
    });
    return resp.data.uri;
  }

  private async resolveRolePassword(resourceId: string, accountId: string): Promise<string> {
    const resource = await runPluginEffect(this.getResource("neon-role", resourceId, accountId));
    const projectId = String(resource.fields["projectId"] ?? "");
    const branchId = String(resource.fields["branchId"] ?? "");
    const roleName = String(resource.fields["name"] ?? "");

    const resp = await this.api.getProjectBranchRolePassword(projectId, branchId, roleName);
    return resp.data.password;
  }

  rerollOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      if (outputKey !== "connectionString" && outputKey !== "password") {
        throw new Error(`Neon plugin: cannot reroll output "${outputKey}" for type "${typeId}"`);
      }

      // Resolve project/branch/role from the resource shape. neon-database and
      // neon-branch both reset the owner of the first database; neon-role resets
      // itself; neon-project resets the owner of the primary branch's default db.
      let projectId: string;
      let branchId: string;
      let roleName: string;

      if (typeId === "neon-role") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        projectId = String(resource.fields["projectId"] ?? "");
        branchId = String(resource.fields["branchId"] ?? "");
        roleName = String(resource.fields["name"] ?? "");
      } else if (typeId === "neon-database") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        projectId = String(resource.fields["projectId"] ?? "");
        branchId = String(resource.fields["branchId"] ?? "");
        roleName = String(resource.fields["ownerName"] ?? "neondb_owner");
      } else if (typeId === "neon-branch") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        projectId = String(resource.fields["projectId"] ?? "");
        branchId = String(resource.externalId ?? "");
        const dbResp = await this.api.listProjectBranchDatabases(projectId, branchId);
        const db = dbResp.data.databases[0];
        if (!db) throw new Error("Neon plugin: no databases on branch to reroll");
        roleName = db.owner_name;
      } else if (typeId === "neon-project") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        projectId = String(resource.externalId ?? "");
        const branches = await listBranchesOfProject(this.api, projectId);
        const primary = branches.find((b) => isDefaultBranch(b)) ?? branches[0];
        if (!primary) throw new Error("Neon plugin: no branches to reroll");
        branchId = primary.id;
        const dbResp = await this.api.listProjectBranchDatabases(projectId, branchId);
        const db = dbResp.data.databases[0];
        if (!db) throw new Error("Neon plugin: no databases on primary branch to reroll");
        roleName = db.owner_name;
      } else {
        throw new Error(`Neon plugin: rerollOutput not supported for type "${typeId}"`);
      }

      if (!projectId || !branchId || !roleName) {
        throw new Error("Neon plugin: project/branch/role required to reset password");
      }

      await this.api.resetProjectBranchRolePassword(projectId, branchId, roleName);
    });
  }

  private renderProjectDetail(resource: ResourceInstance): DetailViewSchema {
    const regionId = String(resource.fields["region"] ?? "");
    const regionInfo = NEON_REGIONS[regionId];
    const regionLabel = regionInfo
      ? `${regionInfo.flag} ${regionInfo.location} (${regionId})`
      : regionId;

    return {
      title: resource.displayName,
      subtitle: `Neon Project · ${regionLabel}`,
      status: { kind: "status-dot", status: "healthy" },
      sections: [
        {
          kind: "section",
          title: "Project Info",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Project ID", value: String(resource.externalId ?? "—") },
                { key: "Region", value: regionLabel },
                { key: "PostgreSQL Version", value: String(resource.fields["pgVersion"] ?? "—") },
                {
                  key: "Restore Window",
                  value: formatDuration(resource.fields["historyRetentionSeconds"]),
                },
                ...(resource.fields["proxyHost"]
                  ? [{ key: "Proxy Host", value: String(resource.fields["proxyHost"]) }]
                  : []),
                ...(resource.fields["computeLastActiveAt"]
                  ? [
                      {
                        key: "Compute Last Active",
                        value: String(resource.fields["computeLastActiveAt"]),
                      },
                    ]
                  : []),
                { key: "Created", value: String(resource.fields["createdAt"] ?? "—") },
              ],
            },
          ],
        },
      ],
      headerActions: [
        { kind: "action", label: "Refresh", action: { type: "refresh-resource" } },
        {
          kind: "action",
          label: "Open in Neon Console",
          action: {
            type: "open-url",
            url: `https://console.neon.tech/app/projects/${String(resource.externalId ?? "")}`,
          },
        },
      ],
      metricsCapability: NEON_METRICS,
    };
  }

  private renderBranchDetail(resource: ResourceInstance): DetailViewSchema {
    const f = resource.fields;
    const isPrimary = f["primary"] === true;
    const isProtected = f["protected"] === true;
    const state = String(f["currentState"] ?? "unknown");

    const headerActions: NonNullable<DetailViewSchema["headerActions"]> = [
      { kind: "action", label: "Refresh", action: { type: "refresh-resource" } },
      {
        kind: "action",
        label: "Restore to Point in Time",
        action: {
          type: "prompt-nosql-command",
          command: "restore",
          title: "Restore branch",
          description:
            "Rewind this branch to an earlier moment inside the project's restore window. The current state is kept as a separate branch, and connections drop briefly.",
          danger: true,
          submitLabel: "Restore",
          fields: [
            { key: "timestamp", label: "Restore To", kind: "datetime", required: true },
            {
              key: "preserveUnderName",
              label: "Keep Current State As",
              kind: "text",
              required: false,
              placeholder: "Leave blank for an automatic name",
            },
          ],
        },
      },
    ];
    if (!isPrimary) {
      headerActions.push({
        kind: "action",
        label: "Set as Default",
        action: {
          type: "plugin-action",
          actionId: "set-default",
          confirmMessage:
            "Make this the project's default branch? Connections that don't name a branch go here from now on.",
          successMessage: "Default branch changed.",
        },
      });
    }
    if (f["parentId"] && !isProtected) {
      headerActions.push({
        kind: "action",
        label: "Reset from Parent",
        action: {
          type: "plugin-action",
          actionId: "reset-from-parent",
          confirmMessage:
            "Reset this branch to the latest state of its parent? Every change made on this branch is lost.",
          successMessage: "Reset started.",
          destructive: true,
        },
        variant: "danger",
      });
    }

    return {
      title: resource.displayName,
      subtitle: `Branch${isPrimary ? " (primary)" : ""} · ${state}`,
      status: { kind: "status-dot", status: mapNeonState(state) },
      sections: [
        {
          kind: "section",
          title: "Branch Info",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Branch ID", value: String(resource.externalId ?? "—") },
                { key: "Project ID", value: String(f["projectId"] ?? "—") },
                { key: "Primary", value: isPrimary ? "Yes" : "No" },
                { key: "State", value: state },
                ...(f["parentId"] ? [{ key: "Parent", value: String(f["parentId"]) }] : []),
                ...(typeof f["logicalSize"] === "number"
                  ? [{ key: "Logical Size", value: formatBytes(f["logicalSize"]) }]
                  : []),
                { key: "Protected", value: isProtected ? "Yes" : "No" },
                { key: "Expires", value: String(f["expiresAt"] ?? "") || "Never" },
                ...(f["initSource"] === "schema-only"
                  ? [{ key: "Created From", value: "Schema only" }]
                  : []),
                ...(f["lastResetAt"]
                  ? [{ key: "Last Reset", value: String(f["lastResetAt"]) }]
                  : []),
                { key: "Created", value: String(f["createdAt"] ?? "—") },
              ],
            },
          ],
        },
      ],
      headerActions,
      // Branch usage comes from the per-branch consumption history (falling
      // back to the project's), so the branch gets its own Metrics tab.
      metricsCapability: NEON_METRICS,
      logs: { defaultTailLines: 200 },
    };
  }

  private renderEndpointDetail(resource: ResourceInstance): DetailViewSchema {
    const state = String(resource.fields["currentState"] ?? "unknown");
    const minCu = String(resource.fields["autoscalingMinCu"] ?? "—");
    const maxCu = String(resource.fields["autoscalingMaxCu"] ?? "—");
    const suspendTimeout = String(resource.fields["suspendTimeout"] ?? "—");

    return {
      title: String(resource.fields["host"] ?? resource.displayName),
      subtitle: `Endpoint · ${state}`,
      status: { kind: "status-dot", status: mapNeonState(state) },
      sections: [
        {
          kind: "section",
          title: "Endpoint Info",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Host", value: String(resource.fields["host"] ?? "—"), copyable: true },
                { key: "Endpoint ID", value: String(resource.externalId ?? "—") },
                ...(resource.fields["name"]
                  ? [{ key: "Name", value: String(resource.fields["name"]) }]
                  : []),
                { key: "Type", value: String(resource.fields["type"] ?? "—") },
                { key: "State", value: state },
                ...(resource.fields["lastActive"]
                  ? [{ key: "Last Active", value: String(resource.fields["lastActive"]) }]
                  : []),
              ],
            },
          ],
        },
        {
          kind: "section",
          title: "Autoscaling",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Min Compute Units", value: minCu },
                { key: "Max Compute Units", value: maxCu },
                {
                  key: "Suspend Timeout",
                  value:
                    suspendTimeout === "—"
                      ? "—"
                      : suspendTimeout === "-1"
                        ? "Never"
                        : suspendTimeout === "0"
                          ? "Plan default"
                          : `${suspendTimeout}s`,
                },
              ],
            },
          ],
        },
      ],
      headerActions: [
        // Start only from "idle", Suspend only from "active"; transitional
        // states ("init" and friends) get neither: the API would reject or
        // race the in-flight transition, so wait for Refresh to settle it.
        ...(state === "idle"
          ? [
              {
                kind: "action" as const,
                label: "Start",
                action: {
                  type: "plugin-action" as const,
                  actionId: "start",
                  successMessage: "Start requested. The compute is warming up.",
                },
              },
            ]
          : state === "active"
            ? [
                {
                  kind: "action" as const,
                  label: "Suspend",
                  action: {
                    type: "plugin-action" as const,
                    actionId: "suspend",
                    confirmMessage:
                      "Suspend this compute endpoint? Open connections drop; the next connection wakes it (or a scheduled start does).",
                    successMessage: "Suspend requested.",
                  },
                  variant: "danger" as const,
                },
              ]
            : []),
        ...(state === "active"
          ? [
              {
                kind: "action" as const,
                label: "Restart",
                action: {
                  type: "plugin-action" as const,
                  actionId: "restart",
                  confirmMessage:
                    "Restart this compute? Open connections drop and reconnect once it is back, which also applies pending configuration changes.",
                  successMessage: "Restart requested.",
                },
              },
            ]
          : []),
        { kind: "action", label: "Refresh", action: { type: "refresh-resource" } },
      ],
    };
  }

  private renderDatabaseDetail(resource: ResourceInstance): DetailViewSchema {
    const cs = resource.secretStates.find((s) => s.fieldKey === "connectionString");
    const resolvedCs = resource.resolvedOutputs["connectionString"];

    const connectionValue = cs
      ? {
          kind: "secret-placeholder" as const,
          fieldKey: "connectionString",
          resolution: cs.resolution,
        }
      : (resolvedCs ?? "(unavailable)");

    return {
      title: resource.displayName,
      subtitle: joinSubtitle("Database", resource.fields["ownerName"]),
      status: { kind: "status-dot", status: "healthy" },
      sections: [
        {
          kind: "section",
          title: "Database Info",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Name", value: String(resource.fields["name"] ?? "—") },
                { key: "Owner", value: String(resource.fields["ownerName"] ?? "—") },
                { key: "Project ID", value: String(resource.fields["projectId"] ?? "—") },
                { key: "Branch ID", value: String(resource.fields["branchId"] ?? "—") },
              ],
            },
          ],
        },
        {
          kind: "section",
          title: "Connection",
          children: [
            {
              kind: "key-value-list",
              items: [
                {
                  key: "Connection String",
                  value: connectionValue,
                  sensitive: true,
                  copyable:
                    typeof connectionValue === "string" && connectionValue !== "(unavailable)",
                },
              ],
            },
          ],
        },
      ],
      headerActions: [{ kind: "action", label: "Refresh", action: { type: "refresh-resource" } }],
    };
  }

  private renderRoleDetail(resource: ResourceInstance): DetailViewSchema {
    const isProtected = resource.fields["protected"] === true;

    return {
      title: resource.displayName,
      subtitle: `Role${isProtected ? " (protected)" : ""}`,
      status: { kind: "status-dot", status: "healthy" },
      sections: [
        {
          kind: "section",
          title: "Role Info",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Name", value: String(resource.fields["name"] ?? "—") },
                { key: "Protected", value: isProtected ? "Yes" : "No" },
                { key: "Project ID", value: String(resource.fields["projectId"] ?? "—") },
                { key: "Branch ID", value: String(resource.fields["branchId"] ?? "—") },
              ],
            },
          ],
        },
      ],
      headerActions: [{ kind: "action", label: "Refresh", action: { type: "refresh-resource" } }],
    };
  }

  private renderDataApiDetail(resource: ResourceInstance): DetailViewSchema {
    const status = String(resource.fields["status"] ?? "unknown");
    return {
      title: resource.displayName,
      subtitle: `Data API · ${status}`,
      status: { kind: "status-dot", status: mapNeonState(status) },
      sections: [
        {
          kind: "section",
          title: "Data API",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "URL", value: String(resource.fields["url"] ?? "—"), copyable: true },
                { key: "Status", value: status },
                { key: "Database", value: String(resource.fields["database"] ?? "—") },
                { key: "Project ID", value: String(resource.fields["projectId"] ?? "—") },
                { key: "Branch ID", value: String(resource.fields["branchId"] ?? "—") },
                { key: "Schemas", value: String(resource.fields["schemas"] ?? "—") || "—" },
                {
                  key: "Anonymous Role",
                  value: String(resource.fields["anonymousRole"] ?? "—") || "—",
                },
              ],
            },
          ],
        },
      ],
      headerActions: [{ kind: "action", label: "Refresh", action: { type: "refresh-resource" } }],
    };
  }

  private renderGenericDetail(resource: ResourceInstance): DetailViewSchema {
    return {
      title: resource.displayName,
      subtitle: resource.resourceTypeId,
      status: { kind: "status-dot", status: "info" },
      sections: [
        {
          kind: "section",
          title: "Details",
          children: [
            {
              kind: "key-value-list",
              items: Object.entries(resource.fields).map(([key, value]) => ({
                key,
                value: String(value),
              })),
            },
          ],
        },
      ],
      headerActions: [{ kind: "action", label: "Refresh", action: { type: "refresh-resource" } }],
    };
  }
}

/**
 * Neon used to mark the project's main branch with `primary: true`. That flag is
 * deprecated in favor of `default`; older API responses may still set only one,
 * so accept either signal.
 */
function isDefaultBranch(branch: Branch | { default?: boolean; primary?: boolean }): boolean {
  return branch.default === true || branch.primary === true;
}

/**
 * Autoscaling limits and scale-to-zero from a create or edit form. Blank
 * values are left out so Neon keeps (or applies) the project default.
 */
function endpointSettings(fields: Record<string, string>): {
  autoscaling_limit_min_cu?: number;
  autoscaling_limit_max_cu?: number;
  suspend_timeout_seconds?: number;
} {
  const out: {
    autoscaling_limit_min_cu?: number;
    autoscaling_limit_max_cu?: number;
    suspend_timeout_seconds?: number;
  } = {};
  const min = Number(fields["autoscalingMinCu"]);
  const max = Number(fields["autoscalingMaxCu"]);
  if (fields["autoscalingMinCu"] && Number.isFinite(min)) out.autoscaling_limit_min_cu = min;
  if (fields["autoscalingMaxCu"] && Number.isFinite(max)) out.autoscaling_limit_max_cu = max;
  if (
    out.autoscaling_limit_min_cu !== undefined &&
    out.autoscaling_limit_max_cu !== undefined &&
    out.autoscaling_limit_max_cu < out.autoscaling_limit_min_cu
  ) {
    throw new Error("Neon plugin: max compute must be at least the min compute");
  }
  const suspend = fields["suspendTimeout"];
  if (suspend !== undefined && suspend !== "" && Number.isFinite(Number(suspend))) {
    out.suspend_timeout_seconds = Number(suspend);
  }
  return out;
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}

function formatDuration(seconds: unknown): string {
  const n = Number(seconds);
  if (seconds === undefined || seconds === "" || !Number.isFinite(n)) return "—";
  if (n === 0) return "Off";
  if (n % 86400 === 0) return `${n / 86400} day${n === 86400 ? "" : "s"}`;
  if (n % 3600 === 0) return `${n / 3600} hour${n === 3600 ? "" : "s"}`;
  return `${n}s`;
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function mapNeonState(state: string): ResourceStatus {
  switch (state.toLowerCase()) {
    case "active":
    case "ready":
    case "created":
    case "enabled":
      return "healthy";
    case "idle":
      return "healthy";
    case "init":
    case "starting":
      return "provisioning";
    case "stopping":
      return "degraded";
    case "stopped":
      return "info";
    case "error":
    case "failed":
      return "error";
    default:
      return "info";
  }
}

/** A positive finite number, else nothing: a quota of 0 is Neon's "no limit". */
function positive(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The project's consumption this billing period from its full record, and the
 * quotas set on it (`Project` and `ProjectQuota`, Neon API reference, read
 * 2026-11-23). `compute_time_seconds` is weighted by compute size, so it is
 * CU-seconds, stored here as CU-hours (/ 3600, Neon's "Usage and cost
 * calculations"). Every counter resets at `consumption_period_start`. Without the
 * record (past the poll's budget, or a failed read) the counters are left out.
 */
export function projectConsumptionFields(
  quota: ProjectQuota | undefined,
  detail: Project | undefined,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const activeQuota = positive(quota?.active_time_seconds);
  const writtenQuota = positive(quota?.written_data_bytes);
  if (activeQuota !== undefined) out["activeTimeQuotaSeconds"] = activeQuota;
  if (writtenQuota !== undefined) out["writtenDataQuotaBytes"] = writtenQuota;
  if (!detail) return out;
  const plan = detail.owner?.subscription_type;
  if (plan) out["plan"] = plan;
  if (detail.consumption_period_start)
    out["consumptionPeriodStart"] = detail.consumption_period_start;
  if (detail.consumption_period_end) out["consumptionPeriodEnd"] = detail.consumption_period_end;
  if (typeof detail.compute_time_seconds === "number") {
    out["computeCuHours"] = Math.round((detail.compute_time_seconds / 3600) * 1000) / 1000;
  }
  if (typeof detail.active_time_seconds === "number") {
    out["activeTimeSeconds"] = detail.active_time_seconds;
  }
  if (typeof detail.data_transfer_bytes === "number") {
    out["dataTransferBytes"] = detail.data_transfer_bytes;
  }
  if (typeof detail.written_data_bytes === "number") {
    out["writtenDataBytes"] = detail.written_data_bytes;
  }
  return out;
}
