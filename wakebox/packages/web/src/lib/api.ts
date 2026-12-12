/**
 * Live Control Plane HTTP client for Wakebox (`wakebox.io`).
 * Calls the same-origin `/v1/*` API (routed by the `wakebox` Worker) using the
 * HttpOnly WorkOS session cookie. Zero hardcoded demo/mock data ever leaks into
 * production accounts.
 */
import type { InstanceTier, ProviderFamily } from "@infrawrench/wakebox-core";

export class WakeboxApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "WakeboxApiError";
    this.status = status;
    this.code = code;
  }
}

export function isAuthError(err: unknown): boolean {
  return err instanceof WakeboxApiError && (err.status === 401 || err.status === 403);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch(path, {
    credentials: "include",
    ...init,
    headers,
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const msg =
      (typeof obj?.["message"] === "string" && obj["message"]) ||
      (typeof obj?.["detail"] === "string" && obj["detail"]) ||
      (typeof obj?.["error"] === "string" && obj["error"]) ||
      (text && text.length < 200 ? text : null) ||
      `Request failed (${res.status})`;
    const code = typeof obj?.["code"] === "string" ? obj["code"] : undefined;
    throw new WakeboxApiError(res.status, msg, code);
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface WakeboxSession {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly displayName: string | null;
  } | null;
  readonly organization: {
    readonly id: string;
    readonly displayName: string;
  } | null;
  readonly signInUrl: string;
}

export const getSession = () => apiFetch<WakeboxSession>("/v1/session");
export const signOut = () =>
  apiFetch<{ ok: true; redirectTo: string }>("/v1/session/sign-out", { method: "POST" });

// ---------------------------------------------------------------------------
// Agents, Runs, Memories, Schedules, Secrets, Repos
// ---------------------------------------------------------------------------

export interface ApiAgentRecord {
  readonly id: string;
  readonly orgId: string;
  readonly name: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly status: "sleeping" | "waking" | "running" | "stopping" | "paused_budget" | "error";
  readonly runtimeMode: "managed" | "byo_runner";
  readonly instanceTier: InstanceTier;
  readonly runnerId: string | null;
  readonly providerKeyId: string | null;
  readonly egressPolicy: "public_internet" | "proxy_only";
  readonly activeWakeEpoch: number;
  readonly sleepPolicy: {
    readonly idleTimeoutSeconds: number;
    readonly checkpointIntervalSeconds: number;
    readonly maxContinuousWakeSeconds?: number;
    readonly neverSleep?: boolean;
  };
  readonly budget: {
    readonly maxPerTurnMicroUsd?: number;
    readonly max1hMicroUsd?: number;
    readonly max24hMicroUsd?: number;
    readonly max30dMicroUsd?: number;
    readonly maxLifetimeMicroUsd?: number;
  };
  readonly lastWokenAt: string | null;
  readonly lastSleptAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApiAgentRun {
  readonly id: string;
  readonly agentId: string;
  readonly status:
    | "queued"
    | "waking"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "budget_exceeded"
    | "skipped_budget";
  readonly model: string;
  readonly promptPreview: string;
  readonly outputText: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly costMicroUsd: number;
  readonly computeActiveMs: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface ApiAgentUsage {
  readonly agentId: string;
  readonly totalCostMicroUsd: number;
  readonly window1hMicroUsd: number;
  readonly window24hMicroUsd: number;
  readonly window30dMicroUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly llmCalls: number;
  readonly computeActiveSeconds: number;
}

export interface ApiAgentMemory {
  readonly id: string;
  readonly agentId: string | null;
  readonly scope: "agent" | "end_user" | "org";
  readonly namespace: string;
  readonly key: string;
  readonly content: string;
  readonly pinned: boolean;
  readonly locked: boolean;
  readonly origin: "customer" | "agent";
  readonly updatedAt: string;
}

export interface ApiAgentSchedule {
  readonly id: string;
  readonly agentId: string;
  readonly name: string;
  readonly kind: "cron" | "once";
  readonly cronExpression: string | null;
  readonly timezone: string;
  readonly prompt: string;
  readonly locked: boolean;
  readonly enabled: boolean;
  readonly nextRunAt: string | null;
  readonly createdAt: string;
}

export interface ApiAgentSecret {
  readonly id: string;
  readonly name: string;
  readonly target: "file" | "env" | "http_header";
  readonly format: "raw" | "dotenv" | "json" | "base64";
  readonly mountAlias: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

export interface ApiAgentRepo {
  readonly id: string;
  readonly provider: "github" | "ombud";
  readonly repoOwner: string;
  readonly repoName: string;
  readonly defaultBranch: string;
  readonly targetPath: string;
  readonly permissions: "read" | "write_branch" | "write";
  readonly allowedPushRefPrefix: string | null;
  readonly proxyRemoteUrl: string;
  readonly lastSyncedAt: string | null;
}

export const listAgents = () => apiFetch<{ agents: ApiAgentRecord[] }>("/v1/agents");
export const getAgent = (id: string) => apiFetch<ApiAgentRecord>(`/v1/agents/${id}`);
export const createAgent = (payload: {
  name: string;
  model: string;
  systemPrompt?: string;
  instanceTier?: InstanceTier;
  runtimeMode?: "managed" | "byo_runner";
  sleepPolicy?: ApiAgentRecord["sleepPolicy"];
}) =>
  apiFetch<ApiAgentRecord>("/v1/agents", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const updateAgent = (
  id: string,
  payload: Partial<{
    name: string;
    model: string;
    systemPrompt: string;
    instanceTier: InstanceTier;
    egressPolicy: "public_internet" | "proxy_only";
    sleepPolicy: ApiAgentRecord["sleepPolicy"];
    budget: ApiAgentRecord["budget"];
  }>,
) =>
  apiFetch<ApiAgentRecord>(`/v1/agents/${id}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
export const deleteAgent = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/agents/${id}`, { method: "DELETE" });
export const wakeAgent = (id: string) =>
  apiFetch<ApiAgentRecord>(`/v1/agents/${id}/wake`, { method: "POST" });
export const sleepAgent = (id: string) =>
  apiFetch<ApiAgentRecord>(`/v1/agents/${id}/sleep`, { method: "POST" });
export const sendAgentMessage = (id: string, prompt: string) =>
  apiFetch<ApiAgentRun>(`/v1/agents/${id}/messages`, {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
export const listAgentRuns = (id: string) =>
  apiFetch<{ runs: ApiAgentRun[] }>(`/v1/agents/${id}/runs`);
export const getAgentUsage = (id: string) => apiFetch<ApiAgentUsage>(`/v1/agents/${id}/usage`);
export const listAgentMemories = (id: string) =>
  apiFetch<{ memories: ApiAgentMemory[] }>(`/v1/agents/${id}/memories`);
export const createAgentMemory = (
  id: string,
  payload: {
    scope: "agent" | "end_user" | "org";
    namespace?: string;
    key: string;
    content: string;
    pinned?: boolean;
  },
) =>
  apiFetch<ApiAgentMemory>(`/v1/agents/${id}/memories`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteAgentMemory = (agentId: string, memoryId: string) =>
  apiFetch<{ ok: true }>(`/v1/agents/${agentId}/memories/${memoryId}`, { method: "DELETE" });
export const listAgentSchedules = (id: string) =>
  apiFetch<{ schedules: ApiAgentSchedule[] }>(`/v1/agents/${id}/schedules`);
export const createAgentSchedule = (
  id: string,
  payload: {
    name: string;
    kind: "cron" | "once";
    cronExpression?: string;
    timezone?: string;
    prompt: string;
  },
) =>
  apiFetch<ApiAgentSchedule>(`/v1/agents/${id}/schedules`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteAgentSchedule = (agentId: string, scheduleId: string) =>
  apiFetch<{ ok: true }>(`/v1/agents/${agentId}/schedules/${scheduleId}`, { method: "DELETE" });
export const listAgentSecrets = (id: string) =>
  apiFetch<{ secrets: ApiAgentSecret[] }>(`/v1/agents/${id}/secrets`);
export const putAgentSecret = (
  agentId: string,
  name: string,
  payload: {
    value: string;
    target?: "file" | "env" | "http_header";
    format?: "raw" | "dotenv" | "json" | "base64";
  },
) =>
  apiFetch<ApiAgentSecret>(`/v1/agents/${agentId}/secrets/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
export const deleteAgentSecret = (agentId: string, name: string) =>
  apiFetch<{ ok: true }>(`/v1/agents/${agentId}/secrets/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });
export const listAgentRepos = (id: string) =>
  apiFetch<{ repos: ApiAgentRepo[] }>(`/v1/agents/${id}/repos`);

// ---------------------------------------------------------------------------
// Platform Billing
// ---------------------------------------------------------------------------

export interface PlatformSubscription {
  readonly plan: "starter" | "platform" | "enterprise";
  readonly status: "free" | "active" | "trialing" | "past_due" | "canceled" | "unpaid";
  readonly stripeConfigured: boolean;
  readonly hasStripeCustomer: boolean;
  readonly monthlyBaseUsd: number | null;
  readonly includedAgents: number;
  readonly activeAgents: number;
  readonly includedCreditMicroUsd: number;
  readonly periodGrossUsageMicroUsd: number;
  readonly periodBillableUsageMicroUsd: number;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly cancelAtPeriodEnd: boolean;
}

export const getPlatformSubscription = () =>
  apiFetch<PlatformSubscription>("/v1/billing/subscription");
export const createPlatformCheckout = (payload: {
  plan: "platform";
  successUrl?: string;
  cancelUrl?: string;
}) =>
  apiFetch<{ sessionId: string; url: string }>("/v1/billing/checkout", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const createPlatformBillingPortal = (returnUrl?: string) =>
  apiFetch<{ url: string }>("/v1/billing/portal", {
    method: "POST",
    body: JSON.stringify(returnUrl ? { returnUrl } : {}),
  });

// ---------------------------------------------------------------------------
// Provider Keys & API Keys
// ---------------------------------------------------------------------------

export interface ApiProviderKey {
  readonly id: string;
  readonly provider: ProviderFamily;
  readonly label: string;
  readonly keyHint: string;
  readonly isDefault: boolean;
  readonly createdAt: string;
}

export interface ApiProgrammaticKey {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly scopes: readonly string[];
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
}

export const listProviderKeys = () =>
  apiFetch<{ providerKeys: ApiProviderKey[] }>("/v1/provider-keys");
export const createProviderKey = (payload: {
  provider: ProviderFamily;
  label: string;
  apiKey: string;
  isDefault?: boolean;
}) =>
  apiFetch<ApiProviderKey>("/v1/provider-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteProviderKey = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/provider-keys/${id}`, { method: "DELETE" });

export const listApiKeys = () => apiFetch<{ apiKeys: ApiProgrammaticKey[] }>("/v1/api-keys");
export const createApiKey = (payload: { name: string; scopes?: string[] }) =>
  apiFetch<{ apiKey: ApiProgrammaticKey; token: string }>("/v1/api-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteApiKey = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/api-keys/${id}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Customer Stripe Billing Meter Sync (B2B2C Rebilling)
// ---------------------------------------------------------------------------

export interface ApiStripeIntegration {
  readonly configured: boolean;
  readonly keyHint: string | null;
  readonly mode: "live" | "test" | null;
  readonly deliveryMode: "v1_events" | "v2_stream";
  readonly enabled: boolean;
  readonly lastVerifiedAt: string | null;
  readonly lastError: string | null;
}

export interface ApiStripeMeter {
  readonly id: string;
  readonly displayName: string;
  readonly eventName: string;
  readonly customerPayloadKey: string;
  readonly valuePayloadKey: string;
  readonly status: string;
}

export interface ApiStripeMeterRule {
  readonly id: string;
  readonly name: string;
  readonly metric: string;
  readonly stripeMeterId: string | null;
  readonly eventName: string;
  readonly customerPayloadKey: string;
  readonly valuePayloadKey: string;
  readonly unitDivisor: number;
  readonly markupBps: number;
  readonly enabled: boolean;
  readonly createdAt: string;
}

export interface ApiStripeDelivery {
  readonly id: string;
  readonly identifier: string;
  readonly stripeCustomerId: string;
  readonly eventName: string;
  readonly value: number;
  readonly status: "pending" | "delivered" | "failed" | "dlq";
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export const getStripeIntegration = () =>
  apiFetch<ApiStripeIntegration>("/v1/billing-integrations/stripe");
export const putStripeIntegration = (payload: {
  apiKey: string;
  deliveryMode?: "v1_events" | "v2_stream";
  enabled?: boolean;
}) =>
  apiFetch<ApiStripeIntegration>("/v1/billing-integrations/stripe", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
export const deleteStripeIntegration = () =>
  apiFetch<{ ok: true }>("/v1/billing-integrations/stripe", { method: "DELETE" });
export const testStripeIntegration = () =>
  apiFetch<{ ok: boolean; detail: string }>("/v1/billing-integrations/stripe/test", {
    method: "POST",
  });
export const listStripeMeters = () =>
  apiFetch<{ meters: ApiStripeMeter[] }>("/v1/billing-integrations/stripe/meters");
export const listStripeMeterRules = () =>
  apiFetch<{ rules: ApiStripeMeterRule[] }>("/v1/billing-integrations/stripe/rules");
export const createStripeMeterRule = (payload: {
  name: string;
  metric: string;
  stripeMeterId?: string;
  eventName: string;
  customerPayloadKey?: string;
  valuePayloadKey?: string;
  unitDivisor?: number;
  markupBps?: number;
}) =>
  apiFetch<ApiStripeMeterRule>("/v1/billing-integrations/stripe/rules", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteStripeMeterRule = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/billing-integrations/stripe/rules/${id}`, { method: "DELETE" });
export const listStripeDeliveries = () =>
  apiFetch<{ deliveries: ApiStripeDelivery[] }>("/v1/billing-integrations/stripe/deliveries");

// ---------------------------------------------------------------------------
// White-Label Git Connect Branding Profiles
// ---------------------------------------------------------------------------

export interface ApiBrandingProfile {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly customDomain: string | null;
  readonly customDomainStatus: "none" | "pending" | "active" | "failed";
  readonly supportUrl: string | null;
  readonly privacyUrl: string | null;
  readonly hidePoweredBy: boolean;
  readonly theme: {
    readonly accentColor: string;
    readonly surfaceColor: string;
    readonly textColor: string;
    readonly borderRadius: string;
    readonly colorScheme: "light" | "dark" | "auto";
  };
  readonly byoGithubConfigured: boolean;
  readonly byoOmbudConfigured: boolean;
  readonly createdAt: string;
}

export const listBrandingProfiles = () =>
  apiFetch<{ profiles: ApiBrandingProfile[] }>("/v1/branding-profiles");
export const createBrandingProfile = (payload: {
  name: string;
  displayName: string;
  customDomain?: string | null;
  supportUrl?: string | null;
  hidePoweredBy?: boolean;
}) =>
  apiFetch<ApiBrandingProfile>("/v1/branding-profiles", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteBrandingProfile = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/branding-profiles/${id}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Alert Channels
// ---------------------------------------------------------------------------

export interface ApiAlertChannel {
  readonly id: string;
  readonly name: string;
  readonly type: "webhook" | "slack" | "email" | "pagerduty";
  readonly enabled: boolean;
  readonly createdAt: string;
}

export const listAlertChannels = () =>
  apiFetch<{ channels: ApiAlertChannel[] }>("/v1/alert-channels");
export const createAlertChannel = (payload: {
  name: string;
  type: "webhook" | "slack" | "email" | "pagerduty";
  config: Record<string, unknown>;
  enabled?: boolean;
}) =>
  apiFetch<ApiAlertChannel>("/v1/alert-channels", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteAlertChannel = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/alert-channels/${id}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// BYO Runners
// ---------------------------------------------------------------------------

export interface ApiRunner {
  readonly id: string;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly version: string | null;
  readonly status: "pending" | "online" | "draining" | "offline";
  readonly lastSeenAt: string | null;
  readonly createdAt: string;
}

export const listRunners = () => apiFetch<{ runners: ApiRunner[] }>("/v1/runners");
export const createRunnerToken = (name: string) =>
  apiFetch<{ runner: ApiRunner; enrollmentToken: string }>("/v1/runners/tokens", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
export const revokeRunnerToken = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/runners/tokens/${id}`, { method: "DELETE" });
