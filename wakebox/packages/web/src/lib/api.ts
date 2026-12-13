/**
 * Live Control Plane HTTP client for Wakebox (`wakebox.io`).
 * Calls the same-origin `/v1/*` API (routed by the `wakebox` Worker) using the
 * HttpOnly WorkOS session cookie.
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
// Machines, Threads, Runs, Memories, Schedules, Secrets, Repos
// ---------------------------------------------------------------------------

export interface ApiMachineRecord {
  readonly id: string;
  readonly orgId: string;
  readonly name: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly status: "sleeping" | "waking" | "running" | "checkpointing" | "paused_budget" | "killed";
  readonly runtimeMode: "managed" | "byo_runner";
  readonly instanceTier: InstanceTier;
  readonly runnerId: string | null;
  readonly egressPolicy: "public_internet" | "proxy_only";
  readonly activeWakeEpoch: number;
  readonly activeSessionId: string | null;
  readonly periodAwakeSeconds: number;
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
  readonly lastWokeAt: string | null;
  readonly lastSleptAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApiMachineThread {
  readonly id: string;
  readonly machineId: string;
  readonly title: string;
  readonly modelOverride: string | null;
  readonly systemPromptOverride: string | null;
  readonly metadata: Record<string, unknown>;
  readonly status: "active" | "archived";
  readonly messageCount: number;
  readonly lastMessageAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ApiMachineRun {
  readonly id: string;
  readonly machineId: string;
  readonly threadId: string | null;
  readonly sessionId: string | null;
  readonly scheduleId: string | null;
  readonly trigger: "api" | "schedule" | "webhook";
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
  readonly toolCallsCount: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface ApiMachineUsage {
  readonly machineId: string;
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

export interface ApiMachineMemory {
  readonly id: string;
  readonly machineId: string | null;
  readonly scope: "machine" | "end_user" | "org";
  readonly namespace: string;
  readonly key: string | null;
  readonly content: string;
  readonly pinned: boolean;
  readonly locked: boolean;
  readonly origin: "customer" | "machine";
  readonly updatedAt: string;
}

export interface ApiMachineSchedule {
  readonly id: string;
  readonly machineId: string;
  readonly name: string;
  readonly kind: "cron" | "once";
  readonly cronExpression: string | null;
  readonly timezone: string;
  readonly prompt: string;
  readonly locked: boolean;
  readonly enabled: boolean;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly createdAt: string;
}

export interface ApiMachineSecret {
  readonly id: string;
  readonly machineId: string;
  readonly name: string;
  readonly target: "file" | "env" | "http_header";
  readonly format: "raw" | "dotenv" | "json" | "base64";
  readonly mountAlias: string | null;
  readonly httpHostAllowlist: string | null;
  readonly httpHeaderName: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

export interface ApiMachineRepo {
  readonly id: string;
  readonly machineId: string;
  readonly connectionId: string;
  readonly provider: "github" | "ombud";
  readonly repoOwner: string;
  readonly repoName: string;
  readonly defaultBranch: string;
  readonly targetPath: string;
  readonly permissions: "read" | "write_branch" | "write";
  readonly allowedPushRefPrefix: string | null;
  readonly proxyRemoteUrl: string;
  readonly lastSyncedAt: string | null;
  readonly createdAt: string;
}

export interface ApiConnectSession {
  readonly id: string;
  readonly machineId: string;
  readonly endUserId: string;
  readonly brandingId: string | null;
  readonly providers: readonly ("github" | "ombud")[];
  readonly permissions: "read" | "write_branch" | "write";
  readonly allowedPushRefPrefix: string | null;
  readonly status: string;
  readonly url: string;
  readonly embedToken?: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export const listMachines = () => apiFetch<{ machines: ApiMachineRecord[] }>("/v1/machines");
export const getMachine = (id: string) =>
  apiFetch<ApiMachineRecord>(`/v1/machines/${encodeURIComponent(id)}`);
export const createMachine = (payload: {
  name: string;
  model: string;
  systemPrompt?: string;
  instanceTier?: InstanceTier;
  runtimeMode?: "managed" | "byo_runner";
  egressPolicy?: "public_internet" | "proxy_only";
  sleepPolicy?: {
    idleTimeoutSeconds: number;
    checkpointIntervalSeconds: number;
    maxContinuousWakeSeconds?: number;
    neverSleep?: boolean;
  };
  budget?: { max30dMicroUsd?: number; max24hMicroUsd?: number };
}) => apiFetch<ApiMachineRecord>("/v1/machines", { method: "POST", body: JSON.stringify(payload) });

export const updateMachine = (
  id: string,
  payload: {
    name?: string;
    model?: string;
    systemPrompt?: string;
    instanceTier?: InstanceTier;
    egressPolicy?: "public_internet" | "proxy_only";
    sleepPolicy?: {
      idleTimeoutSeconds: number;
      checkpointIntervalSeconds: number;
      maxContinuousWakeSeconds?: number;
      neverSleep?: boolean;
    };
    budget?: {
      maxPerTurnMicroUsd?: number;
      max1hMicroUsd?: number;
      max24hMicroUsd?: number;
      max30dMicroUsd?: number;
      maxLifetimeMicroUsd?: number;
    };
  },
) =>
  apiFetch<ApiMachineRecord>(`/v1/machines/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });

export const deleteMachine = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/machines/${encodeURIComponent(id)}`, { method: "DELETE" });

export const wakeMachine = (id: string) =>
  apiFetch<ApiMachineRecord>(`/v1/machines/${encodeURIComponent(id)}/wake`, { method: "POST" });

export const sleepMachine = (id: string) =>
  apiFetch<ApiMachineRecord>(`/v1/machines/${encodeURIComponent(id)}/sleep`, { method: "POST" });

export const resumeMachine = (id: string) =>
  apiFetch<ApiMachineRecord>(`/v1/machines/${encodeURIComponent(id)}/resume`, { method: "POST" });

// ---- Threads ----

export const listMachineThreads = (machineId: string) =>
  apiFetch<{ threads: ApiMachineThread[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/threads`,
  );

export const createMachineThread = (
  machineId: string,
  payload: { title?: string; model?: string; systemPrompt?: string } = {},
) =>
  apiFetch<ApiMachineThread>(`/v1/machines/${encodeURIComponent(machineId)}/threads`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

export const updateMachineThread = (
  machineId: string,
  threadId: string,
  payload: { title?: string; model?: string | null; status?: "active" | "archived" },
) =>
  apiFetch<ApiMachineThread>(
    `/v1/machines/${encodeURIComponent(machineId)}/threads/${encodeURIComponent(threadId)}`,
    { method: "PATCH", body: JSON.stringify(payload) },
  );

export const deleteMachineThread = (machineId: string, threadId: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/threads/${encodeURIComponent(threadId)}`,
    { method: "DELETE" },
  );

export const listThreadRuns = (machineId: string, threadId: string) =>
  apiFetch<{ runs: ApiMachineRun[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/threads/${encodeURIComponent(threadId)}/runs`,
  );

export const sendThreadMessage = (
  machineId: string,
  threadId: string,
  prompt: string,
  model?: string,
) =>
  apiFetch<ApiMachineRun>(
    `/v1/machines/${encodeURIComponent(machineId)}/threads/${encodeURIComponent(threadId)}/messages`,
    { method: "POST", body: JSON.stringify({ prompt, ...(model ? { model } : {}) }) },
  );

export const sendMachineMessage = (machineId: string, prompt: string, threadId?: string) =>
  apiFetch<ApiMachineRun>(`/v1/machines/${encodeURIComponent(machineId)}/messages`, {
    method: "POST",
    body: JSON.stringify({ prompt, ...(threadId ? { threadId } : {}) }),
  });

export const listMachineRuns = (machineId: string, threadId?: string) =>
  apiFetch<{ runs: ApiMachineRun[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/runs${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );

export const cancelMachineRun = (machineId: string, runId: string) =>
  apiFetch<ApiMachineRun>(
    `/v1/machines/${encodeURIComponent(machineId)}/runs/${encodeURIComponent(runId)}/cancel`,
    { method: "POST" },
  );

export const getMachineUsage = (machineId: string) =>
  apiFetch<ApiMachineUsage>(`/v1/machines/${encodeURIComponent(machineId)}/usage`);

export const listMachineMemories = (machineId: string) =>
  apiFetch<{ memories: ApiMachineMemory[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/memories`,
  );

export const createMachineMemory = (
  machineId: string,
  payload: {
    scope?: "machine" | "end_user" | "org";
    namespace?: string;
    key?: string;
    content: string;
    pinned?: boolean;
  },
) =>
  apiFetch<ApiMachineMemory>(`/v1/machines/${encodeURIComponent(machineId)}/memories`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

export const deleteMachineMemory = (machineId: string, memoryId: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/memories/${encodeURIComponent(memoryId)}`,
    { method: "DELETE" },
  );

export const listMachineSchedules = (machineId: string) =>
  apiFetch<{ schedules: ApiMachineSchedule[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/schedules`,
  );

export const createMachineSchedule = (
  machineId: string,
  payload: {
    name: string;
    kind: "cron" | "once";
    cronExpression?: string;
    timezone?: string;
    runAt?: string;
    prompt: string;
  },
) =>
  apiFetch<ApiMachineSchedule>(`/v1/machines/${encodeURIComponent(machineId)}/schedules`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

export const updateMachineSchedule = (
  machineId: string,
  scheduleId: string,
  payload: { enabled?: boolean; cronExpression?: string; prompt?: string },
) =>
  apiFetch<ApiMachineSchedule>(
    `/v1/machines/${encodeURIComponent(machineId)}/schedules/${encodeURIComponent(scheduleId)}`,
    { method: "PATCH", body: JSON.stringify(payload) },
  );

export const triggerMachineSchedule = (machineId: string, scheduleId: string) =>
  apiFetch<ApiMachineRun>(
    `/v1/machines/${encodeURIComponent(machineId)}/schedules/${encodeURIComponent(scheduleId)}/trigger`,
    { method: "POST" },
  );

export const deleteMachineSchedule = (machineId: string, scheduleId: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/schedules/${encodeURIComponent(scheduleId)}`,
    { method: "DELETE" },
  );

export const listMachineSecrets = (machineId: string) =>
  apiFetch<{ secrets: ApiMachineSecret[] }>(
    `/v1/machines/${encodeURIComponent(machineId)}/secrets`,
  );

export const putMachineSecret = (
  machineId: string,
  name: string,
  payload: {
    value: string;
    target?: "file" | "env" | "http_header";
    format?: "raw" | "dotenv" | "json" | "base64";
    httpHostAllowlist?: string;
    httpHeaderName?: string;
  },
) =>
  apiFetch<ApiMachineSecret>(
    `/v1/machines/${encodeURIComponent(machineId)}/secrets/${encodeURIComponent(name)}`,
    { method: "PUT", body: JSON.stringify(payload) },
  );

export const deleteMachineSecret = (machineId: string, name: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/secrets/${encodeURIComponent(name)}`,
    { method: "DELETE" },
  );

export const listMachineRepos = (machineId: string) =>
  apiFetch<{ repos: ApiMachineRepo[] }>(`/v1/machines/${encodeURIComponent(machineId)}/repos`);

export const unbindMachineRepo = (machineId: string, bindingId: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/repos/${encodeURIComponent(bindingId)}`,
    { method: "DELETE" },
  );

export const syncMachineRepo = (machineId: string, bindingId: string) =>
  apiFetch<{ ok: true }>(
    `/v1/machines/${encodeURIComponent(machineId)}/repos/${encodeURIComponent(bindingId)}/sync`,
    { method: "POST" },
  );

export const createConnectSession = (payload: {
  machineId: string;
  endUserId: string;
  providers?: ("github" | "ombud")[];
  permissions?: "read" | "write_branch" | "write";
  allowedPushRefPrefix?: string;
  returnUrl?: string;
  brandingId?: string;
}) =>
  apiFetch<ApiConnectSession>("/v1/connect-sessions", {
    method: "POST",
    body: JSON.stringify(payload),
  });

// ---------------------------------------------------------------------------
// Platform Billing (Stripe Checkout, Portal, Usage)
// ---------------------------------------------------------------------------

export interface PlatformSubscription {
  readonly plan: "starter" | "platform" | "enterprise";
  readonly status: "free" | "active" | "trialing" | "past_due" | "canceled" | "unpaid";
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

export const getPlatformSubscription = () =>
  apiFetch<PlatformSubscription>("/v1/billing/subscription");

export const createPlatformCheckout = (payload: {
  plan?: "platform";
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
// Credentials (Provider Keys, API Keys)
// ---------------------------------------------------------------------------

export interface ApiProviderKey {
  readonly id: string;
  readonly provider: ProviderFamily;
  readonly label: string;
  readonly keyHint: string;
  readonly isDefault: boolean;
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
  apiFetch<ApiProviderKey>("/v1/provider-keys", { method: "POST", body: JSON.stringify(payload) });
export const deleteProviderKey = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/provider-keys/${encodeURIComponent(id)}`, { method: "DELETE" });

export interface ApiProgrammaticKey {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly scopes: readonly string[];
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
}

export const listApiKeys = () => apiFetch<{ apiKeys: ApiProgrammaticKey[] }>("/v1/api-keys");
export const createApiKey = (payload: { name: string; scopes?: string[] }) =>
  apiFetch<{ apiKey: ApiProgrammaticKey; token: string }>("/v1/api-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteApiKey = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Customer Stripe Billing Meter Integration (B2B2C)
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
  readonly dimensions: readonly string[];
  readonly enabled: boolean;
  readonly createdAt: string;
}

export interface ApiStripeDelivery {
  readonly id: string;
  readonly machineId: string | null;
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
  eventName: string;
  unitDivisor?: number;
  markupBps?: number;
  dimensions?: string[];
}) =>
  apiFetch<ApiStripeMeterRule>("/v1/billing-integrations/stripe/rules", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteStripeMeterRule = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/billing-integrations/stripe/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
export const listStripeDeliveries = () =>
  apiFetch<{ deliveries: ApiStripeDelivery[] }>("/v1/billing-integrations/stripe/deliveries");
export const replayStripeDeliveries = (ids?: string[]) =>
  apiFetch<{ replayed: number }>("/v1/billing-integrations/stripe/deliveries/replay", {
    method: "POST",
    body: JSON.stringify(ids ? { ids } : {}),
  });

// ---------------------------------------------------------------------------
// White-Label Branding, Alert Channels, BYO Runners
// ---------------------------------------------------------------------------

export interface ApiBrandingProfile {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly customDomain: string | null;
  readonly customDomainStatus: "none" | "pending" | "active" | "failed";
  readonly hidePoweredBy: boolean;
  readonly supportUrl: string | null;
  readonly createdAt: string;
}

export const listBrandingProfiles = () =>
  apiFetch<{ profiles: ApiBrandingProfile[] }>("/v1/branding-profiles");
export const createBrandingProfile = (payload: {
  name: string;
  displayName: string;
  customDomain?: string | null;
  hidePoweredBy?: boolean;
  supportUrl?: string | null;
}) =>
  apiFetch<ApiBrandingProfile>("/v1/branding-profiles", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteBrandingProfile = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/branding-profiles/${encodeURIComponent(id)}`, { method: "DELETE" });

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
}) =>
  apiFetch<ApiAlertChannel>("/v1/alert-channels", {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const deleteAlertChannel = (id: string) =>
  apiFetch<{ ok: true }>(`/v1/alert-channels/${encodeURIComponent(id)}`, { method: "DELETE" });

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
  apiFetch<{ ok: true }>(`/v1/runners/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
