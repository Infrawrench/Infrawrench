/**
 * Host router for `proxy.waitbox.io`:
 *  - `/anthropic/v1/*`, `/openai/v1/*`, `/google/v1beta/*` -> LLM Credential Proxy (sentence-buffered SSE)
 *  - `/mcp` -> Remote MCP Tool Proxy (webhooks, memories, schedules)
 *  - `/git/:bindingId.git/*` -> Git Smart HTTP Credential Proxy
 *  - `/http/:alias/*` -> Host-bound HTTP Header Proxy
 */
import { and, eq, isNull } from "drizzle-orm";
import { buildAad, decrypt } from "@infrawrench/server-core/encryption";
import {
  waitboxAgentRepoBindings,
  waitboxAgents,
  waitboxAgentSecrets,
  waitboxAgentTools,
  waitboxGitConnections,
  waitboxLlmUsageLedger,
  waitboxMemories,
  waitboxProviderKeys,
} from "@infrawrench/server-core/db/waitbox-schema";
import type { ProviderFamily } from "@infrawrench/waitbox-core";
import { db, newId } from "../db/client";
import type { Env } from "../env";
import { handleGitProxyRequest } from "./git-proxy";
import { handleHttpHeaderProxyRequest } from "./http-proxy";
import { handleLlmProxyRequest } from "./llm-proxy";
import { handleMcpProxyRequest } from "./mcp-proxy";

export async function routeProxyRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  // 1. LLM Credential Proxy
  const llmMatch = /^\/(anthropic|openai|google)(\/.*)$/.exec(path);
  if (llmMatch) {
    const provider = llmMatch[1] as ProviderFamily;
    const upstreamPath = llmMatch[2]!;
    return handleLlmProxyRequest(request, provider, upstreamPath, {
      signingKey: env.WAITBOX_PROXY_SIGNING_KEY,
      resolveAgent: async (agentId, family) => {
        const [agent] = await db
          .select()
          .from(waitboxAgents)
          .where(and(eq(waitboxAgents.id, agentId), isNull(waitboxAgents.deletedAt)))
          .limit(1);
        if (!agent) return null;
        const [keyRow] = await db
          .select()
          .from(waitboxProviderKeys)
          .where(
            and(
              eq(waitboxProviderKeys.orgId, agent.orgId),
              eq(waitboxProviderKeys.provider, family),
            ),
          )
          .limit(1);
        if (!keyRow) return null;
        const decryptedApiKey = await decrypt(
          keyRow.ciphertext,
          keyRow.iv,
          buildAad("waitboxProviderKey", keyRow.id, "apiKey"),
        );
        return {
          agentId: agent.id,
          orgId: agent.orgId,
          activeWakeEpoch: agent.activeWakeEpoch,
          targetModel: agent.model,
          decryptedApiKey,
          runtimeSecretValues: [],
        };
      },
      reserveBudget: async () => ({ ok: true as const }),
      settleUsage: async (s) => {
        await db.insert(waitboxLlmUsageLedger).values({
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
      },
    });
  }

  // 2. Remote MCP Tool Proxy
  if (path === "/mcp") {
    return handleMcpProxyRequest(request, {
      signingKey: env.WAITBOX_PROXY_SIGNING_KEY,
      resolveAgent: async (agentId) => {
        const [agent] = await db
          .select()
          .from(waitboxAgents)
          .where(and(eq(waitboxAgents.id, agentId), isNull(waitboxAgents.deletedAt)))
          .limit(1);
        if (!agent) return null;
        const tools = await db
          .select()
          .from(waitboxAgentTools)
          .where(and(eq(waitboxAgentTools.agentId, agent.id), eq(waitboxAgentTools.enabled, true)));
        return {
          agentId: agent.id,
          orgId: agent.orgId,
          activeWakeEpoch: agent.activeWakeEpoch,
          webhookTools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchemaJson,
            webhookUrl: t.webhookJson.url,
            method: t.webhookJson.method,
            timeoutMs: t.webhookJson.timeoutMs,
            signingSecret: env.WAITBOX_PROXY_SIGNING_KEY,
            maxCallsPerMinute: t.policyJson.maxCallsPerMinute,
            maxResponseBytes: t.policyJson.maxResponseBytes,
            requireApproval: t.policyJson.requireApproval,
          })),
          memoryEnabled: agent.memoryPolicyJson.enabled,
          allowAgentSelfSchedule: agent.schedulingPolicyJson.allowAgentSelfSchedule,
          minScheduleIntervalSeconds: agent.schedulingPolicyJson.minIntervalSeconds,
          runtimeSecretValues: [],
        };
      },
      checkToolRateLimit: async () => true,
      onMemoryTool: async (ctx, toolName, _args, masked) => {
        if (toolName === "memory_list" || toolName === "memory_search") {
          const rows = await db
            .select()
            .from(waitboxMemories)
            .where(
              and(eq(waitboxMemories.orgId, ctx.orgId), eq(waitboxMemories.agentId, ctx.agentId)),
            )
            .limit(20);
          return { memories: rows };
        }
        if (toolName === "memory_add") {
          const [row] = await db
            .insert(waitboxMemories)
            .values({
              id: newId("wbmem"),
              orgId: ctx.orgId,
              scope: "agent",
              agentId: ctx.agentId,
              namespace: String(masked["namespace"] ?? "default"),
              key: typeof masked["key"] === "string" ? masked["key"] : null,
              content: String(masked["content"] ?? ""),
              origin: "agent",
            })
            .returning();
          return { memory: row };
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
      signingKey: env.WAITBOX_PROXY_SIGNING_KEY,
      resolveBinding: async (id) => {
        const [binding] = await db
          .select()
          .from(waitboxAgentRepoBindings)
          .where(eq(waitboxAgentRepoBindings.id, id))
          .limit(1);
        if (!binding) return null;
        const [agent] = await db
          .select()
          .from(waitboxAgents)
          .where(eq(waitboxAgents.id, binding.agentId))
          .limit(1);
        const [conn] = await db
          .select()
          .from(waitboxGitConnections)
          .where(eq(waitboxGitConnections.id, binding.connectionId))
          .limit(1);
        if (!agent || !conn) return null;
        const token = await decrypt(
          conn.tokensCiphertext,
          conn.tokensIv,
          buildAad("waitboxGitConnection", conn.id, "tokens"),
        );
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
          upstreamBearerToken: token,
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
      signingKey: env.WAITBOX_PROXY_SIGNING_KEY,
      resolveAlias: async (agentId, name) => {
        const [agent] = await db
          .select()
          .from(waitboxAgents)
          .where(eq(waitboxAgents.id, agentId))
          .limit(1);
        const [sec] = await db
          .select()
          .from(waitboxAgentSecrets)
          .where(
            and(
              eq(waitboxAgentSecrets.agentId, agentId),
              eq(waitboxAgentSecrets.name, name),
              eq(waitboxAgentSecrets.target, "http_header"),
            ),
          )
          .limit(1);
        if (!agent || !sec || !sec.ciphertext || !sec.iv || !sec.httpHostAllowlist) return null;
        const value = await decrypt(
          sec.ciphertext,
          sec.iv,
          buildAad("waitboxAgentSecret", `${agentId}:${name}`, "value"),
        );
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
