/**
 * Host router for `proxy.wakebox.io`:
 *  - `/anthropic/v1/*`, `/openai/v1/*`, `/google/v1beta/*` -> LLM Credential Proxy (sentence-buffered SSE)
 *  - `/mcp` -> Remote MCP Tool Proxy (webhooks, memories, schedules)
 *  - `/git/:bindingId.git/*` -> Git Smart HTTP Credential Proxy
 *  - `/http/:alias/*` -> Host-bound HTTP Header Proxy
 */
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { buildAad, decrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRepoBindings,
  wakeboxAgents,
  wakeboxAgentSecrets,
  wakeboxAgentTools,
  wakeboxGitConnections,
  wakeboxLlmUsageLedger,
  wakeboxMemories,
  wakeboxOrgSecrets,
  wakeboxProviderKeys,
  wakeboxToolCallLogs,
} from "@infrawrench/server-core/db/wakebox-schema";
import type { ProviderFamily } from "@infrawrench/wakebox-core";
import { mintUpstreamGitTokenForBinding } from "../connect/github-app";
import { db, newId, withDb, type WaitUntil } from "../db/client";
import type { Env } from "../env";
import { handleGitProxyRequest } from "./git-proxy";
import { handleHttpHeaderProxyRequest } from "./http-proxy";
import { handleLlmProxyRequest } from "./llm-proxy";
import { handleMcpProxyRequest } from "./mcp-proxy";

async function loadMachineRuntimeSecretValues(orgId: string, machineId: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(wakeboxAgentSecrets)
    .where(eq(wakeboxAgentSecrets.agentId, machineId));
  const now = Date.now();
  const out: string[] = [];
  for (const sec of rows) {
    if (sec.expiresAt && sec.expiresAt.getTime() <= now) continue;
    try {
      if (sec.ciphertext && sec.iv) {
        const val = await decrypt(
          sec.ciphertext,
          sec.iv,
          buildAad("wakeboxAgentSecret", `${machineId}:${sec.name}`, "value"),
        );
        if (val) out.push(val);
      } else if (sec.secretRefId) {
        const [orgSec] = await db
          .select()
          .from(wakeboxOrgSecrets)
          .where(and(eq(wakeboxOrgSecrets.id, sec.secretRefId), eq(wakeboxOrgSecrets.orgId, orgId)))
          .limit(1);
        if (orgSec) {
          const val = await decrypt(
            orgSec.ciphertext,
            orgSec.iv,
            buildAad("wakeboxOrgSecret", orgSec.id, "value"),
          );
          if (val) out.push(val);
        }
      }
    } catch {
      // Skip unreadable secret without blocking proxy request.
    }
  }
  return out;
}

export async function routeProxyRequest(
  request: Request,
  env: Env,
  ctx?: WaitUntil,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const noopWait: WaitUntil = ctx ?? { waitUntil: () => {} };

  // 1. LLM Credential Proxy
  const llmMatch = /^\/(anthropic|openai|google)(\/.*)$/.exec(path);
  if (llmMatch) {
    const provider = llmMatch[1] as ProviderFamily;
    const upstreamPath = llmMatch[2]!;
    let resolvedMachine: typeof wakeboxAgents.$inferSelect | null = null;

    return handleLlmProxyRequest(request, provider, upstreamPath, {
      signingKey: env.WAKEBOX_PROXY_SIGNING_KEY,
      resolveAgent: async (agentId, family) => {
        const [agent] = await db
          .select()
          .from(wakeboxAgents)
          .where(and(eq(wakeboxAgents.id, agentId), isNull(wakeboxAgents.deletedAt)))
          .limit(1);
        if (!agent) return null;
        resolvedMachine = agent;

        const keys = await db
          .select()
          .from(wakeboxProviderKeys)
          .where(
            and(
              eq(wakeboxProviderKeys.orgId, agent.orgId),
              eq(wakeboxProviderKeys.provider, family),
            ),
          )
          .orderBy(desc(wakeboxProviderKeys.isDefault), desc(wakeboxProviderKeys.createdAt));
        const keyRow =
          (agent.providerKeyId ? keys.find((k) => k.id === agent.providerKeyId) : undefined) ??
          keys[0];
        if (!keyRow) return null;
        const decryptedApiKey = await decrypt(
          keyRow.ciphertext,
          keyRow.iv,
          buildAad("wakeboxProviderKey", keyRow.id, "apiKey"),
        );
        const runtimeSecretValues = await loadMachineRuntimeSecretValues(agent.orgId, agent.id);
        return {
          agentId: agent.id,
          orgId: agent.orgId,
          activeWakeEpoch: agent.activeWakeEpoch,
          targetModel: agent.model,
          decryptedApiKey,
          runtimeSecretValues: [decryptedApiKey, ...runtimeSecretValues],
        };
      },
      reserveBudget: async (agentId, reservationId, reserveMicroUsd) => {
        const machine = resolvedMachine;
        if (!env.AGENT_CONTAINER || !machine) return { ok: true as const };
        const stub = env.AGENT_CONTAINER.get(
          env.AGENT_CONTAINER.idFromName(agentId),
        ) as unknown as {
          reserveBudget(input: {
            reservationId: string;
            caps: Record<string, number | undefined>;
            reserveMicroUsd: number;
            maxLlmCallsPerMinute?: number;
            maxToolErrorStreak?: number;
          }): Promise<
            | { readonly ok: true }
            | { readonly ok: false; readonly code: string; readonly detail: string }
          >;
        };
        return stub.reserveBudget({
          reservationId,
          caps: machine.budgetJson as Record<string, number | undefined>,
          reserveMicroUsd,
          ...(machine.budgetJson.maxLlmCallsPerMinute !== undefined
            ? { maxLlmCallsPerMinute: machine.budgetJson.maxLlmCallsPerMinute }
            : {}),
          ...(machine.budgetJson.maxToolErrorStreak !== undefined
            ? { maxToolErrorStreak: machine.budgetJson.maxToolErrorStreak }
            : {}),
        });
      },
      settleUsage: async (s) => {
        const settleTask = async () => {
          if (env.AGENT_CONTAINER) {
            const stub = env.AGENT_CONTAINER.get(
              env.AGENT_CONTAINER.idFromName(s.agentId),
            ) as unknown as {
              settleBudget(input: {
                reservationId: string;
                actualCostMicroUsd: number;
                cap24hMicroUsd?: number;
              }): Promise<unknown>;
            };
            await stub
              .settleBudget({
                reservationId: s.reservationId,
                actualCostMicroUsd: s.costMicroUsd,
                ...(resolvedMachine?.budgetJson.max24hMicroUsd !== undefined
                  ? { cap24hMicroUsd: resolvedMachine.budgetJson.max24hMicroUsd }
                  : {}),
              })
              .catch(() => {});
          }
          // Streaming SSE calls onComplete after routeProxyRequest returns, so always open a fresh DB scope.
          await withDb(env, noopWait, async () => {
            await db.insert(wakeboxLlmUsageLedger).values({
              id: newId("wbl"),
              orgId: s.orgId,
              agentId: s.agentId,
              provider: s.provider,
              model: s.model,
              pricingVersion: s.pricingVersion,
              inputTokens: s.usage.inputTokens,
              outputTokens: s.usage.outputTokens,
              cachedInputTokens: s.usage.cachedInputTokens ?? 0,
              cacheCreationTokens: s.usage.cacheCreationTokens ?? 0,
              reasoningTokens: s.usage.reasoningTokens ?? 0,
              costMicroUsd: s.costMicroUsd,
              latencyMs: s.latencyMs,
              statusCode: s.statusCode,
            });
          });
        };
        if (ctx) {
          ctx.waitUntil(settleTask());
        } else {
          await settleTask();
        }
      },
    });
  }

  // 2. Remote MCP Tool Proxy
  if (path === "/mcp") {
    return handleMcpProxyRequest(request, {
      signingKey: env.WAKEBOX_PROXY_SIGNING_KEY,
      resolveAgent: async (agentId) => {
        const [agent] = await db
          .select()
          .from(wakeboxAgents)
          .where(and(eq(wakeboxAgents.id, agentId), isNull(wakeboxAgents.deletedAt)))
          .limit(1);
        if (!agent) return null;
        const [tools, runtimeSecretValues] = await Promise.all([
          db
            .select()
            .from(wakeboxAgentTools)
            .where(
              and(eq(wakeboxAgentTools.agentId, agent.id), eq(wakeboxAgentTools.enabled, true)),
            ),
          loadMachineRuntimeSecretValues(agent.orgId, agent.id),
        ]);

        const resolvedTools = await Promise.all(
          tools.map(async (t) => {
            let signingSecret = env.WAKEBOX_PROXY_SIGNING_KEY;
            if (t.signingSecretCiphertext && t.signingSecretIv) {
              try {
                signingSecret = await decrypt(
                  t.signingSecretCiphertext,
                  t.signingSecretIv,
                  buildAad("wakeboxAgentTool", t.id, "signingSecret"),
                );
              } catch {
                // Fallback to platform key if legacy tool has no custom secret.
              }
            }
            let authHeader: { readonly name: string; readonly value: string } | undefined;
            if (
              t.webhookJson.auth &&
              t.webhookJson.auth.type !== "none" &&
              t.webhookJson.auth.secretRef
            ) {
              const [orgSec] = await db
                .select()
                .from(wakeboxOrgSecrets)
                .where(
                  and(
                    eq(wakeboxOrgSecrets.orgId, agent.orgId),
                    or(
                      eq(wakeboxOrgSecrets.id, t.webhookJson.auth.secretRef),
                      eq(wakeboxOrgSecrets.name, t.webhookJson.auth.secretRef),
                    ),
                  ),
                )
                .limit(1);
              if (orgSec) {
                const secretVal = await decrypt(
                  orgSec.ciphertext,
                  orgSec.iv,
                  buildAad("wakeboxOrgSecret", orgSec.id, "value"),
                );
                authHeader =
                  t.webhookJson.auth.type === "bearer"
                    ? { name: "Authorization", value: `Bearer ${secretVal}` }
                    : { name: t.webhookJson.auth.headerName ?? "Authorization", value: secretVal };
              }
            }
            return {
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchemaJson,
              webhookUrl: t.webhookJson.url,
              method: t.webhookJson.method,
              timeoutMs: t.webhookJson.timeoutMs,
              ...(authHeader ? { authHeader } : {}),
              signingSecret,
              maxCallsPerMinute: t.policyJson.maxCallsPerMinute,
              maxResponseBytes: t.policyJson.maxResponseBytes,
              requireApproval: t.policyJson.requireApproval,
            };
          }),
        );

        return {
          agentId: agent.id,
          orgId: agent.orgId,
          activeWakeEpoch: agent.activeWakeEpoch,
          webhookTools: resolvedTools,
          memoryEnabled: agent.memoryPolicyJson.enabled,
          allowAgentSelfSchedule: agent.schedulingPolicyJson.allowAgentSelfSchedule,
          minScheduleIntervalSeconds: agent.schedulingPolicyJson.minIntervalSeconds,
          runtimeSecretValues,
        };
      },
      checkToolRateLimit: async (agentId, toolName, limitPerMin) => {
        if (!env.AGENT_CONTAINER) return true;
        const stub = env.AGENT_CONTAINER.get(
          env.AGENT_CONTAINER.idFromName(agentId),
        ) as unknown as {
          checkToolRateLimit(name: string, maxCallsPerMinute: number): Promise<boolean>;
        };
        return stub.checkToolRateLimit(toolName, limitPerMin);
      },
      logToolCall: async (entry) => {
        await db
          .insert(wakeboxToolCallLogs)
          .values({
            id: newId("wbtc"),
            orgId: entry.orgId,
            agentId: entry.agentId,
            toolName: entry.toolName,
            toolKind: entry.toolKind,
            status: entry.status,
            httpStatus: entry.httpStatus ?? null,
            durationMs: entry.durationMs,
            errorMessage: entry.errorMessage ?? null,
          })
          .catch(() => {});
      },
      onMemoryTool: async (ctx, toolName, _args, masked) => {
        if (toolName === "memory_list" || toolName === "memory_search") {
          const rows = await db
            .select()
            .from(wakeboxMemories)
            .where(
              and(eq(wakeboxMemories.orgId, ctx.orgId), eq(wakeboxMemories.agentId, ctx.agentId)),
            )
            .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt))
            .limit(50);
          const q = typeof masked["query"] === "string" ? masked["query"].toLowerCase() : "";
          const filtered = q
            ? rows.filter(
                (r) =>
                  r.content.toLowerCase().includes(q) ||
                  (r.key ?? "").toLowerCase().includes(q) ||
                  r.namespace.toLowerCase().includes(q),
              )
            : rows;
          return { memories: filtered.slice(0, 20) };
        }
        if (toolName === "memory_get") {
          const idOrKey = String(masked["id_or_key"] ?? "");
          const [row] = await db
            .select()
            .from(wakeboxMemories)
            .where(
              and(
                eq(wakeboxMemories.orgId, ctx.orgId),
                eq(wakeboxMemories.agentId, ctx.agentId),
                or(eq(wakeboxMemories.id, idOrKey), eq(wakeboxMemories.key, idOrKey)),
              ),
            )
            .limit(1);
          return { memory: row ?? null };
        }
        if (toolName === "memory_add") {
          const key =
            typeof masked["key"] === "string" && masked["key"].trim() ? masked["key"].trim() : null;
          const namespace = String(masked["namespace"] ?? "default");
          const content = String(masked["content"] ?? "");
          if (key) {
            const [existing] = await db
              .select()
              .from(wakeboxMemories)
              .where(
                and(
                  eq(wakeboxMemories.orgId, ctx.orgId),
                  eq(wakeboxMemories.agentId, ctx.agentId),
                  eq(wakeboxMemories.namespace, namespace),
                  eq(wakeboxMemories.key, key),
                ),
              )
              .limit(1);
            if (existing) {
              if (existing.locked) return { error: "Memory is locked" };
              const [updated] = await db
                .update(wakeboxMemories)
                .set({ content, updatedAt: new Date() })
                .where(eq(wakeboxMemories.id, existing.id))
                .returning();
              return { memory: updated };
            }
          }
          const [row] = await db
            .insert(wakeboxMemories)
            .values({
              id: newId("wbmem"),
              orgId: ctx.orgId,
              scope: "machine",
              agentId: ctx.agentId,
              namespace,
              key,
              content,
              origin: "machine",
            })
            .returning();
          return { memory: row };
        }
        if (toolName === "memory_delete") {
          const idOrKey = String(masked["id_or_key"] ?? "");
          const [existing] = await db
            .select()
            .from(wakeboxMemories)
            .where(
              and(
                eq(wakeboxMemories.orgId, ctx.orgId),
                eq(wakeboxMemories.agentId, ctx.agentId),
                or(eq(wakeboxMemories.id, idOrKey), eq(wakeboxMemories.key, idOrKey)),
              ),
            )
            .limit(1);
          if (!existing) return { error: "Not found" };
          if (existing.locked) return { error: "Memory is locked" };
          await db.delete(wakeboxMemories).where(eq(wakeboxMemories.id, existing.id));
          return { ok: true };
        }
        return { ok: true };
      },
      onScheduleTool: async () => ({ ok: true }),
    });
  }

  // 3. Git Smart HTTP Credential Proxy
  const gitMatch = /^\/git\/([^/]+)\.git(\/.*)$/.exec(path);
  if (gitMatch) {
    const bindingId = gitMatch[1]!;
    const subPath = gitMatch[2]!;
    return handleGitProxyRequest(request, bindingId, subPath, {
      signingKey: env.WAKEBOX_PROXY_SIGNING_KEY,
      resolveBinding: async (id) => {
        const [binding] = await db
          .select()
          .from(wakeboxAgentRepoBindings)
          .where(eq(wakeboxAgentRepoBindings.id, id))
          .limit(1);
        if (!binding) return null;
        const [agent] = await db
          .select()
          .from(wakeboxAgents)
          .where(eq(wakeboxAgents.id, binding.agentId))
          .limit(1);
        const [conn] = await db
          .select()
          .from(wakeboxGitConnections)
          .where(eq(wakeboxGitConnections.id, binding.connectionId))
          .limit(1);
        if (!agent || !conn) return null;
        const upstreamToken = await mintUpstreamGitTokenForBinding({
          conn,
          repoName: binding.repoName,
          env,
        });
        if (!upstreamToken) return null;
        return {
          id: binding.id,
          agentId: binding.agentId,
          activeWakeEpoch: agent.activeWakeEpoch,
          provider: binding.provider,
          repoOwner: binding.repoOwner,
          repoName: binding.repoName,
          permissions: binding.permissions,
          allowedPushRefPrefix: binding.allowedPushRefPrefix,
          revoked: Boolean(binding.revokedAt || conn.revokedAt),
          upstreamOrigin: binding.provider === "github" ? "https://github.com" : env.OMBUD_ORIGIN,
          upstreamBearerToken: upstreamToken,
        };
      },
    });
  }

  // 4. Host-bound HTTP Header Secret Proxy
  const httpMatch = /^\/http\/([^/]+)(\/.*)$/.exec(path);
  if (httpMatch) {
    const alias = httpMatch[1]!;
    const subPath = httpMatch[2]!;
    return handleHttpHeaderProxyRequest(request, alias, subPath, {
      signingKey: env.WAKEBOX_PROXY_SIGNING_KEY,
      resolveAlias: async (agentId, name) => {
        const [agent] = await db
          .select()
          .from(wakeboxAgents)
          .where(eq(wakeboxAgents.id, agentId))
          .limit(1);
        const [sec] = await db
          .select()
          .from(wakeboxAgentSecrets)
          .where(
            and(
              eq(wakeboxAgentSecrets.agentId, agentId),
              eq(wakeboxAgentSecrets.name, name),
              eq(wakeboxAgentSecrets.target, "http_header"),
            ),
          )
          .limit(1);
        if (!agent || !sec || !sec.httpHostAllowlist) return null;
        if (sec.expiresAt && sec.expiresAt.getTime() <= Date.now()) return null;

        let value: string | null = null;
        if (sec.ciphertext && sec.iv) {
          value = await decrypt(
            sec.ciphertext,
            sec.iv,
            buildAad("wakeboxAgentSecret", `${agentId}:${name}`, "value"),
          );
        } else if (sec.secretRefId) {
          const [orgSec] = await db
            .select()
            .from(wakeboxOrgSecrets)
            .where(
              and(
                eq(wakeboxOrgSecrets.id, sec.secretRefId),
                eq(wakeboxOrgSecrets.orgId, agent.orgId),
              ),
            )
            .limit(1);
          if (orgSec) {
            value = await decrypt(
              orgSec.ciphertext,
              orgSec.iv,
              buildAad("wakeboxOrgSecret", orgSec.id, "value"),
            );
          }
        }
        if (!value) return null;

        return {
          agentId,
          activeWakeEpoch: agent.activeWakeEpoch,
          allowedHost: sec.httpHostAllowlist,
          headerName: sec.httpHeaderName ?? "Authorization",
          decryptedHeaderValue: value,
        };
      },
    });
  }

  return Response.json({ error: "Not found" }, { status: 404 });
}
