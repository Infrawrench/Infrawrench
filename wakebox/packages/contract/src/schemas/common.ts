import { Schema } from "effect";

export const OkResponse = Schema.Struct({
  ok: Schema.Literal(true),
});

export const ProviderFamilySchema = Schema.Literals(["anthropic", "openai", "google"]);
export const RuntimeModeSchema = Schema.Literals(["managed", "byo_runner"]);
export const InstanceTierSchema = Schema.Literals([
  "lite",
  "basic",
  "standard-1",
  "standard-2",
  "standard-3",
  "standard-4",
]);
export const EgressPolicySchema = Schema.Literals(["public_internet", "proxy_only"]);
export const MachineStatusSchema = Schema.Literals([
  "sleeping",
  "waking",
  "running",
  "checkpointing",
  "paused_budget",
  "killed",
]);
export const ThreadStatusSchema = Schema.Literals(["active", "archived"]);
export const MemoryScopeSchema = Schema.Literals(["machine", "end_user", "org"]);
export const ScopeAccessSchema = Schema.Literals(["read_write", "read_only", "disabled"]);
export const SecretTargetSchema = Schema.Literals(["file", "env", "http_header"]);
export const SecretFormatSchema = Schema.Literals(["raw", "base64", "dotenv", "json"]);
export const GitProviderSchema = Schema.Literals(["github", "ombud"]);
export const GitPermissionSchema = Schema.Literals(["read", "write_branch", "write"]);
export const ScheduleKindSchema = Schema.Literals(["cron", "once"]);
export const SessionModeSchema = Schema.Literals([
  "new_session",
  "reuse_schedule_session",
  "main_session",
]);
export const OverlapPolicySchema = Schema.Literals(["skip", "queue", "cancel_previous"]);
export const AlertChannelTypeSchema = Schema.Literals(["webhook", "slack", "email", "pagerduty"]);
export const AlertSignalSchema = Schema.Literals([
  "cpu_sustained",
  "memory_pressure",
  "long_wake",
  "budget_threshold",
  "burn_rate",
  "webhook_failure",
  "meter_failure",
]);
export const MeterMetricSchema = Schema.Literals([
  "ai_input_tokens",
  "ai_output_tokens",
  "ai_cached_tokens",
  "ai_reasoning_tokens",
  "ai_total_tokens",
  "ai_cost_microusd",
  "container_active_seconds",
  "container_cpu_seconds",
  "webhook_tool_calls",
  "machine_turns",
]);

export const JsonObjectSchema = Schema.Record(Schema.String, Schema.Unknown);

export const WakeboxSessionSchema = Schema.Struct({
  user: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      email: Schema.String,
      displayName: Schema.NullOr(Schema.String),
    }),
  ),
  organization: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      displayName: Schema.String,
    }),
  ),
  signInUrl: Schema.String,
});
