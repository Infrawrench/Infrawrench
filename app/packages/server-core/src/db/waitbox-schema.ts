/**
 * Waitbox (waitbox.io) Postgres schema.
 *
 * Lives in server-core (following `git-schema.ts` and `git-hosting-schema.ts`)
 * and is migrated by `app/packages/web`'s Drizzle migrations so the Waitbox
 * Cloudflare Worker (`waitbox/packages/worker`) and the Infrawrench app share
 * the same organizations, users, and Waitbox tables.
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

export type WaitboxRuntimeMode = "managed" | "byo_runner";
export type WaitboxInstanceTier =
  "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
export type WaitboxEgressPolicy = "public_internet" | "proxy_only";
export type WaitboxAgentStatus =
  "sleeping" | "waking" | "running" | "checkpointing" | "paused_budget" | "killed";
export type WaitboxProviderFamily = "anthropic" | "openai" | "google";
export type WaitboxMemoryScope = "agent" | "end_user" | "org";
export type WaitboxMemoryOrigin = "customer" | "agent";
export type WaitboxSecretTarget = "file" | "env" | "http_header";
export type WaitboxSecretFormat = "raw" | "base64" | "dotenv" | "json";
export type WaitboxGitProvider = "github" | "ombud";
export type WaitboxGitPermission = "read" | "write_branch" | "write";
export type WaitboxScheduleKind = "cron" | "once";
export type WaitboxSessionMode = "new_session" | "reuse_schedule_session" | "main_session";
export type WaitboxOverlapPolicy = "skip" | "queue" | "cancel_previous";
export type WaitboxCheckpointTrigger = "turn_end" | "periodic" | "pre_sleep" | "manual";
export type WaitboxAlertChannelType = "webhook" | "slack" | "email" | "pagerduty";
export type WaitboxAlertSignal =
  | "cpu_sustained"
  | "memory_pressure"
  | "long_wake"
  | "budget_threshold"
  | "burn_rate"
  | "webhook_failure"
  | "meter_failure";
export type WaitboxMeterMetric =
  | "ai_input_tokens"
  | "ai_output_tokens"
  | "ai_cached_tokens"
  | "ai_reasoning_tokens"
  | "ai_total_tokens"
  | "ai_cost_microusd"
  | "container_active_seconds"
  | "container_cpu_seconds"
  | "webhook_tool_calls"
  | "agent_turns";

export interface WaitboxBuiltinToolsConfig {
  readonly bash: boolean;
  readonly read: boolean;
  readonly write: boolean;
  readonly edit: boolean;
  readonly webfetch: boolean;
}

export interface WaitboxSleepPolicyConfig {
  readonly idleTimeoutSeconds: number;
  readonly checkpointIntervalSeconds: number;
  readonly maxContinuousWakeSeconds?: number | undefined;
}

export interface WaitboxBudgetConfig {
  readonly maxPerTurnMicroUsd?: number | undefined;
  readonly max1hMicroUsd?: number | undefined;
  readonly max24hMicroUsd?: number | undefined;
  readonly max30dMicroUsd?: number | undefined;
  readonly maxLifetimeMicroUsd?: number | undefined;
  readonly maxLlmCallsPerMinute?: number | undefined;
  readonly maxToolErrorStreak?: number | undefined;
}

export interface WaitboxSchedulingPolicyConfig {
  readonly allowAgentSelfSchedule: boolean;
  readonly maxSchedules: number;
  readonly minIntervalSeconds: number;
  readonly maxRunsPerDay: number;
}

export interface WaitboxMemoryPolicyConfig {
  readonly enabled: boolean;
  readonly agentAccess: "read_write" | "read_only" | "disabled";
  readonly endUserAccess: "read_write" | "read_only" | "disabled";
  readonly orgAccess: "read_write" | "read_only" | "disabled";
  readonly maxMemories: number;
  readonly maxBytesPerMemory: number;
  readonly maxPinnedTokens: number;
  readonly semanticSearchEnabled?: boolean | undefined;
}

export interface WaitboxAgentBillingConfig {
  readonly stripeCustomerId?: string | undefined;
  readonly endUserId?: string | undefined;
}

export interface WaitboxToolWebhookConfig {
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

export interface WaitboxToolPolicyConfig {
  readonly maxCallsPerMinute: number;
  readonly maxResponseBytes: number;
  readonly requireApproval: boolean;
}

export interface WaitboxBrandingTheme {
  readonly accentColor: string;
  readonly surfaceColor: string;
  readonly textColor: string;
  readonly borderRadius: string;
  readonly fontFamily?: string | undefined;
  readonly colorScheme: "light" | "dark" | "auto";
}

export interface WaitboxRunnerCapacity {
  readonly vcpus: number;
  readonly memoryMiB: number;
  readonly activeMicroVms: number;
  readonly maxMicroVms: number;
  readonly backend: "firecracker" | "oci";
  readonly region?: string;
}

/** Org-scoped programmatic API keys (`wbk_...`, keyed-hashed at rest). */
export const waitboxApiKeys = pgTable(
  "waitbox_api_keys",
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
    keyHashIdx: uniqueIndex("waitbox_api_keys_hash_uidx").on(t.keyHash),
    orgIdx: index("waitbox_api_keys_org_idx").on(t.orgId),
  }),
);

/** BYOK LLM provider API keys (Anthropic, OpenAI, Google), AEAD-encrypted at rest. */
export const waitboxProviderKeys = pgTable(
  "waitbox_provider_keys",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text("provider").$type<WaitboxProviderFamily>().notNull(),
    label: text("label").notNull(),
    keyHint: text("key_hint").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgProviderIdx: index("waitbox_provider_keys_org_provider_idx").on(t.orgId, t.provider),
  }),
);

/** Shared organization secrets referenced by webhook tools or container secret mounts (`sec_...`). */
export const waitboxOrgSecrets = pgTable(
  "waitbox_org_secrets",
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
    orgNameUidx: uniqueIndex("waitbox_org_secrets_org_name_uidx").on(t.orgId, t.name),
  }),
);

/** Customer BYO `waitbox-runner` hosts and managed fleet runner registrations. */
export const waitboxRunners = pgTable(
  "waitbox_runners",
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
    capacityJson: jsonb("capacity_json").$type<WaitboxRunnerCapacity | null>(),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    tokenHashUidx: uniqueIndex("waitbox_runners_token_hash_uidx").on(t.tokenHash),
    orgIdx: index("waitbox_runners_org_idx").on(t.orgId),
  }),
);

/** Addressable, long-lived OpenCode agent containers (`wb_...`). */
export const waitboxAgents = pgTable(
  "waitbox_agents",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    runtimeMode: text("runtime_mode").$type<WaitboxRuntimeMode>().notNull().default("managed"),
    instanceTier: text("instance_tier").$type<WaitboxInstanceTier>().notNull().default("basic"),
    runnerId: text("runner_id").references(() => waitboxRunners.id, { onDelete: "set null" }),
    model: text("model").notNull(),
    providerKeyId: text("provider_key_id").references(() => waitboxProviderKeys.id, {
      onDelete: "set null",
    }),
    systemPrompt: text("system_prompt").notNull().default(""),
    egressPolicy: text("egress_policy")
      .$type<WaitboxEgressPolicy>()
      .notNull()
      .default("public_internet"),
    builtinToolsJson: jsonb("builtin_tools_json")
      .$type<WaitboxBuiltinToolsConfig>()
      .notNull()
      .default({ bash: true, read: true, write: true, edit: true, webfetch: true }),
    sleepPolicyJson: jsonb("sleep_policy_json")
      .$type<WaitboxSleepPolicyConfig>()
      .notNull()
      .default({ idleTimeoutSeconds: 120, checkpointIntervalSeconds: 300 }),
    budgetJson: jsonb("budget_json").$type<WaitboxBudgetConfig>().notNull().default({}),
    schedulingPolicyJson: jsonb("scheduling_policy_json")
      .$type<WaitboxSchedulingPolicyConfig>()
      .notNull()
      .default({
        allowAgentSelfSchedule: false,
        maxSchedules: 10,
        minIntervalSeconds: 300,
        maxRunsPerDay: 48,
      }),
    memoryPolicyJson: jsonb("memory_policy_json")
      .$type<WaitboxMemoryPolicyConfig>()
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
    billingJson: jsonb("billing_json").$type<WaitboxAgentBillingConfig>().notNull().default({}),
    status: text("status").$type<WaitboxAgentStatus>().notNull().default("sleeping"),
    activeWakeEpoch: integer("active_wake_epoch").notNull().default(0),
    activeSessionId: text("active_session_id"),
    lastWokeAt: timestamp("last_woke_at"),
    lastSleptAt: timestamp("last_slept_at"),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("waitbox_agents_org_idx").on(t.orgId),
    orgActiveIdx: index("waitbox_agents_org_active_idx")
      .on(t.orgId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
  }),
);

/** Webhook-backed custom MCP tools bound to an agent. */
export const waitboxAgentTools = pgTable(
  "waitbox_agent_tools",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    inputSchemaJson: jsonb("input_schema_json").$type<Record<string, unknown>>().notNull(),
    webhookJson: jsonb("webhook_json").$type<WaitboxToolWebhookConfig>().notNull(),
    policyJson: jsonb("policy_json")
      .$type<WaitboxToolPolicyConfig>()
      .notNull()
      .default({ maxCallsPerMinute: 30, maxResponseBytes: 65536, requireApproval: false }),
    signingSecretCiphertext: text("signing_secret_ciphertext"),
    signingSecretIv: text("signing_secret_iv"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    agentNameUidx: uniqueIndex("waitbox_agent_tools_agent_name_uidx").on(t.agentId, t.name),
  }),
);

/** Scoped runtime secrets hydrated into RAM-only tmpfs, env, or http_header proxy. */
export const waitboxAgentSecrets = pgTable(
  "waitbox_agent_secrets",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    target: text("target").$type<WaitboxSecretTarget>().notNull().default("file"),
    format: text("format").$type<WaitboxSecretFormat>().notNull().default("raw"),
    mountAlias: text("mount_alias"),
    fileMode: text("file_mode").notNull().default("0400"),
    httpHostAllowlist: text("http_host_allowlist"),
    httpHeaderName: text("http_header_name"),
    secretRefId: text("secret_ref_id").references(() => waitboxOrgSecrets.id, {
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
    agentNameUidx: uniqueIndex("waitbox_agent_secrets_agent_name_uidx").on(t.agentId, t.name),
  }),
);

/** Provisioned crons and agent self-scheduled timers executed via Durable Object Alarms. */
export const waitboxAgentSchedules = pgTable(
  "waitbox_agent_schedules",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<WaitboxScheduleKind>().notNull(),
    cronExpression: text("cron_expression"),
    timezone: text("timezone").notNull().default("UTC"),
    runAt: timestamp("run_at"),
    prompt: text("prompt").notNull(),
    modelOverride: text("model_override"),
    maxCostMicroUsd: integer("max_cost_micro_usd"),
    sessionMode: text("session_mode").$type<WaitboxSessionMode>().notNull().default("new_session"),
    overlapPolicy: text("overlap_policy").$type<WaitboxOverlapPolicy>().notNull().default("skip"),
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
    agentIdx: index("waitbox_agent_schedules_agent_idx").on(t.agentId),
    nextRunIdx: index("waitbox_agent_schedules_next_run_idx").on(t.agentId, t.nextRunAt),
  }),
);

/** Agent message runs (API turns, scheduled triggers, webhook wakes). */
export const waitboxAgentRuns = pgTable(
  "waitbox_agent_runs",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    sessionId: text("session_id"),
    scheduleId: text("schedule_id").references(() => waitboxAgentSchedules.id, {
      onDelete: "set null",
    }),
    trigger: text("trigger").$type<"api" | "schedule" | "webhook">().notNull().default("api"),
    model: text("model").notNull(),
    promptPreview: text("prompt_preview").notNull(),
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
    agentCreatedIdx: index("waitbox_agent_runs_agent_created_idx").on(t.agentId, t.createdAt),
    orgCreatedIdx: index("waitbox_agent_runs_org_created_idx").on(t.orgId, t.createdAt),
  }),
);

/** Centralized, durable long-term memories scoped by `agent`, `end_user`, or `org`. */
export const waitboxMemories = pgTable(
  "waitbox_memories",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    scope: text("scope").$type<WaitboxMemoryScope>().notNull(),
    agentId: text("agent_id").references(() => waitboxAgents.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id"),
    namespace: text("namespace").notNull().default("default"),
    key: text("key"),
    content: text("content").notNull(),
    tagsJson: jsonb("tags_json").$type<readonly string[]>().notNull().default([]),
    pinned: boolean("pinned").notNull().default(false),
    locked: boolean("locked").notNull().default(false),
    origin: text("origin").$type<WaitboxMemoryOrigin>().notNull().default("customer"),
    searchTsv: tsvector("search_tsv"),
    /** Optional float embedding vector serialized as JSON array when pgvector is unavailable. */
    embeddingJson: jsonb("embedding_json").$type<readonly number[] | null>(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgScopeIdx: index("waitbox_memories_org_scope_idx").on(t.orgId, t.scope),
    agentIdx: index("waitbox_memories_agent_idx").on(t.agentId, t.pinned),
    endUserIdx: index("waitbox_memories_end_user_idx").on(t.orgId, t.endUserId),
    keyUidx: uniqueIndex("waitbox_memories_scope_key_uidx")
      .on(t.orgId, t.scope, t.agentId, t.endUserId, t.namespace, t.key)
      .where(sql`${t.key} is not null`),
  }),
);

/** Versioned R2 workspace + opencode.db checkpoints for sleep/wake durability and rollback. */
export const waitboxWorkspaceCheckpoints = pgTable(
  "waitbox_workspace_checkpoints",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    r2WorkspaceKey: text("r2_workspace_key").notNull(),
    r2DbKey: text("r2_db_key").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    trigger: text("trigger").$type<WaitboxCheckpointTrigger>().notNull(),
    sha256: text("sha256"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentCreatedIdx: index("waitbox_workspace_checkpoints_agent_idx").on(t.agentId, t.createdAt),
  }),
);

/** Immutable per-LLM-call settlement ledger written by proxy.waitbox.io. */
export const waitboxLlmUsageLedger = pgTable(
  "waitbox_llm_usage_ledger",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => waitboxAgentRuns.id, { onDelete: "set null" }),
    provider: text("provider").$type<WaitboxProviderFamily>().notNull(),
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
    agentCreatedIdx: index("waitbox_llm_usage_agent_created_idx").on(t.agentId, t.createdAt),
    orgCreatedIdx: index("waitbox_llm_usage_org_created_idx").on(t.orgId, t.createdAt),
  }),
);

/** Audit log of every MCP webhook / built-in tool invocation. */
export const waitboxToolCallLogs = pgTable(
  "waitbox_tool_call_logs",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => waitboxAgentRuns.id, { onDelete: "set null" }),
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
    agentCreatedIdx: index("waitbox_tool_call_logs_agent_idx").on(t.agentId, t.createdAt),
  }),
);

/** Alert delivery destinations (Webhook, Slack, Email, PagerDuty). */
export const waitboxAlertChannels = pgTable(
  "waitbox_alert_channels",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<WaitboxAlertChannelType>().notNull(),
    configCiphertext: text("config_ciphertext").notNull(),
    configIv: text("config_iv").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("waitbox_alert_channels_org_idx").on(t.orgId),
  }),
);

/** Alert rules covering CPU, memory/OOM, long wake, budget thresholds, burn-rate spikes, and failures. */
export const waitboxAlertRules = pgTable(
  "waitbox_alert_rules",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => waitboxAgents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    signal: text("signal").$type<WaitboxAlertSignal>().notNull(),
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
    orgIdx: index("waitbox_alert_rules_org_idx").on(t.orgId),
    agentIdx: index("waitbox_alert_rules_agent_idx").on(t.agentId),
  }),
);

/** Fired and resolved alert events with deduplication per (agentId, ruleId). */
export const waitboxAlertEvents = pgTable(
  "waitbox_alert_events",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => waitboxAgents.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").references(() => waitboxAlertRules.id, { onDelete: "set null" }),
    signal: text("signal").$type<WaitboxAlertSignal>().notNull(),
    state: text("state").$type<"firing" | "resolved">().notNull().default("firing"),
    summary: text("summary").notNull(),
    detailsJson: jsonb("details_json").$type<Record<string, unknown>>().notNull().default({}),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgCreatedIdx: index("waitbox_alert_events_org_created_idx").on(t.orgId, t.createdAt),
    agentRuleIdx: index("waitbox_alert_events_agent_rule_idx").on(t.agentId, t.ruleId, t.state),
  }),
);

/** White-label branding profiles & Cloudflare for SaaS custom Connect domains. */
export const waitboxBrandingProfiles = pgTable(
  "waitbox_branding_profiles",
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
    themeJson: jsonb("theme_json").$type<WaitboxBrandingTheme>().notNull().default({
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
    orgIdx: index("waitbox_branding_profiles_org_idx").on(t.orgId),
    domainUidx: uniqueIndex("waitbox_branding_profiles_domain_uidx")
      .on(t.customDomain)
      .where(sql`${t.customDomain} is not null`),
  }),
);

/** Short-lived White-Label Git Connect sessions (`wbcs_...`). */
export const waitboxConnectSessions = pgTable(
  "waitbox_connect_sessions",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    brandingId: text("branding_id").references(() => waitboxBrandingProfiles.id, {
      onDelete: "set null",
    }),
    endUserId: text("end_user_id").notNull(),
    providersJson: jsonb("providers_json")
      .$type<readonly WaitboxGitProvider[]>()
      .notNull()
      .default(["github", "ombud"]),
    permissions: text("permissions").$type<WaitboxGitPermission>().notNull().default("read"),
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
    orgIdx: index("waitbox_connect_sessions_org_idx").on(t.orgId),
    agentIdx: index("waitbox_connect_sessions_agent_idx").on(t.agentId),
  }),
);

/** End-user Git provider connections (GitHub App installation or Ombud OAuth 2.1 tokens). */
export const waitboxGitConnections = pgTable(
  "waitbox_git_connections",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id").notNull(),
    provider: text("provider").$type<WaitboxGitProvider>().notNull(),
    brandingId: text("branding_id").references(() => waitboxBrandingProfiles.id, {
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
    orgEndUserIdx: index("waitbox_git_connections_org_user_idx").on(t.orgId, t.endUserId),
  }),
);

/** Single-repository bindings mounted into an agent via proxy.waitbox.io/git/:bindingId.git. */
export const waitboxAgentRepoBindings = pgTable(
  "waitbox_agent_repo_bindings",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => waitboxAgents.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => waitboxGitConnections.id, { onDelete: "cascade" }),
    provider: text("provider").$type<WaitboxGitProvider>().notNull(),
    repoOwner: text("repo_owner").notNull(),
    repoName: text("repo_name").notNull(),
    repoExternalId: text("repo_external_id"),
    defaultBranch: text("default_branch").notNull().default("main"),
    targetPath: text("target_path").notNull().default("/workspace/repo"),
    permissions: text("permissions").$type<WaitboxGitPermission>().notNull().default("read"),
    allowedPushRefPrefix: text("allowed_push_ref_prefix"),
    lastSyncedAt: timestamp("last_synced_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    agentIdx: index("waitbox_agent_repo_bindings_agent_idx").on(t.agentId),
    connectionIdx: index("waitbox_agent_repo_bindings_conn_idx").on(t.connectionId),
  }),
);

/** Customer's own Stripe Restricted API Key integration for live B2B2C Billing Meter sync. */
export const waitboxStripeIntegrations = pgTable("waitbox_stripe_integrations", {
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
export const waitboxStripeMeterRules = pgTable(
  "waitbox_stripe_meter_rules",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    metric: text("metric").$type<WaitboxMeterMetric>().notNull(),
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
    orgIdx: index("waitbox_stripe_meter_rules_org_idx").on(t.orgId),
  }),
);

/** Idempotent outbox for serialized Stripe Billing Meter event deliveries & DLQ replay. */
export const waitboxStripeMeterOutbox = pgTable(
  "waitbox_stripe_meter_outbox",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => waitboxAgents.id, { onDelete: "set null" }),
    ruleId: text("rule_id").references(() => waitboxStripeMeterRules.id, { onDelete: "set null" }),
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
    identifierUidx: uniqueIndex("waitbox_stripe_meter_outbox_ident_uidx").on(t.identifier),
    orgStatusIdx: index("waitbox_stripe_meter_outbox_org_status_idx").on(
      t.orgId,
      t.status,
      t.createdAt,
    ),
  }),
);
