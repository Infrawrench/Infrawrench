/**
 * Wakebox platform Stripe billing (`wakebox.io`):
 *  - Platform plan ($29/mo licensed base + $10/mo included usage credit + 5 included agents)
 *  - Metered usage (`wakebox_usage_micros`, 1 unit = 1 micro-USD)
 *  - Metered additional active agents (`wakebox_active_agents`, $2/agent/mo)
 *  - Pure WebCrypto `Stripe-Signature` HMAC-SHA256 webhook verification
 */
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import {
  wakeboxAgents,
  wakeboxPlatformUsageOutbox,
  wakeboxSubscriptions,
  type WakeboxPlanId,
  type WakeboxPlatformUsageKind,
  type WakeboxSubscriptionStatus,
} from "@infrawrench/server-core/db/wakebox-schema";
import { WAKEBOX_PLANS } from "@infrawrench/wakebox-core";
import { db } from "../db/client";
import { siteOrigin, type Env } from "../env";

const PLATFORM_CREDIT_MICRO_USD = 10_000_000;
const PLATFORM_INCLUDED_AGENTS = 5;
const STARTER_INCLUDED_AGENTS = 3;
const WEBHOOK_TOLERANCE_SEC = 300;

export interface PlatformSubscriptionSummary {
  readonly plan: WakeboxPlanId;
  readonly status: WakeboxSubscriptionStatus;
  readonly stripeConfigured: boolean;
  readonly hasStripeCustomer: boolean;
  readonly monthlyBaseUsd: number | null;
  readonly includedMachines: number;
  readonly activeMachines: number;
  readonly includedCreditMicroUsd: number;
  readonly periodGrossUsageMicroUsd: number;
  readonly periodBillableUsageMicroUsd: number;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly cancelAtPeriodEnd: boolean;
}

async function stripeRequest<T>(
  secretKey: string,
  method: "GET" | "POST",
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  idempotencyKey?: string,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const url = new URL(`https://api.stripe.com${path}`);
  const headers: Record<string, string> = {
    authorization: `Bearer ${secretKey}`,
    accept: "application/json",
  };
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;

  let body: string | undefined;
  if (method === "GET" && params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  } else if (params) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) form.set(k, String(v));
    }
    body = form.toString();
  }

  const res = await fetcher(url.toString(), { method, headers, ...(body ? { body } : {}) });
  const json = (await res.json()) as T & { readonly error?: { readonly message?: string } };
  if (!res.ok) {
    throw new Error(json?.error?.message ?? `Stripe ${method} ${path} failed (${res.status})`);
  }
  return json;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Verifies a Stripe `Stripe-Signature` header using WebCrypto HMAC-SHA256. */
export async function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = signatureHeader.split(",").map((p) => p.trim());
  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx);
    const v = part.slice(eqIdx + 1);
    if (k === "t") timestamp = Number(v);
    else if (k === "v1") signatures.push(v);
  }
  if (!Number.isFinite(timestamp) || timestamp <= 0 || signatures.length === 0) return false;
  if (Math.abs(nowSec - timestamp) > WEBHOOK_TOLERANCE_SEC) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`));
  const expectedHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return signatures.some((sig) => timingSafeEqualHex(sig.toLowerCase(), expectedHex));
}

function billingPeriodStartFor(sub: { currentPeriodStart: Date | null } | undefined): Date {
  if (sub?.currentPeriodStart) return sub.currentPeriodStart;
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function getPlatformSubscriptionSummary(
  orgId: string,
  env: Env,
): Promise<PlatformSubscriptionSummary> {
  const [sub] = await db
    .select()
    .from(wakeboxSubscriptions)
    .where(eq(wakeboxSubscriptions.orgId, orgId))
    .limit(1);

  const [agentCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(wakeboxAgents)
    .where(and(eq(wakeboxAgents.orgId, orgId), isNull(wakeboxAgents.deletedAt)));

  const periodStart = billingPeriodStartFor(sub);
  const [usageRow] = await db
    .select({
      gross: sql<number>`coalesce(sum(${wakeboxPlatformUsageOutbox.grossMicroUsd}), 0)::bigint`,
      billable: sql<number>`coalesce(sum(${wakeboxPlatformUsageOutbox.billableMicroUsd}), 0)::bigint`,
    })
    .from(wakeboxPlatformUsageOutbox)
    .where(
      and(
        eq(wakeboxPlatformUsageOutbox.orgId, orgId),
        gte(wakeboxPlatformUsageOutbox.createdAt, periodStart),
      ),
    );

  const plan: WakeboxPlanId = sub?.plan ?? "starter";
  const planSpec = WAKEBOX_PLANS.find((p) => p.id === plan) ?? WAKEBOX_PLANS[0]!;
  return {
    plan,
    status: sub?.status ?? "free",
    stripeConfigured: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PLATFORM_PRICE_ID),
    hasStripeCustomer: Boolean(sub?.stripeCustomerId),
    monthlyBaseUsd: planSpec.monthlyBaseUsd,
    includedMachines: sub?.includedAgents ?? planSpec.includedMachines,
    activeMachines: Number(agentCountRow?.count ?? 0),
    includedCreditMicroUsd:
      sub?.includedCreditMicroUsd ?? planSpec.includedUsageCreditUsd * 1_000_000,
    periodGrossUsageMicroUsd: Number(usageRow?.gross ?? 0),
    periodBillableUsageMicroUsd: Number(usageRow?.billable ?? 0),
    currentPeriodStart: sub?.currentPeriodStart ? sub.currentPeriodStart.toISOString() : null,
    currentPeriodEnd: sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
  };
}

async function ensureStripeCustomer(
  orgId: string,
  email: string | null,
  env: Env,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new Error("Stripe billing is not configured on this Wakebox deployment");

  const [existing] = await db
    .select()
    .from(wakeboxSubscriptions)
    .where(eq(wakeboxSubscriptions.orgId, orgId))
    .limit(1);
  if (existing?.stripeCustomerId) return existing.stripeCustomerId;

  const created = await stripeRequest<{ readonly id: string }>(
    secretKey,
    "POST",
    "/v1/customers",
    {
      ...(email ? { email } : {}),
      "metadata[app]": "wakebox",
      "metadata[org_id]": orgId,
    },
    `wb_cus_${orgId}`,
    fetcher,
  );

  await db
    .insert(wakeboxSubscriptions)
    .values({
      orgId,
      plan: "starter",
      status: "free",
      stripeCustomerId: created.id,
      includedCreditMicroUsd: 0,
      includedAgents: STARTER_INCLUDED_AGENTS,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: wakeboxSubscriptions.orgId,
      set: { stripeCustomerId: created.id, updatedAt: new Date() },
    });

  return created.id;
}

function sanitizeReturnUrl(
  candidate: string | undefined,
  fallback: string,
  origin: string,
): string {
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    const allowed = new URL(origin);
    if (parsed.origin === allowed.origin) return parsed.toString();
  } catch {
    // Fall back to canonical site URL.
  }
  return fallback;
}

export async function createPlatformCheckoutSession(params: {
  readonly orgId: string;
  readonly email: string | null;
  readonly env: Env;
  readonly successUrl?: string | undefined;
  readonly cancelUrl?: string | undefined;
  readonly fetcher?: typeof fetch;
}): Promise<{ readonly sessionId: string; readonly url: string }> {
  const { orgId, email, env, fetcher = fetch } = params;
  const secretKey = env.STRIPE_SECRET_KEY;
  const platformPriceId = env.STRIPE_PLATFORM_PRICE_ID;
  if (!secretKey || !platformPriceId) {
    throw new Error("Wakebox Stripe billing is not configured");
  }

  const customerId = await ensureStripeCustomer(orgId, email, env, fetcher);
  const origin = siteOrigin(env);
  const successUrl = sanitizeReturnUrl(
    params.successUrl,
    `${origin}/settings?tab=billing&checkout=success`,
    origin,
  );
  const cancelUrl = sanitizeReturnUrl(
    params.cancelUrl,
    `${origin}/settings?tab=billing&checkout=canceled`,
    origin,
  );

  const formParams: Record<string, string | number | boolean | undefined> = {
    mode: "subscription",
    customer: customerId,
    success_url: successUrl,
    cancel_url: cancelUrl,
    allow_promotion_codes: true,
    client_reference_id: orgId,
    "line_items[0][price]": platformPriceId,
    "line_items[0][quantity]": 1,
    "subscription_data[metadata][app]": "wakebox",
    "subscription_data[metadata][org_id]": orgId,
    "subscription_data[metadata][plan]": "platform",
    "metadata[app]": "wakebox",
    "metadata[org_id]": orgId,
    "metadata[plan]": "platform",
  };

  let itemIdx = 1;
  if (env.STRIPE_USAGE_PRICE_ID) {
    formParams[`line_items[${itemIdx}][price]`] = env.STRIPE_USAGE_PRICE_ID;
    itemIdx++;
  }
  if (env.STRIPE_AGENT_PRICE_ID) {
    formParams[`line_items[${itemIdx}][price]`] = env.STRIPE_AGENT_PRICE_ID;
    itemIdx++;
  }

  const session = await stripeRequest<{ readonly id: string; readonly url?: string }>(
    secretKey,
    "POST",
    "/v1/checkout/sessions",
    formParams,
    undefined,
    fetcher,
  );
  if (!session.url) throw new Error("Stripe Checkout did not return a redirect URL");
  return { sessionId: session.id, url: session.url };
}

export async function createPlatformBillingPortalSession(params: {
  readonly orgId: string;
  readonly env: Env;
  readonly returnUrl?: string | undefined;
  readonly fetcher?: typeof fetch;
}): Promise<{ readonly url: string }> {
  const { orgId, env, fetcher = fetch } = params;
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new Error("Wakebox Stripe billing is not configured");

  const [sub] = await db
    .select()
    .from(wakeboxSubscriptions)
    .where(eq(wakeboxSubscriptions.orgId, orgId))
    .limit(1);
  if (!sub?.stripeCustomerId) {
    throw new Error("No Stripe billing account exists for this workspace yet");
  }

  const origin = siteOrigin(env);
  const returnUrl = sanitizeReturnUrl(params.returnUrl, `${origin}/settings?tab=billing`, origin);
  const portal = await stripeRequest<{ readonly url: string }>(
    secretKey,
    "POST",
    "/v1/billing_portal/sessions",
    { customer: sub.stripeCustomerId, return_url: returnUrl },
    undefined,
    fetcher,
  );
  return { url: portal.url };
}

/**
 * Records managed Wakebox platform usage, applies the org's monthly included
 * usage credit ($10/mo on Platform), and emits any billable overage to
 * Wakebox's Stripe Billing Meter (`wakebox_usage_micros`).
 */
export async function recordAndReportPlatformUsage(params: {
  readonly env: Env;
  readonly orgId: string;
  readonly agentId?: string | null;
  readonly kind: WakeboxPlatformUsageKind;
  readonly grossMicroUsd: number;
  readonly idempotencySeed?: string;
  readonly fetcher?: typeof fetch;
}): Promise<{ readonly billableMicroUsd: number; readonly reported: boolean }> {
  const gross = Math.max(0, Math.ceil(params.grossMicroUsd));
  if (gross <= 0) return { billableMicroUsd: 0, reported: false };

  const [sub] = await db
    .select()
    .from(wakeboxSubscriptions)
    .where(eq(wakeboxSubscriptions.orgId, params.orgId))
    .limit(1);

  const periodStart = billingPeriodStartFor(sub);
  const [prior] = await db
    .select({
      gross: sql<number>`coalesce(sum(${wakeboxPlatformUsageOutbox.grossMicroUsd}), 0)::bigint`,
    })
    .from(wakeboxPlatformUsageOutbox)
    .where(
      and(
        eq(wakeboxPlatformUsageOutbox.orgId, params.orgId),
        gte(wakeboxPlatformUsageOutbox.createdAt, periodStart),
      ),
    );

  const priorGross = Number(prior?.gross ?? 0);
  const includedCredit = sub?.includedCreditMicroUsd ?? 0;
  const remainingCredit = Math.max(0, includedCredit - priorGross);
  const billableMicroUsd = Math.max(0, gross - remainingCredit);

  const id = `wpu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const identifier = params.idempotencySeed ? `wb_plat_${params.idempotencySeed}` : `wb_plat_${id}`;

  const [inserted] = await db
    .insert(wakeboxPlatformUsageOutbox)
    .values({
      id,
      orgId: params.orgId,
      agentId: params.agentId ?? null,
      kind: params.kind,
      grossMicroUsd: gross,
      billableMicroUsd,
      stripeEventIdentifier: identifier,
      stripeReportedAt: billableMicroUsd > 0 ? null : new Date(),
    })
    .onConflictDoNothing({ target: wakeboxPlatformUsageOutbox.stripeEventIdentifier })
    .returning();

  if (!inserted || billableMicroUsd <= 0) {
    return { billableMicroUsd, reported: false };
  }

  const secretKey = params.env.STRIPE_SECRET_KEY;
  const meterEvent = params.env.STRIPE_USAGE_METER_EVENT || "wakebox_usage_micros";
  const isBillableStatus = sub?.status === "active" || sub?.status === "trialing";
  if (!secretKey || !sub?.stripeCustomerId || !isBillableStatus) {
    return { billableMicroUsd, reported: false };
  }

  try {
    await stripeRequest(
      secretKey,
      "POST",
      "/v1/billing/meter_events",
      {
        event_name: meterEvent,
        identifier,
        timestamp: Math.floor(Date.now() / 1000),
        "payload[stripe_customer_id]": sub.stripeCustomerId,
        "payload[value]": String(billableMicroUsd),
      },
      identifier,
      params.fetcher ?? fetch,
    );
    await db
      .update(wakeboxPlatformUsageOutbox)
      .set({ stripeReportedAt: new Date(), lastError: null })
      .where(eq(wakeboxPlatformUsageOutbox.id, inserted.id));
    return { billableMicroUsd, reported: true };
  } catch (err) {
    await db
      .update(wakeboxPlatformUsageOutbox)
      .set({ lastError: err instanceof Error ? err.message : String(err) })
      .where(eq(wakeboxPlatformUsageOutbox.id, inserted.id));
    return { billableMicroUsd, reported: false };
  }
}

/** Reports extra active agents beyond plan allowance to `wakebox_active_agents` (`last` meter). */
export async function syncExtraActiveAgentsMeter(
  env: Env,
  orgId: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (!env.STRIPE_SECRET_KEY) return;
  const [sub] = await db
    .select()
    .from(wakeboxSubscriptions)
    .where(eq(wakeboxSubscriptions.orgId, orgId))
    .limit(1);
  if (!sub?.stripeCustomerId || (sub.status !== "active" && sub.status !== "trialing")) return;

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(wakeboxAgents)
    .where(and(eq(wakeboxAgents.orgId, orgId), isNull(wakeboxAgents.deletedAt)));

  const extraAgents = Math.max(0, Number(countRow?.count ?? 0) - sub.includedAgents);
  const eventName = env.STRIPE_AGENTS_METER_EVENT || "wakebox_active_agents";
  const identifier = `wb_agents_${orgId}_${Date.now()}`;
  await stripeRequest(
    env.STRIPE_SECRET_KEY,
    "POST",
    "/v1/billing/meter_events",
    {
      event_name: eventName,
      identifier,
      timestamp: Math.floor(Date.now() / 1000),
      "payload[stripe_customer_id]": sub.stripeCustomerId,
      "payload[value]": String(extraAgents),
    },
    identifier,
    fetcher,
  ).catch(() => {
    // Non-fatal; next agent create/delete re-syncs the `last` gauge.
  });
}

function mapStripeStatus(status: string | undefined): WakeboxSubscriptionStatus {
  switch (status) {
    case "active":
    case "trialing":
    case "past_due":
    case "canceled":
    case "unpaid":
      return status;
    default:
      return "free";
  }
}

interface StripeWebhookPayload {
  readonly type: string;
  readonly data?: {
    readonly object?: {
      readonly id?: string;
      readonly customer?: string;
      readonly subscription?: string;
      readonly status?: string;
      readonly client_reference_id?: string;
      readonly cancel_at_period_end?: boolean;
      readonly current_period_start?: number;
      readonly current_period_end?: number;
      readonly metadata?: Record<string, string>;
      readonly items?: {
        readonly data?: ReadonlyArray<{
          readonly price?: { readonly id?: string };
          readonly current_period_start?: number;
          readonly current_period_end?: number;
        }>;
      };
    };
  };
}

async function resolveOrgIdForWebhook(
  obj: NonNullable<NonNullable<StripeWebhookPayload["data"]>["object"]>,
): Promise<string | null> {
  if (obj.metadata?.["org_id"]) return obj.metadata["org_id"];
  if (obj.client_reference_id) return obj.client_reference_id;
  if (obj.subscription) {
    const [bySub] = await db
      .select({ orgId: wakeboxSubscriptions.orgId })
      .from(wakeboxSubscriptions)
      .where(eq(wakeboxSubscriptions.stripeSubscriptionId, obj.subscription))
      .limit(1);
    if (bySub) return bySub.orgId;
  }
  if (obj.customer) {
    const [byCus] = await db
      .select({ orgId: wakeboxSubscriptions.orgId })
      .from(wakeboxSubscriptions)
      .where(eq(wakeboxSubscriptions.stripeCustomerId, obj.customer))
      .limit(1);
    if (byCus) return byCus.orgId;
  }
  return null;
}

export async function handlePlatformStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json({ error: "webhook_not_configured" }, { status: 503 });
  }

  const rawBody = await request.text();
  const valid = await verifyStripeWebhookSignature(
    rawBody,
    request.headers.get("stripe-signature"),
    secret,
  );
  if (!valid) {
    return Response.json({ error: "invalid_signature" }, { status: 400 });
  }

  let event: StripeWebhookPayload;
  try {
    event = JSON.parse(rawBody) as StripeWebhookPayload;
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  const obj = event.data?.object;
  if (!obj) return Response.json({ received: true });

  const orgId = await resolveOrgIdForWebhook(obj);
  if (!orgId) return Response.json({ received: true, ignored: "unknown_org" });

  const now = new Date();
  if (event.type === "checkout.session.completed") {
    await db
      .insert(wakeboxSubscriptions)
      .values({
        orgId,
        plan: "platform",
        status: "active",
        stripeCustomerId: obj.customer ?? null,
        stripeSubscriptionId: obj.subscription ?? null,
        stripePlatformPriceId: env.STRIPE_PLATFORM_PRICE_ID ?? null,
        includedCreditMicroUsd: PLATFORM_CREDIT_MICRO_USD,
        includedAgents: PLATFORM_INCLUDED_AGENTS,
        currentPeriodStart: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: wakeboxSubscriptions.orgId,
        set: {
          plan: "platform",
          status: "active",
          stripeCustomerId: obj.customer ?? null,
          stripeSubscriptionId: obj.subscription ?? null,
          stripePlatformPriceId: env.STRIPE_PLATFORM_PRICE_ID ?? null,
          includedCreditMicroUsd: PLATFORM_CREDIT_MICRO_USD,
          includedAgents: PLATFORM_INCLUDED_AGENTS,
          currentPeriodStart: now,
          cancelAtPeriodEnd: false,
          updatedAt: now,
        },
      });
    await syncExtraActiveAgentsMeter(env, orgId);
  } else if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated"
  ) {
    const status = mapStripeStatus(obj.status);
    const active = status === "active" || status === "trialing";
    const plan: WakeboxPlanId = active
      ? ((obj.metadata?.["plan"] as WakeboxPlanId | undefined) ?? "platform")
      : "starter";
    const firstItem = obj.items?.data?.[0];
    const basePriceId = firstItem?.price?.id ?? env.STRIPE_PLATFORM_PRICE_ID ?? null;
    const periodStartSec = obj.current_period_start ?? firstItem?.current_period_start;
    const periodEndSec = obj.current_period_end ?? firstItem?.current_period_end;
    await db
      .insert(wakeboxSubscriptions)
      .values({
        orgId,
        plan,
        status,
        stripeCustomerId: obj.customer ?? null,
        stripeSubscriptionId: obj.id ?? null,
        stripePlatformPriceId: basePriceId,
        includedCreditMicroUsd: active ? PLATFORM_CREDIT_MICRO_USD : 0,
        includedAgents: active ? PLATFORM_INCLUDED_AGENTS : STARTER_INCLUDED_AGENTS,
        currentPeriodStart: periodStartSec ? new Date(periodStartSec * 1000) : null,
        currentPeriodEnd: periodEndSec ? new Date(periodEndSec * 1000) : null,
        cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: wakeboxSubscriptions.orgId,
        set: {
          plan,
          status,
          stripeCustomerId: obj.customer ?? null,
          stripeSubscriptionId: obj.id ?? null,
          stripePlatformPriceId: basePriceId,
          includedCreditMicroUsd: active ? PLATFORM_CREDIT_MICRO_USD : 0,
          includedAgents: active ? PLATFORM_INCLUDED_AGENTS : STARTER_INCLUDED_AGENTS,
          currentPeriodStart: periodStartSec ? new Date(periodStartSec * 1000) : null,
          currentPeriodEnd: periodEndSec ? new Date(periodEndSec * 1000) : null,
          cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
          updatedAt: now,
        },
      });
  } else if (event.type === "customer.subscription.deleted") {
    await db
      .update(wakeboxSubscriptions)
      .set({
        plan: "starter",
        status: "canceled",
        includedCreditMicroUsd: 0,
        includedAgents: STARTER_INCLUDED_AGENTS,
        cancelAtPeriodEnd: false,
        updatedAt: now,
      })
      .where(eq(wakeboxSubscriptions.orgId, orgId));
  } else if (event.type === "invoice.payment_failed") {
    await db
      .update(wakeboxSubscriptions)
      .set({ status: "past_due", updatedAt: now })
      .where(eq(wakeboxSubscriptions.orgId, orgId));
  } else if (event.type === "invoice.paid") {
    const periodStartSec = obj.current_period_start;
    const periodEndSec = obj.current_period_end;
    await db
      .update(wakeboxSubscriptions)
      .set({
        status: "active",
        ...(periodStartSec ? { currentPeriodStart: new Date(periodStartSec * 1000) } : {}),
        ...(periodEndSec ? { currentPeriodEnd: new Date(periodEndSec * 1000) } : {}),
        updatedAt: now,
      })
      .where(and(eq(wakeboxSubscriptions.orgId, orgId), eq(wakeboxSubscriptions.plan, "platform")));
  }

  return Response.json({ received: true });
}
