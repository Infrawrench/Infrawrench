/**
 * Wakebox Control Plane REST API (`https://api.wakebox.io/v1`) built end-to-end
 * on Effect `HttpApi` (`@infrawrench/wakebox-contract`).
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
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
  computeAwakeCostMicroUsd,
  createSecretMasker,
  parseModelSpec,
  validateCronSchedule,
  validatePublicHttpsUrl,
  type InstanceTier,
} from "@infrawrench/wakebox-core";
import { authenticateWakeboxRequest, SESSION_COOKIE_NAME } from "../auth/authenticate";
import {
  createPlatformBillingPortalSession,
  createPlatformCheckoutSession,
  getPlatformSubscriptionSummary,
  recordAndReportPlatformUsage,
  syncExtraActiveAgentsMeter,
} from "../billing/platform-stripe";
import { db, newId, withDb } from "../db/client";
import { connectOrigin, proxyOrigin, siteOrigin, type Env } from "../env";
import { discoverStripeBillingMeters } from "../queues/stripe-meters";
import { executeAgentTurn } from "../runtime/run-turn";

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

function serializeAgent(row: typeof wakeboxAgents.$inferSelect) {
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
    schedulingPolicy: row.schedulingPolicyJson,
    memoryPolicy: row.memoryPolicyJson,
    billing: row.billingJson,
    status: row.status,
    activeWakeEpoch: row.activeWakeEpoch,
    activeSessionId: row.activeSessionId,
    lastWokeAt: isoOrNull(row.lastWokeAt),
    lastSleptAt: isoOrNull(row.lastSleptAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeMemory(row: typeof wakeboxMemories.$inferSelect) {
  return {
    id: row.id,
    orgId: row.orgId,
    scope: row.scope,
    agentId: row.agentId,
    endUserId: row.endUserId,
    namespace: row.namespace,
    key: row.key,
    content: row.content,
    tags: [...row.tagsJson],
    pinned: row.pinned,
    locked: row.locked,
    origin: row.origin,
    expiresAt: isoOrNull(row.expiresAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function serializeRun(row: typeof wakeboxAgentRuns.$inferSelect) {
  return {
    id: row.id,
    agentId: row.agentId,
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
  return {
    id: row.id,
    agentId: row.agentId,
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
    origin: row.origin,
    nextRunAt: isoOrNull(row.nextRunAt),
    lastRunAt: isoOrNull(row.lastRunAt),
    lastStatus: row.lastStatus,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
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
              isDefault: payload.isDefault ?? false,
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
        const id = newId("sec");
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

async function reconcileLiveAgentStatus(
  rows: ReadonlyArray<typeof wakeboxAgents.$inferSelect>,
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Array<typeof wakeboxAgents.$inferSelect>> {
  if (!env.AGENT_CONTAINER || rows.length === 0) return [...rows];
  return Promise.all(
    rows.map(async (row) => {
      if (row.runtimeMode !== "managed") return row;
      if (row.status !== "running" && row.status !== "waking") return row;
      try {
        const stub = env.AGENT_CONTAINER.get(env.AGENT_CONTAINER.idFromName(row.id)) as unknown as {
          getState(): Promise<{ readonly containerRunning?: boolean }>;
        };
        const state = await stub.getState();
        if (state && state.containerRunning === false) {
          const now = new Date();
          waitUntil(
            db
              .update(wakeboxAgents)
              .set({ status: "sleeping", lastSleptAt: now, updatedAt: now })
              .where(eq(wakeboxAgents.id, row.id))
              .catch(() => {}),
          );
          return { ...row, status: "sleeping" as const, lastSleptAt: now };
        }
      } catch {
        // Keep DB status if DO probe fails transiently.
      }
      return row;
    }),
  );
}

const AgentsHandlers = HttpApiBuilder.group(WakeboxApi, "agents", (handlers) =>
  handlers
    .handle("listAgents", () =>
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
        const liveRows = yield* Effect.promise(() =>
          reconcileLiveAgentStatus(rows, inv.env, inv.waitUntil),
        );
        return { agents: liveRows.map(serializeAgent) };
      }),
    )
    .handle("createAgent", ({ payload }) =>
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
                ? { schedulingPolicyJson: payload.schedulingPolicy }
                : {}),
              ...(payload.memoryPolicy ? { memoryPolicyJson: payload.memoryPolicy } : {}),
              ...(payload.billing ? { billingJson: payload.billing } : {}),
            })
            .returning(),
        );

        if (payload.tools && payload.tools.length > 0) {
          for (const tool of payload.tools) {
            const ssrf = validatePublicHttpsUrl(tool.webhook.url);
            if (!ssrf.ok) return yield* badRequest(ssrf.reason, "ssrf_blocked");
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

        inv.waitUntil(syncExtraActiveAgentsMeter(inv.env, orgId));
        return serializeAgent(row!);
      }),
    )
    .handle("getAgent", ({ params }) =>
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
        if (!row) return yield* notFound("Agent not found", "agent_not_found");
        const [live] = yield* Effect.promise(() =>
          reconcileLiveAgentStatus([row], inv.env, inv.waitUntil),
        );
        return serializeAgent(live ?? row);
      }),
    )
    .handle("updateAgent", ({ params, payload }) =>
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
                ? { schedulingPolicyJson: payload.schedulingPolicy }
                : {}),
              ...(payload.memoryPolicy !== undefined
                ? { memoryPolicyJson: payload.memoryPolicy }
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
        if (!updated) return yield* notFound("Agent not found", "agent_not_found");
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
        return serializeAgent(updated);
      }),
    )
    .handle("deleteAgent", ({ params }) =>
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
        if (updated.length === 0) return yield* notFound("Agent not found", "agent_not_found");
        inv.waitUntil(syncExtraActiveAgentsMeter(inv.env, orgId));
        return { ok: true as const };
      }),
    )
    .handle("sendMessage", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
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
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
        if (agent.status === "paused_budget") {
          return yield* paymentRequired(
            "Agent is paused due to budget limit",
            "agent_paused_budget",
          );
        }
        if (agent.runtimeMode === "managed" && inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(agent.id),
          ) as unknown as {
            wakeContainer(opts: {
              agentId: string;
              runtimeMode: "managed" | "byo_runner";
              instanceTier: string;
              egressPolicy: "public_internet" | "proxy_only";
              idleTimeoutSeconds: number;
              neverSleep?: boolean;
            }): Promise<unknown>;
          };
          yield* Effect.tryPromise({
            try: () =>
              stub.wakeContainer({
                agentId: agent.id,
                runtimeMode: agent.runtimeMode,
                instanceTier: agent.instanceTier,
                egressPolicy: agent.egressPolicy,
                idleTimeoutSeconds: agent.sleepPolicyJson.idleTimeoutSeconds ?? 120,
                neverSleep: Boolean(agent.sleepPolicyJson.neverSleep),
              }),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to wake agent container",
              ),
          });
          yield* Effect.promise(() =>
            db
              .update(wakeboxAgents)
              .set({
                status: "running",
                activeWakeEpoch: sql`${wakeboxAgents.activeWakeEpoch} + 1`,
                lastWokeAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(wakeboxAgents.id, agent.id)),
          );
        }
        const activeModel = payload.model ?? agent.model;
        const runId = newId("wbr");
        const sessionId = payload.sessionId ?? agent.activeSessionId ?? newId("wbs");
        const [run] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentRuns)
            .values({
              id: runId,
              agentId: agent.id,
              orgId,
              sessionId,
              trigger: "api",
              model: activeModel,
              promptPreview: payload.prompt.slice(0, 240),
              status: "running",
              stripeCustomerId:
                payload.stripeCustomerId ?? agent.billingJson.stripeCustomerId ?? null,
              startedAt: new Date(),
            })
            .returning(),
        );
        inv.waitUntil(
          withDb(inv.env, { waitUntil: inv.waitUntil }, () =>
            executeAgentTurn({
              env: inv.env,
              orgId,
              agent,
              runId,
              sessionId,
              model: activeModel,
              prompt: payload.prompt,
            }),
          ),
        );
        return serializeRun(run!);
      }),
    )
    .handle("listRuns", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentRuns)
            .where(and(eq(wakeboxAgentRuns.agentId, params.id), eq(wakeboxAgentRuns.orgId, orgId)))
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
    .handle("wakeAgent", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "running",
              activeWakeEpoch: sql`${wakeboxAgents.activeWakeEpoch} + 1`,
              lastWokeAt: new Date(),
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
        if (!row) return yield* notFound("Agent not found", "agent_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(row.id),
          ) as unknown as {
            wakeContainer(opts: {
              agentId: string;
              runtimeMode: "managed" | "byo_runner";
              instanceTier: string;
              egressPolicy: "public_internet" | "proxy_only";
              idleTimeoutSeconds: number;
              neverSleep?: boolean;
            }): Promise<unknown>;
          };
          yield* Effect.tryPromise({
            try: () =>
              stub.wakeContainer({
                agentId: row.id,
                runtimeMode: row.runtimeMode,
                instanceTier: row.instanceTier,
                egressPolicy: row.egressPolicy,
                idleTimeoutSeconds: row.sleepPolicyJson.idleTimeoutSeconds ?? 120,
                neverSleep: Boolean(row.sleepPolicyJson.neverSleep),
              }),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to start agent container",
              ),
          });
        }
        return serializeAgent(row);
      }),
    )
    .handle("sleepAgent", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "sleeping",
              activeWakeEpoch: sql`${wakeboxAgents.activeWakeEpoch} + 1`,
              lastSleptAt: new Date(),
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
        if (!row) return yield* notFound("Agent not found", "agent_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(row.id),
          ) as unknown as {
            sleepContainer(): Promise<{
              readonly awakeDurationSeconds?: number;
              readonly revokedEpoch?: number;
            }>;
          };
          const slept = yield* Effect.tryPromise({
            try: () => stub.sleepContainer(),
            catch: (err) =>
              serviceUnavailable(
                err instanceof Error ? err.message : "Failed to sleep agent container",
              ),
          });
          const awakeSec = slept?.awakeDurationSeconds ?? 0;
          if (row.runtimeMode === "managed" && awakeSec > 0) {
            const costMicros = computeAwakeCostMicroUsd(
              row.instanceTier as InstanceTier,
              awakeSec,
              awakeSec * 0.25,
            );
            inv.waitUntil(
              recordAndReportPlatformUsage({
                env: inv.env,
                orgId,
                agentId: row.id,
                kind: "compute",
                grossMicroUsd: costMicros,
                idempotencySeed: `${row.id}_sleep_${slept?.revokedEpoch ?? row.activeWakeEpoch}`,
              }),
            );
          }
        }
        return serializeAgent(row);
      }),
    )
    .handle("resumeAgent", ({ params }) =>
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
        if (!row) return yield* notFound("Agent not found", "agent_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(row.id),
          ) as unknown as { resumeFromBudgetPause(): Promise<unknown> };
          yield* Effect.promise(() => stub.resumeFromBudgetPause());
        }
        return serializeAgent(row);
      }),
    )
    .handle("killAgent", ({ params }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgents)
            .set({
              status: "killed",
              activeWakeEpoch: sql`${wakeboxAgents.activeWakeEpoch} + 1`,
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
        if (!row) return yield* notFound("Agent not found", "agent_not_found");
        if (inv.env.AGENT_CONTAINER) {
          const stub = inv.env.AGENT_CONTAINER.get(
            inv.env.AGENT_CONTAINER.idFromName(row.id),
          ) as unknown as { killContainer(): Promise<unknown> };
          yield* Effect.promise(() => stub.killContainer());
        }
        return serializeAgent(row);
      }),
    )
    .handle("listAgentSecrets", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
        const rows = yield* Effect.promise(() =>
          db.select().from(wakeboxAgentSecrets).where(eq(wakeboxAgentSecrets.agentId, params.id)),
        );
        return {
          secrets: rows.map((r) => ({
            id: r.id,
            agentId: r.agentId,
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
    .handle("putAgentSecret", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
              httpHostAllowlist: payload.httpHostAllowlist ?? null,
              httpHeaderName: payload.httpHeaderName ?? null,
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
                httpHostAllowlist: payload.httpHostAllowlist ?? null,
                httpHeaderName: payload.httpHeaderName ?? null,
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
          agentId: row!.agentId,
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
    .handle("deleteAgentSecret", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
    .handle("listCheckpoints", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
            agentId: r.agentId,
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
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
        return { ok: true as const };
      }),
    )
    .handle("listSchedules", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgentSchedules)
            .where(eq(wakeboxAgentSchedules.agentId, params.id)),
        );
        return { schedules: rows.map(serializeSchedule) };
      }),
    )
    .handle("createSchedule", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");

        let nextRunAt: Date;
        const tz = payload.timezone ?? "UTC";
        if (payload.kind === "cron") {
          if (!payload.cronExpression)
            return yield* badRequest("cronExpression required for cron schedule");
          const check = validateCronSchedule({
            expression: payload.cronExpression,
            timezone: tz,
            minIntervalSeconds: agent.schedulingPolicyJson.minIntervalSeconds,
          });
          if (!check.ok) return yield* badRequest(check.error, "schedule_interval_too_short");
          nextRunAt = check.nextRunAt;
        } else {
          nextRunAt = payload.runAt
            ? new Date(payload.runAt)
            : new Date(Date.now() + (payload.delaySeconds ?? 60) * 1000);
        }

        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentSchedules)
            .values({
              id: newId("wbsch"),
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
        return serializeSchedule(row!);
      }),
    )
    .handle("updateSchedule", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
        const [row] = yield* Effect.promise(() =>
          db
            .update(wakeboxAgentSchedules)
            .set({
              ...(payload.name !== undefined ? { name: payload.name } : {}),
              ...(payload.cronExpression !== undefined
                ? { cronExpression: payload.cronExpression }
                : {}),
              ...(payload.timezone !== undefined ? { timezone: payload.timezone } : {}),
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
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(wakeboxAgentSchedules.id, params.scheduleId),
                eq(wakeboxAgentSchedules.agentId, params.id),
              ),
            )
            .returning(),
        );
        if (!row) return yield* notFound("Schedule not found");
        return serializeSchedule(row);
      }),
    )
    .handle("deleteSchedule", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select({ id: wakeboxAgents.id })
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
        return { ok: true as const };
      }),
    )
    .handle("triggerSchedule", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [agent] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxAgents)
            .where(and(eq(wakeboxAgents.id, params.id), eq(wakeboxAgents.orgId, orgId)))
            .limit(1),
        );
        if (!agent) return yield* notFound("Agent not found", "agent_not_found");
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
        const [run] = yield* Effect.promise(() =>
          db
            .insert(wakeboxAgentRuns)
            .values({
              id: newId("wbr"),
              agentId: agent.id,
              orgId,
              scheduleId: sched.id,
              trigger: "schedule",
              model: sched.modelOverride ?? agent.model,
              promptPreview: sched.prompt.slice(0, 240),
              status: agent.status === "paused_budget" ? "skipped_budget" : "queued",
              startedAt: new Date(),
            })
            .returning(),
        );
        return serializeRun(run!);
      }),
    ),
);

const MemoriesHandlers = HttpApiBuilder.group(WakeboxApi, "memories", (handlers) =>
  handlers
    .handle("listAgentMemories", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, params.id)))
            .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt)),
        );
        return { memories: rows.map(serializeMemory) };
      }),
    )
    .handle("upsertAgentMemory", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const masker = createSecretMasker([]);
        const safeContent = masker.mask(payload.content);
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxMemories)
            .values({
              id: newId("wbmem"),
              orgId,
              scope: payload.scope ?? "agent",
              agentId: params.id,
              endUserId: payload.endUserId ?? null,
              namespace: payload.namespace ?? "default",
              key: payload.key ?? null,
              content: safeContent,
              tagsJson: payload.tags ?? [],
              pinned: payload.pinned ?? false,
              locked: payload.locked ?? false,
              origin: "customer",
              expiresAt: payload.ttlSeconds
                ? new Date(Date.now() + payload.ttlSeconds * 1000)
                : null,
            })
            .returning(),
        );
        return serializeMemory(row!);
      }),
    )
    .handle("getAgentMemory", ({ params }) =>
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
    .handle("updateAgentMemory", ({ params, payload }) =>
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
            .where(and(eq(wakeboxMemories.id, params.memoryId), eq(wakeboxMemories.orgId, orgId)))
            .returning(),
        );
        if (!row) return yield* notFound("Memory not found");
        return serializeMemory(row);
      }),
    )
    .handle("deleteAgentMemory", ({ params }) =>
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
    .handle("appendAgentMemory", ({ params, payload }) =>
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
    )
    .handle("searchAgentMemories", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, params.id)))
            .limit(payload.limit ?? 20),
        );
        const q = payload.query.toLowerCase();
        return {
          memories: rows
            .filter(
              (r) =>
                r.content.toLowerCase().includes(q) ||
                (r.key?.toLowerCase().includes(q) ?? false) ||
                r.namespace.toLowerCase().includes(q),
            )
            .map(serializeMemory),
        };
      }),
    )
    .handle("listMemories", () =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxMemories)
            .where(eq(wakeboxMemories.orgId, orgId))
            .orderBy(desc(wakeboxMemories.updatedAt))
            .limit(100),
        );
        return { memories: rows.map(serializeMemory) };
      }),
    )
    .handle("upsertMemory", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [row] = yield* Effect.promise(() =>
          db
            .insert(wakeboxMemories)
            .values({
              id: newId("wbmem"),
              orgId,
              scope: payload.scope,
              agentId: payload.agentId ?? null,
              endUserId: payload.endUserId ?? null,
              namespace: payload.namespace ?? "default",
              key: payload.key ?? null,
              content: createSecretMasker([]).mask(payload.content),
              tagsJson: payload.tags ?? [],
              pinned: payload.pinned ?? false,
              locked: payload.locked ?? false,
              origin: "customer",
            })
            .returning(),
        );
        return serializeMemory(row!);
      }),
    )
    .handle("batchUpsertMemories", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const masker = createSecretMasker([]);
        const inserted = [];
        for (const item of payload.items) {
          const [row] = yield* Effect.promise(() =>
            db
              .insert(wakeboxMemories)
              .values({
                id: newId("wbmem"),
                orgId,
                scope: item.scope,
                agentId: item.agentId ?? null,
                endUserId: item.endUserId ?? null,
                namespace: item.namespace ?? "default",
                key: item.key ?? null,
                content: masker.mask(item.content),
                tagsJson: item.tags ?? [],
                pinned: item.pinned ?? false,
                locked: item.locked ?? false,
                origin: "customer",
              })
              .returning(),
          );
          if (row) inserted.push(serializeMemory(row));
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
        return {
          profiles: rows.map((r) => ({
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
          })),
        };
      }),
    )
    .handle("createBrandingProfile", ({ payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const id = newId("wbbr");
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
              supportUrl: payload.supportUrl ?? null,
              privacyUrl: payload.privacyUrl ?? null,
              termsUrl: payload.termsUrl ?? null,
              hidePoweredBy: payload.hidePoweredBy ?? false,
              ...(payload.theme ? { themeJson: payload.theme } : {}),
              ...(payload.copy ? { copyJson: payload.copy } : {}),
            })
            .returning(),
        );
        return {
          id: r!.id,
          orgId: r!.orgId,
          name: r!.name,
          displayName: r!.displayName,
          customDomain: r!.customDomain,
          customDomainStatus: r!.customDomainStatus,
          supportUrl: r!.supportUrl,
          privacyUrl: r!.privacyUrl,
          termsUrl: r!.termsUrl,
          hidePoweredBy: r!.hidePoweredBy,
          theme: r!.themeJson,
          copy: r!.copyJson,
          byoGithubConfigured: false,
          byoGithubSlug: r!.byoGithubSlug,
          byoOmbudConfigured: false,
          createdAt: iso(r!.createdAt),
          updatedAt: iso(r!.updatedAt),
        };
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
      }),
    )
    .handle("updateBrandingProfile", ({ params, payload }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [r] = yield* Effect.promise(() =>
          db
            .update(wakeboxBrandingProfiles)
            .set({
              name: payload.name,
              displayName: payload.displayName,
              ...(payload.customDomain !== undefined ? { customDomain: payload.customDomain } : {}),
              ...(payload.hidePoweredBy !== undefined
                ? { hidePoweredBy: payload.hidePoweredBy }
                : {}),
              ...(payload.theme ? { themeJson: payload.theme } : {}),
              ...(payload.copy ? { copyJson: payload.copy } : {}),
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
              agentId: payload.agentId,
              brandingId: payload.brandingId ?? null,
              endUserId: payload.endUserId,
              providersJson: payload.providers ?? ["github", "ombud"],
              permissions: payload.permissions ?? "read",
              allowedPushRefPrefix: payload.allowedPushRefPrefix ?? null,
              cloneConfigJson: payload.clone ?? {},
              returnUrl: payload.returnUrl ?? null,
              webhookUrl: payload.webhookUrl ?? null,
              embedTokenHash,
              expiresAt,
            })
            .returning(),
        );
        return {
          id: r!.id,
          agentId: r!.agentId,
          endUserId: r!.endUserId,
          brandingId: r!.brandingId,
          providers: [...r!.providersJson],
          permissions: r!.permissions,
          allowedPushRefPrefix: r!.allowedPushRefPrefix,
          status: r!.status,
          url: `${connectOrigin(inv.env)}/s/${r!.id}`,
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
          agentId: r.agentId,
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
        return { repos: [] };
      }),
    )
    .handle("listAgentRepos", ({ params }) =>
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
            agentId: r.agentId,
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
    .handle("bindAgentRepo", ({ params, payload }) =>
      Effect.gen(function* () {
        const inv = yield* WakeboxInvocationRef;
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const [conn] = yield* Effect.promise(() =>
          db
            .select()
            .from(wakeboxGitConnections)
            .where(
              and(
                eq(wakeboxGitConnections.id, payload.connectionId),
                eq(wakeboxGitConnections.orgId, orgId),
              ),
            )
            .limit(1),
        );
        if (!conn) return yield* notFound("Git connection not found");
        const id = newId("wbrepo");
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
              targetPath: payload.targetPath ?? `/workspace/${payload.repoName}`,
              permissions: payload.permissions ?? "read",
              allowedPushRefPrefix: payload.allowedPushRefPrefix ?? null,
            })
            .returning(),
        );
        return {
          id: r!.id,
          agentId: r!.agentId,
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
    .handle("unbindAgentRepo", ({ params }) =>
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
    .handle("syncAgentRepo", ({ params }) =>
      Effect.gen(function* () {
        const orgId = yield* requireOrg(yield* WakeboxCaller);
        const updated = yield* Effect.promise(() =>
          db
            .update(wakeboxAgentRepoBindings)
            .set({ lastSyncedAt: new Date() })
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
          if (!row)
            return yield* badRequest("Stripe integration not configured", "stripe_not_configured");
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
                err instanceof Error ? err.message : "Stripe verification failed",
                "stripe_verification_failed",
              ),
          });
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
          if (!row)
            return yield* badRequest("Stripe integration not configured", "stripe_not_configured");
          const apiKey = yield* Effect.promise(() =>
            decrypt(
              row.apiKeyCiphertext,
              row.apiKeyIv,
              buildAad("wakeboxStripeIntegration", orgId, "apiKey"),
            ),
          );
          const meters = yield* Effect.promise(() => discoverStripeBillingMeters(apiKey));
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
              metric: r.metric,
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
            metric: r!.metric,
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
            metric: r.metric,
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
              agentId: r.agentId,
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
      .handle("replayStripeDeliveries", () =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const updated = yield* Effect.promise(() =>
            db
              .update(wakeboxStripeMeterOutbox)
              .set({ status: "pending", lastError: null })
              .where(
                and(
                  eq(wakeboxStripeMeterOutbox.orgId, orgId),
                  eq(wakeboxStripeMeterOutbox.status, "dlq"),
                ),
              )
              .returning({ id: wakeboxStripeMeterOutbox.id }),
          );
          return { replayed: updated.length };
        }),
      )
      .handle("getAgentUsage", ({ params }) =>
        Effect.gen(function* () {
          const orgId = yield* requireOrg(yield* WakeboxCaller);
          const rows = yield* Effect.promise(() =>
            db
              .select()
              .from(wakeboxLlmUsageLedger)
              .where(
                and(
                  eq(wakeboxLlmUsageLedger.agentId, params.id),
                  eq(wakeboxLlmUsageLedger.orgId, orgId),
                ),
              ),
          );
          const now = Date.now();
          let totalCostMicroUsd = 0;
          let window1hMicroUsd = 0;
          let window24hMicroUsd = 0;
          let window30dMicroUsd = 0;
          let inputTokens = 0;
          let outputTokens = 0;
          let cachedTokens = 0;
          let reasoningTokens = 0;
          for (const r of rows) {
            totalCostMicroUsd += r.costMicroUsd;
            const age = now - r.createdAt.getTime();
            if (age <= 3_600_000) window1hMicroUsd += r.costMicroUsd;
            if (age <= 86_400_000) window24hMicroUsd += r.costMicroUsd;
            if (age <= 30 * 86_400_000) window30dMicroUsd += r.costMicroUsd;
            inputTokens += r.inputTokens;
            outputTokens += r.outputTokens;
            cachedTokens += r.cachedInputTokens;
            reasoningTokens += r.reasoningTokens;
          }
          return {
            agentId: params.id,
            totalCostMicroUsd,
            window1hMicroUsd,
            window24hMicroUsd,
            window30dMicroUsd,
            inputTokens,
            outputTokens,
            cachedTokens,
            reasoningTokens,
            llmCalls: rows.length,
            computeActiveSeconds: 0,
          };
        }),
      )
      .handle("getAgentMetrics", () => Effect.succeed({ samples: [] }))
      .handle("getAgentEvents", ({ params }) =>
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
              agentId: r.agentId,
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
  AgentsHandlers,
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
      headers.set("cross-origin-resource-policy", "same-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
}
