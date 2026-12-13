/**
 * Wakebox (wakebox.io) Postgres schema.
 *
 * Lives in server-core (following `git-schema.ts` and `git-hosting-schema.ts`)
 * and is migrated by `app/packages/web`'s Drizzle migrations so the Wakebox
 * Cloudflare Worker (`wakebox/packages/worker`) and the Infrawrench app share
 * the same organizations, users, and Wakebox tables.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organizations, users } from "./core-schema.js";

/** Postgres full-text search vector column for hybrid memory search. */
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export type WakeboxRuntimeMode = "managed" | "byo_runner";
export type WakeboxInstanceTier =
  "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
export type WakeboxEgressPolicy = "public_internet" | "proxy_only";
export type WakeboxAgentStatus =
  "sleeping" | "waking" | "running" | "checkpointing" | "paused_budget" | "killed";
export type WakeboxProviderFamily = "anthropic" | "openai" | "google";
export type WakeboxMemoryScope = "machine" | "agent" | "end_user" | "org";
export type WakeboxMemoryOrigin = "customer" | "machine" | "agent";
export type WakeboxThreadStatus = "active" | "archived";
export type WakeboxSecretTarget = "file" | "env" | "http_header";
export type WakeboxSecretFormat = "raw" | "base64" | "dotenv" | "json";
export type WakeboxGitProvider = "github" | "ombud";
export type WakeboxGitPermission = "read" | "write_branch" | "write";
export type WakeboxScheduleKind = "cron" | "once";
export type WakeboxSessionMode = "new_session" | "reuse_schedule_session" | "main_session";
export type WakeboxOverlapPolicy = "skip" | "queue" | "cancel_previous";
export type WakeboxCheckpointTrigger = "turn_end" | "periodic" | "pre_sleep" | "manual";
export type WakeboxAlertChannelType = "webhook" | "slack" | "email" | "pagerduty";
export type WakeboxAlertSignal =
  | "cpu_sustained"
  | "memory_pressure"
  | "long_wake"
  | "budget_threshold"
  | "burn_rate"
  | "webhook_failure"
  | "meter_failure";
export type WakeboxMeterMetric =
  | "ai_input_tokens"
  | "ai_output_tokens"
  | "ai_cached_tokens"
  | "ai_reasoning_tokens"
  | "ai_total_tokens"
  | "ai_cost_microusd"
  | "container_active_seconds"
  | "container_cpu_seconds"
  | "webhook_tool_calls"
  | "agent_turns"
  | "machine_turns";

export interface WakeboxBuiltinToolsConfig {
  readonly bash: boolean;
  readonly read: boolean;
  readonly write: boolean;
  readonly edit: boolean;
  readonly webfetch: boolean;
}

export interface WakeboxSleepPolicyConfig {
  readonly idleTimeoutSeconds: number;
  readonly checkpointIntervalSeconds: number;
  readonly maxContinuousWakeSeconds?: number | undefined;
  readonly neverSleep?: boolean | undefined;
}

export interface WakeboxBudgetConfig {
  readonly maxPerTurnMicroUsd?: number | undefined;
  readonly max1hMicroUsd?: number | undefined;
  readonly max24hMicroUsd?: number | undefined;
  readonly max30dMicroUsd?: number | undefined;
  readonly maxLifetimeMicroUsd?: number | undefined;
  readonly maxLlmCallsPerMinute?: number | undefined;
  readonly maxToolErrorStreak?: number | undefined;
}

export interface WakeboxSchedulingPolicyConfig {
  readonly allowAgentSelfSchedule: boolean;
  readonly maxSchedules: number;
  readonly minIntervalSeconds: number;
  readonly maxRunsPerDay: number;
}

export interface WakeboxMemoryPolicyConfig {
  readonly enabled: boolean;
  readonly agentAccess: "read_write" | "read_only" | "disabled";
  readonly endUserAccess: "read_write" | "read_only" | "disabled";
  readonly orgAccess: "read_write" | "read_only" | "disabled";
  readonly maxMemories: number;
  readonly maxBytesPerMemory: number;
  readonly maxPinnedTokens: number;
  readonly semanticSearchEnabled?: boolean | undefined;
}

export interface WakeboxAgentBillingConfig {
  readonly stripeCustomerId?: string | undefined;
  readonly endUserId?: string | undefined;
}

export interface WakeboxToolWebhookConfig {
  readonly url: string;
  readonly method: "POST" | "PUT";
  readonly timeoutMs: number;
  readonly auth?:
    | {
        readonly type: "none" | "bearer" | "header";
        readonly headerName?: string | undefined;
        readonly secretRef?: string | undefined;
      }
    | undefined;
}

export interface WakeboxToolPolicyConfig {
  readonly maxCallsPerMinute: number;
  readonly maxResponseBytes: number;
  readonly requireApproval: boolean;
}

export interface WakeboxBrandingTheme {
  readonly accentColor: string;
  readonly surfaceColor: string;
  readonly textColor: string;
  readonly borderRadius: string;
  readonly fontFamily?: string | undefined;
  readonly colorScheme: "light" | "dark" | "auto";
}

export interface WakeboxRunnerCapacity {
  readonly vcpus: number;
  readonly memoryMiB: number;
  readonly activeMicroVms: number;
  readonly maxMicroVms: number;
  readonly backend: "firecracker" | "oci";
  readonly region?: string;
}

/** Org-scoped programmatic API keys (`wbk_...`, keyed-hashed at rest). */
export const wakeboxApiKeys = pgTable(
  "wakebox_api_keys",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopesJson: jsonb("scopes_json").$type<readonly string[]>().notNull().default([]),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    keyHashIdx: uniqueIndex("wakebox_api_keys_hash_uidx").on(t.keyHash),
    orgIdx: index("wakebox_api_keys_org_idx").on(t.orgId),
  }),
);

/** BYOK LLM provider API keys (Anthropic, OpenAI, Google), AEAD-encrypted at rest. */
export const wakeboxProviderKeys = pgTable(
  "wakebox_provider_keys",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text("provider").$type<WakeboxProviderFamily>().notNull(),
    label: text("label").notNull(),
    keyHint: text("key_hint").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgProviderIdx: index("wakebox_provider_keys_org_provider_idx").on(t.orgId, t.provider),
  }),
);

/** Shared organization secrets referenced by webhook tools or container secret mounts (`sec_...`). */
export const wakeboxOrgSecrets = pgTable(
  "wakebox_org_secrets",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgNameUidx: uniqueIndex("wakebox_org_secrets_org_name_uidx").on(t.orgId, t.name),
  }),
);

/** Customer BYO `wakebox-runner` hosts and managed fleet runner registrations. */
export const wakeboxRunners = pgTable(
  "wakebox_runners",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull(),
    version: text("version"),
    status: text("status")
      .$type<"pending" | "online" | "draining" | "offline">()
      .notNull()
      .default("pending"),
    lastSeenAt: timestamp("last_seen_at"),
    capacityJson: jsonb("capacity_json").$type<WakeboxRunnerCapacity | null>(),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    tokenHashUidx: uniqueIndex("wakebox_runners_token_hash_uidx").on(t.tokenHash),
    orgIdx: index("wakebox_runners_org_idx").on(t.orgId),
  }),
);

/** Addressable, long-lived OpenCode agent containers (`wb_...`). */
export const wakeboxAgents = pgTable(
  "wakebox_agents",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    runtimeMode: text("runtime_mode").$type<WakeboxRuntimeMode>().notNull().default("managed"),
    instanceTier: text("instance_tier").$type<WakeboxInstanceTier>().notNull().default("basic"),
    runnerId: text("runner_id").references(() => wakeboxRunners.id, { onDelete: "set null" }),
    model: text("model").notNull(),
    providerKeyId: text("provider_key_id").references(() => wakeboxProviderKeys.id, {
      onDelete: "set null",
    }),
    systemPrompt: text("system_prompt").notNull().default(""),
    egressPolicy: text("egress_policy")
      .$type<WakeboxEgressPolicy>()
      .notNull()
      .default("public_internet"),
    builtinToolsJson: jsonb("builtin_tools_json")
      .$type<WakeboxBuiltinToolsConfig>()
      .notNull()
      .default({ bash: true, read: true, write: true, edit: true, webfetch: true }),
    sleepPolicyJson: jsonb("sleep_policy_json")
      .$type<WakeboxSleepPolicyConfig>()
      .notNull()
      .default({ idleTimeoutSeconds: 120, checkpointIntervalSeconds: 300 }),
    budgetJson: jsonb("budget_json").$type<WakeboxBudgetConfig>().notNull().default({}),
    schedulingPolicyJson: jsonb("scheduling_policy_json")
      .$type<WakeboxSchedulingPolicyConfig>()
      .notNull()
      .default({
        allowAgentSelfSchedule: false,
        maxSchedules: 10,
        minIntervalSeconds: 300,
        maxRunsPerDay: 48,
      }),
    memoryPolicyJson: jsonb("memory_policy_json")
      .$type<WakeboxMemoryPolicyConfig>()
      .notNull()
      .default({
        enabled: true,
        agentAccess: "read_write",
        endUserAccess: "read_write",
        orgAccess: "read_only",
        maxMemories: 1000,
        maxBytesPerMemory: 16384,
        maxPinnedTokens: 2000,
      }),
    billingJson: jsonb("billing_json").$type<WakeboxAgentBillingConfig>().notNull().default({}),
    status: text("status").$type<WakeboxAgentStatus>().notNull().default("sleeping"),
    activeWakeEpoch: integer("active_wake_epoch").notNull().default(0),
    activeSessionId: text("active_session_id"),
    lastWokeAt: timestamp("last_woke_at"),
    lastSleptAt: timestamp("last_slept_at"),
    /** Accumulated awake seconds in the current billing month (`YYYY-MM`) for the 30h pricing down-ramp. */
    periodAwakeSeconds: integer("period_awake_seconds").notNull().default(0),
    periodAwakeMonth: text("period_awake_month"),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_agents_org_idx").on(t.orgId),
    orgActiveIdx: index("wakebox_agents_org_active_idx")
      .on(t.orgId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
  }),
);

/** Webhook-backed custom MCP tools bound to an agent. */
export const wakeboxAgentTools = pgTable(
  "wakebox_agent_tools",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    inputSchemaJson: jsonb("input_schema_json").$type<Record<string, unknown>>().notNull(),
    webhookJson: jsonb("webhook_json").$type<WakeboxToolWebhookConfig>().notNull(),
    policyJson: jsonb("policy_json")
      .$type<WakeboxToolPolicyConfig>()
      .notNull()
      .default({ maxCallsPerMinute: 30, maxResponseBytes: 65536, requireApproval: false }),
    signingSecretCiphertext: text("signing_secret_ciphertext"),
    signingSecretIv: text("signing_secret_iv"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    agentNameUidx: uniqueIndex("wakebox_agent_tools_agent_name_uidx").on(t.agentId, t.name),
  }),
);

/** Scoped runtime secrets hydrated into RAM-only tmpfs, env, or http_header proxy. */
export const wakeboxAgentSecrets = pgTable(
  "wakebox_agent_secrets",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    target: text("target").$type<WakeboxSecretTarget>().notNull().default("file"),
    format: text("format").$type<WakeboxSecretFormat>().notNull().default("raw"),
    mountAlias: text("mount_alias"),
    fileMode: text("file_mode").notNull().default("0400"),
    httpHostAllowlist: text("http_host_allowlist"),
    httpHeaderName: text("http_header_name"),
    secretRefId: text("secret_ref_id").references(() => wakeboxOrgSecrets.id, {
      onDelete: "set null",
    }),
    ciphertext: text("ciphertext"),
    iv: text("iv"),
    version: integer("version").notNull().default(1),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    agentNameUidx: uniqueIndex("wakebox_agent_secrets_agent_name_uidx").on(t.agentId, t.name),
  }),
);

/** Provisioned crons and agent self-scheduled timers executed via Durable Object Alarms. */
export const wakeboxAgentSchedules = pgTable(
  "wakebox_agent_schedules",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<WakeboxScheduleKind>().notNull(),
    cronExpression: text("cron_expression"),
    timezone: text("timezone").notNull().default("UTC"),
    runAt: timestamp("run_at"),
    prompt: text("prompt").notNull(),
    modelOverride: text("model_override"),
    maxCostMicroUsd: integer("max_cost_micro_usd"),
    sessionMode: text("session_mode").$type<WakeboxSessionMode>().notNull().default("new_session"),
    overlapPolicy: text("overlap_policy").$type<WakeboxOverlapPolicy>().notNull().default("skip"),
    callbackUrl: text("callback_url"),
    locked: boolean("locked").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    origin: text("origin").$type<"customer" | "agent">().notNull().default("customer"),
    nextRunAt: timestamp("next_run_at"),
    lastRunAt: timestamp("last_run_at"),
    lastStatus: text("last_status"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    agentIdx: index("wakebox_agent_schedules_agent_idx").on(t.agentId),
    nextRunIdx: index("wakebox_agent_schedules_next_run_idx").on(t.agentId, t.nextRunAt),
  }),
);

/** Conversation threads scoped inside a single Wakebox machine (`wbt_...`). */
export const wakeboxThreads = pgTable(
  "wakebox_threads",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    machineId: text("machine_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New thread"),
    modelOverride: text("model_override"),
    systemPromptOverride: text("system_prompt_override"),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<WakeboxThreadStatus>().notNull().default("active"),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    machineUpdatedIdx: index("wakebox_threads_machine_updated_idx").on(t.machineId, t.updatedAt),
    orgIdx: index("wakebox_threads_org_idx").on(t.orgId),
  }),
);

/** Machine message runs (API turns, thread messages, scheduled triggers, webhook wakes). */
export const wakeboxAgentRuns = pgTable(
  "wakebox_agent_runs",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => wakeboxThreads.id, { onDelete: "cascade" }),
    sessionId: text("session_id"),
    scheduleId: text("schedule_id").references(() => wakeboxAgentSchedules.id, {
      onDelete: "set null",
    }),
    trigger: text("trigger").$type<"api" | "schedule" | "webhook">().notNull().default("api"),
    model: text("model").notNull(),
    promptPreview: text("prompt_preview").notNull(),
    promptFull: text("prompt_full"),
    outputText: text("output_text"),
    status: text("status")
      .$type<
        | "queued"
        | "waking"
        | "running"
        | "completed"
        | "failed"
        | "cancelled"
        | "budget_exceeded"
        | "skipped_budget"
      >()
      .notNull()
      .default("queued"),
    errorMessage: text("error_message"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull().default(0),
    computeActiveMs: integer("compute_active_ms").notNull().default(0),
    toolCallsCount: integer("tool_calls_count").notNull().default(0),
    stripeCustomerId: text("stripe_customer_id"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentCreatedIdx: index("wakebox_agent_runs_agent_created_idx").on(t.agentId, t.createdAt),
    orgCreatedIdx: index("wakebox_agent_runs_org_created_idx").on(t.orgId, t.createdAt),
    threadCreatedIdx: index("wakebox_agent_runs_thread_created_idx").on(t.threadId, t.createdAt),
  }),
);

/** Centralized, durable long-term memories scoped by `agent`, `end_user`, or `org`. */
export const wakeboxMemories = pgTable(
  "wakebox_memories",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    scope: text("scope").$type<WakeboxMemoryScope>().notNull(),
    agentId: text("agent_id").references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id"),
    namespace: text("namespace").notNull().default("default"),
    key: text("key"),
    content: text("content").notNull(),
    tagsJson: jsonb("tags_json").$type<readonly string[]>().notNull().default([]),
    pinned: boolean("pinned").notNull().default(false),
    locked: boolean("locked").notNull().default(false),
    origin: text("origin").$type<WakeboxMemoryOrigin>().notNull().default("customer"),
    searchTsv: tsvector("search_tsv"),
    /** Optional float embedding vector serialized as JSON array when pgvector is unavailable. */
    embeddingJson: jsonb("embedding_json").$type<readonly number[] | null>(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgScopeIdx: index("wakebox_memories_org_scope_idx").on(t.orgId, t.scope),
    agentIdx: index("wakebox_memories_agent_idx").on(t.agentId, t.pinned),
    endUserIdx: index("wakebox_memories_end_user_idx").on(t.orgId, t.endUserId),
    keyUidx: uniqueIndex("wakebox_memories_scope_key_uidx")
      .on(t.orgId, t.scope, t.agentId, t.endUserId, t.namespace, t.key)
      .where(sql`${t.key} is not null`),
  }),
);

/** Versioned R2 workspace + opencode.db checkpoints for sleep/wake durability and rollback. */
export const wakeboxWorkspaceCheckpoints = pgTable(
  "wakebox_workspace_checkpoints",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    r2WorkspaceKey: text("r2_workspace_key").notNull(),
    r2DbKey: text("r2_db_key").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    trigger: text("trigger").$type<WakeboxCheckpointTrigger>().notNull(),
    sha256: text("sha256"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentCreatedIdx: index("wakebox_workspace_checkpoints_agent_idx").on(t.agentId, t.createdAt),
  }),
);

/** Immutable per-LLM-call settlement ledger written by proxy.wakebox.io. */
export const wakeboxLlmUsageLedger = pgTable(
  "wakebox_llm_usage_ledger",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => wakeboxAgentRuns.id, { onDelete: "set null" }),
    provider: text("provider").$type<WakeboxProviderFamily>().notNull(),
    model: text("model").notNull(),
    pricingVersion: text("pricing_version").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    cacheCreationTokens: integer("cache_creation_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    statusCode: integer("status_code").notNull().default(200),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentCreatedIdx: index("wakebox_llm_usage_agent_created_idx").on(t.agentId, t.createdAt),
    orgCreatedIdx: index("wakebox_llm_usage_org_created_idx").on(t.orgId, t.createdAt),
  }),
);

/** Audit log of every MCP webhook / built-in tool invocation. */
export const wakeboxToolCallLogs = pgTable(
  "wakebox_tool_call_logs",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => wakeboxAgentRuns.id, { onDelete: "set null" }),
    toolName: text("tool_name").notNull(),
    toolKind: text("tool_kind").$type<"webhook" | "memory" | "schedule">().notNull(),
    status: text("status")
      .$type<"succeeded" | "failed" | "rate_limited" | "blocked_ssrf" | "awaiting_approval">()
      .notNull(),
    httpStatus: integer("http_status"),
    durationMs: integer("duration_ms").notNull().default(0),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentCreatedIdx: index("wakebox_tool_call_logs_agent_idx").on(t.agentId, t.createdAt),
  }),
);

/** Alert delivery destinations (Webhook, Slack, Email, PagerDuty). */
export const wakeboxAlertChannels = pgTable(
  "wakebox_alert_channels",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<WakeboxAlertChannelType>().notNull(),
    configCiphertext: text("config_ciphertext").notNull(),
    configIv: text("config_iv").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_alert_channels_org_idx").on(t.orgId),
  }),
);

/** Alert rules covering CPU, memory/OOM, long wake, budget thresholds, burn-rate spikes, and failures. */
export const wakeboxAlertRules = pgTable(
  "wakebox_alert_rules",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    signal: text("signal").$type<WakeboxAlertSignal>().notNull(),
    thresholdJson: jsonb("threshold_json").$type<Record<string, unknown>>().notNull(),
    autoAction: text("auto_action")
      .$type<"none" | "sigterm_children" | "force_sleep" | "pause_budget" | "circuit_break">()
      .notNull()
      .default("none"),
    cooldownSeconds: integer("cooldown_seconds").notNull().default(900),
    channelIdsJson: jsonb("channel_ids_json").$type<readonly string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_alert_rules_org_idx").on(t.orgId),
    agentIdx: index("wakebox_alert_rules_agent_idx").on(t.agentId),
  }),
);

/** Fired and resolved alert events with deduplication per (agentId, ruleId). */
export const wakeboxAlertEvents = pgTable(
  "wakebox_alert_events",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").references(() => wakeboxAlertRules.id, { onDelete: "set null" }),
    signal: text("signal").$type<WakeboxAlertSignal>().notNull(),
    state: text("state").$type<"firing" | "resolved">().notNull().default("firing"),
    summary: text("summary").notNull(),
    detailsJson: jsonb("details_json").$type<Record<string, unknown>>().notNull().default({}),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgCreatedIdx: index("wakebox_alert_events_org_created_idx").on(t.orgId, t.createdAt),
    agentRuleIdx: index("wakebox_alert_events_agent_rule_idx").on(t.agentId, t.ruleId, t.state),
  }),
);

/** White-label branding profiles & Cloudflare for SaaS custom Connect domains. */
export const wakeboxBrandingProfiles = pgTable(
  "wakebox_branding_profiles",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    displayName: text("display_name").notNull(),
    customDomain: text("custom_domain"),
    customDomainStatus: text("custom_domain_status")
      .$type<"none" | "pending" | "active" | "failed">()
      .notNull()
      .default("none"),
    logoLightR2Key: text("logo_light_r2_key"),
    logoDarkR2Key: text("logo_dark_r2_key"),
    faviconR2Key: text("favicon_r2_key"),
    supportUrl: text("support_url"),
    privacyUrl: text("privacy_url"),
    termsUrl: text("terms_url"),
    hidePoweredBy: boolean("hide_powered_by").notNull().default(false),
    themeJson: jsonb("theme_json").$type<WakeboxBrandingTheme>().notNull().default({
      accentColor: "#0d9488",
      surfaceColor: "#ffffff",
      textColor: "#111827",
      borderRadius: "8px",
      colorScheme: "auto",
    }),
    copyJson: jsonb("copy_json").$type<Record<string, string>>().notNull().default({}),
    /** Optional BYO GitHub App credentials (AEAD-encrypted) for 100% white-label OAuth consent. */
    byoGithubAppId: text("byo_github_app_id"),
    byoGithubSlug: text("byo_github_slug"),
    byoGithubClientId: text("byo_github_client_id"),
    byoGithubSecretsCiphertext: text("byo_github_secrets_ciphertext"),
    byoGithubSecretsIv: text("byo_github_secrets_iv"),
    /** Optional BYO Ombud OAuth 2.1 client credentials (AEAD-encrypted). */
    byoOmbudClientId: text("byo_ombud_client_id"),
    byoOmbudSecretCiphertext: text("byo_ombud_secret_ciphertext"),
    byoOmbudSecretIv: text("byo_ombud_secret_iv"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_branding_profiles_org_idx").on(t.orgId),
    domainUidx: uniqueIndex("wakebox_branding_profiles_domain_uidx")
      .on(t.customDomain)
      .where(sql`${t.customDomain} is not null`),
  }),
);

/** Short-lived White-Label Git Connect sessions (`wbcs_...`). */
export const wakeboxConnectSessions = pgTable(
  "wakebox_connect_sessions",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    brandingId: text("branding_id").references(() => wakeboxBrandingProfiles.id, {
      onDelete: "set null",
    }),
    endUserId: text("end_user_id").notNull(),
    providersJson: jsonb("providers_json")
      .$type<readonly WakeboxGitProvider[]>()
      .notNull()
      .default(["github", "ombud"]),
    permissions: text("permissions").$type<WakeboxGitPermission>().notNull().default("read"),
    allowedPushRefPrefix: text("allowed_push_ref_prefix"),
    cloneConfigJson: jsonb("clone_config_json")
      .$type<{
        readonly targetPath?: string | undefined;
        readonly branch?: string | undefined;
        readonly depth?: number | undefined;
        readonly autoClone?: boolean | undefined;
      }>()
      .notNull()
      .default({}),
    returnUrl: text("return_url"),
    webhookUrl: text("webhook_url"),
    embedTokenHash: text("embed_token_hash").notNull(),
    pkceVerifierCiphertext: text("pkce_verifier_ciphertext"),
    pkceVerifierIv: text("pkce_verifier_iv"),
    status: text("status")
      .$type<"pending" | "authorized" | "completed" | "expired" | "cancelled">()
      .notNull()
      .default("pending"),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_connect_sessions_org_idx").on(t.orgId),
    agentIdx: index("wakebox_connect_sessions_agent_idx").on(t.agentId),
  }),
);

/** End-user Git provider connections (GitHub App installation or Ombud OAuth 2.1 tokens). */
export const wakeboxGitConnections = pgTable(
  "wakebox_git_connections",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id").notNull(),
    provider: text("provider").$type<WakeboxGitProvider>().notNull(),
    brandingId: text("branding_id").references(() => wakeboxBrandingProfiles.id, {
      onDelete: "set null",
    }),
    externalAccountLogin: text("external_account_login").notNull(),
    githubInstallationId: text("github_installation_id"),
    tokensCiphertext: text("tokens_ciphertext").notNull(),
    tokensIv: text("tokens_iv").notNull(),
    scopesJson: jsonb("scopes_json").$type<readonly string[]>().notNull().default([]),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgEndUserIdx: index("wakebox_git_connections_org_user_idx").on(t.orgId, t.endUserId),
  }),
);

/** Single-repository bindings mounted into an agent via proxy.wakebox.io/git/:bindingId.git. */
export const wakeboxAgentRepoBindings = pgTable(
  "wakebox_agent_repo_bindings",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => wakeboxAgents.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => wakeboxGitConnections.id, { onDelete: "cascade" }),
    provider: text("provider").$type<WakeboxGitProvider>().notNull(),
    repoOwner: text("repo_owner").notNull(),
    repoName: text("repo_name").notNull(),
    repoExternalId: text("repo_external_id"),
    defaultBranch: text("default_branch").notNull().default("main"),
    targetPath: text("target_path").notNull().default("/workspace/repo"),
    permissions: text("permissions").$type<WakeboxGitPermission>().notNull().default("read"),
    allowedPushRefPrefix: text("allowed_push_ref_prefix"),
    lastSyncedAt: timestamp("last_synced_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentIdx: index("wakebox_agent_repo_bindings_agent_idx").on(t.agentId),
    connectionIdx: index("wakebox_agent_repo_bindings_conn_idx").on(t.connectionId),
  }),
);

/** Customer's own Stripe Restricted API Key integration for live B2B2C Billing Meter sync. */
export const wakeboxStripeIntegrations = pgTable("wakebox_stripe_integrations", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  keyHint: text("key_hint").notNull(),
  mode: text("mode").$type<"live" | "test">().notNull().default("test"),
  deliveryMode: text("delivery_mode")
    .$type<"v1_events" | "v2_stream">()
    .notNull()
    .default("v1_events"),
  apiKeyCiphertext: text("api_key_ciphertext").notNull(),
  apiKeyIv: text("api_key_iv").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  lastVerifiedAt: timestamp("last_verified_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Metric-to-Stripe Billing Meter mapping rules with divisor, markup, and dimensions. */
export const wakeboxStripeMeterRules = pgTable(
  "wakebox_stripe_meter_rules",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    metric: text("metric").$type<WakeboxMeterMetric>().notNull(),
    stripeMeterId: text("stripe_meter_id"),
    eventName: text("event_name").notNull(),
    customerPayloadKey: text("customer_payload_key").notNull().default("stripe_customer_id"),
    valuePayloadKey: text("value_payload_key").notNull().default("value"),
    /** Units per 1 integer Stripe meter value (e.g., 1000 microUSD = 1 credit of $0.001). */
    unitDivisor: integer("unit_divisor").notNull().default(1),
    /** Markup in basis points (10000 = 1.00x, 12500 = 1.25x). */
    markupBps: integer("markup_bps").notNull().default(10000),
    dimensionsJson: jsonb("dimensions_json").$type<readonly string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("wakebox_stripe_meter_rules_org_idx").on(t.orgId),
  }),
);

/** Idempotent outbox for serialized Stripe Billing Meter event deliveries & DLQ replay. */
export const wakeboxStripeMeterOutbox = pgTable(
  "wakebox_stripe_meter_outbox",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => wakeboxAgents.id, { onDelete: "set null" }),
    ruleId: text("rule_id").references(() => wakeboxStripeMeterRules.id, { onDelete: "set null" }),
    /** Deterministic Stripe deduplication identifier: `sm_<id>`. */
    identifier: text("identifier").notNull(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    eventName: text("event_name").notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    payloadJson: jsonb("payload_json").$type<Record<string, string>>().notNull(),
    eventTimestamp: timestamp("event_timestamp").notNull(),
    status: text("status")
      .$type<"pending" | "delivered" | "failed" | "dlq">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    identifierUidx: uniqueIndex("wakebox_stripe_meter_outbox_ident_uidx").on(t.identifier),
    orgStatusIdx: index("wakebox_stripe_meter_outbox_org_status_idx").on(
      t.orgId,
      t.status,
      t.createdAt,
    ),
  }),
);

export type WakeboxPlanId = "starter" | "platform" | "enterprise";
export type WakeboxSubscriptionStatus =
  "free" | "active" | "trialing" | "past_due" | "canceled" | "unpaid";

/** Wakebox platform billing subscription (Starter $0 / Platform $29/mo + metered usage). */
export const wakeboxSubscriptions = pgTable(
  "wakebox_subscriptions",
  {
    orgId: text("org_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    plan: text("plan").$type<WakeboxPlanId>().notNull().default("starter"),
    status: text("status").$type<WakeboxSubscriptionStatus>().notNull().default("free"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripePlatformPriceId: text("stripe_platform_price_id"),
    /** Monthly included usage credit in micro-USD ($10.00 = 10_000_000 on Platform). */
    includedCreditMicroUsd: bigint("included_credit_micro_usd", { mode: "number" })
      .notNull()
      .default(0),
    includedAgents: integer("included_agents").notNull().default(3),
    currentPeriodStart: timestamp("current_period_start"),
    currentPeriodEnd: timestamp("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    stripeCustomerIdx: index("wakebox_subscriptions_customer_idx").on(t.stripeCustomerId),
    stripeSubIdx: index("wakebox_subscriptions_sub_idx").on(t.stripeSubscriptionId),
  }),
);

export type WakeboxPlatformUsageKind = "compute" | "storage" | "memory" | "proxy" | "agent_fee";

/** Idempotent platform usage outbox reported to Wakebox's own Stripe Billing Meters. */
export const wakeboxPlatformUsageOutbox = pgTable(
  "wakebox_platform_usage_outbox",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => wakeboxAgents.id, { onDelete: "set null" }),
    kind: text("kind").$type<WakeboxPlatformUsageKind>().notNull(),
    grossMicroUsd: bigint("gross_micro_usd", { mode: "number" }).notNull(),
    billableMicroUsd: bigint("billable_micro_usd", { mode: "number" }).notNull(),
    stripeEventIdentifier: text("stripe_event_identifier").notNull(),
    stripeReportedAt: timestamp("stripe_reported_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    identUidx: uniqueIndex("wakebox_platform_usage_ident_uidx").on(t.stripeEventIdentifier),
    orgCreatedIdx: index("wakebox_platform_usage_org_created_idx").on(t.orgId, t.createdAt),
  }),
);

// Canonical machine-oriented table aliases
export const wakeboxMachines = wakeboxAgents;
export const wakeboxMachineTools = wakeboxAgentTools;
export const wakeboxMachineSecrets = wakeboxAgentSecrets;
export const wakeboxMachineSchedules = wakeboxAgentSchedules;
export const wakeboxMachineRuns = wakeboxAgentRuns;
export const wakeboxMachineRepoBindings = wakeboxAgentRepoBindings;
export const wakeboxMachineThreads = wakeboxThreads;
