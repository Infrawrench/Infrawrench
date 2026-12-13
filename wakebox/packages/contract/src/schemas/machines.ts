import { Schema } from "effect";
import {
  EgressPolicySchema,
  InstanceTierSchema,
  JsonObjectSchema,
  MachineStatusSchema,
  OverlapPolicySchema,
  RuntimeModeSchema,
  ScheduleKindSchema,
  ScopeAccessSchema,
  SecretFormatSchema,
  SecretTargetSchema,
  SessionModeSchema,
  ThreadStatusSchema,
} from "./common";

export const BuiltinToolsSchema = Schema.Struct({
  bash: Schema.Boolean,
  read: Schema.Boolean,
  write: Schema.Boolean,
  edit: Schema.Boolean,
  webfetch: Schema.Boolean,
});

export const SleepPolicySchema = Schema.Struct({
  idleTimeoutSeconds: Schema.Number,
  checkpointIntervalSeconds: Schema.Number,
  maxContinuousWakeSeconds: Schema.optional(Schema.Number),
  neverSleep: Schema.optional(Schema.Boolean),
});

export const BudgetConfigSchema = Schema.Struct({
  maxPerTurnMicroUsd: Schema.optional(Schema.Number),
  max1hMicroUsd: Schema.optional(Schema.Number),
  max24hMicroUsd: Schema.optional(Schema.Number),
  max30dMicroUsd: Schema.optional(Schema.Number),
  maxLifetimeMicroUsd: Schema.optional(Schema.Number),
  maxLlmCallsPerMinute: Schema.optional(Schema.Number),
  maxToolErrorStreak: Schema.optional(Schema.Number),
});

export const SchedulingPolicySchema = Schema.Struct({
  allowSelfSchedule: Schema.Boolean,
  maxSchedules: Schema.Number,
  minIntervalSeconds: Schema.Number,
  maxRunsPerDay: Schema.Number,
});

export const MemoryPolicySchema = Schema.Struct({
  enabled: Schema.Boolean,
  machineAccess: ScopeAccessSchema,
  endUserAccess: ScopeAccessSchema,
  orgAccess: ScopeAccessSchema,
  maxMemories: Schema.Number,
  maxBytesPerMemory: Schema.Number,
  maxPinnedTokens: Schema.Number,
  semanticSearchEnabled: Schema.optional(Schema.Boolean),
});

export const MachineBillingSchema = Schema.Struct({
  stripeCustomerId: Schema.optional(Schema.String),
  endUserId: Schema.optional(Schema.String),
});

export const WebhookToolAuthSchema = Schema.Struct({
  type: Schema.Literals(["none", "bearer", "header"]),
  headerName: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String),
});

export const WebhookToolInputSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: JsonObjectSchema,
  webhook: Schema.Struct({
    url: Schema.String,
    method: Schema.optional(Schema.Literals(["POST", "PUT"])),
    timeoutMs: Schema.optional(Schema.Number),
    auth: Schema.optional(WebhookToolAuthSchema),
  }),
  policy: Schema.optional(
    Schema.Struct({
      maxCallsPerMinute: Schema.optional(Schema.Number),
      maxResponseBytes: Schema.optional(Schema.Number),
      requireApproval: Schema.optional(Schema.Boolean),
    }),
  ),
});

export const InlineScheduleInputSchema = Schema.Struct({
  name: Schema.String,
  kind: ScheduleKindSchema,
  cronExpression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  runAt: Schema.optional(Schema.String),
  delaySeconds: Schema.optional(Schema.Number),
  prompt: Schema.String,
  modelOverride: Schema.optional(Schema.String),
  maxCostMicroUsd: Schema.optional(Schema.Number),
  sessionMode: Schema.optional(SessionModeSchema),
  overlapPolicy: Schema.optional(OverlapPolicySchema),
  callbackUrl: Schema.optional(Schema.String),
  locked: Schema.optional(Schema.Boolean),
});

export const InlineSecretInputSchema = Schema.Struct({
  name: Schema.String,
  target: Schema.optional(SecretTargetSchema),
  format: Schema.optional(SecretFormatSchema),
  value: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String),
  mountAlias: Schema.optional(Schema.String),
  fileMode: Schema.optional(Schema.String),
  httpHostAllowlist: Schema.optional(Schema.String),
  httpHeaderName: Schema.optional(Schema.String),
  ttlSeconds: Schema.optional(Schema.Number),
});

export const MachineRecordSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  runtimeMode: RuntimeModeSchema,
  instanceTier: InstanceTierSchema,
  runnerId: Schema.NullOr(Schema.String),
  model: Schema.String,
  systemPrompt: Schema.String,
  egressPolicy: EgressPolicySchema,
  builtinTools: BuiltinToolsSchema,
  sleepPolicy: SleepPolicySchema,
  budget: BudgetConfigSchema,
  schedulingPolicy: SchedulingPolicySchema,
  memoryPolicy: MemoryPolicySchema,
  billing: MachineBillingSchema,
  status: MachineStatusSchema,
  activeWakeEpoch: Schema.Number,
  activeSessionId: Schema.NullOr(Schema.String),
  periodAwakeSeconds: Schema.Number,
  lastWokeAt: Schema.NullOr(Schema.String),
  lastSleptAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const CreateMachinePayloadSchema = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  systemPrompt: Schema.optional(Schema.String),
  runtimeMode: Schema.optional(RuntimeModeSchema),
  instanceTier: Schema.optional(InstanceTierSchema),
  runnerId: Schema.optional(Schema.String),
  providerKeyId: Schema.optional(Schema.String),
  egressPolicy: Schema.optional(EgressPolicySchema),
  builtinTools: Schema.optional(BuiltinToolsSchema),
  sleepPolicy: Schema.optional(SleepPolicySchema),
  budget: Schema.optional(BudgetConfigSchema),
  schedulingPolicy: Schema.optional(SchedulingPolicySchema),
  memoryPolicy: Schema.optional(MemoryPolicySchema),
  billing: Schema.optional(MachineBillingSchema),
  tools: Schema.optional(Schema.Array(WebhookToolInputSchema)),
  schedules: Schema.optional(Schema.Array(InlineScheduleInputSchema)),
  secrets: Schema.optional(Schema.Array(InlineSecretInputSchema)),
});

export const UpdateMachinePayloadSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  systemPrompt: Schema.optional(Schema.String),
  instanceTier: Schema.optional(InstanceTierSchema),
  providerKeyId: Schema.optional(Schema.NullOr(Schema.String)),
  egressPolicy: Schema.optional(EgressPolicySchema),
  builtinTools: Schema.optional(BuiltinToolsSchema),
  sleepPolicy: Schema.optional(SleepPolicySchema),
  budget: Schema.optional(BudgetConfigSchema),
  schedulingPolicy: Schema.optional(SchedulingPolicySchema),
  memoryPolicy: Schema.optional(MemoryPolicySchema),
  billing: Schema.optional(MachineBillingSchema),
  tools: Schema.optional(Schema.Array(WebhookToolInputSchema)),
});

export const MachineThreadSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  title: Schema.String,
  modelOverride: Schema.NullOr(Schema.String),
  systemPromptOverride: Schema.NullOr(Schema.String),
  metadata: JsonObjectSchema,
  status: ThreadStatusSchema,
  messageCount: Schema.Number,
  lastMessageAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const CreateThreadPayloadSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  systemPrompt: Schema.optional(Schema.String),
  metadata: Schema.optional(JsonObjectSchema),
});

export const UpdateThreadPayloadSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  systemPrompt: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(ThreadStatusSchema),
  metadata: Schema.optional(JsonObjectSchema),
});

export const SendMessagePayloadSchema = Schema.Struct({
  prompt: Schema.String,
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  maxCostMicroUsd: Schema.optional(Schema.Number),
  stream: Schema.optional(Schema.Boolean),
  callbackUrl: Schema.optional(Schema.String),
  stripeCustomerId: Schema.optional(Schema.String),
  ephemeralSecrets: Schema.optional(Schema.Array(InlineSecretInputSchema)),
});

export const MachineRunSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  scheduleId: Schema.NullOr(Schema.String),
  trigger: Schema.Literals(["api", "schedule", "webhook"]),
  model: Schema.String,
  promptPreview: Schema.String,
  outputText: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "queued",
    "waking",
    "running",
    "completed",
    "failed",
    "cancelled",
    "budget_exceeded",
    "skipped_budget",
  ]),
  errorMessage: Schema.NullOr(Schema.String),
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  costMicroUsd: Schema.Number,
  computeActiveMs: Schema.Number,
  toolCallsCount: Schema.Number,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const MachineSecretSummarySchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  name: Schema.String,
  target: SecretTargetSchema,
  format: SecretFormatSchema,
  mountAlias: Schema.NullOr(Schema.String),
  fileMode: Schema.String,
  httpHostAllowlist: Schema.NullOr(Schema.String),
  httpHeaderName: Schema.NullOr(Schema.String),
  secretRefId: Schema.NullOr(Schema.String),
  version: Schema.Number,
  expiresAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});

export const PutMachineSecretPayloadSchema = Schema.Struct({
  target: Schema.optional(SecretTargetSchema),
  format: Schema.optional(SecretFormatSchema),
  value: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String),
  mountAlias: Schema.optional(Schema.String),
  fileMode: Schema.optional(Schema.String),
  httpHostAllowlist: Schema.optional(Schema.String),
  httpHeaderName: Schema.optional(Schema.String),
  ttlSeconds: Schema.optional(Schema.Number),
});

export const WorkspaceCheckpointSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  sizeBytes: Schema.Number,
  trigger: Schema.Literals(["turn_end", "periodic", "pre_sleep", "manual"]),
  sha256: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const MachineScheduleSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  name: Schema.String,
  kind: ScheduleKindSchema,
  cronExpression: Schema.NullOr(Schema.String),
  timezone: Schema.String,
  runAt: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  modelOverride: Schema.NullOr(Schema.String),
  maxCostMicroUsd: Schema.NullOr(Schema.Number),
  sessionMode: SessionModeSchema,
  overlapPolicy: OverlapPolicySchema,
  callbackUrl: Schema.NullOr(Schema.String),
  locked: Schema.Boolean,
  enabled: Schema.Boolean,
  origin: Schema.Literals(["customer", "machine"]),
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  lastStatus: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const UpdateSchedulePayloadSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  cronExpression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  runAt: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  modelOverride: Schema.optional(Schema.NullOr(Schema.String)),
  maxCostMicroUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  sessionMode: Schema.optional(SessionModeSchema),
  overlapPolicy: Schema.optional(OverlapPolicySchema),
  callbackUrl: Schema.optional(Schema.NullOr(Schema.String)),
  locked: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
});
