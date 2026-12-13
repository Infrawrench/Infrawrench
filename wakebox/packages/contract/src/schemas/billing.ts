import { Schema } from "effect";
import {
  AlertChannelTypeSchema,
  AlertSignalSchema,
  JsonObjectSchema,
  MeterMetricSchema,
  ProviderFamilySchema,
} from "./common";

export const ProviderKeySchema = Schema.Struct({
  id: Schema.String,
  provider: ProviderFamilySchema,
  label: Schema.String,
  keyHint: Schema.String,
  isDefault: Schema.Boolean,
  createdAt: Schema.String,
});

export const CreateProviderKeyPayloadSchema = Schema.Struct({
  provider: ProviderFamilySchema,
  label: Schema.String,
  apiKey: Schema.String,
  isDefault: Schema.optional(Schema.Boolean),
});

export const OrgSecretSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  version: Schema.Number,
  updatedAt: Schema.String,
});

export const CreateOrgSecretPayloadSchema = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  description: Schema.optional(Schema.String),
});

export const ApiKeySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  keyPrefix: Schema.String,
  scopes: Schema.Array(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const CreateApiKeyPayloadSchema = Schema.Struct({
  name: Schema.String,
  scopes: Schema.optional(Schema.Array(Schema.String)),
});

export const StripeIntegrationSchema = Schema.Struct({
  configured: Schema.Boolean,
  keyHint: Schema.NullOr(Schema.String),
  mode: Schema.NullOr(Schema.Literals(["live", "test"])),
  deliveryMode: Schema.Literals(["v1_events", "v2_stream"]),
  enabled: Schema.Boolean,
  lastVerifiedAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
});

export const PutStripeIntegrationPayloadSchema = Schema.Struct({
  apiKey: Schema.String,
  deliveryMode: Schema.optional(Schema.Literals(["v1_events", "v2_stream"])),
  enabled: Schema.optional(Schema.Boolean),
});

export const StripeMeterDiscoverySchema = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  eventName: Schema.String,
  customerPayloadKey: Schema.String,
  valuePayloadKey: Schema.String,
  status: Schema.String,
});

export const StripeMeterRuleSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  metric: MeterMetricSchema,
  stripeMeterId: Schema.NullOr(Schema.String),
  eventName: Schema.String,
  customerPayloadKey: Schema.String,
  valuePayloadKey: Schema.String,
  unitDivisor: Schema.Number,
  markupBps: Schema.Number,
  dimensions: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  createdAt: Schema.String,
});

export const UpsertStripeMeterRulePayloadSchema = Schema.Struct({
  name: Schema.String,
  metric: MeterMetricSchema,
  stripeMeterId: Schema.optional(Schema.String),
  eventName: Schema.String,
  customerPayloadKey: Schema.optional(Schema.String),
  valuePayloadKey: Schema.optional(Schema.String),
  unitDivisor: Schema.optional(Schema.Number),
  markupBps: Schema.optional(Schema.Number),
  dimensions: Schema.optional(Schema.Array(Schema.String)),
  enabled: Schema.optional(Schema.Boolean),
});

export const StripeDeliverySchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.NullOr(Schema.String),
  ruleId: Schema.NullOr(Schema.String),
  identifier: Schema.String,
  stripeCustomerId: Schema.String,
  eventName: Schema.String,
  value: Schema.Number,
  status: Schema.Literals(["pending", "delivered", "failed", "dlq"]),
  attempts: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  deliveredAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const AlertChannelSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: AlertChannelTypeSchema,
  enabled: Schema.Boolean,
  createdAt: Schema.String,
});

export const CreateAlertChannelPayloadSchema = Schema.Struct({
  name: Schema.String,
  type: AlertChannelTypeSchema,
  config: JsonObjectSchema,
  enabled: Schema.optional(Schema.Boolean),
});

export const AlertEventSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.NullOr(Schema.String),
  ruleId: Schema.NullOr(Schema.String),
  signal: AlertSignalSchema,
  state: Schema.Literals(["firing", "resolved"]),
  summary: Schema.String,
  details: JsonObjectSchema,
  resolvedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const MachineUsageSummarySchema = Schema.Struct({
  machineId: Schema.String,
  totalCostMicroUsd: Schema.Number,
  window1hMicroUsd: Schema.Number,
  window24hMicroUsd: Schema.Number,
  window30dMicroUsd: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  llmCalls: Schema.Number,
  computeActiveSeconds: Schema.Number,
});

export const MachineMetricSampleSchema = Schema.Struct({
  timestampMs: Schema.Number,
  cpuPercent: Schema.Number,
  memoryBytes: Schema.Number,
  memoryLimitBytes: Schema.Number,
  throttledPeriods: Schema.Number,
  awakeSeconds: Schema.Number,
});

export const RunnerSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tokenPrefix: Schema.String,
  version: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "online", "draining", "offline"]),
  lastSeenAt: Schema.NullOr(Schema.String),
  capacity: Schema.NullOr(
    Schema.Struct({
      vcpus: Schema.Number,
      memoryMiB: Schema.Number,
      activeMicroVms: Schema.Number,
      maxMicroVms: Schema.Number,
      backend: Schema.Literals(["firecracker", "oci"]),
      region: Schema.optional(Schema.String),
    }),
  ),
  createdAt: Schema.String,
});

export const WakeboxPlanIdSchema = Schema.Literals(["starter", "platform", "enterprise"]);
export const WakeboxSubscriptionStatusSchema = Schema.Literals([
  "free",
  "active",
  "trialing",
  "past_due",
  "canceled",
  "unpaid",
]);

export const PlatformSubscriptionSchema = Schema.Struct({
  plan: WakeboxPlanIdSchema,
  status: WakeboxSubscriptionStatusSchema,
  stripeConfigured: Schema.Boolean,
  hasStripeCustomer: Schema.Boolean,
  monthlyBaseUsd: Schema.NullOr(Schema.Number),
  includedMachines: Schema.Number,
  activeMachines: Schema.Number,
  includedCreditMicroUsd: Schema.Number,
  periodGrossUsageMicroUsd: Schema.Number,
  periodBillableUsageMicroUsd: Schema.Number,
  currentPeriodStart: Schema.NullOr(Schema.String),
  currentPeriodEnd: Schema.NullOr(Schema.String),
  cancelAtPeriodEnd: Schema.Boolean,
});

export const CreatePlatformCheckoutPayloadSchema = Schema.Struct({
  plan: Schema.optional(Schema.Literals(["platform"])),
  successUrl: Schema.optional(Schema.String),
  cancelUrl: Schema.optional(Schema.String),
});

export const PlatformCheckoutSessionSchema = Schema.Struct({
  sessionId: Schema.String,
  url: Schema.String,
});

export const PlatformBillingPortalPayloadSchema = Schema.Struct({
  returnUrl: Schema.optional(Schema.String),
});

export const PlatformBillingPortalSchema = Schema.Struct({
  url: Schema.String,
});
