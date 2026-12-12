#!/usr/bin/env node
/**
 * Idempotent Stripe provisioning for Wakebox (`wakebox.io`) platform billing.
 *
 * Ensures:
 *  - Billing Meter `wakebox_usage_micros` (sum, 1 unit = 1 micro-USD)
 *  - Billing Meter `wakebox_active_agents` (max, extra active agents/month)
 *  - Product + Price `wakebox_platform_monthly` ($29/mo licensed base)
 *  - Product + Price `wakebox_usage_micros` ($0.000001/unit metered)
 *  - Product + Price `wakebox_agent_monthly` ($2/agent/mo metered)
 *  - Webhook endpoint `https://api.wakebox.io/v1/billing/stripe-webhook`
 *
 * Usage:
 *   STRIPE_SECRET_KEY=sk_... node infra/wakebox/stripe-setup.mjs
 *   STRIPE_SECRET_KEY=sk_... node infra/wakebox/stripe-setup.mjs --put-worker-secrets
 *
 * Never prints secret keys or webhook signing secrets.
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER_DIR = join(ROOT, "wakebox/packages/worker");
const putWorkerSecrets = process.argv.includes("--put-worker-secrets");
const webhookUrl = "https://api.wakebox.io/v1/billing/stripe-webhook";

const stripeKey = process.env["STRIPE_SECRET_KEY"] ?? "";
if (!stripeKey) {
  console.error("STRIPE_SECRET_KEY is required.");
  process.exit(1);
}

async function stripe(method, path, params) {
  const url = new URL(`https://api.stripe.com${path}`);
  const headers = {
    authorization: `Bearer ${stripeKey}`,
    accept: "application/json",
  };
  let body;
  if (method === "GET" && params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  } else if (params) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) {
        v.forEach((item, idx) => form.append(`${k}[${idx}]`, String(item)));
      } else if (v !== undefined && v !== null) {
        form.set(k, String(v));
      }
    }
    body = form.toString();
  }
  const res = await fetch(url, { method, headers, body });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(
      `Stripe ${method} ${path} failed (${res.status}): ${JSON.stringify(json.error)}`,
    );
  }
  return json;
}

async function ensureMeter(eventName, displayName, formula) {
  const listed = await stripe("GET", "/v1/billing/meters", { limit: 100 });
  const existing = (listed.data ?? []).find(
    (m) => m.event_name === eventName && m.status === "active",
  );
  if (existing) return existing;
  return stripe("POST", "/v1/billing/meters", {
    display_name: displayName,
    event_name: eventName,
    "default_aggregation[formula]": formula,
    "customer_mapping[event_payload_key]": "stripe_customer_id",
    "customer_mapping[type]": "by_id",
    "value_settings[event_payload_key]": "value",
  });
}

async function ensureProduct(kind, name, description) {
  const listed = await stripe("GET", "/v1/products", { active: true, limit: 100 });
  const existing = (listed.data ?? []).find(
    (p) => p.metadata?.app === "wakebox" && p.metadata?.kind === kind,
  );
  if (existing) return existing;
  return stripe("POST", "/v1/products", {
    name,
    description,
    "metadata[app]": "wakebox",
    "metadata[kind]": kind,
  });
}

async function ensurePrice(lookupKey, createParams) {
  const listed = await stripe("GET", "/v1/prices", { active: true, limit: 100 });
  const existing = (listed.data ?? []).find((p) => p.lookup_key === lookupKey);
  if (existing) return existing;
  return stripe("POST", "/v1/prices", {
    lookup_key: lookupKey,
    currency: "usd",
    ...createParams,
  });
}

function putSecret(name, value) {
  const run = spawnSync("pnpm", ["exec", "wrangler", "secret", "put", name], {
    cwd: WORKER_DIR,
    input: value,
    stdio: ["pipe", "inherit", "inherit"],
    env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
  });
  if (run.status !== 0) {
    throw new Error(`wrangler secret put ${name} failed (${run.status})`);
  }
}

const usageMeter = await ensureMeter("wakebox_usage_micros", "Wakebox usage micros", "sum");
const agentsMeter = await ensureMeter(
  "wakebox_active_agents",
  "Wakebox extra active agents",
  "last",
);

const platformProduct = await ensureProduct(
  "platform_plan",
  "Wakebox Platform",
  "Wakebox Platform plan ($29/mo base, 5 included agents, $10/mo included usage credit, White-Label Git Connect, Stripe Billing Meter sync, BYO runners).",
);
const usageProduct = await ensureProduct(
  "usage_micros",
  "Wakebox Managed Usage",
  "Wakebox managed Cloudflare Containers compute, R2 snapshots, egress, centralized memories, and proxy requests (1 unit = 1 micro-USD).",
);
const agentProduct = await ensureProduct(
  "agent_seat",
  "Wakebox Additional Active Agents",
  "Additional active Wakebox agents beyond plan allowance ($2.00/agent/month).",
);

const platformPrice = await ensurePrice("wakebox_platform_monthly", {
  product: platformProduct.id,
  unit_amount: 2900,
  nickname: "Wakebox Platform ($29/mo)",
  "recurring[interval]": "month",
  "recurring[usage_type]": "licensed",
});

const usagePrice = await ensurePrice("wakebox_usage_micros", {
  product: usageProduct.id,
  unit_amount_decimal: "0.0001",
  nickname: "Wakebox usage (1 unit = 1 micro-USD)",
  "recurring[interval]": "month",
  "recurring[usage_type]": "metered",
  "recurring[meter]": usageMeter.id,
});

const agentPrice = await ensurePrice("wakebox_agent_monthly", {
  product: agentProduct.id,
  unit_amount: 200,
  nickname: "Wakebox additional agent ($2/agent/mo)",
  "recurring[interval]": "month",
  "recurring[usage_type]": "metered",
  "recurring[meter]": agentsMeter.id,
});

const hooks = await stripe("GET", "/v1/webhook_endpoints", { limit: 100 });
let hook = (hooks.data ?? []).find((h) => h.url === webhookUrl);
let createdWebhookSecret = null;
if (!hook) {
  hook = await stripe("POST", "/v1/webhook_endpoints", {
    url: webhookUrl,
    description: "Wakebox platform billing subscription lifecycle",
    enabled_events: [
      "checkout.session.completed",
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "invoice.paid",
      "invoice.payment_failed",
    ],
  });
  createdWebhookSecret = hook.secret ?? null;
}

if (putWorkerSecrets) {
  putSecret("STRIPE_SECRET_KEY", stripeKey);
  if (createdWebhookSecret) {
    putSecret("STRIPE_WEBHOOK_SECRET", createdWebhookSecret);
  } else {
    console.log("Webhook endpoint already existed; STRIPE_WEBHOOK_SECRET not rotated.");
  }
}

console.log(
  JSON.stringify(
    {
      STRIPE_PLATFORM_PRICE_ID: platformPrice.id,
      STRIPE_USAGE_PRICE_ID: usagePrice.id,
      STRIPE_AGENT_PRICE_ID: agentPrice.id,
      STRIPE_USAGE_METER_ID: usageMeter.id,
      STRIPE_USAGE_METER_EVENT: usageMeter.event_name,
      STRIPE_AGENTS_METER_ID: agentsMeter.id,
      STRIPE_AGENTS_METER_EVENT: agentsMeter.event_name,
      STRIPE_WEBHOOK_ENDPOINT_ID: hook.id,
      STRIPE_WEBHOOK_CREATED: Boolean(createdWebhookSecret),
    },
    null,
    2,
  ),
);
