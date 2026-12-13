import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import { BadRequest, NotFound, ServiceUnavailable } from "../http/errors";
import {
  AlertChannelSchema,
  AlertEventSchema,
  CreateAlertChannelPayloadSchema,
  CreatePlatformCheckoutPayloadSchema,
  MachineMetricSampleSchema,
  MachineUsageSummarySchema,
  PlatformBillingPortalPayloadSchema,
  PlatformBillingPortalSchema,
  PlatformCheckoutSessionSchema,
  PlatformSubscriptionSchema,
  PutStripeIntegrationPayloadSchema,
  RunnerSchema,
  StripeDeliverySchema,
  StripeIntegrationSchema,
  StripeMeterDiscoverySchema,
  StripeMeterRuleSchema,
  UpsertStripeMeterRulePayloadSchema,
} from "../schemas/billing";
import { JsonObjectSchema, OkResponse } from "../schemas/common";

export class BillingObservabilityGroup extends HttpApiGroup.make("billingObservability")
  .add(
    // Wakebox platform billing (Stripe Checkout, Billing Portal, metered subscription)
    HttpApiEndpoint.get("getPlatformSubscription", "/billing/subscription", {
      success: PlatformSubscriptionSchema,
    }).annotate(
      OpenApi.Summary,
      "Get Wakebox platform plan, Stripe subscription, and period usage",
    ),
    HttpApiEndpoint.post("createPlatformCheckout", "/billing/checkout", {
      payload: CreatePlatformCheckoutPayloadSchema,
      success: PlatformCheckoutSessionSchema,
      error: [BadRequest, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Start Stripe Checkout for Wakebox Platform ($29/mo + metered)"),
    HttpApiEndpoint.post("createPlatformBillingPortal", "/billing/portal", {
      payload: PlatformBillingPortalPayloadSchema,
      success: PlatformBillingPortalSchema,
      error: [BadRequest, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Open Stripe Billing Portal for invoices and payment methods"),

    // Customer Stripe Billing Meter integration
    HttpApiEndpoint.get("getStripeIntegration", "/billing-integrations/stripe", {
      success: StripeIntegrationSchema,
    }).annotate(OpenApi.Summary, "Inspect customer Stripe Billing Meter integration status"),
    HttpApiEndpoint.put("putStripeIntegration", "/billing-integrations/stripe", {
      payload: PutStripeIntegrationPayloadSchema,
      success: StripeIntegrationSchema,
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "Save encrypted Restricted Stripe API key (rk_...)"),
    HttpApiEndpoint.delete("deleteStripeIntegration", "/billing-integrations/stripe", {
      success: OkResponse,
    }).annotate(OpenApi.Summary, "Disconnect customer Stripe integration"),
    HttpApiEndpoint.post("testStripeIntegration", "/billing-integrations/stripe/test", {
      success: Schema.Struct({ ok: Schema.Boolean, detail: Schema.String }),
      error: [BadRequest, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Verify customer Stripe key permissions"),
    HttpApiEndpoint.get("listStripeMeters", "/billing-integrations/stripe/meters", {
      success: Schema.Struct({ meters: Schema.Array(StripeMeterDiscoverySchema) }),
      error: [BadRequest, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Discover existing Stripe Billing Meters for dropdown picker"),
    HttpApiEndpoint.get("listStripeMeterRules", "/billing-integrations/stripe/rules", {
      success: Schema.Struct({ rules: Schema.Array(StripeMeterRuleSchema) }),
    }).annotate(OpenApi.Summary, "List metric-to-Stripe meter rules"),
    HttpApiEndpoint.post("createStripeMeterRule", "/billing-integrations/stripe/rules", {
      payload: UpsertStripeMeterRulePayloadSchema,
      success: StripeMeterRuleSchema,
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "Create a Stripe Billing Meter rule with optional markup/divisor"),
    HttpApiEndpoint.patch("updateStripeMeterRule", "/billing-integrations/stripe/rules/:id", {
      params: { id: Schema.String },
      payload: UpsertStripeMeterRulePayloadSchema,
      success: StripeMeterRuleSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Update a Stripe Billing Meter rule"),
    HttpApiEndpoint.delete("deleteStripeMeterRule", "/billing-integrations/stripe/rules/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a Stripe Billing Meter rule"),
    HttpApiEndpoint.get("listStripeDeliveries", "/billing-integrations/stripe/deliveries", {
      success: Schema.Struct({ deliveries: Schema.Array(StripeDeliverySchema) }),
    }).annotate(OpenApi.Summary, "Inspect recent Stripe Billing Meter outbox deliveries & DLQ"),
    HttpApiEndpoint.post(
      "replayStripeDeliveries",
      "/billing-integrations/stripe/deliveries/replay",
      {
        payload: Schema.Struct({ ids: Schema.optional(Schema.Array(Schema.String)) }),
        success: Schema.Struct({ replayed: Schema.Number }),
      },
    ).annotate(OpenApi.Summary, "Replay failed or DLQ Stripe meter deliveries"),

    // Observability & Alerts
    HttpApiEndpoint.get("getMachineUsage", "/machines/:id/usage", {
      params: { id: Schema.String },
      success: MachineUsageSummarySchema,
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "Get real-time LLM spend and active compute summary for a machine",
    ),
    HttpApiEndpoint.get("getMachineMetrics", "/machines/:id/metrics", {
      params: { id: Schema.String },
      success: Schema.Struct({ samples: Schema.Array(MachineMetricSampleSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Get rolling cgroup v2 CPU/memory samples from AgentContainerDO"),
    HttpApiEndpoint.get("getMachineEvents", "/machines/:id/events", {
      params: { id: Schema.String },
      success: Schema.Struct({ events: Schema.Array(JsonObjectSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Get recent lifecycle, tool, and alert events for a machine"),
    HttpApiEndpoint.get("listAlertChannels", "/alert-channels", {
      success: Schema.Struct({ channels: Schema.Array(AlertChannelSchema) }),
    }).annotate(OpenApi.Summary, "List alert notification channels"),
    HttpApiEndpoint.post("createAlertChannel", "/alert-channels", {
      payload: CreateAlertChannelPayloadSchema,
      success: AlertChannelSchema,
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "Create a webhook, Slack, email, or PagerDuty alert channel"),
    HttpApiEndpoint.delete("deleteAlertChannel", "/alert-channels/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete an alert channel"),
    HttpApiEndpoint.get("listAlerts", "/alerts", {
      success: Schema.Struct({ alerts: Schema.Array(AlertEventSchema) }),
    }).annotate(OpenApi.Summary, "List firing and resolved CPU/memory/budget/burn-rate alerts"),

    // BYO Runners
    HttpApiEndpoint.get("listRunners", "/runners", {
      success: Schema.Struct({ runners: Schema.Array(RunnerSchema) }),
    }).annotate(OpenApi.Summary, "List enrolled BYO wakebox-runner hosts"),
    HttpApiEndpoint.post("createRunnerToken", "/runners/tokens", {
      payload: Schema.Struct({ name: Schema.String }),
      success: Schema.Struct({ runner: RunnerSchema, enrollmentToken: Schema.String }),
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "Mint a one-time enrollment token for a BYO wakebox-runner"),
    HttpApiEndpoint.delete("revokeRunnerToken", "/runners/tokens/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Revoke a BYO wakebox-runner enrollment token"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Stripe Metering, Observability, Alerts & BYO Runners") {}
