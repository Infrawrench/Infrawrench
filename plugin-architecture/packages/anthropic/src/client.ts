import type { Credentials } from "./plugin.js";
import { attempt, runPluginEffect } from "@infrawrench/plugin-base/effect";
import type { PluginEffect } from "@infrawrench/plugin-base";
import type {
  PluginClient,
  HostServices,
  ResourceInstance,
  DetailViewSchema,
  SidebarItemSchema,
  SectionNode,
  ActionNode,
  KVItem,
  DashboardStat,
  MetricSeries,
  MetricSeriesPoint,
  ResourceStatus,
  CreateResourceConfig,
  AgentHostHandle,
  AgentHostListed,
  AgentHostStarted,
  AgentHostStartSpec,
  AgentHostStatus,
  CostFetchRange,
  CostRow,
  LogsFetchParams,
  LogsFetchResult,
  SeatFetchOptions,
  SeatRecord,
  SeatRef,
  SeatRemovalResult,
} from "@infrawrench/plugin-base";
import {
  aiCostTags,
  jsonRestFetch,
  restRequest,
  formatBytes,
  CostSetupError,
  externalIdOf,
  ListPageError,
  ListTruncatedError,
  reportUnreadListPart,
  requireListPage,
} from "@infrawrench/plugin-base";
import { anthropicTokenType } from "./ai-rates.js";
import {
  MANAGED_AGENTS_BETA,
  agentSessionStatus,
  listAgentSessions,
  managedAgentsFailure,
  sendToAgentSession,
  startAgentSession,
  stopAgentSession,
} from "./agent-host.js";
import type { ManagedAgentsRequest } from "./agent-host.js";
import type { AnalyticsUserRow, AnthropicOrgUser } from "./seats.js";
import { analyticsEvidence, analyticsWindow, buildClaudeSeats } from "./seats.js";

const BASE_URL = "https://api.anthropic.com";

/**
 * `anthropic-version` is mandatory on every request, including GETs, and
 * `2023-06-01` is still the only stable value.
 * https://platform.claude.com/docs/en/api/versioning
 */
const ANTHROPIC_VERSION = "2023-06-01";

/** `limit` ranges 1–1000 on every cursor-paginated Anthropic list endpoint. */
const PAGE_SIZE = 1000;

/** 100,000 rows at `PAGE_SIZE`. A list still going at this point throws rather than prune the rest. */
const MAX_LIST_PAGES = 100;

const COST_REPORT = { vendor: "Anthropic", path: "/v1/organizations/cost_report" };

/** Where the user goes to fix a missing Admin key. */
const ADMIN_KEY_DOCS = "https://platform.claude.com/docs/en/manage-claude/admin-api-keys";

const ADMIN_KEY_HINT =
  "This section needs an Anthropic Admin API key (sk-ant-admin…). Add one to this account; a standard sk-ant-api key returns 401.";

/** Roles the Admin API will actually accept on invite/update calls. */
const ASSIGNABLE_ROLES: Array<{ id: string; label: string }> = [
  { id: "user", label: "User (Workbench only)" },
  { id: "claude_code_user", label: "Claude Code User (Workbench + Claude Code)" },
  { id: "developer", label: "Developer (Workbench + manage API keys)" },
  { id: "billing", label: "Billing (Workbench + manage billing)" },
  { id: "managed", label: "Managed (Claude Enterprise only)" },
];

/**
 * Workspace roles, least to most privileged. `workspace_billing` can be set
 * on an existing member but the add-member endpoint rejects it.
 */
const WORKSPACE_ROLES: Array<{ id: string; label: string; description: string }> = [
  { id: "workspace_user", label: "Workspace User", description: "Workbench only" },
  {
    id: "workspace_restricted_developer",
    label: "Restricted Developer",
    description: "Use the API with existing keys; cannot manage keys",
  },
  { id: "workspace_developer", label: "Developer", description: "Use the API and manage keys" },
  { id: "workspace_admin", label: "Workspace Admin", description: "Full control of the workspace" },
];

const INFERENCE_GEOS = ["global", "us"] as const;

/** `allowed_inference_geos` choices offered in the create and edit forms. */
const ALLOWED_GEO_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "unrestricted", label: "Unrestricted (every geo, including future ones)" },
  { id: "global, us", label: "global and us" },
  { id: "global", label: "global only" },
  { id: "us", label: "us only" },
];

/**
 * Claude Code analytics is one request per UTC day, so the window a chart
 * asks for is capped to keep a 90-day view from fanning out into 90 calls.
 */
const MAX_CLAUDE_CODE_DAYS = 31;

// ---- API response shapes ---------------------------------------------------

/** Every list endpoint returns this envelope. */
interface AnthropicPage<T> {
  data?: T[];
  first_id?: string | null;
  last_id?: string | null;
  has_more?: boolean;
}

interface CapabilitySupport {
  supported?: boolean;
}

interface AnthropicModelCapabilities {
  batch?: CapabilitySupport;
  citations?: CapabilitySupport;
  code_execution?: CapabilitySupport;
  context_management?: CapabilitySupport & Record<string, unknown>;
  effort?: CapabilitySupport & {
    low?: CapabilitySupport;
    medium?: CapabilitySupport;
    high?: CapabilitySupport;
    max?: CapabilitySupport;
    xhigh?: CapabilitySupport;
  };
  image_input?: CapabilitySupport;
  pdf_input?: CapabilitySupport;
  structured_outputs?: CapabilitySupport;
  thinking?: CapabilitySupport & {
    types?: { adaptive?: CapabilitySupport; enabled?: CapabilitySupport };
  };
}

interface AnthropicModel {
  id: string;
  display_name?: string;
  created_at?: string;
  max_input_tokens?: number;
  max_tokens?: number;
  capabilities?: AnthropicModelCapabilities;
}

interface AnthropicMessageBatch {
  id: string;
  processing_status?: "in_progress" | "canceling" | "ended";
  request_counts?: {
    processing?: number;
    succeeded?: number;
    errored?: number;
    canceled?: number;
    expired?: number;
  };
  created_at?: string;
  ended_at?: string | null;
  expires_at?: string | null;
  archived_at?: string | null;
  cancel_initiated_at?: string | null;
  results_url?: string | null;
}

/**
 * GA (no beta header) file shape. The beta shape's `scope` object is gone;
 * `expires_at` is new and null for files uploaded without an expiry.
 */
interface AnthropicFile {
  id: string;
  filename?: string;
  mime_type?: string;
  size_bytes?: number;
  created_at?: string;
  downloadable?: boolean;
  expires_at?: string | null;
}

/** Page-cursor envelope used by the GA Files and Skills lists. */
interface AnthropicCursorPage<T> {
  data?: T[];
  next_page?: string | null;
}

interface AnthropicWorkspace {
  id: string;
  name?: string;
  display_color?: string;
  created_at?: string;
  archived_at?: string | null;
  external_key_id?: string | null;
  tags?: Record<string, string> | null;
  data_residency?: {
    workspace_geo?: string;
    default_inference_geo?: string;
    allowed_inference_geos?: string[] | "unrestricted";
  } | null;
}

interface AnthropicUser {
  id: string;
  email?: string;
  name?: string;
  role?: string;
  added_at?: string;
}

interface AnthropicInvite {
  id: string;
  email?: string;
  role?: string;
  status?: string;
  invited_at?: string;
  expires_at?: string;
  accepted_at?: string | null;
}

interface AnthropicApiKey {
  id: string;
  name?: string;
  status?: string;
  partial_key_hint?: string | null;
  /** Deprecated in favour of `scope`; null for the Default Workspace. */
  workspace_id?: string | null;
  scope?: { type?: "workspace" | "organization"; workspace_id?: string } | null;
  created_at?: string;
  expires_at?: string | null;
  created_by?: { id?: string; type?: string } | null;
  principal?: {
    type?: "user_actor" | "service_account_actor" | string;
    user_id?: string;
    service_account_id?: string;
  } | null;
}

interface AnthropicWorkspaceMember {
  user_id: string;
  workspace_id: string;
  workspace_role?: string;
}

interface RateLimitGroup {
  id?: string;
  type?: string;
  display_name?: string;
}

interface AnthropicRateLimit {
  id?: string;
  group?: RateLimitGroup;
  group_type?: string;
  models?: string[] | null;
  limits?: Array<{ type?: string; value?: number }>;
}

interface AnthropicWorkspaceRateLimit {
  group?: RateLimitGroup;
  group_type?: string;
  models?: string[] | null;
  limits?: Array<{
    type?: string;
    value?: number;
    org_limit?: number | null;
    source?: { type?: "workspace" | "organization" };
  }>;
}

interface AnthropicSkill {
  id: string;
  display_name?: string;
  latest_version_id?: string;
  source?: { type?: string } | null;
  created_at?: string;
  updated_at?: string;
}

interface AnthropicSkillVersion {
  id: string;
  name?: string;
  description?: string;
  created_at?: string;
}

interface ClaudeCodeRecord {
  actor?: { type?: string; email_address?: string; api_key_name?: string };
  core_metrics?: {
    num_sessions?: number;
    lines_of_code?: { added?: number; removed?: number };
    commits_by_claude_code?: number;
    pull_requests_by_claude_code?: number;
  };
  tool_actions?: Record<string, { accepted?: number; rejected?: number }>;
  model_breakdown?: Array<{ estimated_cost?: { amount?: number; currency?: string } }>;
}

interface ClaudeCodeReport {
  data?: ClaudeCodeRecord[];
  has_more?: boolean;
  next_page?: string | null;
}

/**
 * One Activity Feed entry. Type-specific fields (`api_key_id`,
 * `workspace_id`, `claude_chat_id`…) sit beside these at the top level.
 */
interface ComplianceActivity {
  id?: string;
  created_at?: string;
  type?: string;
  actor?: {
    type?: string;
    email_address?: string | null;
    ip_address?: string | null;
  } | null;
  [key: string]: unknown;
}

interface UsageResult {
  uncached_input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: {
    ephemeral_1h_input_tokens?: number;
    ephemeral_5m_input_tokens?: number;
  };
  server_tool_use?: { web_search_requests?: number };
}

interface UsageBucket {
  starting_at?: string;
  ending_at?: string;
  results?: UsageResult[];
}

interface UsageReport {
  data?: UsageBucket[];
  has_more?: boolean;
  next_page?: string | null;
}

interface CostResult {
  amount?: string;
  currency?: string;
  description?: string | null;
  cost_type?: string | null;
  model?: string | null;
  service_tier?: string | null;
  token_type?: string | null;
  workspace_id?: string | null;
}

interface CostBucket {
  starting_at?: string;
  ending_at?: string;
  results?: CostResult[];
}

interface CostReport {
  data?: CostBucket[];
  has_more?: boolean;
  next_page?: string | null;
}

// ---- Small helpers ---------------------------------------------------------

function str(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value : String(value);
}

/**
 * One Activity Feed entry as a log line: time, type, the source IP, then the
 * type-specific `*_id` fields that say what was acted on.
 */
function formatActivity(activity: ComplianceActivity): string {
  const skip = new Set(["id", "organization_id", "organization_uuid"]);
  const targets = Object.entries(activity)
    .filter(([key, value]) => key.endsWith("_id") && !skip.has(key) && typeof value === "string")
    .map(([key, value]) => `${key}=${String(value)}`);
  const ip = str(activity.actor?.ip_address);
  return [str(activity.created_at), str(activity.type), ip ? `from ${ip}` : "", ...targets]
    .filter(Boolean)
    .join(" ");
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function supported(cap: CapabilitySupport | undefined): boolean {
  return cap?.supported === true;
}

/** Human label for a limiter type: `input_tokens_per_minute` → "input tokens / min". */
function limiterLabel(type: string): string {
  return type
    .replace(/_per_minute$/, " / min")
    .replace(/_per_day$/, " / day")
    .replace(/_/g, " ");
}

/** `"a=b, c=d"` → `{a: "b", c: "d"}`. Blank input clears every tag. */
function parseTags(raw: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) throw new Error(`Anthropic plugin: tag "${trimmed}" must look like key=value`);
    tags[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return tags;
}

/** Form value for `allowed_inference_geos` → request body value. */
function parseAllowedGeos(raw: string): string[] | "unrestricted" {
  const value = raw.trim();
  if (!value || value === "unrestricted") return "unrestricted";
  return value
    .split(",")
    .map((g) => g.trim())
    .filter((g) => g.length > 0);
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Anthropic plugin client: one per account (one inference key, optionally one
 * Admin key).
 *
 * Two credentials, two disjoint halves of the API:
 *   - `apiKey` (sk-ant-api…) covers `/v1/models`, `/v1/messages/batches` and
 *     `/v1/files`.
 *   - `adminApiKey` (sk-ant-admin…) covers everything under
 *     `/v1/organizations/*`: note the **plural**, unlike OpenAI's singular
 *     `/v1/organization/*`.
 *
 * The Admin key is optional. Without it the four admin resource types list
 * empty and the metrics charts come back empty rather than failing the whole
 * account; only `fetchCostData` raises (as a `CostSetupError`, which is the
 * host's "the user has to do something" channel).
 */
export class AnthropicClient implements PluginClient {
  private readonly apiKey: string;
  private readonly adminApiKey: string;
  private readonly analyticsApiKey: string;
  private readonly caCert: string;
  private readonly services: HostServices | undefined;

  constructor(credentials: Credentials, services?: HostServices) {
    const apiKey = credentials["apiKey"];
    if (!apiKey) throw new Error("Anthropic plugin: missing apiKey credential");
    this.apiKey = apiKey;
    this.adminApiKey = credentials["adminApiKey"] ?? "";
    this.analyticsApiKey = (credentials["analyticsApiKey"] ?? "").trim();
    this.caCert = credentials["caCert"] ?? "";
    this.services = services;
  }

  /** True when the account carries the Admin key `/v1/organizations/*` needs. */
  private get hasAdminKey(): boolean {
    return this.adminApiKey.length > 0;
  }

  private async fetch<T>(
    path: string,
    init?: RequestInit,
    opts: { admin?: boolean; analytics?: boolean; beta?: string } = {},
  ): Promise<T> {
    if (opts.admin && !this.hasAdminKey) {
      throw new Error(`Anthropic plugin: ${path} requires an Admin API key. ${ADMIN_KEY_HINT}`);
    }
    const headers: Record<string, string> = {
      "x-api-key": opts.analytics
        ? this.analyticsApiKey
        : opts.admin
          ? this.adminApiKey
          : this.apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      Accept: "application/json",
    };
    if (opts.beta) headers["anthropic-beta"] = opts.beta;

    return jsonRestFetch<T>({
      vendor: "Anthropic",
      url: `${BASE_URL}${path}`,
      errorPath: path,
      headers,
      ...(init ? { init } : {}),
      ...(this.services?.http ? { http: this.services.http } : {}),
      ...(this.caCert ? { caCert: this.caCert } : {}),
    });
  }

  /**
   * Walk Anthropic's uniform `after_id` / `has_more` / `last_id` cursor.
   * Every list endpoint on the API uses this exact shape.
   */
  private async listPaginated<T>(
    path: string,
    params: Record<string, string>,
    opts: { admin?: boolean; beta?: string } = {},
  ): Promise<T[]> {
    const out: T[] = [];
    let afterId: string | undefined;
    const place = { vendor: "Anthropic", path };

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const query = new URLSearchParams(params);
      query.set("limit", String(PAGE_SIZE));
      if (afterId) query.set("after_id", afterId);
      const body = await this.fetch<AnthropicPage<T>>(
        `${path}?${query.toString()}`,
        undefined,
        opts,
      );
      const rows = requireListPage(body?.data, { ...place, key: "data" });
      out.push(...rows);
      if (!body.has_more) return out;
      if (!body.last_id) {
        throw new ListPageError({ ...place, key: "data", found: rows, saysMoreWith: "no cursor" });
      }
      afterId = body.last_id;
    }

    throw new ListTruncatedError({ ...place, items: out.length, maxPages: MAX_LIST_PAGES });
  }

  /**
   * Walk the `page` / `next_page` cursor the GA Files API, the Skills API and
   * the Rate Limits API use instead of `after_id`.
   */
  private async listByPage<T>(
    path: string,
    params: Record<string, string>,
    opts: { admin?: boolean; analytics?: boolean; pageSize?: number | null } = {},
  ): Promise<T[]> {
    const out: T[] = [];
    let page: string | undefined;

    for (let i = 0; i < MAX_LIST_PAGES; i++) {
      const query = new URLSearchParams(params);
      // The rate-limit lists return everything in one page when `limit` is
      // omitted, which is what `pageSize: null` asks for.
      if (opts.pageSize !== null) query.set("limit", String(opts.pageSize ?? PAGE_SIZE));
      if (page) query.set("page", page);
      const qs = query.toString();
      const body = await this.fetch<AnthropicCursorPage<T>>(
        qs ? `${path}?${qs}` : path,
        undefined,
        { ...(opts.admin ? { admin: true } : {}), ...(opts.analytics ? { analytics: true } : {}) },
      );
      out.push(...requireListPage(body?.data, { vendor: "Anthropic", path, key: "data" }));
      if (!body.next_page) return out;
      page = body.next_page;
    }

    throw new ListTruncatedError({
      vendor: "Anthropic",
      path,
      items: out.length,
      maxPages: MAX_LIST_PAGES,
    });
  }

  // ---- Seats ---------------------------------------------------------------

  /**
   * Claude Enterprise seats (see `seats.ts`): every member of an Enterprise
   * organization, with last activity from the Analytics API when its key is
   * set. Console organizations have no per-seat charge and report none. Reads
   * every page or throws; a partial member list would drop seats silently.
   */
  fetchSeats(_accountId: string, options: SeatFetchOptions): PluginEffect<SeatRecord[]> {
    return attempt(async () => {
      if (!this.hasAdminKey) return [];
      // GET /v1/organizations/users (limit up to 1000, after_id / has_more / last_id):
      // https://platform.claude.com/docs/en/api/organization/users/list
      const users = await this.listPaginated<AnthropicOrgUser>(
        "/v1/organizations/users",
        {},
        { admin: true },
      );
      const seats = buildClaudeSeats(users, null, this.analyticsApiKey.length > 0);
      if (seats.length === 0 || !this.analyticsApiKey) return seats;
      const window = analyticsWindow(options.lookbackDays, Date.now());
      const rows = await this.fetchAnalyticsUsers(window.startingDate, window.endingDate);
      return buildClaudeSeats(users, analyticsEvidence(rows, window.windowDays), true);
    });
  }

  /**
   * GET /v1/organizations/analytics/users in date-range rollup mode, every
   * page (`page` / `next_page`, limit up to 1000). Analytics API key only.
   * https://platform.claude.com/docs/en/api/beta/organization/analytics/users/list
   */
  private fetchAnalyticsUsers(
    startingDate: string,
    endingDate: string,
  ): Promise<AnalyticsUserRow[]> {
    return this.listByPage<AnalyticsUserRow>(
      "/v1/organizations/analytics/users",
      { starting_date: startingDate, ending_date: endingDate },
      { analytics: true },
    );
  }

  // ---- Agent host (Claude Managed Agents, `agent-host.ts`) --------------------

  /** One Managed Agents request with the standard key. Its errors carry the status and no request body. */
  private readonly managedAgents: ManagedAgentsRequest = <T>(
    path: string,
    init?: { method?: string; body?: unknown },
  ) =>
    restRequest<T>({
      vendor: "Anthropic",
      url: `${BASE_URL}${path}`,
      errorPath: path,
      // A DELETE answers 204 or an empty 200.
      emptyBodyIsUndefined: true,
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "anthropic-beta": MANAGED_AGENTS_BETA,
        Accept: "application/json",
      },
      init: {
        method: init?.method ?? "GET",
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      },
      httpError: ({ status, body }) =>
        managedAgentsFailure(status, path.split("?")[0] ?? path, body),
      ...(this.services?.http ? { http: this.services.http } : {}),
      ...(this.caCert ? { caCert: this.caCert } : {}),
    }).then((answer) => answer.body);

  agentHostStart(spec: AgentHostStartSpec): PluginEffect<AgentHostStarted> {
    return attempt(() => startAgentSession(this.managedAgents, spec));
  }

  agentHostSend(handle: AgentHostHandle, message: string): PluginEffect<void> {
    return attempt(() => sendToAgentSession(this.managedAgents, handle, message));
  }

  agentHostStatus(handle: AgentHostHandle): PluginEffect<AgentHostStatus> {
    return attempt(() => agentSessionStatus(this.managedAgents, handle));
  }

  agentHostStop(handle: AgentHostHandle): PluginEffect<void> {
    return attempt(() => stopAgentSession(this.managedAgents, handle));
  }

  agentHostList(
    tagKey: string,
    setup: Readonly<Record<string, string>>,
  ): PluginEffect<AgentHostListed[]> {
    return attempt(() => listAgentSessions(this.managedAgents, tagKey, setup));
  }

  /**
   * DELETE /v1/organizations/users/{user_id}: returns the seat to the pool.
   * Administrative roles and SCIM-managed members return 400.
   * https://platform.claude.com/docs/en/manage-claude/user-management#remove-a-member
   */
  removeSeat(_accountId: string, seat: SeatRef): PluginEffect<SeatRemovalResult> {
    return attempt(async () => {
      try {
        await this.fetch<unknown>(
          `/v1/organizations/users/${encodeURIComponent(seat.memberId)}`,
          { method: "DELETE" },
          { admin: true },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/API error 400\b/.test(message)) {
          throw new Error(
            "Anthropic refused to remove this member. Owners and admins are removed in claude.ai organization settings, and members provisioned by SCIM are removed in your identity provider.",
          );
        }
        if (/API error (401|403)\b/.test(message)) {
          throw new Error(
            "Anthropic refused the request. Removing members needs an Admin API key with the write:members scope.",
          );
        }
        throw err;
      }
      return {
        effective: "end-of-cycle",
        message:
          "Removed. The seat is back in your organization's pool; lower the seat count in claude.ai billing to stop paying for it.",
      };
    });
  }

  // ---- Listing -------------------------------------------------------------

  listResources(typeId: string, accountId: string): PluginEffect<ResourceInstance[]> {
    return attempt(async () => {
      switch (typeId) {
        case "model":
          return (await this.fetchModels()).map((m) => this.mapModel(accountId, m));
        case "message-batch":
          return (await this.fetchBatches()).map((b) => this.mapBatch(accountId, b));
        case "file":
          return (await this.fetchFiles()).map((f) => this.mapFile(accountId, f));
        case "workspace":
          return this.listAdminType(async () =>
            (await this.fetchWorkspaces()).map((w) => this.mapWorkspace(accountId, w)),
          );
        case "organization-user":
          return this.listAdminType(async () =>
            (await this.fetchUsers()).map((u) => this.mapUser(accountId, u)),
          );
        case "invite":
          return this.listAdminType(async () =>
            (await this.fetchInvites()).map((i) => this.mapInvite(accountId, i)),
          );
        case "api-key":
          return this.listAdminType(async () =>
            (await this.fetchApiKeys()).map((k) => this.mapApiKey(accountId, k)),
          );
        case "workspace-member":
          return this.listAdminType(() => this.listWorkspaceMembers(accountId));
        case "rate-limit":
          return this.listAdminType(async () =>
            (await this.fetchRateLimits()).map((r) => this.mapRateLimit(accountId, r)),
          );
        case "skill":
          return (await this.fetchSkills()).map((sk) => this.mapSkill(accountId, sk));
        default:
          throw new Error(`Anthropic plugin: unknown resource type "${typeId}"`);
      }
    });
  }

  /**
   * Claude Enterprise admin keys carry scopes fixed at creation, and a call past them is a
   * documented 403, so a key made for one API is refused every other type on every poll.
   * https://platform.claude.com/docs/en/manage-claude/admin-api-keys#use-the-key
   */
  private async listAdminType(
    read: () => Promise<ResourceInstance[]>,
  ): Promise<ResourceInstance[]> {
    try {
      return await read();
    } catch (err) {
      if (!(err instanceof Error && /API error 403\b/.test(err.message))) throw err;
      // This type's stored rows stay. A host that keeps no track (the desktop) answers false,
      // and there the refusal should still show.
      if (!reportUnreadListPart({ idPrefixes: [""] })) throw err;
      return [];
    }
  }

  /**
   * GET /v1/models: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/models-list
   */
  private fetchModels(): Promise<AnthropicModel[]> {
    return this.listPaginated<AnthropicModel>("/v1/models", {});
  }

  /**
   * GET /v1/messages/batches: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/listing-message-batches
   */
  private fetchBatches(): Promise<AnthropicMessageBatch[]> {
    return this.listPaginated<AnthropicMessageBatch>("/v1/messages/batches", {});
  }

  /**
   * GET /v1/files: verified 2026-10-03 against
   * https://platform.claude.com/docs/en/api/files/list
   *
   * The Files API went GA on 2026-08-19. Without the old
   * `files-api-2025-04-14` beta header the list pages on `page`/`next_page`
   * and each file reports `expires_at`; the beta-only `scope` object is gone.
   */
  private fetchFiles(): Promise<AnthropicFile[]> {
    return this.listByPage<AnthropicFile>("/v1/files", {});
  }

  /**
   * GET /v1/skills: verified 2026-10-03 against
   * https://platform.claude.com/docs/en/api/skills/list
   * GA since 2026-08-19; no `skills-2025-10-02` header, so `source` is an
   * object and the newest version is `latest_version_id`.
   */
  private fetchSkills(): Promise<AnthropicSkill[]> {
    return this.listByPage<AnthropicSkill>("/v1/skills", {});
  }

  /**
   * GET /v1/organizations/rate_limits: verified 2026-10-03 against
   * https://platform.claude.com/docs/en/api/organization/rate_limits/list
   */
  private async fetchRateLimits(): Promise<AnthropicRateLimit[]> {
    if (!this.hasAdminKey) return [];
    return this.listByPage<AnthropicRateLimit>(
      "/v1/organizations/rate_limits",
      {},
      { admin: true, pageSize: null },
    );
  }

  /**
   * GET /v1/organizations/workspaces/{id}/rate_limits?include_inherited=true:
   * verified 2026-10-03 against
   * https://platform.claude.com/docs/en/api/organization/workspaces/rate_limits/list
   * With `include_inherited` every group the workspace can see comes back,
   * each value marked as a workspace override or inherited from the org.
   */
  private fetchWorkspaceRateLimits(workspaceId: string): Promise<AnthropicWorkspaceRateLimit[]> {
    return this.listByPage<AnthropicWorkspaceRateLimit>(
      `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/rate_limits`,
      { include_inherited: "true" },
      { admin: true, pageSize: null },
    );
  }

  /**
   * GET /v1/organizations/workspaces/{id}/members: verified 2026-10-03
   * against https://platform.claude.com/docs/en/api/organization/workspaces/members/list
   */
  private fetchWorkspaceMembers(workspaceId: string): Promise<AnthropicWorkspaceMember[]> {
    return this.listPaginated<AnthropicWorkspaceMember>(
      `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/members`,
      {},
      { admin: true },
    );
  }

  /**
   * Members of every live workspace, joined to the organization member list
   * so each row carries an email rather than a bare user id. Archived
   * workspaces are skipped: archiving revokes everything in them.
   */
  private async listWorkspaceMembers(accountId: string): Promise<ResourceInstance[]> {
    if (!this.hasAdminKey) return [];
    const [workspaces, users] = await Promise.all([this.fetchWorkspaces(), this.fetchUsers()]);
    const usersById = new Map(users.map((u) => [u.id, u]));
    const live = workspaces.filter((w) => !w.archived_at);
    const perWorkspace = await Promise.all(
      live.map(async (w) =>
        (await this.fetchWorkspaceMembers(w.id)).map((m) =>
          this.mapWorkspaceMember(accountId, m, usersById.get(m.user_id), w),
        ),
      ),
    );
    return perWorkspace.flat();
  }

  /**
   * GET /v1/organizations/workspaces: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/workspaces/list-workspaces
   *
   * Archived workspaces are requested explicitly so the user can still see the
   * ones they retired; the Default Workspace has no ID and never appears here.
   */
  private async fetchWorkspaces(): Promise<AnthropicWorkspace[]> {
    if (!this.hasAdminKey) return [];
    return this.listPaginated<AnthropicWorkspace>(
      "/v1/organizations/workspaces",
      { include_archived: "true" },
      { admin: true },
    );
  }

  /**
   * GET /v1/organizations/users: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/users/list-users
   */
  private async fetchUsers(): Promise<AnthropicUser[]> {
    if (!this.hasAdminKey) return [];
    return this.listPaginated<AnthropicUser>("/v1/organizations/users", {}, { admin: true });
  }

  /**
   * GET /v1/organizations/invites: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/invites/list-invites
   */
  private async fetchInvites(): Promise<AnthropicInvite[]> {
    if (!this.hasAdminKey) return [];
    return this.listPaginated<AnthropicInvite>("/v1/organizations/invites", {}, { admin: true });
  }

  /**
   * GET /v1/organizations/api_keys: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/apikeys/list-api-keys
   */
  private async fetchApiKeys(): Promise<AnthropicApiKey[]> {
    if (!this.hasAdminKey) return [];
    return this.listPaginated<AnthropicApiKey>("/v1/organizations/api_keys", {}, { admin: true });
  }

  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const externalId = externalIdOf(resourceId);

      // Single-object GETs exist for batches and files and are much cheaper than
      // re-listing, especially while a batch is still counting up.
      if (typeId === "message-batch") {
        const batch = await this.fetch<AnthropicMessageBatch>(
          `/v1/messages/batches/${encodeURIComponent(externalId)}`,
        );
        return this.mapBatch(accountId, batch);
      }
      if (typeId === "file") {
        const file = await this.fetch<AnthropicFile>(`/v1/files/${encodeURIComponent(externalId)}`);
        return this.mapFile(accountId, file);
      }
      if (typeId === "skill") {
        // GET /v1/skills/{id}: https://platform.claude.com/docs/en/api/skills/retrieve
        const skill = await this.fetch<AnthropicSkill>(
          `/v1/skills/${encodeURIComponent(externalId)}`,
        );
        return this.mapSkill(accountId, skill);
      }
      if (typeId === "workspace-member") {
        // GET /v1/organizations/workspaces/{ws}/members/{user}: verified
        // 2026-10-03 against
        // https://platform.claude.com/docs/en/api/organization/workspaces/members/retrieve
        const [workspaceId, userId] = splitMemberId(externalId);
        const [member, user, workspace] = await Promise.all([
          this.fetch<AnthropicWorkspaceMember>(
            `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
            undefined,
            { admin: true },
          ),
          this.fetch<AnthropicUser>(
            `/v1/organizations/users/${encodeURIComponent(userId)}`,
            undefined,
            { admin: true },
          ).catch(undefinedIfGoneOrRefused),
          this.fetch<AnthropicWorkspace>(
            `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}`,
            undefined,
            { admin: true },
          ).catch(undefinedIfGoneOrRefused),
        ]);
        return this.mapWorkspaceMember(accountId, member, user, workspace);
      }

      const all = await runPluginEffect(this.listResources(typeId, accountId));
      const found = all.find((r) => r.id === resourceId);
      if (!found) throw new Error(`Anthropic plugin: resource ${typeId}/${resourceId} not found`);
      return found;
    });
  }

  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<string> {
    return attempt(async () => {
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const direct = resource.resolvedOutputs[outputKey];
      if (direct !== undefined) return direct;
      throw new Error(
        `Anthropic plugin: cannot resolve output "${outputKey}" for type "${typeId}"`,
      );
    });
  }

  // ---- Mutations -----------------------------------------------------------

  getCreateConfig(typeId: string, parentResourceId?: string): PluginEffect<CreateResourceConfig> {
    return attempt(async () => {
      if (typeId === "workspace") {
        return {
          fields: [
            {
              key: "name",
              label: "Workspace Name",
              kind: "text",
              required: true,
              placeholder: "Production",
              description:
                "Shown in the Console workspace switcher. Up to 40 characters, and up to 100 workspaces per organization; archived ones don't count.",
            },
            {
              key: "displayColor",
              label: "Display Color",
              kind: "text",
              required: false,
              placeholder: "#6C5BB9",
              description:
                "Hex colour for the workspace in the Console. Leave blank for the default.",
            },
            {
              key: "allowedInferenceGeos",
              label: "Allowed Inference Geos",
              kind: "select",
              required: false,
              options: ALLOWED_GEO_OPTIONS,
              defaultValue: "unrestricted",
              description: "Where requests from this workspace are allowed to run.",
            },
            {
              key: "defaultInferenceGeo",
              label: "Default Inference Geo",
              kind: "select",
              required: false,
              options: INFERENCE_GEOS.map((g) => ({ id: g, label: g })),
              defaultValue: "global",
              description:
                "Used when a request omits inference_geo. Must be one of the allowed geos. Data is stored in the us workspace geo, which cannot be changed later.",
            },
          ],
        };
      }
      if (typeId === "workspace-member") {
        const [workspaces, users] = await Promise.all([this.fetchWorkspaces(), this.fetchUsers()]);
        const parentWorkspace = parentResourceId ? externalIdOf(parentResourceId) : "";
        const fields: CreateResourceConfig["fields"] = [];
        if (parentWorkspace) {
          fields.push({
            key: "workspaceId",
            label: "Workspace",
            kind: "text",
            required: true,
            hidden: true,
            defaultValue: parentWorkspace,
          });
        } else {
          fields.push({
            key: "workspaceId",
            label: "Workspace",
            kind: "select",
            required: true,
            options: workspaces
              .filter((w) => !w.archived_at)
              .map((w) => ({ id: w.id, label: str(w.name) || w.id, description: w.id })),
            description:
              "The Default Workspace has no id and cannot be managed here: every organization member can already use it.",
          });
        }
        fields.push(
          {
            key: "userId",
            label: "Member",
            kind: "select",
            required: true,
            options: users.map((u) => ({
              id: u.id,
              label: str(u.name) || str(u.email) || u.id,
              description: [str(u.email), str(u.role)].filter(Boolean).join(" · "),
            })),
            description:
              "Only existing organization members can be added. Invite new people first.",
          },
          {
            key: "workspaceRole",
            label: "Workspace Role",
            kind: "select",
            required: true,
            options: WORKSPACE_ROLES,
            defaultValue: "workspace_developer",
            description:
              "Workspace Billing cannot be assigned when adding a member; set it afterwards by editing the membership.",
          },
        );
        return { fields };
      }
      if (typeId === "invite") {
        return {
          fields: [
            {
              key: "email",
              label: "Email",
              kind: "text",
              required: true,
              placeholder: "teammate@example.com",
            },
            {
              key: "role",
              label: "Role",
              kind: "select",
              required: true,
              options: ASSIGNABLE_ROLES,
              defaultValue: "user",
              description:
                "The admin role cannot be assigned through the API. On seat-based plans the invite consumes a seat from the lowest tier with availability and fails when none is free.",
            },
          ],
        };
      }
      if (typeId === "api-key") {
        throw new Error(
          "Anthropic plugin: API keys cannot be created through the API. Create them in the Claude Console under Settings → API keys.",
        );
      }
      throw new Error(`Anthropic plugin: no create config for type "${typeId}"`);
    });
  }

  createResource(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      if (typeId === "workspace") {
        // POST /v1/organizations/workspaces: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/manage-claude/workspaces
        const name = fields["name"]?.trim();
        if (!name) throw new Error("Workspace name is required");
        const body: Record<string, unknown> = { name };
        const color = fields["displayColor"]?.trim();
        if (color) body["display_color"] = color;
        const residency = this.residencyBody(fields);
        if (residency) body["data_residency"] = residency;
        const created = await this.fetch<AnthropicWorkspace>(
          "/v1/organizations/workspaces",
          { method: "POST", body: JSON.stringify(body) },
          { admin: true },
        );
        return this.mapWorkspace(accountId, created);
      }
      if (typeId === "workspace-member") {
        // POST /v1/organizations/workspaces/{id}/members: verified 2026-10-03
        // against https://platform.claude.com/docs/en/api/organization/workspaces/members/add
        const workspaceId = fields["workspaceId"]?.trim();
        const userId = fields["userId"]?.trim();
        const workspaceRole = fields["workspaceRole"] || "workspace_developer";
        if (!workspaceId || !userId) throw new Error("Pick a workspace and a member");
        if (workspaceRole === "workspace_billing") {
          throw new Error(
            "Anthropic plugin: workspace_billing cannot be assigned when adding a member. Add them with another role, then edit the membership.",
          );
        }
        const created = await this.fetch<AnthropicWorkspaceMember>(
          `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/members`,
          {
            method: "POST",
            body: JSON.stringify({ user_id: userId, workspace_role: workspaceRole }),
          },
          { admin: true },
        );
        return this.mapWorkspaceMember(accountId, created);
      }
      if (typeId === "invite") {
        // POST /v1/organizations/invites: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/api/admin-api/invites/create-invite
        const email = fields["email"]?.trim();
        const role = fields["role"] ?? "user";
        if (!email) throw new Error("Invite email is required");
        const created = await this.fetch<AnthropicInvite>(
          "/v1/organizations/invites",
          { method: "POST", body: JSON.stringify({ email, role }) },
          { admin: true },
        );
        return this.mapInvite(accountId, created);
      }
      throw new Error(`Anthropic plugin: createResource not supported for type "${typeId}"`);
    });
  }

  updateResource(
    typeId: string,
    resourceId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const externalId = externalIdOf(resourceId);

      if (typeId === "workspace") {
        // POST /v1/organizations/workspaces/{id}: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/api/admin-api/workspaces/update-workspace
        const body: Record<string, unknown> = {};
        if (fields["name"] !== undefined) body["name"] = fields["name"];
        const color = fields["displayColor"]?.trim();
        if (color) body["display_color"] = color;
        if (fields["tags"] !== undefined) body["tags"] = parseTags(fields["tags"]);
        const residency = this.residencyBody(fields);
        if (residency) body["data_residency"] = residency;
        const updated = await this.fetch<AnthropicWorkspace>(
          `/v1/organizations/workspaces/${encodeURIComponent(externalId)}`,
          { method: "POST", body: JSON.stringify(body) },
          { admin: true },
        );
        return this.mapWorkspace(accountId, updated);
      }

      if (typeId === "workspace-member") {
        // POST /v1/organizations/workspaces/{ws}/members/{user}: verified
        // 2026-10-03 against
        // https://platform.claude.com/docs/en/api/organization/workspaces/members/update
        const workspaceRole = fields["workspaceRole"];
        if (!workspaceRole) {
          throw new Error(
            "Anthropic plugin: workspace role is the only editable field on a member",
          );
        }
        const [workspaceId, userId] = splitMemberId(externalId);
        const updated = await this.fetch<AnthropicWorkspaceMember>(
          `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
          { method: "POST", body: JSON.stringify({ workspace_role: workspaceRole }) },
          { admin: true },
        );
        return this.mapWorkspaceMember(accountId, updated);
      }

      if (typeId === "organization-user") {
        // POST /v1/organizations/users/{id}: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/api/admin-api/users/update-user
        const role = fields["role"];
        if (!role) throw new Error("Anthropic plugin: role is the only editable field on a member");
        const updated = await this.fetch<AnthropicUser>(
          `/v1/organizations/users/${encodeURIComponent(externalId)}`,
          { method: "POST", body: JSON.stringify({ role }) },
          { admin: true },
        );
        return this.mapUser(accountId, updated);
      }

      if (typeId === "api-key") {
        // POST /v1/organizations/api_keys/{id}: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/api/admin-api/apikeys/update-api-key
        //
        // This is also how a key is *revoked*: there is no DELETE endpoint, so
        // "delete" is `{"status":"inactive"}`.
        const body: Record<string, unknown> = {};
        if (fields["name"] !== undefined) body["name"] = fields["name"];
        if (fields["status"] !== undefined) {
          const status = fields["status"];
          if (status === "expired") {
            throw new Error(
              'Anthropic plugin: "expired" is a state the API reports, not one you can set. Use active, inactive or archived.',
            );
          }
          body["status"] = status;
        }
        const updated = await this.fetch<AnthropicApiKey>(
          `/v1/organizations/api_keys/${encodeURIComponent(externalId)}`,
          { method: "POST", body: JSON.stringify(body) },
          { admin: true },
        );
        return this.mapApiKey(accountId, updated);
      }

      throw new Error(`Anthropic plugin: updateResource not supported for type "${typeId}"`);
    });
  }

  /**
   * `data_residency` for a workspace create/update, or undefined when the
   * form left both geo fields untouched. `workspace_geo` is never sent: "us"
   * is its only value and it is immutable after creation.
   */
  private residencyBody(fields: Record<string, string>): Record<string, unknown> | undefined {
    const allowedRaw = fields["allowedInferenceGeos"];
    const defaultGeo = fields["defaultInferenceGeo"]?.trim();
    if (allowedRaw === undefined && !defaultGeo) return undefined;
    const residency: Record<string, unknown> = {};
    if (allowedRaw !== undefined) {
      const allowed = parseAllowedGeos(allowedRaw);
      if (defaultGeo && Array.isArray(allowed) && !allowed.includes(defaultGeo)) {
        throw new Error(
          `Anthropic plugin: the default inference geo "${defaultGeo}" must be one of the allowed geos (${allowed.join(", ")}).`,
        );
      }
      residency["allowed_inference_geos"] = allowed;
    }
    if (defaultGeo) residency["default_inference_geo"] = defaultGeo;
    return residency;
  }

  deleteResource(typeId: string, resourceId: string, _accountId: string): PluginEffect<void> {
    return attempt(async () => {
      const externalId = externalIdOf(resourceId);

      switch (typeId) {
        case "message-batch":
          // DELETE /v1/messages/batches/{id}, only allowed once processing has
          // ended; cancel an in-progress batch first.
          // https://platform.claude.com/docs/en/api/deleting-message-batches
          await this.fetch<unknown>(`/v1/messages/batches/${encodeURIComponent(externalId)}`, {
            method: "DELETE",
          });
          return;
        case "file":
          // DELETE /v1/files/{id}
          // https://platform.claude.com/docs/en/api/files/delete
          await this.fetch<unknown>(`/v1/files/${encodeURIComponent(externalId)}`, {
            method: "DELETE",
          });
          return;
        case "skill":
          // DELETE /v1/skills/{id}: without the beta header this removes the
          // Skill and every version in one call. Anthropic-published Skills are
          // read-only and the API refuses them.
          // https://platform.claude.com/docs/en/api/skills/delete
          await this.fetch<unknown>(`/v1/skills/${encodeURIComponent(externalId)}`, {
            method: "DELETE",
          });
          return;
        case "workspace-member": {
          // DELETE /v1/organizations/workspaces/{ws}/members/{user}
          // https://platform.claude.com/docs/en/api/organization/workspaces/members/remove
          const [workspaceId, userId] = splitMemberId(externalId);
          await this.fetch<unknown>(
            `/v1/organizations/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
            { method: "DELETE" },
            { admin: true },
          );
          return;
        }
        case "organization-user":
          // DELETE /v1/organizations/users/{id}. Members holding the admin,
          // owner or primary_owner role cannot be removed through the API.
          await this.fetch<unknown>(
            `/v1/organizations/users/${encodeURIComponent(externalId)}`,
            { method: "DELETE" },
            { admin: true },
          );
          return;
        case "invite":
          // DELETE /v1/organizations/invites/{id}
          await this.fetch<unknown>(
            `/v1/organizations/invites/${encodeURIComponent(externalId)}`,
            { method: "DELETE" },
            { admin: true },
          );
          return;
        case "api-key":
          throw new Error(
            'Anthropic plugin: API keys cannot be deleted through the API. Use the "Deactivate key" action instead, which revokes the key.',
          );
        case "workspace":
          throw new Error(
            'Anthropic plugin: workspaces cannot be deleted. Use the "Archive workspace" action. Archiving is irreversible and revokes every API key in the workspace.',
          );
        default:
          throw new Error(`Anthropic plugin: deleteResource not supported for type "${typeId}"`);
      }
    });
  }

  invokeAction(
    typeId: string,
    resourceId: string,
    actionId: string,
    _accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      const externalId = externalIdOf(resourceId);

      if (typeId === "message-batch" && actionId === "cancel-batch") {
        // POST /v1/messages/batches/{id}/cancel: verified 2026-07-28 against
        // https://platform.claude.com/docs/en/api/canceling-message-batches
        await this.fetch<unknown>(`/v1/messages/batches/${encodeURIComponent(externalId)}/cancel`, {
          method: "POST",
        });
        return;
      }

      if (typeId === "workspace" && actionId === "archive-workspace") {
        // POST /v1/organizations/workspaces/{id}/archive: verified 2026-07-28
        // against https://platform.claude.com/docs/en/api/admin-api/workspaces/archive-workspace
        //
        // "Archiving a workspace immediately revokes all API keys in that
        // workspace. This action cannot be undone." There is no unarchive.
        await this.fetch<unknown>(
          `/v1/organizations/workspaces/${encodeURIComponent(externalId)}/archive`,
          { method: "POST" },
          { admin: true },
        );
        return;
      }

      if (typeId === "api-key" && (actionId === "deactivate-key" || actionId === "activate-key")) {
        const status = actionId === "deactivate-key" ? "inactive" : "active";
        await this.fetch<unknown>(
          `/v1/organizations/api_keys/${encodeURIComponent(externalId)}`,
          { method: "POST", body: JSON.stringify({ status }) },
          { admin: true },
        );
        return;
      }

      throw new Error(`Anthropic plugin: unknown action "${actionId}" for type "${typeId}"`);
    });
  }

  // ---- Metrics and cost ----------------------------------------------------

  /**
   * GET /v1/organizations/usage_report/messages: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/usage-cost/get-messages-usage-report
   *
   * Scoped per resource: a model row filters on `models[]`, a workspace row on
   * `workspace_ids[]`, an API key on `api_key_ids[]` and an organization
   * member on `account_ids[]`. Members and API keys additionally get their
   * Claude Code activity (see `fetchClaudeCodeSeries`), and workspaces their
   * daily cost (see `fetchWorkspaceCostSeries`). Admin-key only, so this returns an
   * empty chart rather than an error when the account has no Admin key.
   */
  fetchMetricSeries(
    resourceTypeId: string,
    resourceId: string,
    _accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]> {
    return attempt(async () => {
      if (!this.hasAdminKey) return [];

      const externalId = externalIdOf(resourceId);
      const filter = new URLSearchParams();
      if (resourceTypeId === "model") filter.append("models[]", externalId);
      else if (resourceTypeId === "workspace") filter.append("workspace_ids[]", externalId);
      else if (resourceTypeId === "api-key") filter.append("api_key_ids[]", externalId);
      else if (resourceTypeId === "organization-user") filter.append("account_ids[]", externalId);
      else return [];

      const endMs = timeRange?.endMs ?? Date.now();
      const startMs = timeRange?.startMs ?? endMs - 7 * 24 * 60 * 60 * 1000;

      const tokenSeries = await this.fetchTokenSeries(filter, startMs, endMs);

      if (resourceTypeId === "workspace") {
        return [await this.fetchWorkspaceCostSeries(externalId, startMs, endMs), ...tokenSeries];
      }

      if (resourceTypeId === "api-key") {
        // Claude Code run on an API key reports as an `api_actor` carrying the
        // key's *name*, not its id, so the key is read back for its name.
        const key = await this.fetch<AnthropicApiKey>(
          `/v1/organizations/api_keys/${encodeURIComponent(externalId)}`,
          undefined,
          { admin: true },
        );
        const name = str(key?.name);
        if (!name) return tokenSeries;
        return [
          ...tokenSeries,
          ...(await this.fetchClaudeCodeSeries(
            (actor) => actor?.type === "api_actor" && str(actor.api_key_name) === name,
            startMs,
            endMs,
          )),
        ];
      }

      if (resourceTypeId !== "organization-user") return tokenSeries;

      const user = await this.fetch<AnthropicUser>(
        `/v1/organizations/users/${encodeURIComponent(externalId)}`,
        undefined,
        { admin: true },
      );
      const email = str(user.email).toLowerCase();
      if (!email) return tokenSeries;
      return [
        ...tokenSeries,
        ...(await this.fetchClaudeCodeSeries(
          (actor) => str(actor?.email_address).toLowerCase() === email,
          startMs,
          endMs,
        )),
      ];
    });
  }

  /**
   * Daily spend for one workspace, from GET /v1/organizations/cost_report
   * grouped by `workspace_id`: verified 2026-10-03 against
   * https://platform.claude.com/docs/en/api/admin-api/usage-cost/get-cost-report
   *
   * The report has no workspace filter, so every workspace's rows come back
   * and this one's are picked out. Daily buckets only (limit 31 per page),
   * amounts in cents, and the current day is never complete.
   */
  private async fetchWorkspaceCostSeries(
    workspaceId: string,
    startMs: number,
    endMs: number,
  ): Promise<MetricSeries> {
    const dayMs = 24 * 60 * 60 * 1000;
    const firstDay = Math.floor(startMs / dayMs) * dayMs;
    // `ending_at` must not be in the future (see fetchCostData), so stop at
    // the start of today.
    const lastDay = Math.min(
      Math.ceil(endMs / dayMs) * dayMs,
      Math.floor(Date.now() / dayMs) * dayMs,
    );
    if (firstDay >= lastDay) return { label: "Cost", unit: "USD", points: [] };

    const base = new URLSearchParams({
      starting_at: new Date(firstDay).toISOString(),
      ending_at: new Date(lastDay).toISOString(),
      bucket_width: "1d",
      limit: "31",
    });
    base.append("group_by[]", "workspace_id");

    const points: MetricSeriesPoint[] = [];
    let page: string | undefined;
    for (let i = 0; i < 5; i++) {
      const query = new URLSearchParams(base);
      if (page) query.set("page", page);
      const body = await this.fetch<CostReport>(
        `/v1/organizations/cost_report?${query.toString()}`,
        undefined,
        { admin: true },
      );
      for (const bucket of body.data ?? []) {
        const timestamp = Date.parse(str(bucket.starting_at));
        if (!Number.isFinite(timestamp)) continue;
        let cents = 0;
        for (const result of bucket.results ?? []) {
          if (str(result.workspace_id) !== workspaceId) continue;
          const amount = Number(result.amount);
          if (Number.isFinite(amount)) cents += amount;
        }
        points.push({ timestamp, value: Math.round(cents) / 100 });
      }
      if (!body.has_more || !body.next_page) break;
      page = body.next_page;
    }
    return { label: "Cost", unit: "USD", points };
  }

  private async fetchTokenSeries(
    filter: URLSearchParams,
    startMs: number,
    endMs: number,
  ): Promise<MetricSeries[]> {
    // bucket_width caps: 1d → 31 buckets, 1h → 168, 1m → 1440. Pick the
    // finest granularity the requested window fits into.
    const spanMs = Math.max(endMs - startMs, 60_000);
    const useHourly = spanMs <= 7 * 24 * 60 * 60 * 1000;
    filter.set("bucket_width", useHourly ? "1h" : "1d");
    filter.set("limit", useHourly ? "168" : "31");
    filter.set("starting_at", new Date(startMs).toISOString());
    filter.set("ending_at", new Date(endMs).toISOString());

    const buckets: UsageBucket[] = [];
    let page: string | undefined;
    for (let i = 0; i < 5; i++) {
      const query = new URLSearchParams(filter);
      if (page) query.set("page", page);
      const body = await this.fetch<UsageReport>(
        `/v1/organizations/usage_report/messages?${query.toString()}`,
        undefined,
        { admin: true },
      );
      buckets.push(...(body.data ?? []));
      if (!body.has_more || !body.next_page) break;
      page = body.next_page;
    }

    const inputPoints: MetricSeriesPoint[] = [];
    const outputPoints: MetricSeriesPoint[] = [];
    const cacheReadPoints: MetricSeriesPoint[] = [];
    const cacheWritePoints: MetricSeriesPoint[] = [];
    const webSearchPoints: MetricSeriesPoint[] = [];

    for (const bucket of buckets) {
      const timestamp = Date.parse(str(bucket.starting_at));
      if (!Number.isFinite(timestamp)) continue;
      let input = 0;
      let output = 0;
      let cacheRead = 0;
      let cacheWrite = 0;
      let webSearch = 0;
      for (const result of bucket.results ?? []) {
        input += num(result.uncached_input_tokens);
        output += num(result.output_tokens);
        cacheRead += num(result.cache_read_input_tokens);
        cacheWrite +=
          num(result.cache_creation?.ephemeral_1h_input_tokens) +
          num(result.cache_creation?.ephemeral_5m_input_tokens);
        webSearch += num(result.server_tool_use?.web_search_requests);
      }
      inputPoints.push({ timestamp, value: input });
      outputPoints.push({ timestamp, value: output });
      cacheReadPoints.push({ timestamp, value: cacheRead });
      cacheWritePoints.push({ timestamp, value: cacheWrite });
      webSearchPoints.push({ timestamp, value: webSearch });
    }

    return [
      { label: "Input tokens (uncached)", unit: "tokens", points: inputPoints },
      { label: "Output tokens", unit: "tokens", points: outputPoints },
      { label: "Cache read tokens", unit: "tokens", points: cacheReadPoints },
      { label: "Cache write tokens", unit: "tokens", points: cacheWritePoints },
      { label: "Web search requests", unit: "requests", points: webSearchPoints },
    ];
  }

  /**
   * GET /v1/organizations/usage_report/claude_code: verified 2026-10-03
   * against https://platform.claude.com/docs/en/manage-claude/claude-code-analytics-api
   *
   * The report is one UTC day per request (`starting_at=YYYY-MM-DD`), one
   * record per actor, so the actor's rows are picked out client-side: a
   * member's by email address (`user_actor`), a key's by its name
   * (`api_actor.api_key_name`).
   * Usage through Bedrock, Vertex or Foundry is not included, and the
   * newest hour is withheld for consistency.
   */
  private async fetchClaudeCodeSeries(
    matches: (actor: ClaudeCodeRecord["actor"]) => boolean,
    startMs: number,
    endMs: number,
  ): Promise<MetricSeries[]> {
    const dayMs = 24 * 60 * 60 * 1000;
    const lastDay = Math.floor(endMs / dayMs) * dayMs;
    const firstDay = Math.max(
      Math.floor(startMs / dayMs) * dayMs,
      lastDay - (MAX_CLAUDE_CODE_DAYS - 1) * dayMs,
    );
    const days: number[] = [];
    for (let day = firstDay; day <= lastDay; day += dayMs) days.push(day);

    const perDay = await Promise.all(
      days.map(async (day) => {
        const date = new Date(day).toISOString().slice(0, 10);
        const totals = {
          sessions: 0,
          added: 0,
          removed: 0,
          commits: 0,
          prs: 0,
          accepted: 0,
          rejected: 0,
          cost: 0,
        };
        let page: string | undefined;
        for (let i = 0; i < 5; i++) {
          const query = new URLSearchParams({ starting_at: date, limit: "1000" });
          if (page) query.set("page", page);
          const body = await this.fetch<ClaudeCodeReport>(
            `/v1/organizations/usage_report/claude_code?${query.toString()}`,
            undefined,
            { admin: true },
          );
          for (const record of body.data ?? []) {
            if (!matches(record.actor)) continue;
            const core = record.core_metrics ?? {};
            totals.sessions += num(core.num_sessions);
            totals.added += num(core.lines_of_code?.added);
            totals.removed += num(core.lines_of_code?.removed);
            totals.commits += num(core.commits_by_claude_code);
            totals.prs += num(core.pull_requests_by_claude_code);
            for (const tool of Object.values(record.tool_actions ?? {})) {
              totals.accepted += num(tool?.accepted);
              totals.rejected += num(tool?.rejected);
            }
            for (const model of record.model_breakdown ?? []) {
              // Estimated cost is in cents USD, like the cost report.
              totals.cost += num(model.estimated_cost?.amount) / 100;
            }
          }
          if (!body.has_more || !body.next_page) break;
          page = body.next_page;
        }
        return { timestamp: day, ...totals };
      }),
    );

    const series = (label: string, unit: string, pick: (d: (typeof perDay)[number]) => number) => ({
      label,
      unit,
      points: perDay.map((d) => ({ timestamp: d.timestamp, value: pick(d) })),
    });
    return [
      series("Claude Code sessions", "sessions", (d) => d.sessions),
      series("Claude Code lines added", "lines", (d) => d.added),
      series("Claude Code lines removed", "lines", (d) => d.removed),
      series("Claude Code commits", "commits", (d) => d.commits),
      series("Claude Code pull requests", "PRs", (d) => d.prs),
      series("Claude Code edit acceptance", "%", (d) =>
        d.accepted + d.rejected > 0
          ? Math.round((d.accepted / (d.accepted + d.rejected)) * 1000) / 10
          : 0,
      ),
      series("Claude Code estimated cost", "USD", (d) => Math.round(d.cost * 100) / 100),
    ];
  }

  /**
   * A member's Logs tab: their entries in the Compliance API Activity Feed,
   * GET /v1/compliance/activities, verified 2026-10-03 against
   * https://platform.claude.com/docs/en/manage-claude/compliance-activity-feed
   *
   * An Admin API key reaches the feed only when the Compliance API was
   * enabled (Console → Settings → Security) before the key was created, and
   * recording is not retroactive. `actor_ids[]` accepts `user_…` ids only,
   * which is why members are the one type with a Logs tab. Newest first, so
   * the page is reversed into reading order.
   */
  getLogs(
    typeId: string,
    resourceId: string,
    _accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult> {
    return attempt(async () => {
      if (typeId !== "organization-user") {
        throw new Error(`Anthropic plugin: no logs for type "${typeId}"`);
      }
      const container = "activity";
      const wrap = (lines: string[]) => ({
        text: lines.map((line) => `${line}\n`).join(""),
        containers: [container],
        activeContainer: container,
      });
      if (!this.hasAdminKey) return wrap([ADMIN_KEY_HINT]);

      const query = new URLSearchParams({
        limit: String(Math.min(Math.max(params.tailLines ?? 100, 1), 1000)),
      });
      query.append("actor_ids[]", externalIdOf(resourceId));

      let body: AnthropicPage<ComplianceActivity>;
      try {
        body = await this.fetch<AnthropicPage<ComplianceActivity>>(
          `/v1/compliance/activities?${query.toString()}`,
          undefined,
          { admin: true },
        );
      } catch (error) {
        if (error instanceof Error && / 403 /.test(error.message)) {
          return wrap([
            "The Activity Feed is not available to this Admin API key. Turn on the Compliance API in Claude Console → Settings → Security, then create a new Admin API key: keys made before the Compliance API was enabled never gain access to the feed.",
          ]);
        }
        throw error;
      }

      const lines = (body.data ?? []).reverse().map(formatActivity);
      return wrap(lines.length > 0 ? lines : ["No activity recorded for this member."]);
    });
  }

  /**
   * GET /v1/organizations/cost_report: verified 2026-07-28 against
   * https://platform.claude.com/docs/en/api/admin-api/usage-cost/get-cost-report
   *
   * Two things the docs are easy to misread:
   *   1. `bucket_width` accepts **only** `1d` here: there is no hourly cost.
   *   2. `amount` is a decimal string in the currency's *lowest units*, i.e.
   *      **cents**: `"123.45"` in USD means $1.2345, not $123.45. We divide by
   *      100 on the way into `CostRow.amount`.
   *
   * Priority Tier spend is excluded from this report by Anthropic, so totals
   * here can be lower than the invoice for organizations on Priority Tier.
   */
  fetchCostData(_accountId: string, range: CostFetchRange): PluginEffect<CostRow[]> {
    return attempt(async () => {
      if (!this.hasAdminKey) {
        throw new CostSetupError(
          "Anthropic cost reporting needs an Admin API key (sk-ant-admin…). Add one to this account; a standard API key returns 401.",
          { label: "Create an Admin API key", url: ADMIN_KEY_DOCS },
        );
      }

      // `ending_at` is exclusive (buckets that *end before* this timestamp).
      // Anthropic rejects a future `ending_at` with 400 "Invalid date range:
      // ending date must be after starting date": their own cookbook always
      // ends at start-of-today UTC so only completed days are requested. Cap
      // here so a host window that includes "today" (monthChunks does) still
      // works; a today-only chunk becomes an empty range and we skip the call.
      // https://github.com/anthropics/anthropic-cookbook/blob/main/observability/usage_cost_api.ipynb
      const today = new Date().toISOString().slice(0, 10);
      const exclusiveEnd = addDays(range.toDate, 1);
      const endingDay = exclusiveEnd > today ? today : exclusiveEnd;
      if (range.fromDate >= endingDay) {
        return [];
      }

      const base = new URLSearchParams();
      base.set("starting_at", `${range.fromDate}T00:00:00Z`);
      base.set("ending_at", `${endingDay}T00:00:00Z`);
      base.set("bucket_width", "1d");
      base.set("limit", "31");
      base.append("group_by[]", "description");
      base.append("group_by[]", "workspace_id");

      const buckets = await this.fetchCostBuckets(base);

      const rows: CostRow[] = [];
      for (const bucket of buckets) {
        const date = str(bucket.starting_at).slice(0, 10);
        if (date.length !== 10) continue;
        // Documented as always present, and empty on a day with no costs.
        const results = requireListPage(bucket.results, { ...COST_REPORT, key: "results" });
        for (const result of results) {
          const cents = Number(result.amount);
          if (!Number.isFinite(cents)) continue;
          rows.push({
            date,
            service: str(result.description) || str(result.cost_type) || "Claude API usage",
            resourceId: str(result.workspace_id) || "default-workspace",
            currency: str(result.currency) || "USD",
            // Lowest currency units → major units.
            amount: cents / 100,
            // Normalized AI dimensions: the report names the model and token
            // type for token costs (grouped by description), which is what lets
            // request logs be reconciled against this bill per model and type.
            tags: aiCostTags({
              provider: "anthropic",
              model: result.cost_type === "tokens" ? str(result.model) : undefined,
              tokenType:
                result.cost_type === "tokens" ? anthropicTokenType(result.token_type) : undefined,
            }),
          });
        }
      }

      return rows;
    });
  }

  /** Every page of the cost report, or a throw: a partial report would read as lower spend. */
  private async fetchCostBuckets(base: URLSearchParams): Promise<CostBucket[]> {
    const buckets: CostBucket[] = [];
    let page: string | undefined;
    for (let i = 0; i < MAX_LIST_PAGES; i++) {
      const query = new URLSearchParams(base);
      if (page) query.set("page", page);
      const body = await this.fetch<CostReport>(
        `${COST_REPORT.path}?${query.toString()}`,
        undefined,
        { admin: true },
      );
      const rows = requireListPage(body?.data, { ...COST_REPORT, key: "data" });
      buckets.push(...rows);
      if (!body.has_more) return buckets;
      if (!body.next_page) {
        throw new ListPageError({
          ...COST_REPORT,
          key: "data",
          found: rows,
          saysMoreWith: "no cursor",
        });
      }
      page = body.next_page;
    }
    throw new ListTruncatedError({
      ...COST_REPORT,
      items: buckets.length,
      maxPages: MAX_LIST_PAGES,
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
      const fields = resource.fields;

      switch (resourceTypeId) {
        case "model":
          return [
            { label: "Context", value: `${num(fields["maxInputTokens"]).toLocaleString()} tok` },
            { label: "Max output", value: `${num(fields["maxTokens"]).toLocaleString()} tok` },
            { label: "Vision", value: fields["vision"] ? "Yes" : "No" },
          ];
        case "message-batch": {
          const status = str(fields["processingStatus"]);
          return [
            {
              label: "Status",
              value: status,
              variant: status === "ended" ? "status-healthy" : "default",
            },
            { label: "Succeeded", value: String(num(fields["succeeded"])) },
            {
              label: "Errored",
              value: String(num(fields["errored"])),
              variant: num(fields["errored"]) > 0 ? "status-error" : "default",
            },
          ];
        }
        case "file":
          return [
            { label: "Size", value: formatBytes(num(fields["sizeBytes"])) },
            { label: "Type", value: str(fields["mimeType"]) || "unknown" },
          ];
        case "workspace":
          return [
            {
              label: "State",
              value: fields["archivedAt"] ? "Archived" : "Active",
              variant: fields["archivedAt"] ? "status-degraded" : "status-healthy",
            },
            { label: "Created", value: str(fields["createdAt"]).slice(0, 10) },
          ];
        case "organization-user":
          return [
            { label: "Role", value: str(fields["role"]) },
            { label: "Joined", value: str(fields["addedAt"]).slice(0, 10) },
          ];
        case "invite": {
          const status = str(fields["status"]);
          return [
            {
              label: "Status",
              value: status,
              variant: status === "pending" ? "default" : "status-degraded",
            },
            { label: "Expires", value: str(fields["expiresAt"]).slice(0, 10) },
          ];
        }
        case "api-key": {
          const status = str(fields["status"]);
          return [
            {
              label: "Status",
              value: status,
              variant: status === "active" ? "status-healthy" : "status-degraded",
            },
            { label: "Hint", value: str(fields["partialKeyHint"]) || "—" },
          ];
        }
        case "workspace-member":
          return [
            { label: "Role", value: workspaceRoleLabel(str(fields["workspaceRole"])) },
            {
              label: "Workspace",
              value: str(fields["workspaceName"]) || str(fields["workspaceId"]),
            },
          ];
        case "rate-limit":
          return [
            ...(num(fields["requestsPerMinute"])
              ? [
                  {
                    label: "Requests / min",
                    value: num(fields["requestsPerMinute"]).toLocaleString(),
                  },
                ]
              : []),
            ...(num(fields["inputTokensPerMinute"])
              ? [
                  {
                    label: "Input tok / min",
                    value: num(fields["inputTokensPerMinute"]).toLocaleString(),
                  },
                ]
              : []),
            ...(num(fields["outputTokensPerMinute"])
              ? [
                  {
                    label: "Output tok / min",
                    value: num(fields["outputTokensPerMinute"]).toLocaleString(),
                  },
                ]
              : []),
            { label: "Group", value: str(fields["groupType"]) },
          ];
        case "skill":
          return [
            { label: "Source", value: str(fields["source"]) },
            { label: "Updated", value: str(fields["updatedAt"]).slice(0, 10) || "—" },
          ];
        default:
          return [];
      }
    });
  }

  // ---- Mapping -------------------------------------------------------------

  private mapModel(accountId: string, model: AnthropicModel): ResourceInstance {
    const caps = model.capabilities ?? {};
    const effortLevels = (["low", "medium", "high", "max", "xhigh"] as const)
      .filter((level) => supported(caps.effort?.[level]))
      .join(", ");
    const thinkingTypes = (["adaptive", "enabled"] as const)
      .filter((type) => supported(caps.thinking?.types?.[type]))
      .join(", ");
    const createdAt = str(model.created_at) || new Date().toISOString();

    return {
      id: `${accountId}:model:${model.id}`,
      pluginId: "anthropic",
      resourceTypeId: "model",
      accountId,
      displayName: str(model.display_name) || model.id,
      externalId: model.id,
      fields: {
        modelId: model.id,
        displayName: str(model.display_name) || model.id,
        releasedAt: str(model.created_at),
        maxInputTokens: num(model.max_input_tokens),
        maxTokens: num(model.max_tokens),
        vision: supported(caps.image_input),
        pdfInput: supported(caps.pdf_input),
        batch: supported(caps.batch),
        citations: supported(caps.citations),
        codeExecution: supported(caps.code_execution),
        structuredOutputs: supported(caps.structured_outputs),
        thinking: supported(caps.thinking),
        contextManagement: supported(caps.context_management),
        thinkingTypes,
        effortLevels,
      },
      resolvedOutputs: {
        modelId: model.id,
        displayName: str(model.display_name) || model.id,
        maxInputTokens: String(num(model.max_input_tokens)),
      },
      secretStates: [],
      createdAt,
      updatedAt: createdAt,
    };
  }

  private mapBatch(accountId: string, batch: AnthropicMessageBatch): ResourceInstance {
    const counts = batch.request_counts ?? {};
    const total =
      num(counts.processing) +
      num(counts.succeeded) +
      num(counts.errored) +
      num(counts.canceled) +
      num(counts.expired);
    const createdAt = str(batch.created_at) || new Date().toISOString();

    return {
      id: `${accountId}:message-batch:${batch.id}`,
      pluginId: "anthropic",
      resourceTypeId: "message-batch",
      accountId,
      displayName: batch.id,
      externalId: batch.id,
      fields: {
        processingStatus: str(batch.processing_status) || "in_progress",
        processing: num(counts.processing),
        succeeded: num(counts.succeeded),
        errored: num(counts.errored),
        canceled: num(counts.canceled),
        expired: num(counts.expired),
        totalRequests: total,
        createdAt: str(batch.created_at),
        endedAt: str(batch.ended_at),
        expiresAt: str(batch.expires_at),
        archivedAt: str(batch.archived_at),
        cancelInitiatedAt: str(batch.cancel_initiated_at),
        resultsUrl: str(batch.results_url),
      },
      resolvedOutputs: {
        batchId: batch.id,
        resultsUrl: str(batch.results_url),
        processingStatus: str(batch.processing_status),
      },
      secretStates: [],
      createdAt,
      updatedAt: str(batch.ended_at) || createdAt,
    };
  }

  private mapFile(accountId: string, file: AnthropicFile): ResourceInstance {
    const createdAt = str(file.created_at) || new Date().toISOString();
    return {
      id: `${accountId}:file:${file.id}`,
      pluginId: "anthropic",
      resourceTypeId: "file",
      accountId,
      displayName: str(file.filename) || file.id,
      externalId: file.id,
      fields: {
        filename: str(file.filename),
        mimeType: str(file.mime_type),
        sizeBytes: num(file.size_bytes),
        createdAt: str(file.created_at),
        expiresAt: str(file.expires_at),
        downloadable: file.downloadable === true,
      },
      resolvedOutputs: { fileId: file.id, filename: str(file.filename) },
      secretStates: [],
      createdAt,
      updatedAt: createdAt,
    };
  }

  private mapWorkspace(accountId: string, workspace: AnthropicWorkspace): ResourceInstance {
    const residency = workspace.data_residency ?? {};
    const allowed = residency.allowed_inference_geos;
    const createdAt = str(workspace.created_at) || new Date().toISOString();
    const tags = workspace.tags ?? {};

    return {
      id: `${accountId}:workspace:${workspace.id}`,
      pluginId: "anthropic",
      resourceTypeId: "workspace",
      accountId,
      displayName: str(workspace.name) || workspace.id,
      externalId: workspace.id,
      fields: {
        name: str(workspace.name),
        displayColor: str(workspace.display_color),
        createdAt: str(workspace.created_at),
        archivedAt: str(workspace.archived_at),
        workspaceGeo: str(residency.workspace_geo),
        defaultInferenceGeo: str(residency.default_inference_geo),
        allowedInferenceGeos: Array.isArray(allowed) ? allowed.join(", ") : str(allowed),
        externalKeyId: str(workspace.external_key_id),
        tags: Object.entries(tags)
          .map(([k, v]) => `${k}=${v}`)
          .join(", "),
      },
      resolvedOutputs: {
        workspaceId: workspace.id,
        workspaceName: str(workspace.name) || workspace.id,
      },
      secretStates: [],
      createdAt,
      updatedAt: str(workspace.archived_at) || createdAt,
    };
  }

  private mapUser(accountId: string, user: AnthropicUser): ResourceInstance {
    const createdAt = str(user.added_at) || new Date().toISOString();
    return {
      id: `${accountId}:organization-user:${user.id}`,
      pluginId: "anthropic",
      resourceTypeId: "organization-user",
      accountId,
      displayName: str(user.name) || str(user.email) || user.id,
      externalId: user.id,
      fields: {
        email: str(user.email),
        name: str(user.name),
        role: str(user.role),
        addedAt: str(user.added_at),
      },
      resolvedOutputs: { userId: user.id, email: str(user.email) },
      secretStates: [],
      createdAt,
      updatedAt: createdAt,
    };
  }

  private mapInvite(accountId: string, invite: AnthropicInvite): ResourceInstance {
    const createdAt = str(invite.invited_at) || new Date().toISOString();
    return {
      id: `${accountId}:invite:${invite.id}`,
      pluginId: "anthropic",
      resourceTypeId: "invite",
      accountId,
      displayName: str(invite.email) || invite.id,
      externalId: invite.id,
      fields: {
        email: str(invite.email),
        role: str(invite.role),
        status: str(invite.status),
        invitedAt: str(invite.invited_at),
        expiresAt: str(invite.expires_at),
        acceptedAt: str(invite.accepted_at),
      },
      resolvedOutputs: { inviteId: invite.id, email: str(invite.email) },
      secretStates: [],
      createdAt,
      updatedAt: str(invite.accepted_at) || createdAt,
    };
  }

  private mapApiKey(accountId: string, key: AnthropicApiKey): ResourceInstance {
    const createdAt = str(key.created_at) || new Date().toISOString();
    // `scope.workspace_id` names the Default Workspace by its real id; the
    // deprecated top-level `workspace_id` is null for it.
    const scopeType = str(key.scope?.type) || (key.workspace_id ? "workspace" : "");
    const workspaceId = str(key.scope?.workspace_id) || str(key.workspace_id);
    const principalType = str(key.principal?.type);
    const principalId = str(key.principal?.user_id) || str(key.principal?.service_account_id);
    return {
      id: `${accountId}:api-key:${key.id}`,
      pluginId: "anthropic",
      resourceTypeId: "api-key",
      accountId,
      displayName: str(key.name) || key.id,
      externalId: key.id,
      // Organization-scoped keys have no workspace, so they simply have no
      // parent to hang off. The Default Workspace never appears in the
      // workspace list either, so its keys resolve to no parent row.
      ...(workspaceId ? { parentResourceId: `${accountId}:workspace:${workspaceId}` } : {}),
      fields: {
        name: str(key.name),
        status: str(key.status),
        partialKeyHint: str(key.partial_key_hint),
        workspaceId: workspaceId || (scopeType === "organization" ? "" : "Default Workspace"),
        scopeType,
        createdAt: str(key.created_at),
        expiresAt: str(key.expires_at),
        createdById: str(key.created_by?.id),
        createdByType: str(key.created_by?.type),
        principalType,
        principalId,
      },
      resolvedOutputs: {
        apiKeyId: key.id,
        keyName: str(key.name),
        status: str(key.status),
      },
      secretStates: [],
      createdAt,
      updatedAt: createdAt,
    };
  }

  private mapWorkspaceMember(
    accountId: string,
    member: AnthropicWorkspaceMember,
    user?: AnthropicUser,
    workspace?: AnthropicWorkspace,
  ): ResourceInstance {
    const externalId = `${member.workspace_id}/${member.user_id}`;
    const now = new Date().toISOString();
    const email = str(user?.email);
    return {
      id: `${accountId}:workspace-member:${externalId}`,
      pluginId: "anthropic",
      resourceTypeId: "workspace-member",
      accountId,
      displayName: str(user?.name) || email || member.user_id,
      externalId,
      parentResourceId: `${accountId}:workspace:${member.workspace_id}`,
      fields: {
        email,
        name: str(user?.name),
        userId: member.user_id,
        workspaceId: member.workspace_id,
        workspaceName: str(workspace?.name),
        workspaceRole: str(member.workspace_role),
      },
      resolvedOutputs: { userId: member.user_id, workspaceId: member.workspace_id, email },
      secretStates: [],
      createdAt: str(user?.added_at) || now,
      updatedAt: str(user?.added_at) || now,
    };
  }

  private mapRateLimit(accountId: string, entry: AnthropicRateLimit): ResourceInstance {
    const groupType = str(entry.group?.type) || str(entry.group_type);
    const groupId = str(entry.group?.id);
    const externalId = str(entry.id) || groupId || groupType;
    const groupName =
      str(entry.group?.display_name) || RATE_LIMIT_GROUP_LABELS[groupType] || groupType;
    const limits = entry.limits ?? [];
    const valueOf = (type: string) => num(limits.find((l) => l.type === type)?.value);
    const now = new Date().toISOString();
    return {
      id: `${accountId}:rate-limit:${externalId}`,
      pluginId: "anthropic",
      resourceTypeId: "rate-limit",
      accountId,
      displayName: groupName,
      externalId,
      fields: {
        groupName,
        groupType,
        groupId,
        models: (entry.models ?? []).join(", "),
        requestsPerMinute: valueOf("requests_per_minute"),
        inputTokensPerMinute: valueOf("input_tokens_per_minute"),
        outputTokensPerMinute: valueOf("output_tokens_per_minute"),
        limits: limits
          .map((l) => `${limiterLabel(str(l.type))}: ${num(l.value).toLocaleString("en-US")}`)
          .join("; "),
      },
      resolvedOutputs: { groupId, groupName },
      secretStates: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  private mapSkill(accountId: string, skill: AnthropicSkill): ResourceInstance {
    const createdAt = str(skill.created_at) || new Date().toISOString();
    return {
      id: `${accountId}:skill:${skill.id}`,
      pluginId: "anthropic",
      resourceTypeId: "skill",
      accountId,
      displayName: str(skill.display_name) || skill.id,
      externalId: skill.id,
      fields: {
        displayName: str(skill.display_name) || skill.id,
        source: str(skill.source?.type),
        latestVersionId: str(skill.latest_version_id),
        createdAt: str(skill.created_at),
        updatedAt: str(skill.updated_at),
      },
      resolvedOutputs: { skillId: skill.id, latestVersionId: str(skill.latest_version_id) },
      secretStates: [],
      createdAt,
      updatedAt: str(skill.updated_at) || createdAt,
    };
  }

  // ---- Detail enrichment ---------------------------------------------------

  /**
   * Workspaces gain their effective rate limits (overrides plus inherited
   * organization values); Skills gain their version history. Both land in
   * hidden `__…__` outputs that only `renderDetail` reads.
   */
  enrichDetail(resource: ResourceInstance): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const externalId = resource.externalId ?? externalIdOf(resource.id);
      if (resource.resourceTypeId === "workspace" && this.hasAdminKey) {
        if (resource.fields["archivedAt"]) return resource;
        const limits = await this.fetchWorkspaceRateLimits(externalId);
        return {
          ...resource,
          resolvedOutputs: { ...resource.resolvedOutputs, __rateLimits__: JSON.stringify(limits) },
        };
      }
      if (resource.resourceTypeId === "skill") {
        // GET /v1/skills/{id}/versions: newest first without the beta header.
        // https://platform.claude.com/docs/en/api/skills/versions/list
        const body = await this.fetch<AnthropicCursorPage<AnthropicSkillVersion>>(
          `/v1/skills/${encodeURIComponent(externalId)}/versions?limit=20`,
        );
        return {
          ...resource,
          resolvedOutputs: {
            ...resource.resolvedOutputs,
            __versions__: JSON.stringify(body.data ?? []),
          },
        };
      }
      return resource;
    });
  }

  // ---- Rendering -----------------------------------------------------------

  renderDetail(resource: ResourceInstance): DetailViewSchema {
    switch (resource.resourceTypeId) {
      case "model":
        return this.renderModelDetail(resource);
      case "message-batch":
        return this.renderBatchDetail(resource);
      case "file":
        return this.renderFileDetail(resource);
      case "workspace":
        return this.renderWorkspaceDetail(resource);
      case "organization-user":
        return this.renderUserDetail(resource);
      case "invite":
        return this.renderInviteDetail(resource);
      case "api-key":
        return this.renderApiKeyDetail(resource);
      case "workspace-member":
        return this.renderWorkspaceMemberDetail(resource);
      case "rate-limit":
        return this.renderRateLimitDetail(resource);
      case "skill":
        return this.renderSkillDetail(resource);
      default:
        return {
          title: resource.displayName,
          subtitle: resource.resourceTypeId,
          status: { kind: "status-dot", status: "info" },
          sections: [{ kind: "section", title: "Details", children: [] }],
          headerActions: [refreshAction()],
        };
    }
  }

  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema {
    const fields = resource.fields;

    switch (resource.resourceTypeId) {
      case "model":
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: "healthy",
            label: fields["vision"] ? "vision" : "text",
          },
        };
      case "message-batch": {
        const status = str(fields["processingStatus"]);
        return {
          id: resource.id,
          label: resource.displayName,
          status: { kind: "status-dot", status: batchStatus(status), label: status },
        };
      }
      case "file":
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: "healthy",
            label: formatBytes(num(fields["sizeBytes"])),
          },
        };
      case "workspace": {
        const archived = Boolean(fields["archivedAt"]);
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: archived ? "degraded" : "healthy",
            label: archived ? "archived" : "active",
          },
        };
      }
      case "organization-user":
        return {
          id: resource.id,
          label: resource.displayName,
          status: { kind: "status-dot", status: "healthy", label: str(fields["role"]) },
        };
      case "invite": {
        const status = str(fields["status"]);
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status:
              status === "pending"
                ? "provisioning"
                : status === "accepted"
                  ? "healthy"
                  : "degraded",
            label: status,
          },
        };
      }
      case "api-key": {
        const status = str(fields["status"]);
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: status === "active" ? "healthy" : "degraded",
            label: status,
          },
        };
      }
      case "workspace-member":
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: "healthy",
            label: workspaceRoleLabel(str(fields["workspaceRole"])),
          },
        };
      case "rate-limit":
        return {
          id: resource.id,
          label: resource.displayName,
          status: {
            kind: "status-dot",
            status: "info",
            label: num(fields["requestsPerMinute"])
              ? `${num(fields["requestsPerMinute"]).toLocaleString()} RPM`
              : str(fields["groupType"]),
          },
        };
      case "skill":
        return {
          id: resource.id,
          label: resource.displayName,
          status: { kind: "status-dot", status: "healthy", label: str(fields["source"]) },
        };
      default:
        return { id: resource.id, label: resource.displayName };
    }
  }

  private renderModelDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    // Rendered as a key-value list rather than a TableNode: `schemaNodeSchema`
    // in plugin-base deliberately omits TableNode from its discriminated
    // union, so a table here would fail the shared contract test.
    const capabilityItems: KVItem[] = (
      [
        ["Image input (vision)", fields["vision"]],
        ["PDF input", fields["pdfInput"]],
        ["Batch API", fields["batch"]],
        ["Citations", fields["citations"]],
        ["Code execution", fields["codeExecution"]],
        ["Structured outputs", fields["structuredOutputs"]],
        ["Extended thinking", fields["thinking"]],
        ["Context management", fields["contextManagement"]],
      ] as const
    ).map(([label, value]) => ({ key: label, value: value ? "Yes" : "No" }));

    const sections: SectionNode[] = [
      {
        kind: "section",
        title: "Model",
        children: [
          {
            kind: "key-value-list",
            items: [
              { key: "Model ID", value: str(fields["modelId"]), copyable: true },
              { key: "Display Name", value: str(fields["displayName"]) },
              { key: "Released", value: str(fields["releasedAt"]) || "—" },
              {
                key: "Context Window",
                value: `${num(fields["maxInputTokens"]).toLocaleString()} tokens`,
              },
              {
                key: "Max Output",
                value: `${num(fields["maxTokens"]).toLocaleString()} tokens`,
              },
            ],
          },
        ],
      },
      {
        kind: "section",
        title: "Capabilities",
        children: [
          { kind: "key-value-list", items: capabilityItems },
          ...(str(fields["thinkingTypes"])
            ? [
                {
                  kind: "text" as const,
                  variant: "muted" as const,
                  content: `Thinking modes: ${str(fields["thinkingTypes"])}`,
                },
              ]
            : []),
          ...(str(fields["effortLevels"])
            ? [
                {
                  kind: "text" as const,
                  variant: "muted" as const,
                  content: `Effort levels: ${str(fields["effortLevels"])}`,
                },
              ]
            : []),
        ],
      },
    ];

    return {
      title: resource.displayName,
      subtitle: str(fields["modelId"]),
      status: { kind: "status-dot", status: "healthy", label: "Available" },
      sections,
      headerActions: [refreshAction()],
      metricsCapability: { defaultTimeRangeMs: 7 * 24 * 60 * 60 * 1000 },
    };
  }

  private renderBatchDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const status = str(fields["processingStatus"]);
    const resultsUrl = str(fields["resultsUrl"]);

    const sections: SectionNode[] = [
      {
        kind: "section",
        title: "Batch",
        children: [
          {
            kind: "key-value-list",
            items: [
              {
                key: "Batch ID",
                value: str(fields["batchId"]) || resource.externalId || "",
                copyable: true,
              },
              { key: "Status", value: status },
              { key: "Created", value: str(fields["createdAt"]) || "—" },
              { key: "Ended", value: str(fields["endedAt"]) || "—" },
              { key: "Expires", value: str(fields["expiresAt"]) || "—" },
              ...(str(fields["cancelInitiatedAt"])
                ? [{ key: "Cancellation Started", value: str(fields["cancelInitiatedAt"]) }]
                : []),
              ...(str(fields["archivedAt"])
                ? [{ key: "Archived", value: str(fields["archivedAt"]) }]
                : []),
            ],
          },
        ],
      },
      {
        kind: "section",
        title: "Requests",
        children: [
          {
            kind: "key-value-list",
            items: [
              { key: "Processing", value: String(num(fields["processing"])) },
              { key: "Succeeded", value: String(num(fields["succeeded"])) },
              { key: "Errored", value: String(num(fields["errored"])) },
              { key: "Canceled", value: String(num(fields["canceled"])) },
              { key: "Expired", value: String(num(fields["expired"])) },
              { key: "Total", value: String(num(fields["totalRequests"])) },
            ],
          },
        ],
      },
      {
        kind: "section",
        title: "Results",
        children: resultsUrl
          ? [
              { kind: "link", label: "Download results (.jsonl)", url: resultsUrl },
              {
                kind: "text",
                variant: "muted",
                content:
                  "Results are JSON Lines, one object per line, in arbitrary order. Match each line to its request by custom_id.",
              },
            ]
          : [
              {
                kind: "text",
                variant: "muted",
                content:
                  "No results yet. results_url is only populated once every request in the batch has succeeded, errored, been canceled, or expired.",
              },
            ],
      },
    ];

    const headerActions: ActionNode[] = [refreshAction()];
    if (status === "in_progress") {
      headerActions.push({
        kind: "action",
        label: "Cancel batch",
        variant: "danger",
        action: {
          type: "plugin-action",
          actionId: "cancel-batch",
          confirmMessage:
            "Cancel this batch? Requests already in flight may still complete and be billed.",
          successMessage: "Cancellation initiated.",
        },
      });
    }

    return {
      title: resource.displayName,
      subtitle: `Message Batch · ${status}`,
      status: { kind: "status-dot", status: batchStatus(status), label: status },
      sections,
      headerActions,
    };
  }

  private renderFileDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    return {
      title: resource.displayName,
      subtitle: str(fields["mimeType"]) || "File",
      status: { kind: "status-dot", status: "healthy", label: "Stored" },
      sections: [
        {
          kind: "section",
          title: "File",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "File ID", value: resource.externalId ?? "", copyable: true },
                { key: "Filename", value: str(fields["filename"]) },
                { key: "MIME Type", value: str(fields["mimeType"]) || "—" },
                { key: "Size", value: formatBytes(num(fields["sizeBytes"])) },
                { key: "Created", value: str(fields["createdAt"]) || "—" },
                { key: "Expires", value: str(fields["expiresAt"]) || "never" },
                { key: "Downloadable", value: fields["downloadable"] ? "Yes" : "No" },
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "Files are scoped to the workspace that owns the API key. Reference this file from a message content block by its file_id.",
            },
          ],
        },
      ],
      headerActions: [refreshAction()],
    };
  }

  private renderWorkspaceDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const archived = Boolean(str(fields["archivedAt"]));

    const headerActions: ActionNode[] = [refreshAction()];
    if (!archived) {
      headerActions.push({
        kind: "action",
        label: "Archive workspace…",
        variant: "danger",
        action: {
          type: "plugin-action",
          actionId: "archive-workspace",
          confirmMessage:
            "Archive this workspace? This immediately revokes EVERY API key scoped to it and cannot be undone. Historical usage and cost data is kept.",
          successMessage: "Workspace archived. Its API keys have been revoked.",
        },
      });
    }

    return {
      title: resource.displayName,
      subtitle: archived ? "Workspace · archived" : "Workspace",
      status: {
        kind: "status-dot",
        status: archived ? "degraded" : "healthy",
        label: archived ? "Archived" : "Active",
      },
      sections: [
        {
          kind: "section",
          title: "Workspace",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Workspace ID", value: resource.externalId ?? "", copyable: true },
                { key: "Name", value: str(fields["name"]) },
                { key: "Display Color", value: str(fields["displayColor"]) || "—" },
                { key: "Created", value: str(fields["createdAt"]) || "—" },
                ...(archived ? [{ key: "Archived", value: str(fields["archivedAt"]) }] : []),
                ...(str(fields["tags"]) ? [{ key: "Tags", value: str(fields["tags"]) }] : []),
              ],
            },
          ],
        },
        {
          kind: "section",
          title: "Data Residency",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Workspace Geo", value: str(fields["workspaceGeo"]) || "—" },
                { key: "Default Inference Geo", value: str(fields["defaultInferenceGeo"]) || "—" },
                {
                  key: "Allowed Inference Geos",
                  value: str(fields["allowedInferenceGeos"]) || "—",
                },
                ...(str(fields["externalKeyId"])
                  ? [{ key: "CMEK Key", value: str(fields["externalKeyId"]) }]
                  : []),
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "Workspace geo cannot change after creation. Archiving is irreversible and revokes every API key in the workspace.",
            },
          ],
        },
        ...workspaceRateLimitSections(resource.resolvedOutputs["__rateLimits__"]),
      ],
      headerActions,
      metricsCapability: { defaultTimeRangeMs: 7 * 24 * 60 * 60 * 1000 },
    };
  }

  private renderUserDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const role = str(fields["role"]);
    const consoleOnly = ["admin", "owner", "primary_owner", "membership_admin"].includes(role);

    return {
      title: resource.displayName,
      subtitle: str(fields["email"]),
      status: { kind: "status-dot", status: "healthy", label: role || "member" },
      sections: [
        {
          kind: "section",
          title: "Member",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "User ID", value: resource.externalId ?? "", copyable: true },
                { key: "Name", value: str(fields["name"]) || "—" },
                { key: "Email", value: str(fields["email"]), copyable: true },
                { key: "Role", value: role },
                { key: "Joined", value: str(fields["addedAt"]) || "—" },
              ],
            },
            ...(consoleOnly
              ? [
                  {
                    kind: "text" as const,
                    variant: "muted" as const,
                    content:
                      "Admins and owners cannot be changed or removed through the API. Change their role in the Claude Console first.",
                  },
                ]
              : []),
          ],
        },
      ],
      headerActions: [refreshAction()],
      metricsCapability: { defaultTimeRangeMs: 7 * 24 * 60 * 60 * 1000 },
      logs: { defaultTailLines: 100 },
    };
  }

  private renderInviteDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const status = str(fields["status"]);

    return {
      title: resource.displayName,
      subtitle: `Invite · ${status}`,
      status: {
        kind: "status-dot",
        status:
          status === "pending" ? "provisioning" : status === "accepted" ? "healthy" : "degraded",
        label: status,
      },
      sections: [
        {
          kind: "section",
          title: "Invite",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Invite ID", value: resource.externalId ?? "", copyable: true },
                { key: "Email", value: str(fields["email"]), copyable: true },
                { key: "Role", value: str(fields["role"]) },
                { key: "Status", value: status },
                { key: "Invited", value: str(fields["invitedAt"]) || "—" },
                { key: "Expires", value: str(fields["expiresAt"]) || "—" },
                ...(str(fields["acceptedAt"])
                  ? [{ key: "Accepted", value: str(fields["acceptedAt"]) }]
                  : []),
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "Invites expire 21 days after creation and the expiry cannot be changed. Deleting an invite frees the seat it consumed.",
            },
          ],
        },
      ],
      headerActions: [refreshAction()],
    };
  }

  private renderApiKeyDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const status = str(fields["status"]);

    const headerActions: ActionNode[] = [refreshAction()];
    if (status === "active") {
      headerActions.push({
        kind: "action",
        label: "Deactivate key",
        variant: "danger",
        action: {
          type: "plugin-action",
          actionId: "deactivate-key",
          confirmMessage:
            "Deactivate this API key? Anything using it stops working immediately. You can reactivate it later.",
          successMessage: "Key deactivated.",
        },
      });
    } else if (status === "inactive") {
      headerActions.push({
        kind: "action",
        label: "Reactivate key",
        action: {
          type: "plugin-action",
          actionId: "activate-key",
          successMessage: "Key reactivated.",
        },
      });
    }

    return {
      title: resource.displayName,
      subtitle: `API Key · ${status}`,
      status: {
        kind: "status-dot",
        status: status === "active" ? "healthy" : "degraded",
        label: status,
      },
      sections: [
        {
          kind: "section",
          title: "Key",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Key ID", value: resource.externalId ?? "", copyable: true },
                { key: "Name", value: str(fields["name"]) },
                { key: "Status", value: status },
                { key: "Hint", value: str(fields["partialKeyHint"]) || "—" },
                { key: "Workspace", value: str(fields["workspaceId"]) },
                { key: "Created", value: str(fields["createdAt"]) || "—" },
                { key: "Expires", value: str(fields["expiresAt"]) || "never" },
                ...(str(fields["scopeType"])
                  ? [{ key: "Scope", value: str(fields["scopeType"]) }]
                  : []),
                ...(str(fields["principalType"])
                  ? [
                      {
                        key: "Acts As",
                        value: `${
                          str(fields["principalType"]) === "service_account_actor"
                            ? "Service account"
                            : str(fields["principalType"]) === "user_actor"
                              ? "User"
                              : str(fields["principalType"])
                        } ${str(fields["principalId"])}`.trim(),
                      },
                    ]
                  : []),
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "New API keys can only be created in the Claude Console. Revoking sets the key to inactive.",
            },
          ],
        },
      ],
      headerActions,
      metricsCapability: { defaultTimeRangeMs: 7 * 24 * 60 * 60 * 1000 },
    };
  }

  private renderWorkspaceMemberDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const role = str(fields["workspaceRole"]);
    return {
      title: resource.displayName,
      subtitle: `Workspace Member · ${str(fields["workspaceName"]) || str(fields["workspaceId"])}`,
      status: { kind: "status-dot", status: "healthy", label: workspaceRoleLabel(role) },
      sections: [
        {
          kind: "section",
          title: "Membership",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Email", value: str(fields["email"]) || "—", copyable: true },
                { key: "Name", value: str(fields["name"]) || "—" },
                { key: "User ID", value: str(fields["userId"]), copyable: true },
                {
                  key: "Workspace",
                  value: str(fields["workspaceName"]) || str(fields["workspaceId"]),
                },
                { key: "Workspace ID", value: str(fields["workspaceId"]), copyable: true },
                { key: "Workspace Role", value: workspaceRoleLabel(role) },
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "Workspace roles are separate from the organization role. Organization admins have admin access to every workspace whatever their workspace role says.",
            },
          ],
        },
      ],
      headerActions: [refreshAction()],
    };
  }

  private renderRateLimitDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const limitItems: KVItem[] = str(fields["limits"])
      .split("; ")
      .filter(Boolean)
      .map((entry) => {
        const idx = entry.lastIndexOf(": ");
        return { key: entry.slice(0, idx), value: entry.slice(idx + 2) };
      });
    return {
      title: resource.displayName,
      subtitle: `Rate Limit · ${str(fields["groupType"])}`,
      status: { kind: "status-dot", status: "info", label: str(fields["groupType"]) },
      sections: [
        {
          kind: "section",
          title: "Limits",
          children: [
            {
              kind: "key-value-list",
              items: limitItems.length > 0 ? limitItems : [{ key: "Limits", value: "None" }],
            },
          ],
        },
        {
          kind: "section",
          title: "Group",
          children: [
            {
              kind: "key-value-list",
              items: [
                { key: "Group", value: str(fields["groupName"]) },
                { key: "Group ID", value: str(fields["groupId"]) || "—", copyable: true },
                ...(str(fields["models"]) ? [{ key: "Models", value: str(fields["models"]) }] : []),
              ],
            },
            {
              kind: "text",
              variant: "muted",
              content:
                "Organization limits come from your usage tier and are read-only over the API. Workspace overrides are set in the Claude Console and show on each workspace's page.",
            },
          ],
        },
      ],
      headerActions: [refreshAction()],
    };
  }

  private renderSkillDetail(resource: ResourceInstance): DetailViewSchema {
    const fields = resource.fields;
    const source = str(fields["source"]);
    let versions: AnthropicSkillVersion[] = [];
    try {
      versions = JSON.parse(
        resource.resolvedOutputs["__versions__"] ?? "[]",
      ) as AnthropicSkillVersion[];
    } catch {
      versions = [];
    }
    const sections: SectionNode[] = [
      {
        kind: "section",
        title: "Skill",
        children: [
          {
            kind: "key-value-list",
            items: [
              { key: "Skill ID", value: resource.externalId ?? "", copyable: true },
              { key: "Display Name", value: str(fields["displayName"]) },
              { key: "Source", value: source || "—" },
              {
                key: "Latest Version",
                value: str(fields["latestVersionId"]) || "—",
                copyable: true,
              },
              { key: "Created", value: str(fields["createdAt"]) || "—" },
              { key: "Updated", value: str(fields["updatedAt"]) || "—" },
            ],
          },
          {
            kind: "text",
            variant: "muted",
            content:
              source === "custom"
                ? "Custom Skills are shared with every API key in the workspace. Deleting this Skill removes all of its versions."
                : "Anthropic-published Skills are read-only.",
          },
        ],
      },
    ];
    if (versions.length > 0) {
      sections.push({
        kind: "section",
        title: "Versions",
        children: [
          {
            kind: "key-value-list",
            items: versions.map((v) => ({
              key: `${str(v.created_at).slice(0, 10)} · ${v.id}`,
              value: str(v.description) || str(v.name) || "—",
            })),
          },
        ],
      });
    }
    return {
      title: resource.displayName,
      subtitle: `Skill · ${source}`,
      status: { kind: "status-dot", status: "healthy", label: source },
      sections,
      headerActions: [refreshAction()],
    };
  }
}

/** Workspace member ids are `{workspaceId}/{userId}`. */
/** For a read that only adds detail: gone or refused leaves it out, a throttle or 5xx fails. */
function undefinedIfGoneOrRefused(err: unknown): undefined {
  if (err instanceof Error && /API error (403|404)\b/.test(err.message)) return undefined;
  throw err;
}

function splitMemberId(externalId: string): [string, string] {
  const idx = externalId.indexOf("/");
  if (idx <= 0) throw new Error(`Anthropic plugin: malformed workspace member id "${externalId}"`);
  return [externalId.slice(0, idx), externalId.slice(idx + 1)];
}

function workspaceRoleLabel(role: string): string {
  if (role === "workspace_billing") return "Workspace Billing";
  return WORKSPACE_ROLES.find((r) => r.id === role)?.label ?? role;
}

/** Non-model rate-limit groups have no display_name of their own. */
const RATE_LIMIT_GROUP_LABELS: Record<string, string> = {
  batch: "Message Batches API",
  files: "Files API",
  skills: "Skills API",
  token_count: "Token Counting API",
  web_search: "Web search tool",
};

/**
 * One section per rate-limit group from the enriched workspace, each limiter
 * labelled with whether it is a workspace override or inherited.
 */
function workspaceRateLimitSections(raw: string | undefined): SectionNode[] {
  if (!raw) return [];
  let entries: AnthropicWorkspaceRateLimit[];
  try {
    entries = JSON.parse(raw) as AnthropicWorkspaceRateLimit[];
  } catch {
    return [];
  }
  const items: KVItem[] = [];
  for (const entry of entries) {
    const groupType = str(entry.group?.type) || str(entry.group_type);
    const group = str(entry.group?.display_name) || RATE_LIMIT_GROUP_LABELS[groupType] || groupType;
    for (const limit of entry.limits ?? []) {
      const override = limit.source?.type === "workspace";
      items.push({
        key: `${group} · ${limiterLabel(str(limit.type))}`,
        value: override
          ? `${num(limit.value).toLocaleString("en-US")} (override; org ${
              limit.org_limit == null ? "unlimited" : num(limit.org_limit).toLocaleString("en-US")
            })`
          : `${num(limit.value).toLocaleString("en-US")} (inherited)`,
      });
    }
  }
  return [
    {
      kind: "section",
      title: "Rate Limits",
      children: [
        items.length > 0
          ? { kind: "key-value-list", items }
          : { kind: "text", variant: "muted", content: "No rate limits reported." },
        {
          kind: "text",
          variant: "muted",
          content:
            "Overrides are set on the workspace's Rate limits tab in the Claude Console; the API can read them but not change them.",
        },
      ],
    },
  ];
}

function refreshAction(): ActionNode {
  return { kind: "action", label: "Refresh", action: { type: "refresh-resource" } };
}

function batchStatus(processingStatus: string): ResourceStatus {
  switch (processingStatus) {
    case "ended":
      return "healthy";
    case "canceling":
      return "degraded";
    case "in_progress":
      return "provisioning";
    default:
      return "unknown";
  }
}
