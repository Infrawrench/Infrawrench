import type {
  DurableObjectNamespace,
  Fetcher,
  Hyperdrive,
  Queue,
  R2Bucket,
} from "@cloudflare/workers-types/index";

export interface StripeMeterQueueMessage {
  readonly outboxId: string;
  readonly orgId: string;
  readonly stripeCustomerId: string;
  readonly eventName: string;
}

export interface AlertQueueMessage {
  readonly orgId: string;
  readonly agentId: string | null;
  readonly ruleId: string | null;
  readonly signal:
    | "cpu_sustained"
    | "memory_pressure"
    | "long_wake"
    | "budget_threshold"
    | "burn_rate"
    | "webhook_failure"
    | "meter_failure";
  readonly state: "firing" | "resolved";
  readonly summary: string;
  readonly details: Record<string, unknown>;
}

export interface WebhookQueueMessage {
  readonly url: string;
  readonly event: string;
  readonly payload: Record<string, unknown>;
  readonly signingKey: string;
}

export interface Env {
  readonly ASSETS: Fetcher;
  readonly HYPERDRIVE: Hyperdrive;
  readonly STATE_BUCKET: R2Bucket;
  readonly AGENT_CONTAINER: DurableObjectNamespace;
  readonly STRIPE_METERS: Queue<StripeMeterQueueMessage>;
  readonly ALERTS: Queue<AlertQueueMessage>;
  readonly WEBHOOKS: Queue<WebhookQueueMessage>;

  // Public vars
  readonly SITE_ORIGIN: string;
  readonly API_ORIGIN: string;
  readonly PROXY_ORIGIN: string;
  readonly CONNECT_ORIGIN: string;
  readonly OMBUD_ORIGIN: string;
  readonly WORKOS_API_HOSTNAME?: string;
  readonly AGENT_CONTAINER_IMAGE?: string;
  readonly GITHUB_APP_SLUG?: string;
  readonly STRIPE_PLATFORM_PRICE_ID?: string;
  readonly STRIPE_USAGE_PRICE_ID?: string;
  readonly STRIPE_AGENT_PRICE_ID?: string;
  readonly STRIPE_USAGE_METER_EVENT?: string;
  readonly STRIPE_AGENTS_METER_EVENT?: string;

  // Required secrets (asserted in test/wrangler-config.test.ts)
  readonly WORKOS_API_KEY: string;
  readonly WORKOS_CLIENT_ID: string;
  readonly WORKOS_COOKIE_PASSWORD: string;
  readonly ENCRYPTION_MASTER_KEY: string;
  readonly WAKEBOX_PROXY_SIGNING_KEY: string;

  // Wakebox platform Stripe billing secrets
  readonly STRIPE_SECRET_KEY?: string;
  readonly STRIPE_WEBHOOK_SECRET?: string;

  // Optional Wakebox-managed GitHub / Ombud app credentials
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_CLIENT_ID?: string;
  readonly GITHUB_APP_CLIENT_SECRET?: string;
  readonly GITHUB_APP_WEBHOOK_SECRET?: string;
  readonly GITHUB_APP_PRIVATE_KEY_PEM?: string;
  readonly OMBUD_OAUTH_CLIENT_ID?: string;
  readonly OMBUD_OAUTH_CLIENT_SECRET?: string;
}

export function siteOrigin(env: Pick<Env, "SITE_ORIGIN">): string {
  return (env.SITE_ORIGIN || "https://wakebox.io").replace(/\/+$/, "");
}

export function proxyOrigin(env: Pick<Env, "PROXY_ORIGIN">): string {
  return (env.PROXY_ORIGIN || "https://proxy.wakebox.io").replace(/\/+$/, "");
}

export function connectOrigin(env: Pick<Env, "CONNECT_ORIGIN">): string {
  return (env.CONNECT_ORIGIN || "https://connect.wakebox.io").replace(/\/+$/, "");
}
