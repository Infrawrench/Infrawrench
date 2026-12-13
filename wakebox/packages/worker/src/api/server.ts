/**
 * Wakebox Control Plane REST API (`https://api.wakebox.io/v1`) built end-to-end
 * on Effect `HttpApi` (`@infrawrench/wakebox-contract`).
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { buildAad, decrypt, encrypt, keyedHash } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRepoBindings,
  wakeboxAgentRuns,
  wakeboxAgents,
  wakeboxAgentSchedules,
  wakeboxAgentSecrets,
  wakeboxAgentTools,
  wakeboxAlertChannels,
  wakeboxAlertEvents,
  wakeboxApiKeys,
  wakeboxBrandingProfiles,
  wakeboxConnectSessions,
  wakeboxGitConnections,
  wakeboxLlmUsageLedger,
  wakeboxMemories,
  wakeboxOrgSecrets,
  wakeboxProviderKeys,
  wakeboxRunners,
  wakeboxStripeIntegrations,
  wakeboxStripeMeterOutbox,
  wakeboxStripeMeterRules,
  wakeboxThreads,
  wakeboxWorkspaceCheckpoints,
} from "@infrawrench/server-core/db/wakebox-schema";
import {
  badRequest,
  forbidden,
  notFound,
  paymentRequired,
  serviceUnavailable,
  unauthorized,
  WakeboxApi,
  WakeboxAuth,
  WakeboxCaller,
  WakeboxRequestErrors,
  type WakeboxCallerValue,
} from "@infrawrench/wakebox-contract";
import {
  createSecretMasker,
  parseModelSpec,
  validateCronSchedule,
  validatePublicHttpsUrl,
} from "@infrawrench/wakebox-core";
import { authenticateWakeboxRequest, SESSION_COOKIE_NAME } from "../auth/authenticate";
import {
  createPlatformBillingPortalSession,
  createPlatformCheckoutSession,
  getPlatformSubscriptionSummary,
  syncExtraActiveAgentsMeter,
} from "../billing/platform-stripe";
import {
  listRemoteReposForConnection,
  sanitizeConnectReturnUrl,
  sanitizeTargetPath,
} from "../connect/github-app";
import { db, newId, withDb } from "../db/client";
import { connectOrigin, proxyOrigin, siteOrigin, type Env } from "../env";
import { discoverStripeBillingMeters } from "../queues/stripe-meters";
import {
  currentBillingMonthKey,
  executeMachineTurn,
  settleMachineAwakeCompute,
} from "../runtime/run-turn";

export interface WakeboxInvocation {
  readonly env: Env;
  readonly request: Request;
  readonly waitUntil: (promise: Promise<unknown>) => void;
  readonly authenticate: (request: Request, env: Env) => Promise<WakeboxCallerValue>;
  readonly cookies: string[];
}

export class WakeboxInvocationRef extends Context.Reference<WakeboxInvocation>(
  "infrawrench/wakebox/Invocation",
  {
    defaultValue: (): WakeboxInvocation => {
      throw new Error("WakeboxInvocationRef accessed outside an HTTP invocation");
    },
  },
) {}

const iso = (d: Date | null | undefined): string => (d ?? new Date()).toISOString();
const isoOrNull = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function requireOrg(caller: WakeboxCallerValue) {
  if (!caller.orgId) {
    return Effect.fail(unauthorized("Organization authentication required"));
  }
  return Effect.succeed(caller.orgId);
}

function runInBackgroundDb(
  inv: Pick<WakeboxInvocation, "env" | "waitUntil">,
  fn: () => Promise<unknown>,
): void {
  inv.waitUntil(
    withDb(inv.env, { waitUntil: inv.waitUntil }, fn).catch(() => {
      // Background task errors should never crash request lifecycle.
    }),
  );
}

function serializeMachine(row: typeof wakeboxAgents.$inferSelect) {
  const monthKey = currentBillingMonthKey();
  const periodAwakeSeconds = row.periodAwakeMonth === monthKey ? row.periodAwakeSeconds : 0;
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    runtimeMode: row.runtimeMode,
    instanceTier: row.instanceTier,
    runnerId: row.runnerId,
    model: row.model,
    systemPrompt: row.systemPrompt,
    egressPolicy: row.egressPolicy,
    builtinTools: row.builtinToolsJson,
    sleepPolicy: row.sleepPolicyJson,
    budget: row.budgetJson,
    schedulingPolicy: {
      allowSelfSchedule: row.schedulingPolicyJson.allowAgentSelfSchedule,
      maxSchedules: row.schedulingPolicyJson.maxSchedules,
      minIntervalSeconds: row.schedulingPolicyJson.minIntervalSeconds,
      maxRunsPerDay: row.schedulingPolicyJson.maxRunsPerDay,
    },
    memoryPolicy: {
      enabled: row.memoryPolicyJson.enabled,
      machineAccess: row.memoryPolicyJson.agentAccess,
      endUserAccess: row.memoryPolicyJson.endUserAccess,
      orgAccess: row.memoryPolicyJson.orgAccess,
      maxMemories: row.memoryPolicyJson.maxMemories,
      maxBytesPerMemory: row.memoryPolicyJson.maxBytesPerMemory,
      maxPinnedTokens: row.memoryPolicyJson.maxPinnedTokens,
      ...(row.memoryPolicyJson.semanticSearchEnabled !== undefined
        ? { semanticSearchEnabled: row.memoryPolicyJson.semanticSearchEnabled }
        : {}),
    },
    billing: row.billingJson,
    status: row.status,
    activeWakeEpoch: row.activeWakeEpoch,
    activeSessionId: row.activeSessionId,
    periodAwakeSeconds,
    lastWokeAt: isoOrNull(row.lastWokeAt),
    lastSleptAt: isoOrNull(row.lastSleptAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeThread(row: typeof wakeboxThreads.$inferSelect) {
  return {
    id: row.id,
    machineId: row.machineId,
    title: row.title,
    modelOverride: row.modelOverride,
    systemPromptOverride: row.systemPromptOverride,
    metadata: row.metadataJson,
    status: row.status,
    messageCount: row.messageCount,
    lastMessageAt: isoOrNull(row.lastMessageAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeMemory(row: typeof wakeboxMemories.$inferSelect) {
  const scope: "machine" | "end_user" | "org" =
    row.scope === "org" ? "org" : row.scope === "end_user" ? "end_user" : "machine";
  const origin: "customer" | "machine" = row.origin === "customer" ? "customer" : "machine";
  return {
    id: row.id,
    orgId: row.orgId,
    scope,
    machineId: row.agentId,
    endUserId: row.endUserId,
    namespace: row.namespace,
    key: row.key,
    content: row.content,
    tags: [...row.tagsJson],
    pinned: row.pinned,
    locked: row.locked,
    origin,
    expiresAt: isoOrNull(row.expiresAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeRun(row: typeof wakeboxAgentRuns.$inferSelect) {
  return {
    id: row.id,
    machineId: row.agentId,
    threadId: row.threadId,
    sessionId: row.sessionId,
    scheduleId: row.scheduleId,
    trigger: row.trigger,
    model: row.model,
    promptPreview: row.promptPreview,
    outputText: row.outputText,
    status: row.status,
    errorMessage: row.errorMessage,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedTokens: row.cachedTokens,
    reasoningTokens: row.reasoningTokens,
    costMicroUsd: row.costMicroUsd,
    computeActiveMs: row.computeActiveMs,
    toolCallsCount: row.toolCallsCount,
    startedAt: isoOrNull(row.startedAt),
    completedAt: isoOrNull(row.completedAt),
    createdAt: iso(row.createdAt),
  };
}

function serializeSchedule(row: typeof wakeboxAgentSchedules.$inferSelect) {
  const origin: "customer" | "machine" = row.origin === "customer" ? "customer" : "machine";
  return {
    id: row.id,
    machineId: row.agentId,
    name: row.name,
    kind: row.kind,
    cronExpression: row.cronExpression,
    timezone: row.timezone,
    runAt: isoOrNull(row.runAt),
    prompt: row.prompt,
    modelOverride: row.modelOverride,
    maxCostMicroUsd: row.maxCostMicroUsd,
    sessionMode: row.sessionMode,
    overlapPolicy: row.overlapPolicy,
    callbackUrl: row.callbackUrl,
    locked: row.locked,
    enabled: row.enabled,
    origin,
    nextRunAt: isoOrNull(row.nextRunAt),
    lastRunAt: isoOrNull(row.lastRunAt),
    lastStatus: row.lastStatus,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeBranding(r: typeof wakeboxBrandingProfiles.$inferSelect) {
  return {
    id: r.id,
    orgId: r.orgId,
    name: r.name,
    displayName: r.displayName,
    customDomain: r.customDomain,
    customDomainStatus: r.customDomainStatus,
    supportUrl: r.supportUrl,
    privacyUrl: r.privacyUrl,
    termsUrl: r.termsUrl,
    hidePoweredBy: r.hidePoweredBy,
    theme: r.themeJson,
    copy: r.copyJson,
    byoGithubConfigured: Boolean(r.byoGithubAppId && r.byoGithubSecretsCiphertext),
    byoGithubSlug: r.byoGithubSlug,
    byoOmbudConfigured: Boolean(r.byoOmbudClientId && r.byoOmbudSecretCiphertext),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

function deriveThreadTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New thread";
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function wakeMachineContainer(
  env: Env,
  machine: typeof wakeboxAgents.$inferSelect,
): Promise<{ readonly wakeEpoch: number; readonly proxyToken: string } | null> {
  if (!env.AGENT_CONTAINER) return null;
  const stub = env.AGENT_CONTAINER.get(env.AGENT_CONTAINER.idFromName(machine.id)) as unknown as {
    setMachineIdentity(orgId: string, machineId: string): Promise<void>;
    wakeContainer(opts: {
      agentId: string;
      runtimeMode: "managed" | "byo_runner";
      instanceTier: string;
      egressPolicy: "public_internet" | "proxy_only";
      idleTimeoutSeconds: number;
      neverSleep?: boolean;
    }): Promise<{ readonly wakeEpoch: number; readonly proxyToken: string }>;
  };
  await stub.setMachineIdentity(machine.orgId, machine.id);
  return stub.wakeContainer({
    agentId: machine.id,
    runtimeMode: machine.runtimeMode,
    instanceTier: machine.instanceTier,
    egressPolicy: machine.egressPolicy,
    idleTimeoutSeconds: machine.sleepPolicyJson.idleTimeoutSeconds ?? 120,
    neverSleep: Boolean(machine.sleepPolicyJson.neverSleep),
  });
}

async function reconcileLiveMachineStatus(
  rows: ReadonlyArray<typeof wakeboxAgents.$inferSelect>,
  inv: Pick<WakeboxInvocation, "env" | "waitUntil">,
): Promise<Array<typeof wakeboxAgents.$inferSelect>> {
  if (!inv.env.AGENT_CONTAINER || rows.length === 0) return [...rows];
  return Promise.all(
    rows.map(async (row) => {
      if (row.runtimeMode !== "managed") return row;
      if (row.status !== "running" && row.status !== "waking") return row;
      try {
        const stub = inv.env.AGENT_CONTAINER.get(
          inv.env.AGENT_CONTAINER.idFromName(row.id),
        ) as unknown as {
          getState(): Promise<{ readonly containerRunning?: boolean }>;
        };
        const state = await stub.getState();
        if (state && state.containerRunning === false) {
          const now = new Date();
          runInBackgroundDb(inv, () =>
            db
              .update(wakeboxAgents)
              .set({ status: "sleeping", lastSleptAt: now, updatedAt: now })
              .where(eq(wakeboxAgents.id, row.id)),
          );
          return { ...row, status: "sleeping" as const, lastSleptAt: now, updatedAt: now };
        }
      } catch {
        // Keep DB status if DO probe transiently fails.
      }
      return row;
    }),
  );
}

const AuthMiddlewareLive = Layer.succeed(
  WakeboxAuth,
  WakeboxAuth.of((httpEffect) =>
    Effect.gen(function* () {
      const inv = yield* WakeboxInvocationRef;
      const caller = yield* Effect.promise(() => inv.authenticate(inv.request, inv.env));
      return yield* Effect.provideService(httpEffect, WakeboxCaller, caller);
    }),
  ),
);

const RequestErrorsLive = Layer.succeed(
  WakeboxRequestErrors,
  WakeboxRequestErrors.of((httpEffect) => httpEffect),
);

const SessionHandlers = HttpApiBuilder.group(WakeboxApi, "session", (handlers) =>
  handlers
    .handle("me", () =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const caller = yield* WakeboxCaller;
        return {
          user: caller.userId
            ? { id: caller.userId, email: caller.email ?? "", displayName: null }
            : null,
          organization: caller.orgId ? { id: caller.orgId, displayName: caller.orgId } : null,
          signInUrl: `${siteOrigin(inv.env)}/auth/sign-in`,
        };
      }),
    )
    .handle("signOut", () =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        inv.cookies.push(
          `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
        );
        return { ok: true as const, redirectTo: siteOrigin(inv.env) };
      }),
    ),
);

const CredentialsHandlers = HttpApiBuilder.group(WakeboxApi, "credentials", (handlers) =>
  handlers
    .handle("listProviderKeys", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxProviderKeys)
            .where(eq(wakeboxProviderKeys.orgId, orgId))
            .orderBy(desc(wakeboxProviderKeys.createdAt)),
        );
        return {
          providerKeys: rows.map((r) => ({
            id: r.id,
            provider: r.provider,
            label: r.label,
            keyHint: r.keyHint,
            isDefault: r.isDefault,
            createdAt: iso(r.createdAt),
          })),
        };
      }),
    )
    .handle("createProviderKey", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const id = newId("wbpk");
        const trimmed = payload.apiKey.trim();
        if (trimmed.length < 8) {
          return yield* badRequest("API key is too short");
        }
        const hint = `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
        const sealed = yield* Effect.promise(() =>
          encrypt(trimmed, buildAad("wakeboxProviderKey", id, "apiKey")),
        );
        const isDefault = payload.isDefault ?? false;
        if (isDefault) {
          yield* Effect.promise(() =>
            db
              .update(wakeboxProviderKeys)
              .set({ isDefault: false, updatedAt: new Date() })
              .where(
                and(
                  eq(wakeboxProviderKeys.orgId, orgId),
                  eq(wakeboxProviderKeys.provider, payload.provider),
                ),
              ),
          );
        }
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxProviderKeys)
            .values({
              id,
              orgId,
              provider: payload.provider,
              label: payload.label,
              keyHint: hint,
              ciphertext: sealed.ciphertext,
              iv: sealed.iv,
              isDefault,
            })
            .returning(),
        );
        return {
          id: row!.id,
          provider: row!.provider,
          label: row!.label,
          keyHint: row!.keyHint,
          isDefault: row!.isDefault,
          createdAt: iso(row!.createdAt),
        };
      }),
    )
    .handle("deleteProviderKey", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxProviderKeys)
            .where(and(eq(wakeboxProviderKeys.id, params.id), eq(wakeboxProviderKeys.orgId, orgId)))
            .returning({ id: wakeboxProviderKeys.id }),
        );
        if (deleted.length === 0) return yield* notFound("Provider key not found");
        return { ok: true as const };
      }),
    )
    .handle("listOrgSecrets", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db.select().from(wakeboxOrgSecrets).where(eq(wakeboxOrgSecrets.orgId, orgId)),
        );
        return {
          secrets: rows.map((r) => ({
            id: r.id,
            name: r.name,
            description: r.description,
            version: r.version,
            updatedAt: iso(r.updatedAt),
          })),
        };
      }),
    )
    .handle("createOrgSecret", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [existing] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxOrgSecrets.id })
            .from(wakeboxOrgSecrets)
            .where(
              and(eq(wakeboxOrgSecrets.orgId, orgId), eq(wakeboxOrgSecrets.name, payload.name)),
            )
            .limit(1),
        );
        const id = existing?.id ?? newId("sec");
        const sealed = yield* Effect.promise(() =>
          encrypt(payload.value, buildAad("wakeboxOrgSecret", id, "value")),
        );
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxOrgSecrets)
            .values({
              id,
              orgId,
              name: payload.name,
              description: payload.description ?? null,
              ciphertext: sealed.ciphertext,
              iv: sealed.iv,
            })
            .onConflictDoUpdate({
              target: [wakeboxOrgSecrets.orgId, wakeboxOrgSecrets.name],
              set: {
                description: payload.description ?? null,
                ciphertext: sealed.ciphertext,
                iv: sealed.iv,
                version: sql`${wakeboxOrgSecrets.version} + 1`,
                updatedAt: new Date(),
              },
            })
            .returning(),
        );
        return {
          id: row!.id,
          name: row!.name,
          description: row!.description,
          version: row!.version,
          updatedAt: iso(row!.updatedAt),
        };
      }),
    )
    .handle("deleteOrgSecret", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxOrgSecrets)
            .where(and(eq(wakeboxOrgSecrets.id, params.id), eq(wakeboxOrgSecrets.orgId, orgId)))
            .returning({ id: wakeboxOrgSecrets.id }),
        );
        if (deleted.length === 0) return yield* notFound("Secret not found");
        return { ok: true as const };
      }),
    )
    .handle("listApiKeys", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxApiKeys)
            .where(and(eq(wakeboxApiKeys.orgId, orgId), isNull(wakeboxApiKeys.revokedAt))),
        );
        return {
          apiKeys: rows.map((r) => ({
            id: r.id,
            name: r.name,
            keyPrefix: r.keyPrefix,
            scopes: [...r.scopesJson],
            lastUsedAt: isoOrNull(r.lastUsedAt),
            createdAt: iso(r.createdAt),
          })),
        };
      }),
    )
    .handle("createApiKey", ({ payload }) =>
      Effect.gen(function* () {
        const caller = yield* WakeboxCaller;
        const orgId = yield* requireOrg(caller);
        const id = newId("wbkey");
        const rawBytes = new Uint8Array(24);
        crypto.getRandomValues(rawBytes);
        const token = `wbk_${Array.from(rawBytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
        const hash = yield* Effect.promise(() => keyedHash(token, "wakebox-api-key"));
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxApiKeys)
            .values({
              id,
              orgId,
              createdByUserId: caller.userId,
              name: payload.name,
              keyPrefix: token.slice(0, 12),
              keyHash: hash,
              scopesJson: payload.scopes ?? ["*"],
            })
            .returning(),
        );
        return {
          apiKey: {
            id: row!.id,
            name: row!.name,
            keyPrefix: row!.keyPrefix,
            scopes: [...row!.scopesJson],
            lastUsedAt: null,
            createdAt: iso(row!.createdAt),
          },
          token,
        };
      }),
    )
    .handle("deleteApiKey", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const updated = yield* Effect.promise(() =>
          db
            .update(wakeboxApiKeys)
            .set({ revokedAt: new Date() })
            .where(and(eq(wakeboxApiKeys.id, params.id), eq(wakeboxApiKeys.orgId, orgId)))
            .returning({ id: wakeboxApiKeys.id }),
        );
        if (updated.length === 0) return yield* notFound("API key not found");
        return { ok: true as const };
      }),
    ),
);

/** Shared helper for launching a turn inside a machine thread (used by both `/messages` and `/threads/:threadId/messages`). */
function dispatchMachineThreadTurn(params: {
  readonly inv: WakeboxInvocation;
  readonly orgId: string;
  readonly machineId: string;
  readonly explicitThreadId?: string | undefined;
  readonly payload: {
    readonly prompt: string;
    readonly threadId?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly model?: string | undefined;
    readonly maxCostMicroUsd?: number | undefined;
    readonly stripeCustomerId?: string | undefined;
  };
}) {
  return Effect.gen(function* () {
    const { inv, orgId, machineId, explicitThreadId, payload } = params;
    const [machine] = yield* Effect.promise(() =>
      db
        .select()
        .from(wakeboxAgents)
        .where(
          and(
            eq(wakeboxAgents.id, machineId),
            eq(wakeboxAgents.orgId, orgId),
            isNull(wakeboxAgents.deletedAt),
          ),
        )
        .limit(1),
    );
    if (!machine) return yield* notFound("Machine not found", "machine_not_found");
    if (machine.status === "paused_budget") {
      return yield* paymentRequired(
        "Machine is paused due to budget limit",
        "machine_paused_budget",
      );
    }

    const requestedThreadId = explicitThreadId ?? payload.threadId ?? payload.sessionId;
    let thread: typeof wakeboxThreads.$inferSelect | undefined;
    if (requestedThreadId) {
      const [found] = yield* Effect.promise(() =>
        db
          .select()
          .from(wakeboxThreads)
          .where(
            and(
              eq(wakeboxThreads.id, requestedThreadId),
              eq(wakeboxThreads.machineId, machine.id),
              eq(wakeboxThreads.orgId, orgId),
            ),
          )
          .limit(1),
      );
      if (explicitThreadId && !found) {
        return yield* notFound("Thread not found", "thread_not_found");
      }
      thread = found;
    }

    if (!thread) {
      // Reuse the machine's active thread if one exists, or create a new thread automatically.
      if (!explicitThreadId && machine.activeSessionId) {
        const [active] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxThreads)
            .where(
              and(
                eq(wakeboxThreads.id, machine.activeSessionId!),
                eq(wakeboxThreads.machineId, machine.id),
                eq(wakeboxThreads.status, "active"),
              ),
            )
            .limit(1),
        );
        thread = active;
      }
      if (!thread) {
        const newThreadId = newId("wbt");
        const [created] = yield* Effect.promise(() =>
          db
            .insert(wakeboxThreads)
            .values({
              id: newThreadId,
              orgId,
              machineId: machine.id,
              title: deriveThreadTitle(payload.prompt),
              status: "active",
              messageCount: 0,
            })
            .returning(),
        );
        thread = created!;
      }
    }

    const activeModel = payload.model ?? thread.modelOverride ?? machine.model;
    yield* Effect.try({
      try: () => parseModelSpec(activeModel),
      catch: (err) =>
        badRequest(err instanceof Error ? err.message : "Unsupported model", "model_unsupported"),
    });

    if (machine.runtimeMode === "managed" && inv.env.AGENT_CONTAINER) {
      const wakeRes = yield* Effect.tryPromise({
        try: () => wakeMachineContainer(inv.env, machine),
        catch: (err) =>
          serviceUnavailable(
            err instanceof Error ? err.message : "Failed to wake machine container",
          ),
      });
      yield* Effect.promise(() =>
        db
          .update(wakeboxAgents)
          .set({
            status: "running",
            activeWakeEpoch: wakeRes
              ? wakeRes.wakeEpoch
              : sql`${wakeboxAgents.activeWakeEpoch} + 1`,
            activeSessionId: thread!.id,
            lastWokeAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(wakeboxAgents.id, machine.id)),
      );
    } else {
      yield* Effect.promise(() =>
        db
          .update(wakeboxAgents)
          .set({ activeSessionId: thread!.id, updatedAt: new Date() })
          .where(eq(wakeboxAgents.id, machine.id)),
      );
    }

    const now = new Date();
    const shouldAutoTitle = thread.messageCount === 0 && thread.title === "New thread";
    yield* Effect.promise(() =>
      db
        .update(wakeboxThreads)
        .set({
          ...(shouldAutoTitle ? { title: deriveThreadTitle(payload.prompt) } : {}),
          messageCount: sql`${wakeboxThreads.messageCount} + 1`,
          lastMessageAt: now,
          updatedAt: now,
        })
        .where(eq(wakeboxThreads.id, thread!.id)),
    );

    const runId = newId("wbr");
    const stripeCustomerId =
      payload.stripeCustomerId ?? machine.billingJson.stripeCustomerId ?? null;
    const [run] = yield* Effect.promise(() =>
      db
        .insert(wakeboxAgentRuns)
        .values({
          id: runId,
          agentId: machine.id,
          orgId,
          threadId: thread!.id,
          sessionId: thread!.id,
          trigger: "api",
          model: activeModel,
          promptPreview: payload.prompt.slice(0, 240),
          promptFull: payload.prompt,
          status: "running",
          stripeCustomerId,
          startedAt: now,
        })
        .returning(),
    );

    runInBackgroundDb(inv, () =>
      executeMachineTurn({
        env: inv.env,
        orgId,
        machine,
        runId,
        threadId: thread!.id,
        model: activeModel,
        prompt: payload.prompt,
        threadSystemPrompt: thread!.systemPromptOverride,
        maxCostMicroUsd: payload.maxCostMicroUsd,
        stripeCustomerId,
      }),
    );

    return serializeRun(run!);
  });
}

const MachinesHandlers = HttpApiBuilder.group(WakeboxApi, "machines", (handlers) =>
  handlers
    .handle("listMachines", () =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.orgId, orgId), isNull(wakeboxAgents.deletedAt)))
            .orderBy(desc(wakeboxAgents.createdAt)),
        );
        const liveRows = yield* Effect.promise(() => reconcileLiveMachineStatus(rows, inv));
        return { machines: liveRows.map(serializeMachine) };
      }),
    )
    .handle("createMachine", ({ payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        yield* Effect.try({
          try: () => parseModelSpec(payload.model),
          catch: (err) =>
            badRequest(
              err instanceof Error ? err.message : "Unsupported model",
              "model_unsupported",
            ),
        });

        // Validate all tool webhook URLs BEFORE inserting the machine row.
        if (payload.tools && payload.tools.length > 0) {
          for (const tool of payload.tools) {
            const ssrf = validatePublicHttpsUrl(tool.webhook.url);
            if (!ssrf.ok) return yield* badRequest(ssrf.reason, "ssrf_blocked");
          }
        }

        const id = newId("wb");
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgents)
            .values({
              id,
              orgId,
              name: payload.name.trim(),
              model: payload.model.trim(),
              systemPrompt: payload.systemPrompt ?? "",
              runtimeMode: payload.runtimeMode ?? "managed",
              instanceTier: payload.instanceTier ?? "basic",
              runnerId: payload.runnerId ?? null,
              providerKeyId: payload.providerKeyId ?? null,
              egressPolicy: payload.egressPolicy ?? "public_internet",
              ...(payload.builtinTools ? { builtinToolsJson: payload.builtinTools } : {}),
              ...(payload.sleepPolicy ? { sleepPolicyJson: payload.sleepPolicy } : {}),
              ...(payload.budget ? { budgetJson: payload.budget } : {}),
              ...(payload.schedulingPolicy
                ? {
                    schedulingPolicyJson: {
                      allowAgentSelfSchedule: payload.schedulingPolicy.allowSelfSchedule,
                      maxSchedules: payload.schedulingPolicy.maxSchedules,
                      minIntervalSeconds: payload.schedulingPolicy.minIntervalSeconds,
                      maxRunsPerDay: payload.schedulingPolicy.maxRunsPerDay,
                    },
                  }
                : {}),
              ...(payload.memoryPolicy
                ? {
                    memoryPolicyJson: {
                      enabled: payload.memoryPolicy.enabled,
                      agentAccess: payload.memoryPolicy.machineAccess,
                      endUserAccess: payload.memoryPolicy.endUserAccess,
                      orgAccess: payload.memoryPolicy.orgAccess,
                      maxMemories: payload.memoryPolicy.maxMemories,
                      maxBytesPerMemory: payload.memoryPolicy.maxBytesPerMemory,
                      maxPinnedTokens: payload.memoryPolicy.maxPinnedTokens,
                      ...(payload.memoryPolicy.semanticSearchEnabled !== undefined
                        ? { semanticSearchEnabled: payload.memoryPolicy.semanticSearchEnabled }
                        : {}),
                    },
                  }
                : {}),
              ...(payload.billing ? { billingJson: payload.billing } : {}),
            })
            .returning(),
        );

        if (payload.tools && payload.tools.length > 0) {
          for (const tool of payload.tools) {
            yield* Effect.promise(() =>
              db.insert(wakeboxAgentTools).values({
                id: newId("wbtl"),
                agentId: id,
                name: tool.name,
                description: tool.description,
                inputSchemaJson: tool.inputSchema,
                webhookJson: {
                  url: tool.webhook.url,
                  method: tool.webhook.method ?? "POST",
                  timeoutMs: tool.webhook.timeoutMs ?? 15000,
                  ...(tool.webhook.auth ? { auth: tool.webhook.auth } : {}),
                },
                policyJson: {
                  maxCallsPerMinute: tool.policy?.maxCallsPerMinute ?? 30,
                  maxResponseBytes: tool.policy?.maxResponseBytes ?? 65536,
                  requireApproval: tool.policy?.requireApproval ?? false,
                },
              }),
            );
          }
        }

        if (payload.secrets && payload.secrets.length > 0) {
          for (const sec of payload.secrets) {
            const sealed =
              sec.value !== undefined
                ? yield* Effect.promise(() =>
                    encrypt(
                      sec.value!,
                      buildAad("wakeboxAgentSecret", `${id}:${sec.name}`, "value"),
                    ),
                  )
                : null;
            yield* Effect.promise(() =>
              db.insert(wakeboxAgentSecrets).values({
                id: newId("wbsec"),
                agentId: id,
                name: sec.name,
                target: sec.target ?? "file",
                format: sec.format ?? "raw",
                mountAlias: sec.mountAlias ?? null,
                fileMode: sec.fileMode ?? "0400",
                httpHostAllowlist: sec.httpHostAllowlist ?? null,
                httpHeaderName: sec.httpHeaderName ?? null,
                secretRefId: sec.secretRef ?? null,
                ciphertext: sealed?.ciphertext ?? null,
                iv: sealed?.iv ?? null,
                expiresAt: sec.ttlSeconds ? new Date(Date.now() + sec.ttlSeconds * 1000) : null,
              }),
            );
          }
        }

        if (payload.schedules && payload.schedules.length > 0) {
          for (const s of payload.schedules) {
            const tz = s.timezone ?? "UTC";
            let nextRunAt: Date;
            if (s.kind === "cron" && s.cronExpression) {
              const check = validateCronSchedule({
                expression: s.cronExpression,
                timezone: tz,
                minIntervalSeconds: row!.schedulingPolicyJson.minIntervalSeconds,
              });
              if (!check.ok) continue;
              nextRunAt = check.nextRunAt;
            } else {
              nextRunAt = s.runAt
                ? new Date(s.runAt)
                : new Date(Date.now() + (s.delaySeconds ?? 60) * 1000);
            }
            yield* Effect.promise(() =>
              db.insert(wakeboxAgentSchedules).values({
                id: newId("wbsch"),
                agentId: id,
                name: s.name,
                kind: s.kind,
                cronExpression: s.cronExpression ?? null,
                timezone: tz,
                runAt: s.kind === "once" ? nextRunAt : null,
                prompt: s.prompt,
                modelOverride: s.modelOverride ?? null,
                maxCostMicroUsd: s.maxCostMicroUsd ?? null,
                sessionMode: s.sessionMode ?? "new_session",
                overlapPolicy: s.overlapPolicy ?? "skip",
                callbackUrl: s.callbackUrl ?? null,
                locked: s.locked ?? false,
                nextRunAt,
              }),
            );
          }
        }

        runInBackgroundDb(inv, () => syncExtraActiveAgentsMeter(inv.env, orgId));
        return serializeMachine(row!);
      }),
    )
    .handle("getMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!row) return yield* notFound("Machine not found", "machine_not_found");
        const [live] = yield* Effect.promise(() => reconcileLiveMachineStatus([row], inv));
        return serializeMachine(live ?? row);
      }),
    )
    .handle("updateMachine", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        if (payload.model !== undefined) {
          const nextModel = payload.model;
          yield* Effect.try({
            try: () => parseModelSpec(nextModel),
            catch: (err) =>
              badRequest(
                err instanceof Error ? err.message : "Unsupported model",
                "model_unsupported",
              ),
          });
        }
        if (payload.tools) {
          for (const tool of payload.tools) {
            const ssrf = validatePublicHttpsUrl(tool.webhook.url);
            if (!ssrf.ok) return yield* badRequest(ssrf.reason, "ssrf_blocked");
          }
        }

        const [updated] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              ...(payload.name !== undefined ? { name: payload.name.trim() } : {}),
              ...(payload.model !== undefined ? { model: payload.model.trim() } : {}),
              ...(payload.systemPrompt !== undefined ? { systemPrompt: payload.systemPrompt } : {}),
              ...(payload.instanceTier !== undefined ? { instanceTier: payload.instanceTier } : {}),
              ...(payload.providerKeyId !== undefined
                ? { providerKeyId: payload.providerKeyId }
                : {}),
              ...(payload.egressPolicy !== undefined ? { egressPolicy: payload.egressPolicy } : {}),
              ...(payload.builtinTools !== undefined
                ? { builtinToolsJson: payload.builtinTools }
                : {}),
              ...(payload.sleepPolicy !== undefined
                ? { sleepPolicyJson: payload.sleepPolicy }
                : {}),
              ...(payload.budget !== undefined ? { budgetJson: payload.budget } : {}),
              ...(payload.schedulingPolicy !== undefined
                ? {
                    schedulingPolicyJson: {
                      allowAgentSelfSchedule: payload.schedulingPolicy.allowSelfSchedule,
                      maxSchedules: payload.schedulingPolicy.maxSchedules,
                      minIntervalSeconds: payload.schedulingPolicy.minIntervalSeconds,
                      maxRunsPerDay: payload.schedulingPolicy.maxRunsPerDay,
                    },
                  }
                : {}),
              ...(payload.memoryPolicy !== undefined
                ? {
                    memoryPolicyJson: {
                      enabled: payload.memoryPolicy.enabled,
                      agentAccess: payload.memoryPolicy.machineAccess,
                      endUserAccess: payload.memoryPolicy.endUserAccess,
                      orgAccess: payload.memoryPolicy.orgAccess,
                      maxMemories: payload.memoryPolicy.maxMemories,
                      maxBytesPerMemory: payload.memoryPolicy.maxBytesPerMemory,
                      maxPinnedTokens: payload.memoryPolicy.maxPinnedTokens,
                      ...(payload.memoryPolicy.semanticSearchEnabled !== undefined
                        ? { semanticSearchEnabled: payload.memoryPolicy.semanticSearchEnabled }
                        : {}),
                    },
                  }
                : {}),
              ...(payload.billing !== undefined ? { billingJson: payload.billing } : {}),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .returning(),
        );
        if (!updated) return yield* notFound("Machine not found", "machine_not_found");

        if (payload.tools !== undefined) {
          yield* Effect.promise(() =>
            db.delete(wakeboxAgentTools).where(eq(wakeboxAgentTools.agentId, updated.id)),
          );
          for (const tool of payload.tools) {
            yield* Effect.promise(() =>
              db.insert(wakeboxAgentTools).values({
                id: newId("wbtl"),
                agentId: updated.id,
                name: tool.name,
                description: tool.description,
                inputSchemaJson: tool.inputSchema,
                webhookJson: {
                  url: tool.webhook.url,
                  method: tool.webhook.method ?? "POST",
                  timeoutMs: tool.webhook.timeoutMs ?? 15000,
                  ...(tool.webhook.auth ? { auth: tool.webhook.auth } : {}),
                },
                policyJson: {
                  maxCallsPerMinute: tool.policy?.maxCallsPerMinute ?? 30,
                  maxResponseBytes: tool.policy?.maxResponseBytes ?? 65536,
                  requireApproval: tool.policy?.requireApproval ?? false,
                },
              }),
            );
          }
        }

        if (payload.sleepPolicy && inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(updated.id),
          ) as unknown as {
            updateSleepPolicy(neverSleep: boolean, idleTimeoutSeconds: number): Promise<void>;
          };
          inv.waitUntil(
            stub.updateSleepPolicy(
              Boolean(updated.sleepPolicyJson.neverSleep),
              updated.sleepPolicyJson.idleTimeoutSeconds ?? 120,
            ),
          );
        }
        return serializeMachine(updated);
      }),
    )
    .handle("deleteMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const updated = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({ deletedAt: new Date(), status: "sleeping" })
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .returning({ id: wakeboxAgents.id }),
        );
        if (updated.length === 0) return yield* notFound("Machine not found", "machine_not_found");
        // Stop any running container immediately so billing stops on deletion.
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(params.id),
          ) as unknown as { killContainer(): Promise<unknown> };
          inv.waitUntil(stub.killContainer().catch(() => {}));
        }
        runInBackgroundDb(inv, () => syncExtraActiveAgentsMeter(inv.env, orgId));
        return { ok: true as const };
      }),
    )

    // ---- Threads inside a machine ----
    .handle("listThreads", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxThreads)
            .where(and(eq(wakeboxThreads.machineId, params.id), eq(wakeboxThreads.orgId, orgId)))
            .orderBy(desc(wakeboxThreads.updatedAt))
            .limit(100),
        );
        return { threads: rows.map(serializeThread) };
      }),
    )
    .handle("createThread", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        if (payload.model !== undefined) {
          const m = payload.model;
          yield* Effect.try({
            try: () => parseModelSpec(m),
            catch: (err) =>
              badRequest(
                err instanceof Error ? err.message : "Unsupported model",
                "model_unsupported",
              ),
          });
        }
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxThreads)
            .values({
              id: newId("wbt"),
              orgId,
              machineId: params.id,
              title: payload.title?.trim() || "New thread",
              modelOverride: payload.model?.trim() ?? null,
              systemPromptOverride: payload.systemPrompt ?? null,
              metadataJson: payload.metadata ?? {},
              status: "active",
            })
            .returning(),
        );
        return serializeThread(row!);
      }),
    )
    .handle("getThread", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxThreads)
            .where(
              and(
                eq(wakeboxThreads.id, params.threadId),
                eq(wakeboxThreads.machineId, params.id),
                eq(wakeboxThreads.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!row) return yield* notFound("Thread not found", "thread_not_found");
        return serializeThread(row);
      }),
    )
    .handle("updateThread", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        if (payload.model !== undefined && payload.model !== null) {
          const m = payload.model;
          yield* Effect.try({
            try: () => parseModelSpec(m),
            catch: (err) =>
              badRequest(
                err instanceof Error ? err.message : "Unsupported model",
                "model_unsupported",
              ),
          });
        }
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxThreads)
            .set({
              ...(payload.title !== undefined
                ? { title: payload.title.trim() || "New thread" }
                : {}),
              ...(payload.model !== undefined ? { modelOverride: payload.model } : {}),
              ...(payload.systemPrompt !== undefined
                ? { systemPromptOverride: payload.systemPrompt }
                : {}),
              ...(payload.status !== undefined ? { status: payload.status } : {}),
              ...(payload.metadata !== undefined ? { metadataJson: payload.metadata } : {}),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxThreads.id, params.threadId),
                eq(wakeboxThreads.machineId, params.id),
                eq(wakeboxThreads.orgId, orgId),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Thread not found", "thread_not_found");
        return serializeThread(row);
      }),
    )
    .handle("deleteThread", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxThreads)
            .where(
              and(
                eq(wakeboxThreads.id, params.threadId),
                eq(wakeboxThreads.machineId, params.id),
                eq(wakeboxThreads.orgId, orgId),
              ),
            )
            .returning({ id: wakeboxThreads.id }),
        );
        if (deleted.length === 0) return yield* notFound("Thread not found", "thread_not_found");
        return { ok: true as const };
      }),
    )
    .handle("listThreadRuns", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [thread] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxThreads.id })
            .from(wakeboxThreads)
            .where(
              and(
                eq(wakeboxThreads.id, params.threadId),
                eq(wakeboxThreads.machineId, params.id),
                eq(wakeboxThreads.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!thread) return yield* notFound("Thread not found", "thread_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRuns)
            .where(
              and(
                eq(wakeboxAgentRuns.agentId, params.id),
                eq(wakeboxAgentRuns.threadId, params.threadId),
                eq(wakeboxAgentRuns.orgId, orgId),
              ),
            )
            .orderBy(desc(wakeboxAgentRuns.createdAt))
            .limit(100),
        );
        return { runs: rows.map(serializeRun) };
      }),
    )
    .handle("sendThreadMessage", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        return yield* dispatchMachineThreadTurn({
          inv,
          orgId,
          machineId: params.id,
          explicitThreadId: params.threadId,
          payload,
        });
      }),
    )

    // ---- Execution & lifecycle ----
    .handle("sendMessage", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        return yield* dispatchMachineThreadTurn({
          inv,
          orgId,
          machineId: params.id,
          payload,
        });
      }),
    )
    .handle("listRuns", ({ params, query }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRuns)
            .where(
              and(
                eq(wakeboxAgentRuns.agentId, params.id),
                eq(wakeboxAgentRuns.orgId, orgId),
                ...(query.threadId ? [eq(wakeboxAgentRuns.threadId, query.threadId)] : []),
              ),
            )
            .orderBy(desc(wakeboxAgentRuns.createdAt))
            .limit(50),
        );
        return { runs: rows.map(serializeRun) };
      }),
    )
    .handle("getRun", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRuns)
            .where(
              and(
                eq(wakeboxAgentRuns.id, params.runId),
                eq(wakeboxAgentRuns.agentId, params.id),
                eq(wakeboxAgentRuns.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!row) return yield* notFound("Run not found");
        return serializeRun(row);
      }),
    )
    .handle("cancelRun", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgentRuns)
            .set({ status: "cancelled", completedAt: new Date() })
            .where(
              and(
                eq(wakeboxAgentRuns.id, params.runId),
                eq(wakeboxAgentRuns.agentId, params.id),
                eq(wakeboxAgentRuns.orgId, orgId),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Run not found");
        return serializeRun(row);
      }),
    )
    .handle("wakeMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        if (machine.status === "paused_budget") {
          return yield* paymentRequired(
            "Machine is paused due to budget limit",
            "machine_paused_budget",
          );
        }

        // Start the DO container BEFORE marking running in Postgres so failures don't desync DB.
        const wakeRes = yield* Effect.tryPromise({
          try: () => wakeMachineContainer(inv.env, machine),
          catch: (err) =>
            serviceUnavailable(
              err instanceof Error ? err.message : "Failed to start machine container",
            ),
        });

        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "running",
              activeWakeEpoch: wakeRes
                ? wakeRes.wakeEpoch
                : sql`${wakeboxAgents.activeWakeEpoch} + 1`,
              lastWokeAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(wakeboxAgents.id, machine.id))
            .returning(),
        );
        return serializeMachine(row!);
      }),
    )
    .handle("sleepMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");

        let slept: {
          readonly awakeDurationSeconds?: number;
          readonly revokedEpoch?: number;
        } | null = null;
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as {
            sleepContainer(): Promise<{
              readonly awakeDurationSeconds?: number;
              readonly revokedEpoch?: number;
            }>;
          };
          slept = yield* Effect.tryPromise({
            try: () => stub.sleepContainer(),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to sleep machine container",
              ),
          });
        }

        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "sleeping",
              activeWakeEpoch:
                slept?.revokedEpoch !== undefined
                  ? slept.revokedEpoch + 1
                  : sql`${wakeboxAgents.activeWakeEpoch} + 1`,
              lastSleptAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(wakeboxAgents.id, machine.id))
            .returning(),
        );

        const awakeSec = slept?.awakeDurationSeconds ?? 0;
        if (machine.runtimeMode === "managed" && awakeSec > 0) {
          runInBackgroundDb(inv, () =>
            settleMachineAwakeCompute({
              env: inv.env,
              orgId,
              machine,
              awakeSeconds: awakeSec,
              idempotencySeed: `${machine.id}_sleep_${slept?.revokedEpoch ?? row!.activeWakeEpoch}`,
            }),
          );
        }
        return serializeMachine(row!);
      }),
    )
    .handle("resumeMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({ status: "sleeping", updatedAt: new Date() })
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Machine not found", "machine_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(row.id),
          ) as unknown as { resumeFromBudgetPause(): Promise<unknown> };
          yield* Effect.promise(() => stub.resumeFromBudgetPause());
        }
        return serializeMachine(row);
      }),
    )
    .handle("killMachine", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as { killContainer(): Promise<unknown> };
          yield* Effect.promise(() => stub.killContainer().catch(() => {}));
        }
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "killed",
              activeWakeEpoch: sql`${wakeboxAgents.activeWakeEpoch} + 1`,
              updatedAt: new Date(),
            })
            .where(eq(wakeboxAgents.id, machine.id))
            .returning(),
        );
        return serializeMachine(row!);
      }),
    )

    // ---- Secrets ----
    .handle("listMachineSecrets", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const rows = yield* Effect.promise(() =>
          db.select().from(wakeboxAgentSecrets).where(eq(wakeboxAgentSecrets.agentId, params.id)),
        );
        return {
          secrets: rows.map((r) => ({
            id: r.id,
            machineId: r.agentId,
            name: r.name,
            target: r.target,
            format: r.format,
            mountAlias: r.mountAlias,
            fileMode: r.fileMode,
            httpHostAllowlist: r.httpHostAllowlist,
            httpHeaderName: r.httpHeaderName,
            secretRefId: r.secretRefId,
            version: r.version,
            expiresAt: isoOrNull(r.expiresAt),
            updatedAt: iso(r.updatedAt),
          })),
        };
      }),
    )
    .handle("putMachineSecret", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        if (payload.target === "http_header" && !payload.httpHostAllowlist?.trim()) {
          return yield* badRequest("httpHostAllowlist is required for http_header secrets");
        }
        const id = newId("wbsec");
        const sealed =
          payload.value !== undefined
            ? yield* Effect.promise(() =>
                encrypt(
                  payload.value!,
                  buildAad("wakeboxAgentSecret", `${params.id}:${params.name}`, "value"),
                ),
              )
            : null;
        const expiresAt =
          payload.ttlSeconds !== undefined
            ? new Date(Date.now() + payload.ttlSeconds * 1000)
            : null;
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentSecrets)
            .values({
              id,
              agentId: params.id,
              name: params.name,
              target: payload.target ?? "file",
              format: payload.format ?? "raw",
              mountAlias: payload.mountAlias ?? null,
              fileMode: payload.fileMode ?? "0400",
              httpHostAllowlist: payload.httpHostAllowlist?.trim() ?? null,
              httpHeaderName: payload.httpHeaderName?.trim() ?? null,
              secretRefId: payload.secretRef ?? null,
              ciphertext: sealed?.ciphertext ?? null,
              iv: sealed?.iv ?? null,
              expiresAt,
            })
            .onConflictDoUpdate({
              target: [wakeboxAgentSecrets.agentId, wakeboxAgentSecrets.name],
              set: {
                target: payload.target ?? "file",
                format: payload.format ?? "raw",
                mountAlias: payload.mountAlias ?? null,
                fileMode: payload.fileMode ?? "0400",
                httpHostAllowlist: payload.httpHostAllowlist?.trim() ?? null,
                httpHeaderName: payload.httpHeaderName?.trim() ?? null,
                secretRefId: payload.secretRef ?? null,
                ciphertext: sealed?.ciphertext ?? null,
                iv: sealed?.iv ?? null,
                expiresAt,
                version: sql`${wakeboxAgentSecrets.version} + 1`,
                updatedAt: new Date(),
              },
            })
            .returning(),
        );
        return {
          id: row!.id,
          machineId: row!.agentId,
          name: row!.name,
          target: row!.target,
          format: row!.format,
          mountAlias: row!.mountAlias,
          fileMode: row!.fileMode,
          httpHostAllowlist: row!.httpHostAllowlist,
          httpHeaderName: row!.httpHeaderName,
          secretRefId: row!.secretRefId,
          version: row!.version,
          expiresAt: isoOrNull(row!.expiresAt),
          updatedAt: iso(row!.updatedAt),
        };
      }),
    )
    .handle("deleteMachineSecret", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        yield* Effect.promise(() =>
          db
            .delete(wakeboxAgentSecrets)
            .where(
              and(
                eq(wakeboxAgentSecrets.agentId, params.id),
                eq(wakeboxAgentSecrets.name, params.name),
              ),
            ),
        );
        return { ok: true as const };
      }),
    )

    // ---- Workspace snapshots ----
    .handle("listCheckpoints", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxWorkspaceCheckpoints)
            .where(eq(wakeboxWorkspaceCheckpoints.agentId, params.id))
            .orderBy(desc(wakeboxWorkspaceCheckpoints.createdAt))
            .limit(30),
        );
        return {
          checkpoints: rows.map((r) => ({
            id: r.id,
            machineId: r.agentId,
            sizeBytes: r.sizeBytes,
            trigger: r.trigger,
            sha256: r.sha256,
            createdAt: iso(r.createdAt),
          })),
        };
      }),
    )
    .handle("restoreCheckpoint", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const [cp] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxWorkspaceCheckpoints)
            .where(
              and(
                eq(wakeboxWorkspaceCheckpoints.id, payload.checkpointId),
                eq(wakeboxWorkspaceCheckpoints.agentId, params.id),
              ),
            )
            .limit(1),
        );
        if (!cp) return yield* notFound("Checkpoint not found", "checkpoint_not_found");
        return { ok: true as const };
      }),
    )
    .handle("resetWorkspace", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as {
            execCommand(cmd: string, cwd?: string): Promise<unknown>;
          };
          yield* Effect.promise(() =>
            stub
              .execCommand(
                "rm -rf /workspace/* /workspace/.[!.]* 2>/dev/null || true",
                "/workspace",
              )
              .catch(() => {}),
          );
        }
        return { ok: true as const };
      }),
    )

    // ---- Schedules ----
    .handle("listSchedules", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentSchedules)
            .where(eq(wakeboxAgentSchedules.agentId, params.id))
            .orderBy(desc(wakeboxAgentSchedules.createdAt)),
        );
        return { schedules: rows.map(serializeSchedule) };
      }),
    )
    .handle("createSchedule", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");

        let nextRunAt: Date;
        const tz = payload.timezone ?? "UTC";
        if (payload.kind === "cron") {
          if (!payload.cronExpression) {
            return yield* badRequest("cronExpression required for cron schedule");
          }
          const check = validateCronSchedule({
            expression: payload.cronExpression,
            timezone: tz,
            minIntervalSeconds: machine.schedulingPolicyJson.minIntervalSeconds,
          });
          if (!check.ok) return yield* badRequest(check.error, "schedule_interval_too_short");
          nextRunAt = check.nextRunAt;
        } else {
          nextRunAt = payload.runAt
            ? new Date(payload.runAt)
            : new Date(Date.now() + (payload.delaySeconds ?? 60) * 1000);
        }

        const schedId = newId("wbsch");
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentSchedules)
            .values({
              id: schedId,
              agentId: params.id,
              name: payload.name,
              kind: payload.kind,
              cronExpression: payload.cronExpression ?? null,
              timezone: tz,
              runAt: payload.kind === "once" ? nextRunAt : null,
              prompt: payload.prompt,
              modelOverride: payload.modelOverride ?? null,
              maxCostMicroUsd: payload.maxCostMicroUsd ?? null,
              sessionMode: payload.sessionMode ?? "new_session",
              overlapPolicy: payload.overlapPolicy ?? "skip",
              callbackUrl: payload.callbackUrl ?? null,
              locked: payload.locked ?? false,
              nextRunAt,
            })
            .returning(),
        );

        // Arm the Durable Object Alarm so scheduled runs fire even while the machine sleeps.
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as {
            setMachineIdentity(orgId: string, machineId: string): Promise<void>;
            upsertSchedule(sched: {
              id: string;
              kind: "cron" | "once";
              cronExpression: string | null;
              timezone: string;
              nextRunAtMs: number;
              enabled: boolean;
              prompt: string;
            }): Promise<void>;
          };
          inv.waitUntil(
            stub
              .setMachineIdentity(orgId, machine.id)
              .then(() =>
                stub.upsertSchedule({
                  id: row!.id,
                  kind: row!.kind,
                  cronExpression: row!.cronExpression,
                  timezone: row!.timezone,
                  nextRunAtMs: nextRunAt.getTime(),
                  enabled: row!.enabled,
                  prompt: row!.prompt,
                }),
              )
              .catch(() => {}),
          );
        }

        return serializeSchedule(row!);
      }),
    )
    .handle("updateSchedule", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");

        const [existing] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentSchedules)
            .where(
              and(
                eq(wakeboxAgentSchedules.id, params.scheduleId),
                eq(wakeboxAgentSchedules.agentId, params.id),
              ),
            )
            .limit(1),
        );
        if (!existing) return yield* notFound("Schedule not found");

        let nextRunAt = existing.nextRunAt;
        const nextCron = payload.cronExpression ?? existing.cronExpression;
        const nextTz = payload.timezone ?? existing.timezone;
        if (
          existing.kind === "cron" &&
          (payload.cronExpression !== undefined || payload.timezone !== undefined) &&
          nextCron
        ) {
          const check = validateCronSchedule({
            expression: nextCron,
            timezone: nextTz,
            minIntervalSeconds: machine.schedulingPolicyJson.minIntervalSeconds,
          });
          if (!check.ok) return yield* badRequest(check.error, "schedule_interval_too_short");
          nextRunAt = check.nextRunAt;
        } else if (payload.runAt !== undefined) {
          nextRunAt = new Date(payload.runAt);
        }

        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgentSchedules)
            .set({
              ...(payload.name !== undefined ? { name: payload.name } : {}),
              ...(payload.cronExpression !== undefined
                ? { cronExpression: payload.cronExpression }
                : {}),
              ...(payload.timezone !== undefined ? { timezone: payload.timezone } : {}),
              ...(payload.runAt !== undefined ? { runAt: new Date(payload.runAt) } : {}),
              ...(payload.prompt !== undefined ? { prompt: payload.prompt } : {}),
              ...(payload.modelOverride !== undefined
                ? { modelOverride: payload.modelOverride }
                : {}),
              ...(payload.maxCostMicroUsd !== undefined
                ? { maxCostMicroUsd: payload.maxCostMicroUsd }
                : {}),
              ...(payload.sessionMode !== undefined ? { sessionMode: payload.sessionMode } : {}),
              ...(payload.overlapPolicy !== undefined
                ? { overlapPolicy: payload.overlapPolicy }
                : {}),
              ...(payload.callbackUrl !== undefined ? { callbackUrl: payload.callbackUrl } : {}),
              ...(payload.locked !== undefined ? { locked: payload.locked } : {}),
              ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {}),
              nextRunAt,
              updatedAt: new Date(),
            })
            .where(eq(wakeboxAgentSchedules.id, existing.id))
            .returning(),
        );

        if (inv.env.AGENT_CONTAINER && row?.nextRunAt) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as {
            upsertSchedule(sched: {
              id: string;
              kind: "cron" | "once";
              cronExpression: string | null;
              timezone: string;
              nextRunAtMs: number;
              enabled: boolean;
              prompt: string;
            }): Promise<void>;
          };
          inv.waitUntil(
            stub
              .upsertSchedule({
                id: row.id,
                kind: row.kind,
                cronExpression: row.cronExpression,
                timezone: row.timezone,
                nextRunAtMs: row.nextRunAt.getTime(),
                enabled: row.enabled,
                prompt: row.prompt,
              })
              .catch(() => {}),
          );
        }
        return serializeSchedule(row!);
      }),
    )
    .handle("deleteSchedule", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        yield* Effect.promise(() =>
          db
            .delete(wakeboxAgentSchedules)
            .where(
              and(
                eq(wakeboxAgentSchedules.id, params.scheduleId),
                eq(wakeboxAgentSchedules.agentId, params.id),
              ),
            ),
        );
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as { deleteSchedule(scheduleId: string): Promise<void> };
          inv.waitUntil(stub.deleteSchedule(params.scheduleId).catch(() => {}));
        }
        return { ok: true as const };
      }),
    )
    .handle("triggerSchedule", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const [sched] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentSchedules)
            .where(
              and(
                eq(wakeboxAgentSchedules.id, params.scheduleId),
                eq(wakeboxAgentSchedules.agentId, params.id),
              ),
            )
            .limit(1),
        );
        if (!sched) return yield* notFound("Schedule not found");
        if (machine.status === "paused_budget") {
          return yield* paymentRequired("Machine is paused on budget", "machine_paused_budget");
        }

        if (machine.runtimeMode === "managed" && inv.env.AGENT_CONTAINER) {
          const wakeRes = yield* Effect.tryPromise({
            try: () => wakeMachineContainer(inv.env, machine),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to wake machine container",
              ),
          });
          yield* Effect.promise(() =>
            db
              .update(wakeboxAgents)
              .set({
                status: "running",
                activeWakeEpoch: wakeRes
                  ? wakeRes.wakeEpoch
                  : sql`${wakeboxAgents.activeWakeEpoch} + 1`,
                lastWokeAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(wakeboxAgents.id, machine.id)),
          );
        }

        const threadId = newId("wbt");
        const now = new Date();
        yield* Effect.promise(() =>
          db.insert(wakeboxThreads).values({
            id: threadId,
            orgId,
            machineId: machine.id,
            title: `Schedule: ${sched.name}`.slice(0, 80),
            modelOverride: sched.modelOverride,
            messageCount: 1,
            lastMessageAt: now,
          }),
        );

        const activeModel = sched.modelOverride ?? machine.model;
        const runId = newId("wbr");
        const [run] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentRuns)
            .values({
              id: runId,
              agentId: machine.id,
              orgId,
              threadId,
              sessionId: threadId,
              scheduleId: sched.id,
              trigger: "schedule",
              model: activeModel,
              promptPreview: sched.prompt.slice(0, 240),
              promptFull: sched.prompt,
              status: "running",
              stripeCustomerId: machine.billingJson.stripeCustomerId ?? null,
              startedAt: now,
            })
            .returning(),
        );

        runInBackgroundDb(inv, async () => {
          await executeMachineTurn({
            env: inv.env,
            orgId,
            machine,
            runId,
            threadId,
            model: activeModel,
            prompt: sched.prompt,
            maxCostMicroUsd: sched.maxCostMicroUsd ?? undefined,
          });
          await db
            .update(wakeboxAgentSchedules)
            .set({ lastRunAt: new Date(), lastStatus: "completed", updatedAt: new Date() })
            .where(eq(wakeboxAgentSchedules.id, sched.id));
        });

        return serializeRun(run!);
      }),
    ),
);

async function upsertMemoryRow(params: {
  readonly orgId: string;
  readonly scope: "machine" | "end_user" | "org";
  readonly machineId: string | null;
  readonly endUserId: string | null;
  readonly namespace: string;
  readonly key: string | null;
  readonly content: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly locked: boolean;
  readonly expiresAt: Date | null;
}) {
  const safeContent = createSecretMasker([]).mask(params.content);
  if (params.key) {
    const [existing] = await db
      .select()
      .from(wakeboxMemories)
      .where(
        and(
          eq(wakeboxMemories.orgId, params.orgId),
          eq(wakeboxMemories.namespace, params.namespace),
          eq(wakeboxMemories.key, params.key),
          ...(params.machineId
            ? [eq(wakeboxMemories.agentId, params.machineId)]
            : [isNull(wakeboxMemories.agentId)]),
          ...(params.endUserId
            ? [eq(wakeboxMemories.endUserId, params.endUserId)]
            : [isNull(wakeboxMemories.endUserId)]),
        ),
      )
      .limit(1);
    if (existing) {
      const [updated] = await db
        .update(wakeboxMemories)
        .set({
          content: safeContent,
          tagsJson: params.tags,
          pinned: params.pinned,
          locked: params.locked,
          expiresAt: params.expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(wakeboxMemories.id, existing.id))
        .returning();
      return updated!;
    }
  }
  const [inserted] = await db
    .insert(wakeboxMemories)
    .values({
      id: newId("wbmem"),
      orgId: params.orgId,
      scope: params.scope,
      agentId: params.machineId,
      endUserId: params.endUserId,
      namespace: params.namespace,
      key: params.key,
      content: safeContent,
      tagsJson: params.tags,
      pinned: params.pinned,
      locked: params.locked,
      origin: "customer",
      expiresAt: params.expiresAt,
    })
    .returning();
  return inserted!;
}

function filterMemories(
  rows: ReadonlyArray<typeof wakeboxMemories.$inferSelect>,
  query: {
    readonly scope?: string | undefined;
    readonly namespace?: string | undefined;
    readonly tag?: string | undefined;
    readonly pinned?: string | undefined;
    readonly q?: string | undefined;
    readonly endUserId?: string | undefined;
  },
) {
  const qLower = query.q?.trim().toLowerCase();
  return rows.filter((r) => {
    if (query.scope) {
      const normalized = r.scope === "agent" ? "machine" : r.scope;
      if (normalized !== query.scope) return false;
    }
    if (query.namespace && r.namespace !== query.namespace) return false;
    if (query.tag && !r.tagsJson.includes(query.tag)) return false;
    if (query.pinned === "true" && !r.pinned) return false;
    if (query.pinned === "false" && r.pinned) return false;
    if (query.endUserId && r.endUserId !== query.endUserId) return false;
    if (
      qLower &&
      !r.content.toLowerCase().includes(qLower) &&
      !(r.key ?? "").toLowerCase().includes(qLower) &&
      !r.namespace.toLowerCase().includes(qLower)
    ) {
      return false;
    }
    return true;
  });
}

const MemoriesHandlers = HttpApiBuilder.group(WakeboxApi, "memories", (handlers) =>
  handlers
    .handle("listMachineMemories", ({ params, query }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, params.id)))
            .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt)),
        );
        return { memories: filterMemories(rows, query).map(serializeMemory) };
      }),
    )
    .handle("upsertMachineMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");
        const row = yield* Effect.promise(() =>
          upsertMemoryRow({
            orgId,
            scope: payload.scope ?? "machine",
            machineId: params.id,
            endUserId: payload.endUserId ?? null,
            namespace: payload.namespace ?? "default",
            key: payload.key?.trim() || null,
            content: payload.content,
            tags: payload.tags ?? [],
            pinned: payload.pinned ?? false,
            locked: payload.locked ?? false,
            expiresAt: payload.ttlSeconds ? new Date(Date.now() + payload.ttlSeconds * 1000) : null,
          }),
        );
        return serializeMemory(row);
      }),
    )
    .handle("getMachineMemory", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(
              and(
                eq(wakeboxMemories.id, params.memoryId),
                eq(wakeboxMemories.agentId, params.id),
                eq(wakeboxMemories.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("updateMachineMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const masker = createSecretMasker([]);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxMemories)
            .set({
              ...(payload.content !== undefined ? { content: masker.mask(payload.content) } : {}),
              ...(payload.namespace !== undefined ? { namespace: payload.namespace } : {}),
              ...(payload.tags !== undefined ? { tagsJson: payload.tags } : {}),
              ...(payload.pinned !== undefined ? { pinned: payload.pinned } : {}),
              ...(payload.locked !== undefined ? { locked: payload.locked } : {}),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxMemories.id, params.memoryId),
                eq(wakeboxMemories.agentId, params.id),
                eq(wakeboxMemories.orgId, orgId),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("deleteMachineMemory", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxMemories)
            .where(
              and(
                eq(wakeboxMemories.id, params.memoryId),
                eq(wakeboxMemories.agentId, params.id),
                eq(wakeboxMemories.orgId, orgId),
              ),
            )
            .returning({ id: wakeboxMemories.id }),
        );
        if (deleted.length === 0) return yield* notFound("Memory not found");
        return { ok: true as const };
      }),
    )
    .handle("appendMachineMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const sep = payload.separator ?? "\n";
        const safeText = createSecretMasker([]).mask(payload.text);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxMemories)
            .set({
              content: sql`${wakeboxMemories.content} || ${sep} || ${safeText}`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxMemories.id, params.memoryId),
                eq(wakeboxMemories.agentId, params.id),
                eq(wakeboxMemories.orgId, orgId),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("searchMachineMemories", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, params.id)))
            .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt))
            .limit(200),
        );
        const q = payload.query.toLowerCase();
        const limit = Math.min(100, Math.max(1, payload.limit ?? 20));
        return {
          memories: rows
            .filter(
              (r) =>
                r.content.toLowerCase().includes(q) ||
                (r.key?.toLowerCase().includes(q) ?? false) ||
                r.namespace.toLowerCase().includes(q),
            )
            .slice(0, limit)
            .map(serializeMemory),
        };
      }),
    )
    .handle("listMemories", ({ query }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(eq(wakeboxMemories.orgId, orgId))
            .orderBy(desc(wakeboxMemories.updatedAt))
            .limit(200),
        );
        return { memories: filterMemories(rows, query).slice(0, 100).map(serializeMemory) };
      }),
    )
    .handle("upsertMemory", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const row = yield* Effect.promise(() =>
          upsertMemoryRow({
            orgId,
            scope: payload.scope,
            machineId: payload.machineId ?? null,
            endUserId: payload.endUserId ?? null,
            namespace: payload.namespace ?? "default",
            key: payload.key?.trim() || null,
            content: payload.content,
            tags: payload.tags ?? [],
            pinned: payload.pinned ?? false,
            locked: payload.locked ?? false,
            expiresAt: payload.ttlSeconds ? new Date(Date.now() + payload.ttlSeconds * 1000) : null,
          }),
        );
        return serializeMemory(row);
      }),
    )
    .handle("batchUpsertMemories", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const inserted = [];
        for (const item of payload.items) {
          const row = yield* Effect.promise(() =>
            upsertMemoryRow({
              orgId,
              scope: item.scope,
              machineId: item.machineId ?? null,
              endUserId: item.endUserId ?? null,
              namespace: item.namespace ?? "default",
              key: item.key?.trim() || null,
              content: item.content,
              tags: item.tags ?? [],
              pinned: item.pinned ?? false,
              locked: item.locked ?? false,
              expiresAt: item.ttlSeconds ? new Date(Date.now() + item.ttlSeconds * 1000) : null,
            }),
          );
          inserted.push(serializeMemory(row));
        }
        return { count: inserted.length, memories: inserted };
      }),
    )
    .handle("eraseEndUserMemories", ({ query }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        if (!query.endUserId.trim()) return yield* badRequest("endUserId is required");
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxMemories)
            .where(
              and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.endUserId, query.endUserId)),
            )
            .returning({ id: wakeboxMemories.id }),
        );
        return { ok: true as const, deletedCount: deleted.length };
      }),
    )
    .handle("getMemory", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(and(eq(wakeboxMemories.id, params.memoryId), eq(wakeboxMemories.orgId, orgId)))
            .limit(1),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("updateMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxMemories)
            .set({
              ...(payload.content !== undefined
                ? { content: createSecretMasker([]).mask(payload.content) }
                : {}),
              ...(payload.namespace !== undefined ? { namespace: payload.namespace } : {}),
              ...(payload.tags !== undefined ? { tagsJson: payload.tags } : {}),
              ...(payload.pinned !== undefined ? { pinned: payload.pinned } : {}),
              ...(payload.locked !== undefined ? { locked: payload.locked } : {}),
              updatedAt: new Date(),
            })
            .where(and(eq(wakeboxMemories.id, params.memoryId), eq(wakeboxMemories.orgId, orgId)))
            .returning(),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("deleteMemory", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxMemories)
            .where(and(eq(wakeboxMemories.id, params.memoryId), eq(wakeboxMemories.orgId, orgId)))
            .returning({ id: wakeboxMemories.id }),
        );
        if (deleted.length === 0) return yield* notFound("Memory not found");
        return { ok: true as const };
      }),
    )
    .handle("appendMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const sep = payload.separator ?? "\n";
        const safeText = createSecretMasker([]).mask(payload.text);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxMemories)
            .set({
              content: sql`${wakeboxMemories.content} || ${sep} || ${safeText}`,
              updatedAt: new Date(),
            })
            .where(and(eq(wakeboxMemories.id, params.memoryId), eq(wakeboxMemories.orgId, orgId)))
            .returning(),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    ),
);

const ConnectHandlers = HttpApiBuilder.group(WakeboxApi, "connect", (handlers) =>
  handlers
    .handle("listBrandingProfiles", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db.select().from(wakeboxBrandingProfiles).where(eq(wakeboxBrandingProfiles.orgId, orgId)),
        );
        return { profiles: rows.map(serializeBranding) };
      }),
    )
    .handle("createBrandingProfile", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const id = newId("wbbr");

        const sealedGithub =
          payload.byoGithubClientSecret || payload.byoGithubPrivateKeyPem
            ? yield* Effect.promise(() =>
                encrypt(
                  JSON.stringify({
                    clientSecret: payload.byoGithubClientSecret,
                    privateKeyPem: payload.byoGithubPrivateKeyPem,
                  }),
                  buildAad("wakeboxBrandingGithub", id, "secrets"),
                ),
              )
            : null;
        const sealedOmbud = payload.byoOmbudClientSecret
          ? yield* Effect.promise(() =>
              encrypt(
                payload.byoOmbudClientSecret!,
                buildAad("wakeboxBrandingOmbud", id, "secret"),
              ),
            )
          : null;

        const [r] = yield* Effect.promise(() =>
          db
            .insert(wakeboxBrandingProfiles)
            .values({
              id,
              orgId,
              name: payload.name,
              displayName: payload.displayName,
              customDomain: payload.customDomain ?? null,
              customDomainStatus: payload.customDomain ? "pending" : "none",
              supportUrl: sanitizeConnectReturnUrl(payload.supportUrl),
              privacyUrl: sanitizeConnectReturnUrl(payload.privacyUrl),
              termsUrl: sanitizeConnectReturnUrl(payload.termsUrl),
              hidePoweredBy: payload.hidePoweredBy ?? false,
              ...(payload.theme ? { themeJson: payload.theme } : {}),
              ...(payload.copy ? { copyJson: payload.copy } : {}),
              byoGithubAppId: payload.byoGithubAppId ?? null,
              byoGithubSlug: payload.byoGithubSlug ?? null,
              byoGithubClientId: payload.byoGithubClientId ?? null,
              byoGithubSecretsCiphertext: sealedGithub?.ciphertext ?? null,
              byoGithubSecretsIv: sealedGithub?.iv ?? null,
              byoOmbudClientId: payload.byoOmbudClientId ?? null,
              byoOmbudSecretCiphertext: sealedOmbud?.ciphertext ?? null,
              byoOmbudSecretIv: sealedOmbud?.iv ?? null,
            })
            .returning(),
        );
        return serializeBranding(r!);
      }),
    )
    .handle("getBrandingProfile", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [r] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxBrandingProfiles)
            .where(
              and(
                eq(wakeboxBrandingProfiles.id, params.id),
                eq(wakeboxBrandingProfiles.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!r) return yield* notFound("Branding profile not found");
        return serializeBranding(r);
      }),
    )
    .handle("updateBrandingProfile", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const sealedGithub =
          payload.byoGithubClientSecret || payload.byoGithubPrivateKeyPem
            ? yield* Effect.promise(() =>
                encrypt(
                  JSON.stringify({
                    clientSecret: payload.byoGithubClientSecret,
                    privateKeyPem: payload.byoGithubPrivateKeyPem,
                  }),
                  buildAad("wakeboxBrandingGithub", params.id, "secrets"),
                ),
              )
            : null;
        const sealedOmbud = payload.byoOmbudClientSecret
          ? yield* Effect.promise(() =>
              encrypt(
                payload.byoOmbudClientSecret!,
                buildAad("wakeboxBrandingOmbud", params.id, "secret"),
              ),
            )
          : null;

        const [r] = yield* Effect.promise(() =>
          db
            .update(wakeboxBrandingProfiles)
            .set({
              name: payload.name,
              displayName: payload.displayName,
              ...(payload.customDomain !== undefined
                ? {
                    customDomain: payload.customDomain,
                    customDomainStatus: payload.customDomain ? "pending" : "none",
                  }
                : {}),
              ...(payload.supportUrl !== undefined
                ? { supportUrl: sanitizeConnectReturnUrl(payload.supportUrl) }
                : {}),
              ...(payload.privacyUrl !== undefined
                ? { privacyUrl: sanitizeConnectReturnUrl(payload.privacyUrl) }
                : {}),
              ...(payload.termsUrl !== undefined
                ? { termsUrl: sanitizeConnectReturnUrl(payload.termsUrl) }
                : {}),
              ...(payload.hidePoweredBy !== undefined
                ? { hidePoweredBy: payload.hidePoweredBy }
                : {}),
              ...(payload.theme ? { themeJson: payload.theme } : {}),
              ...(payload.copy ? { copyJson: payload.copy } : {}),
              ...(payload.byoGithubAppId !== undefined
                ? { byoGithubAppId: payload.byoGithubAppId }
                : {}),
              ...(payload.byoGithubSlug !== undefined
                ? { byoGithubSlug: payload.byoGithubSlug }
                : {}),
              ...(payload.byoGithubClientId !== undefined
                ? { byoGithubClientId: payload.byoGithubClientId }
                : {}),
              ...(sealedGithub
                ? {
                    byoGithubSecretsCiphertext: sealedGithub.ciphertext,
                    byoGithubSecretsIv: sealedGithub.iv,
                  }
                : {}),
              ...(payload.byoOmbudClientId !== undefined
                ? { byoOmbudClientId: payload.byoOmbudClientId }
                : {}),
              ...(sealedOmbud
                ? {
                    byoOmbudSecretCiphertext: sealedOmbud.ciphertext,
                    byoOmbudSecretIv: sealedOmbud.iv,
                  }
                : {}),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxBrandingProfiles.id, params.id),
                eq(wakeboxBrandingProfiles.orgId, orgId),
              ),
            )
            .returning(),
        );
        if (!r) return yield* notFound("Branding profile not found");
        return serializeBranding(r);
      }),
    )
    .handle("deleteBrandingProfile", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const deleted = yield* Effect.promise(() =>
          db
            .delete(wakeboxBrandingProfiles)
            .where(
              and(
                eq(wakeboxBrandingProfiles.id, params.id),
                eq(wakeboxBrandingProfiles.orgId, orgId),
              ),
            )
            .returning({ id: wakeboxBrandingProfiles.id }),
        );
        if (deleted.length === 0) return yield* notFound("Branding profile not found");
        return { ok: true as const };
      }),
    )
    .handle("createConnectSession", ({ payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);

        // Verify machine ownership.
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, payload.machineId),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");

        let sessionOrigin = connectOrigin(inv.env);
        if (payload.brandingId) {
          const [branding] = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxBrandingProfiles)
              .where(
                and(
                  eq(wakeboxBrandingProfiles.id, payload.brandingId!),
                  eq(wakeboxBrandingProfiles.orgId, orgId),
                ),
              )
              .limit(1),
          );
          if (!branding) return yield* notFound("Branding profile not found");
          if (branding.customDomain && branding.customDomainStatus === "active") {
            sessionOrigin = `https://${branding.customDomain}`;
          }
        }

        if (payload.webhookUrl) {
          const ssrf = validatePublicHttpsUrl(payload.webhookUrl);
          if (!ssrf.ok) return yield* badRequest(ssrf.reason, "ssrf_blocked");
        }
        const safeReturnUrl = sanitizeConnectReturnUrl(payload.returnUrl);

        const id = newId("wbcs");
        const embedToken = newId("wbet");
        const embedTokenHash = yield* Effect.promise(() =>
          keyedHash(embedToken, "wakebox-connect-embed"),
        );
        const expiresAt = new Date(Date.now() + 30 * 60_000);
        const [r] = yield* Effect.promise(() =>
          db
            .insert(wakeboxConnectSessions)
            .values({
              id,
              orgId,
              agentId: payload.machineId,
              brandingId: payload.brandingId ?? null,
              endUserId: payload.endUserId,
              providersJson: payload.providers ?? ["github", "ombud"],
              permissions: payload.permissions ?? "read",
              allowedPushRefPrefix: payload.allowedPushRefPrefix ?? null,
              cloneConfigJson: payload.clone ?? {},
              returnUrl: safeReturnUrl,
              webhookUrl: payload.webhookUrl ?? null,
              embedTokenHash,
              expiresAt,
            })
            .returning(),
        );
        return {
          id: r!.id,
          machineId: r!.agentId,
          endUserId: r!.endUserId,
          brandingId: r!.brandingId,
          providers: [...r!.providersJson],
          permissions: r!.permissions,
          allowedPushRefPrefix: r!.allowedPushRefPrefix,
          status: r!.status,
          url: `${sessionOrigin}/s/${r!.id}`,
          embedToken,
          expiresAt: iso(r!.expiresAt),
          createdAt: iso(r!.createdAt),
        };
      }),
    )
    .handle("getConnectSession", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [r] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxConnectSessions)
            .where(
              and(
                eq(wakeboxConnectSessions.id, params.id),
                eq(wakeboxConnectSessions.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!r) return yield* notFound("Connect session not found");
        return {
          id: r.id,
          machineId: r.agentId,
          endUserId: r.endUserId,
          brandingId: r.brandingId,
          providers: [...r.providersJson],
          permissions: r.permissions,
          allowedPushRefPrefix: r.allowedPushRefPrefix,
          status: r.status,
          url: `${connectOrigin(inv.env)}/s/${r.id}`,
          expiresAt: iso(r.expiresAt),
          createdAt: iso(r.createdAt),
        };
      }),
    )
    .handle("listGitConnections", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxGitConnections)
            .where(
              and(eq(wakeboxGitConnections.orgId, orgId), isNull(wakeboxGitConnections.revokedAt)),
            ),
        );
        return {
          connections: rows.map((r) => ({
            id: r.id,
            orgId: r.orgId,
            endUserId: r.endUserId,
            provider: r.provider,
            externalAccountLogin: r.externalAccountLogin,
            scopes: [...r.scopesJson],
            revokedAt: isoOrNull(r.revokedAt),
            createdAt: iso(r.createdAt),
          })),
        };
      }),
    )
    .handle("revokeGitConnection", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const updated = yield* Effect.promise(() =>
          db
            .update(wakeboxGitConnections)
            .set({ revokedAt: new Date() })
            .where(
              and(eq(wakeboxGitConnections.id, params.id), eq(wakeboxGitConnections.orgId, orgId)),
            )
            .returning({ id: wakeboxGitConnections.id }),
        );
        if (updated.length === 0) return yield* notFound("Git connection not found");
        yield* Effect.promise(() =>
          db
            .update(wakeboxAgentRepoBindings)
            .set({ revokedAt: new Date() })
            .where(eq(wakeboxAgentRepoBindings.connectionId, params.id)),
        );
        return { ok: true as const };
      }),
    )
    .handle("listConnectionRepos", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [conn] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxGitConnections)
            .where(
              and(eq(wakeboxGitConnections.id, params.id), eq(wakeboxGitConnections.orgId, orgId)),
            )
            .limit(1),
        );
        if (!conn) return yield* notFound("Git connection not found");
        if (conn.revokedAt) return yield* forbidden("Git connection has been revoked");
        const repos = yield* Effect.promise(() => listRemoteReposForConnection(conn, inv.env));
        return { repos };
      }),
    )
    .handle("listMachineRepos", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRepoBindings)
            .where(
              and(
                eq(wakeboxAgentRepoBindings.agentId, params.id),
                eq(wakeboxAgentRepoBindings.orgId, orgId),
                isNull(wakeboxAgentRepoBindings.revokedAt),
              ),
            ),
        );
        return {
          repos: rows.map((r) => ({
            id: r.id,
            machineId: r.agentId,
            connectionId: r.connectionId,
            provider: r.provider,
            repoOwner: r.repoOwner,
            repoName: r.repoName,
            defaultBranch: r.defaultBranch,
            targetPath: r.targetPath,
            permissions: r.permissions,
            allowedPushRefPrefix: r.allowedPushRefPrefix,
            proxyRemoteUrl: `${proxyOrigin(inv.env)}/git/${r.id}.git`,
            lastSyncedAt: isoOrNull(r.lastSyncedAt),
            createdAt: iso(r.createdAt),
          })),
        };
      }),
    )
    .handle("bindMachineRepo", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [machine] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(
              and(
                eq(wakeboxAgents.id, params.id),
                eq(wakeboxAgents.orgId, orgId),
                isNull(wakeboxAgents.deletedAt),
              ),
            )
            .limit(1),
        );
        if (!machine) return yield* notFound("Machine not found", "machine_not_found");

        const [conn] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxGitConnections)
            .where(
              and(
                eq(wakeboxGitConnections.id, payload.connectionId),
                eq(wakeboxGitConnections.orgId, orgId),
                isNull(wakeboxGitConnections.revokedAt),
              ),
            )
            .limit(1),
        );
        if (!conn) return yield* notFound("Git connection not found or revoked");
        const id = newId("wbrepo");
        const safePath = sanitizeTargetPath(payload.targetPath, payload.repoName);
        const [r] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentRepoBindings)
            .values({
              id,
              orgId,
              agentId: params.id,
              connectionId: conn.id,
              provider: conn.provider,
              repoOwner: payload.repoOwner,
              repoName: payload.repoName,
              repoExternalId: payload.repoExternalId ?? null,
              defaultBranch: payload.defaultBranch ?? "main",
              targetPath: safePath,
              permissions: payload.permissions ?? "read",
              allowedPushRefPrefix: payload.allowedPushRefPrefix ?? null,
            })
            .returning(),
        );
        return {
          id: r!.id,
          machineId: r!.agentId,
          connectionId: r!.connectionId,
          provider: r!.provider,
          repoOwner: r!.repoOwner,
          repoName: r!.repoName,
          defaultBranch: r!.defaultBranch,
          targetPath: r!.targetPath,
          permissions: r!.permissions,
          allowedPushRefPrefix: r!.allowedPushRefPrefix,
          proxyRemoteUrl: `${proxyOrigin(inv.env)}/git/${r!.id}.git`,
          lastSyncedAt: null,
          createdAt: iso(r!.createdAt),
        };
      }),
    )
    .handle("unbindMachineRepo", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const updated = yield* Effect.promise(() =>
          db
            .update(wakeboxAgentRepoBindings)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(wakeboxAgentRepoBindings.id, params.bindingId),
                eq(wakeboxAgentRepoBindings.agentId, params.id),
                eq(wakeboxAgentRepoBindings.orgId, orgId),
              ),
            )
            .returning({ id: wakeboxAgentRepoBindings.id }),
        );
        if (updated.length === 0) return yield* notFound("Repo binding not found");
        return { ok: true as const };
      }),
    )
    .handle("syncMachineRepo", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [binding] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRepoBindings)
            .where(
              and(
                eq(wakeboxAgentRepoBindings.id, params.bindingId),
                eq(wakeboxAgentRepoBindings.agentId, params.id),
                eq(wakeboxAgentRepoBindings.orgId, orgId),
                isNull(wakeboxAgentRepoBindings.revokedAt),
              ),
            )
            .limit(1),
        );
        if (!binding) return yield* notFound("Repo binding not found");

        const [machine] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (machine && machine.runtimeMode === "managed" && inv.env.AGENT_CONTAINER) {
          const wakeRes = yield* Effect.promise(() =>
            wakeMachineContainer(inv.env, machine).catch(() => null),
          );
          if (wakeRes) {
            yield* Effect.promise(() =>
              db
                .update(wakeboxAgents)
                .set({
                  status: "running",
                  activeWakeEpoch: wakeRes.wakeEpoch,
                  lastWokeAt: new Date(),
                  updatedAt: new Date(),
                })
                .where(eq(wakeboxAgents.id, machine.id)),
            );
            const remoteUrl = `${proxyOrigin(inv.env)}/git/${binding.id}.git`;
            const authUrl = remoteUrl.replace(
              /^https:\/\//,
              `https://x-wakebox-token:${encodeURIComponent(wakeRes.proxyToken)}@`,
            );
            const target = shellEscape(binding.targetPath);
            const branch = shellEscape(binding.defaultBranch);
            const cloneOrPull = `if [ -d ${target}/.git ]; then git -C ${target} remote set-url origin ${shellEscape(authUrl)} && git -C ${target} fetch --depth=1 origin ${branch} && git -C ${target} checkout -B ${branch} FETCH_HEAD; else mkdir -p "$(dirname ${target})" && git clone --depth=1 --branch ${branch} ${shellEscape(authUrl)} ${target}; fi && git -C ${target} remote set-url origin ${shellEscape(remoteUrl)}`;
            const stub = inv.env.AGENT_CONTAINER.get(
              inv.env.AGENT_CONTAINER.idFromName(machine.id),
            ) as unknown as {
              execCommand(cmd: string, cwd?: string): Promise<{ exitCode: number }>;
            };
            yield* Effect.promise(() =>
              stub.execCommand(cloneOrPull, "/workspace").catch(() => {}),
            );
          }
        }

        yield* Effect.promise(() =>
          db
            .update(wakeboxAgentRepoBindings)
            .set({ lastSyncedAt: new Date() })
            .where(eq(wakeboxAgentRepoBindings.id, binding.id)),
        );
        return { ok: true as const };
      }),
    ),
);

const BillingObservabilityHandlers = HttpApiBuilder.group(
  WakeboxApi,
  "billingObservability",
  (handlers) =>
    handlers
      .handle("getPlatformSubscription", () =>
        Effect.gen(function* () {
          const inv = yield* WakeboxInvocationRef;
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          return yield* Effect.promise(() => getPlatformSubscriptionSummary(orgId, inv.env));
        }),
      )
      .handle("createPlatformCheckout", ({ payload }) =>
        Effect.gen(function* () {
          const inv = yield* WakeboxInvocationRef;
          const caller = yield* WakeboxCaller;
          const orgId = yield* requireOrg(caller);
          if (!inv.env.STRIPE_SECRET_KEY || !inv.env.STRIPE_PLATFORM_PRICE_ID) {
            return yield* serviceUnavailable("Stripe billing is not configured");
          }
          return yield* Effect.tryPromise({
            try: () =>
              createPlatformCheckoutSession({
                orgId,
                email: caller.email,
                env: inv.env,
                successUrl: payload.successUrl,
                cancelUrl: payload.cancelUrl,
              }),
            catch: (err) =>
              badRequest(err instanceof Error ? err.message : "Failed to start Stripe Checkout"),
          });
        }),
      )
      .handle("createPlatformBillingPortal", ({ payload }) =>
        Effect.gen(function* () {
          const inv = yield* WakeboxInvocationRef;
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          if (!inv.env.STRIPE_SECRET_KEY) {
            return yield* serviceUnavailable("Stripe billing is not configured");
          }
          return yield* Effect.tryPromise({
            try: () =>
              createPlatformBillingPortalSession({
                orgId,
                env: inv.env,
                returnUrl: payload.returnUrl,
              }),
            catch: (err) =>
              badRequest(err instanceof Error ? err.message : "Failed to open Billing Portal"),
          });
        }),
      )
      .handle("getStripeIntegration", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [row] = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxStripeIntegrations)
              .where(eq(wakeboxStripeIntegrations.orgId, orgId))
              .limit(1),
          );
          if (!row) {
            return {
              configured: false,
              keyHint: null,
              mode: null,
              deliveryMode: "v1_events" as const,
              enabled: false,
              lastVerifiedAt: null,
              lastError: null,
            };
          }
          return {
            configured: true,
            keyHint: row.keyHint,
            mode: row.mode,
            deliveryMode: row.deliveryMode,
            enabled: row.enabled,
            lastVerifiedAt: isoOrNull(row.lastVerifiedAt),
            lastError: row.lastError,
          };
        }),
      )
      .handle("putStripeIntegration", ({ payload }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const key = payload.apiKey.trim();
          if (!key.startsWith("rk_live_") && !key.startsWith("rk_test_")) {
            return yield* badRequest(
              "Stripe key must be a Restricted API Key (rk_live_... or rk_test_...)",
            );
          }
          const mode: "live" | "test" = key.startsWith("rk_live_") ? "live" : "test";
          const hint = `${key.slice(0, 10)}...${key.slice(-4)}`;
          const sealed = yield* Effect.promise(() =>
            encrypt(key, buildAad("wakeboxStripeIntegration", orgId, "apiKey")),
          );
          const [row] = yield* Effect.promise(() =>
            db
              .insert(wakeboxStripeIntegrations)
              .values({
                orgId,
                keyHint: hint,
                mode,
                deliveryMode: payload.deliveryMode ?? "v1_events",
                apiKeyCiphertext: sealed.ciphertext,
                apiKeyIv: sealed.iv,
                enabled: payload.enabled ?? true,
              })
              .onConflictDoUpdate({
                target: wakeboxStripeIntegrations.orgId,
                set: {
                  keyHint: hint,
                  mode,
                  deliveryMode: payload.deliveryMode ?? "v1_events",
                  apiKeyCiphertext: sealed.ciphertext,
                  apiKeyIv: sealed.iv,
                  enabled: payload.enabled ?? true,
                  updatedAt: new Date(),
                },
              })
              .returning(),
          );
          return {
            configured: true,
            keyHint: row!.keyHint,
            mode: row!.mode,
            deliveryMode: row!.deliveryMode,
            enabled: row!.enabled,
            lastVerifiedAt: isoOrNull(row!.lastVerifiedAt),
            lastError: row!.lastError,
          };
        }),
      )
      .handle("deleteStripeIntegration", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          yield* Effect.promise(() =>
            db.delete(wakeboxStripeIntegrations).where(eq(wakeboxStripeIntegrations.orgId, orgId)),
          );
          return { ok: true as const };
        }),
      )
      .handle("testStripeIntegration", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [row] = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxStripeIntegrations)
              .where(eq(wakeboxStripeIntegrations.orgId, orgId))
              .limit(1),
          );
          if (!row) {
            return yield* badRequest("Stripe integration not configured", "stripe_not_configured");
          }
          const apiKey = yield* Effect.promise(() =>
            decrypt(
              row.apiKeyCiphertext,
              row.apiKeyIv,
              buildAad("wakeboxStripeIntegration", orgId, "apiKey"),
            ),
          );
          const meters = yield* Effect.tryPromise({
            try: () => discoverStripeBillingMeters(apiKey),
            catch: (err) => {
              const msg = err instanceof Error ? err.message : "Stripe verification failed";
              void db
                .update(wakeboxStripeIntegrations)
                .set({ lastError: msg, updatedAt: new Date() })
                .where(eq(wakeboxStripeIntegrations.orgId, orgId));
              return serviceUnavailable(msg, "stripe_verification_failed");
            },
          });
          yield* Effect.promise(() =>
            db
              .update(wakeboxStripeIntegrations)
              .set({ lastVerifiedAt: new Date(), lastError: null, updatedAt: new Date() })
              .where(eq(wakeboxStripeIntegrations.orgId, orgId)),
          );
          return {
            ok: true,
            detail: `Verified Stripe access (${meters.length} billing meters found)`,
          };
        }),
      )
      .handle("listStripeMeters", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [row] = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxStripeIntegrations)
              .where(eq(wakeboxStripeIntegrations.orgId, orgId))
              .limit(1),
          );
          if (!row) {
            return yield* badRequest("Stripe integration not configured", "stripe_not_configured");
          }
          const apiKey = yield* Effect.promise(() =>
            decrypt(
              row.apiKeyCiphertext,
              row.apiKeyIv,
              buildAad("wakeboxStripeIntegration", orgId, "apiKey"),
            ),
          );
          const meters = yield* Effect.tryPromise({
            try: () => discoverStripeBillingMeters(apiKey),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to fetch Stripe meters",
              ),
          });
          return { meters };
        }),
      )
      .handle("listStripeMeterRules", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxStripeMeterRules)
              .where(eq(wakeboxStripeMeterRules.orgId, orgId)),
          );
          return {
            rules: rows.map((r) => ({
              id: r.id,
              name: r.name,
              metric: r.metric === "agent_turns" ? ("machine_turns" as const) : r.metric,
              stripeMeterId: r.stripeMeterId,
              eventName: r.eventName,
              customerPayloadKey: r.customerPayloadKey,
              valuePayloadKey: r.valuePayloadKey,
              unitDivisor: r.unitDivisor,
              markupBps: r.markupBps,
              dimensions: [...r.dimensionsJson],
              enabled: r.enabled,
              createdAt: iso(r.createdAt),
            })),
          };
        }),
      )
      .handle("createStripeMeterRule", ({ payload }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [r] = yield* Effect.promise(() =>
            db
              .insert(wakeboxStripeMeterRules)
              .values({
                id: newId("wbsmr"),
                orgId,
                name: payload.name,
                metric: payload.metric,
                stripeMeterId: payload.stripeMeterId ?? null,
                eventName: payload.eventName,
                customerPayloadKey: payload.customerPayloadKey ?? "stripe_customer_id",
                valuePayloadKey: payload.valuePayloadKey ?? "value",
                unitDivisor: payload.unitDivisor ?? 1,
                markupBps: payload.markupBps ?? 10000,
                dimensionsJson: payload.dimensions ?? [],
                enabled: payload.enabled ?? true,
              })
              .returning(),
          );
          return {
            id: r!.id,
            name: r!.name,
            metric: r!.metric === "agent_turns" ? ("machine_turns" as const) : r!.metric,
            stripeMeterId: r!.stripeMeterId,
            eventName: r!.eventName,
            customerPayloadKey: r!.customerPayloadKey,
            valuePayloadKey: r!.valuePayloadKey,
            unitDivisor: r!.unitDivisor,
            markupBps: r!.markupBps,
            dimensions: [...r!.dimensionsJson],
            enabled: r!.enabled,
            createdAt: iso(r!.createdAt),
          };
        }),
      )
      .handle("updateStripeMeterRule", ({ params, payload }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [r] = yield* Effect.promise(() =>
            db
              .update(wakeboxStripeMeterRules)
              .set({
                name: payload.name,
                metric: payload.metric,
                eventName: payload.eventName,
                ...(payload.stripeMeterId !== undefined
                  ? { stripeMeterId: payload.stripeMeterId }
                  : {}),
                ...(payload.customerPayloadKey !== undefined
                  ? { customerPayloadKey: payload.customerPayloadKey }
                  : {}),
                ...(payload.valuePayloadKey !== undefined
                  ? { valuePayloadKey: payload.valuePayloadKey }
                  : {}),
                ...(payload.unitDivisor !== undefined ? { unitDivisor: payload.unitDivisor } : {}),
                ...(payload.markupBps !== undefined ? { markupBps: payload.markupBps } : {}),
                ...(payload.dimensions !== undefined ? { dimensionsJson: payload.dimensions } : {}),
                ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {}),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(wakeboxStripeMeterRules.id, params.id),
                  eq(wakeboxStripeMeterRules.orgId, orgId),
                ),
              )
              .returning(),
          );
          if (!r) return yield* notFound("Meter rule not found");
          return {
            id: r.id,
            name: r.name,
            metric: r.metric === "agent_turns" ? ("machine_turns" as const) : r.metric,
            stripeMeterId: r.stripeMeterId,
            eventName: r.eventName,
            customerPayloadKey: r.customerPayloadKey,
            valuePayloadKey: r.valuePayloadKey,
            unitDivisor: r.unitDivisor,
            markupBps: r.markupBps,
            dimensions: [...r.dimensionsJson],
            enabled: r.enabled,
            createdAt: iso(r.createdAt),
          };
        }),
      )
      .handle("deleteStripeMeterRule", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const deleted = yield* Effect.promise(() =>
            db
              .delete(wakeboxStripeMeterRules)
              .where(
                and(
                  eq(wakeboxStripeMeterRules.id, params.id),
                  eq(wakeboxStripeMeterRules.orgId, orgId),
                ),
              )
              .returning({ id: wakeboxStripeMeterRules.id }),
          );
          if (deleted.length === 0) return yield* notFound("Meter rule not found");
          return { ok: true as const };
        }),
      )
      .handle("listStripeDeliveries", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxStripeMeterOutbox)
              .where(eq(wakeboxStripeMeterOutbox.orgId, orgId))
              .orderBy(desc(wakeboxStripeMeterOutbox.createdAt))
              .limit(100),
          );
          return {
            deliveries: rows.map((r) => ({
              id: r.id,
              machineId: r.agentId,
              ruleId: r.ruleId,
              identifier: r.identifier,
              stripeCustomerId: r.stripeCustomerId,
              eventName: r.eventName,
              value: r.value,
              status: r.status,
              attempts: r.attempts,
              lastError: r.lastError,
              deliveredAt: isoOrNull(r.deliveredAt),
              createdAt: iso(r.createdAt),
            })),
          };
        }),
      )
      .handle("replayStripeDeliveries", ({ payload }) =>
        Effect.gen(function* () {
          const inv = yield* WakeboxInvocationRef;
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const whereClause =
            payload.ids && payload.ids.length > 0
              ? and(
                  eq(wakeboxStripeMeterOutbox.orgId, orgId),
                  inArray(wakeboxStripeMeterOutbox.id, [...payload.ids]),
                )
              : and(
                  eq(wakeboxStripeMeterOutbox.orgId, orgId),
                  inArray(wakeboxStripeMeterOutbox.status, ["dlq", "failed"]),
                );
          const updated = yield* Effect.promise(() =>
            db
              .update(wakeboxStripeMeterOutbox)
              .set({ status: "pending", lastError: null })
              .where(whereClause)
              .returning({
                id: wakeboxStripeMeterOutbox.id,
                stripeCustomerId: wakeboxStripeMeterOutbox.stripeCustomerId,
                eventName: wakeboxStripeMeterOutbox.eventName,
              }),
          );
          for (const row of updated) {
            yield* Effect.promise(() =>
              inv.env.STRIPE_METERS.send({
                outboxId: row.id,
                orgId,
                stripeCustomerId: row.stripeCustomerId,
                eventName: row.eventName,
              }).catch(() => {}),
            );
          }
          return { replayed: updated.length };
        }),
      )
      .handle("getMachineUsage", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [machine] = yield* Effect.promise(() =>
            db
              .select({
                id: wakeboxAgents.id,
                periodAwakeSeconds: wakeboxAgents.periodAwakeSeconds,
                periodAwakeMonth: wakeboxAgents.periodAwakeMonth,
              })
              .from(wakeboxAgents)
              .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
              .limit(1),
          );
          if (!machine) return yield* notFound("Machine not found", "machine_not_found");

          const now = Date.now();
          const since1h = new Date(now - 3_600_000);
          const since24h = new Date(now - 86_400_000);
          const since30d = new Date(now - 30 * 86_400_000);

          const [agg] = yield* Effect.promise(() =>
            db
              .select({
                totalCostMicroUsd: sql<number>`coalesce(sum(${wakeboxLlmUsageLedger.costMicroUsd}), 0)::bigint`,
                window1hMicroUsd: sql<number>`coalesce(sum(case when ${wakeboxLlmUsageLedger.createdAt} >= ${since1h} then ${wakeboxLlmUsageLedger.costMicroUsd} else 0 end), 0)::bigint`,
                window24hMicroUsd: sql<number>`coalesce(sum(case when ${wakeboxLlmUsageLedger.createdAt} >= ${since24h} then ${wakeboxLlmUsageLedger.costMicroUsd} else 0 end), 0)::bigint`,
                window30dMicroUsd: sql<number>`coalesce(sum(case when ${wakeboxLlmUsageLedger.createdAt} >= ${since30d} then ${wakeboxLlmUsageLedger.costMicroUsd} else 0 end), 0)::bigint`,
                inputTokens: sql<number>`coalesce(sum(${wakeboxLlmUsageLedger.inputTokens}), 0)::bigint`,
                outputTokens: sql<number>`coalesce(sum(${wakeboxLlmUsageLedger.outputTokens}), 0)::bigint`,
                cachedTokens: sql<number>`coalesce(sum(${wakeboxLlmUsageLedger.cachedInputTokens}), 0)::bigint`,
                reasoningTokens: sql<number>`coalesce(sum(${wakeboxLlmUsageLedger.reasoningTokens}), 0)::bigint`,
                llmCalls: sql<number>`count(*)::int`,
              })
              .from(wakeboxLlmUsageLedger)
              .where(
                and(
                  eq(wakeboxLlmUsageLedger.agentId, params.id),
                  eq(wakeboxLlmUsageLedger.orgId, orgId),
                ),
              ),
          );

          const monthKey = currentBillingMonthKey();
          const computeActiveSeconds =
            machine.periodAwakeMonth === monthKey ? machine.periodAwakeSeconds : 0;

          return {
            machineId: params.id,
            totalCostMicroUsd: Number(agg?.totalCostMicroUsd ?? 0),
            window1hMicroUsd: Number(agg?.window1hMicroUsd ?? 0),
            window24hMicroUsd: Number(agg?.window24hMicroUsd ?? 0),
            window30dMicroUsd: Number(agg?.window30dMicroUsd ?? 0),
            inputTokens: Number(agg?.inputTokens ?? 0),
            outputTokens: Number(agg?.outputTokens ?? 0),
            cachedTokens: Number(agg?.cachedTokens ?? 0),
            reasoningTokens: Number(agg?.reasoningTokens ?? 0),
            llmCalls: Number(agg?.llmCalls ?? 0),
            computeActiveSeconds,
          };
        }),
      )
      .handle("getMachineMetrics", ({ params }) =>
        Effect.gen(function* () {
          const inv = yield* WakeboxInvocationRef;
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const [machine] = yield* Effect.promise(() =>
            db
              .select({ id: wakeboxAgents.id })
              .from(wakeboxAgents)
              .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
              .limit(1),
          );
          if (!machine) return yield* notFound("Machine not found", "machine_not_found");
          if (!inv.env.AGENT_CONTAINER) return { samples: [] };
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(machine.id),
          ) as unknown as {
            getTelemetryRing(): Promise<
              Array<{
                readonly timestampMs: number;
                readonly cpuPercent: number;
                readonly memoryBytes: number;
                readonly memoryLimitBytes: number;
                readonly throttledPeriods: number;
                readonly awakeSeconds: number;
              }>
            >;
          };
          const samples = yield* Effect.promise(() => stub.getTelemetryRing().catch(() => []));
          return { samples };
        }),
      )
      .handle("getMachineEvents", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const events = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxAlertEvents)
              .where(
                and(eq(wakeboxAlertEvents.agentId, params.id), eq(wakeboxAlertEvents.orgId, orgId)),
              )
              .orderBy(desc(wakeboxAlertEvents.createdAt))
              .limit(50),
          );
          return {
            events: events.map((e) => ({
              id: e.id,
              signal: e.signal,
              state: e.state,
              summary: e.summary,
              createdAt: iso(e.createdAt),
            })),
          };
        }),
      )
      .handle("listAlertChannels", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db.select().from(wakeboxAlertChannels).where(eq(wakeboxAlertChannels.orgId, orgId)),
          );
          return {
            channels: rows.map((r) => ({
              id: r.id,
              name: r.name,
              type: r.type,
              enabled: r.enabled,
              createdAt: iso(r.createdAt),
            })),
          };
        }),
      )
      .handle("createAlertChannel", ({ payload }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          if (payload.type === "webhook" || payload.type === "slack") {
            const rawUrl = String(payload.config["webhookUrl"] ?? payload.config["url"] ?? "");
            const guard = validatePublicHttpsUrl(rawUrl);
            if (!guard.ok) return yield* badRequest(guard.reason, "ssrf_blocked");
          }
          const id = newId("wbac");
          const sealed = yield* Effect.promise(() =>
            encrypt(JSON.stringify(payload.config), buildAad("wakeboxAlertChannel", id, "config")),
          );
          const [r] = yield* Effect.promise(() =>
            db
              .insert(wakeboxAlertChannels)
              .values({
                id,
                orgId,
                name: payload.name,
                type: payload.type,
                configCiphertext: sealed.ciphertext,
                configIv: sealed.iv,
                enabled: payload.enabled ?? true,
              })
              .returning(),
          );
          return {
            id: r!.id,
            name: r!.name,
            type: r!.type,
            enabled: r!.enabled,
            createdAt: iso(r!.createdAt),
          };
        }),
      )
      .handle("deleteAlertChannel", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const deleted = yield* Effect.promise(() =>
            db
              .delete(wakeboxAlertChannels)
              .where(
                and(eq(wakeboxAlertChannels.id, params.id), eq(wakeboxAlertChannels.orgId, orgId)),
              )
              .returning({ id: wakeboxAlertChannels.id }),
          );
          if (deleted.length === 0) return yield* notFound("Alert channel not found");
          return { ok: true as const };
        }),
      )
      .handle("listAlerts", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxAlertEvents)
              .where(eq(wakeboxAlertEvents.orgId, orgId))
              .orderBy(desc(wakeboxAlertEvents.createdAt))
              .limit(100),
          );
          return {
            alerts: rows.map((r) => ({
              id: r.id,
              machineId: r.agentId,
              ruleId: r.ruleId,
              signal: r.signal,
              state: r.state,
              summary: r.summary,
              details: r.detailsJson,
              resolvedAt: isoOrNull(r.resolvedAt),
              createdAt: iso(r.createdAt),
            })),
          };
        }),
      )
      .handle("listRunners", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxRunners)
              .where(and(eq(wakeboxRunners.orgId, orgId), isNull(wakeboxRunners.revokedAt))),
          );
          return {
            runners: rows.map((r) => ({
              id: r.id,
              name: r.name,
              tokenPrefix: r.tokenPrefix,
              version: r.version,
              status: r.status,
              lastSeenAt: isoOrNull(r.lastSeenAt),
              capacity: r.capacityJson,
              createdAt: iso(r.createdAt),
            })),
          };
        }),
      )
      .handle("createRunnerToken", ({ payload }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const id = newId("wbrn");
          const bytes = new Uint8Array(24);
          crypto.getRandomValues(bytes);
          const enrollmentToken = `wbr_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
          const tokenHash = yield* Effect.promise(() =>
            keyedHash(enrollmentToken, "wakebox-runner"),
          );
          const [r] = yield* Effect.promise(() =>
            db
              .insert(wakeboxRunners)
              .values({
                id,
                orgId,
                name: payload.name,
                tokenPrefix: enrollmentToken.slice(0, 12),
                tokenHash,
              })
              .returning(),
          );
          return {
            runner: {
              id: r!.id,
              name: r!.name,
              tokenPrefix: r!.tokenPrefix,
              version: r!.version,
              status: r!.status,
              lastSeenAt: null,
              capacity: null,
              createdAt: iso(r!.createdAt),
            },
            enrollmentToken,
          };
        }),
      )
      .handle("revokeRunnerToken", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const updated = yield* Effect.promise(() =>
            db
              .update(wakeboxRunners)
              .set({ revokedAt: new Date(), status: "offline" })
              .where(and(eq(wakeboxRunners.id, params.id), eq(wakeboxRunners.orgId, orgId)))
              .returning({ id: wakeboxRunners.id }),
          );
          if (updated.length === 0) return yield* notFound("Runner not found");
          return { ok: true as const };
        }),
      ),
);

const HandlersLive = Layer.mergeAll(
  SessionHandlers,
  CredentialsHandlers,
  MachinesHandlers,
  MemoriesHandlers,
  ConnectHandlers,
  BillingObservabilityHandlers,
);

const Unmatched = HttpRouter.add(
  "*",
  "/v1/*",
  Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "Not found" }, { status: 404 })),
);

export interface WakeboxApiHandler {
  handle(
    request: Request,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response>;
}

export function makeWakeboxApi(
  authenticate: (
    request: Request,
    env: Env,
  ) => Promise<WakeboxCallerValue> = authenticateWakeboxRequest,
): WakeboxApiHandler {
  const App = Layer.mergeAll(
    HttpApiBuilder.layer(WakeboxApi).pipe(Layer.provide(HandlersLive)),
    Unmatched,
  ).pipe(
    Layer.provide(AuthMiddlewareLive),
    Layer.provide(RequestErrorsLive),
    Layer.provide(HttpServer.layerServices),
  );

  let web: ReturnType<typeof build> | undefined;
  const build = () => HttpRouter.toWebHandler(App, { disableLogger: true });

  return {
    async handle(request, env, ctx) {
      web ??= build();
      const invocation: WakeboxInvocation = {
        env,
        request,
        waitUntil: (p) => ctx.waitUntil(p),
        authenticate,
        cookies: [],
      };
      const response = await web.handler(request, Context.make(WakeboxInvocationRef, invocation));
      const headers = new Headers(response.headers);
      for (const cookie of invocation.cookies) headers.append("set-cookie", cookie);
      headers.set("cache-control", "private, no-store");
      const reqOrigin = request.headers.get("origin");
      if (reqOrigin) {
        headers.set("access-control-allow-origin", reqOrigin);
        headers.set("access-control-allow-credentials", "true");
        headers.set("vary", "origin");
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
}
