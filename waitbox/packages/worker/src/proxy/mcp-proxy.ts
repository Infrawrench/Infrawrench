/**
 * `proxy.waitbox.io/mcp` Remote MCP Server.
 *
 * Exposes to OpenCode (authenticated strictly by wake-epoch `PROXY_TOKEN`):
 *  1. Customer webhook tools (JSON Schema argument validation, per-tool rate
 *     limiting, SSRF egress guard with redirects disabled, HMAC-SHA256 signing,
 *     response size/timeout bounds, secret masking, audit logging)
 *  2. Built-in `memory_*` tools (`memory_get`, `memory_search`, `memory_list`,
 *     `memory_add`, `memory_edit`, `memory_append`, `memory_delete`) obeying
 *     `memoryPolicy` scopes, `locked` protection, and secret redaction
 *  3. Built-in `schedule_*` tools (`schedule_create`, `schedule_list`,
 *     `schedule_update`, `schedule_pause`, `schedule_delete`) obeying
 *     `schedulingPolicy` (`allowAgentSelfSchedule`, `maxSchedules`,
 *     `minIntervalSeconds`, `locked`)
 */
import {
  createSecretMasker,
  validateCronSchedule,
  validatePublicHttpsUrl,
  validateToolArguments,
  verifyProxyToken,
} from "@infrawrench/waitbox-core";

export interface McpWebhookToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly webhookUrl: string;
  readonly method: "POST" | "PUT";
  readonly timeoutMs: number;
  readonly authHeader?: { readonly name: string; readonly value: string };
  readonly signingSecret: string;
  readonly maxCallsPerMinute: number;
  readonly maxResponseBytes: number;
  readonly requireApproval: boolean;
}

export interface McpAgentRuntimeContext {
  readonly agentId: string;
  readonly orgId: string;
  readonly runId?: string;
  readonly activeWakeEpoch: number;
  readonly webhookTools: ReadonlyArray<McpWebhookToolDef>;
  readonly memoryEnabled: boolean;
  readonly allowAgentSelfSchedule: boolean;
  readonly minScheduleIntervalSeconds: number;
  readonly runtimeSecretValues: ReadonlyArray<string>;
}

export interface McpProxyDeps {
  readonly signingKey: string;
  readonly resolveAgent: (agentId: string) => Promise<McpAgentRuntimeContext | null>;
  readonly checkToolRateLimit: (
    agentId: string,
    toolName: string,
    limitPerMin: number,
  ) => Promise<boolean>;
  readonly onMemoryTool: (
    ctx: McpAgentRuntimeContext,
    toolName: string,
    args: Record<string, unknown>,
    maskedArgs: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly onScheduleTool: (
    ctx: McpAgentRuntimeContext,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly logToolCall?: (entry: {
    readonly orgId: string;
    readonly agentId: string;
    readonly toolName: string;
    readonly toolKind: "webhook" | "memory" | "schedule";
    readonly status: "succeeded" | "failed" | "rate_limited" | "blocked_ssrf" | "awaiting_approval";
    readonly httpStatus?: number;
    readonly durationMs: number;
    readonly errorMessage?: string;
  }) => Promise<void>;
  readonly fetcher?: typeof fetch;
}

const BUILTIN_MEMORY_TOOLS = [
  {
    name: "memory_get",
    description: "Fetch a centralized Waitbox memory by ID or stable key.",
    inputSchema: {
      type: "object",
      required: ["id_or_key"],
      properties: {
        id_or_key: { type: "string" },
        scope: { type: "string", enum: ["agent", "end_user", "org"] },
      },
    },
  },
  {
    name: "memory_search",
    description: "Hybrid full-text and semantic search across centralized memories.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        scope: { type: "string", enum: ["agent", "end_user", "org"] },
        namespace: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "memory_list",
    description: "Browse available centralized memories and keys.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["agent", "end_user", "org"] },
        namespace: { type: "string" },
        pinned: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "memory_add",
    description: "Store a new centralized memory (or upsert by key). Never store secrets.",
    inputSchema: {
      type: "object",
      required: ["content"],
      properties: {
        content: { type: "string" },
        key: { type: "string" },
        scope: { type: "string", enum: ["agent", "end_user", "org"] },
        namespace: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        pinned: { type: "boolean" },
        ttl_seconds: { type: "integer", minimum: 60 },
      },
    },
  },
  {
    name: "memory_edit",
    description: "Update an existing unlocked centralized memory in place.",
    inputSchema: {
      type: "object",
      required: ["id_or_key"],
      properties: {
        id_or_key: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        pinned: { type: "boolean" },
        namespace: { type: "string" },
      },
    },
  },
  {
    name: "memory_append",
    description: "Append a note or fact to an existing unlocked centralized memory.",
    inputSchema: {
      type: "object",
      required: ["id_or_key", "text"],
      properties: {
        id_or_key: { type: "string" },
        text: { type: "string" },
      },
    },
  },
  {
    name: "memory_delete",
    description: "Delete an outdated unlocked centralized memory.",
    inputSchema: {
      type: "object",
      required: ["id_or_key"],
      properties: { id_or_key: { type: "string" } },
    },
  },
] as const;

const BUILTIN_SCHEDULE_TOOLS = [
  {
    name: "schedule_create",
    description: "Create a timezone-aware cron schedule or one-shot timer backed by DO Alarms.",
    inputSchema: {
      type: "object",
      required: ["name", "kind", "prompt"],
      properties: {
        name: { type: "string" },
        kind: { type: "string", enum: ["cron", "once"] },
        cronExpression: { type: "string" },
        timezone: { type: "string" },
        runAt: { type: "string" },
        delaySeconds: { type: "integer", minimum: 60 },
        prompt: { type: "string" },
      },
    },
  },
  {
    name: "schedule_list",
    description: "List active schedules for this agent.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "schedule_update",
    description: "Update an unlocked agent-created schedule.",
    inputSchema: {
      type: "object",
      required: ["schedule_id"],
      properties: {
        schedule_id: { type: "string" },
        cronExpression: { type: "string" },
        prompt: { type: "string" },
      },
    },
  },
  {
    name: "schedule_pause",
    description: "Pause an unlocked schedule.",
    inputSchema: {
      type: "object",
      required: ["schedule_id"],
      properties: { schedule_id: { type: "string" } },
    },
  },
  {
    name: "schedule_delete",
    description: "Delete an unlocked schedule.",
    inputSchema: {
      type: "object",
      required: ["schedule_id"],
      properties: { schedule_id: { type: "string" } },
    },
  },
] as const;

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function maskObjectValues(
  obj: Record<string, unknown>,
  masker: ReturnType<typeof createSecretMasker>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") out[k] = masker.mask(v);
    else if (Array.isArray(v))
      out[k] = v.map((item) => (typeof item === "string" ? masker.mask(item) : item));
    else out[k] = v;
  }
  return out;
}

export async function handleMcpProxyRequest(
  request: Request,
  deps: McpProxyDeps,
): Promise<Response> {
  const auth = request.headers.get("authorization");
  const token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token) {
    return Response.json({ error: "Missing PROXY_TOKEN" }, { status: 401 });
  }
  const verified = await verifyProxyToken(token, deps.signingKey);
  if (!verified.valid) {
    return Response.json({ error: verified.reason }, { status: 401 });
  }

  const ctx = await deps.resolveAgent(verified.claims.agentId);
  if (!ctx || ctx.activeWakeEpoch !== verified.claims.wakeEpoch) {
    return Response.json({ error: "Unauthorized wake epoch" }, { status: 401 });
  }

  const rpc = (await request.json().catch(() => null)) as {
    readonly jsonrpc?: string;
    readonly id?: unknown;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
  } | null;

  if (!rpc || typeof rpc.method !== "string") {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { status: 400 },
    );
  }

  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id ?? null, result });
  const rpcError = (code: number, message: string) =>
    Response.json({ jsonrpc: "2.0", id: rpc.id ?? null, error: { code, message } });

  if (rpc.method === "initialize") {
    return reply({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "waitbox-mcp", version: "0.1.0" },
      capabilities: { tools: { listChanged: true } },
    });
  }

  if (rpc.method === "tools/list") {
    const tools = [
      ...ctx.webhookTools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
      ...(ctx.memoryEnabled ? BUILTIN_MEMORY_TOOLS : []),
      ...(ctx.allowAgentSelfSchedule ? BUILTIN_SCHEDULE_TOOLS : []),
    ];
    return reply({ tools });
  }

  if (rpc.method === "tools/call") {
    const startedAt = Date.now();
    const name = String(rpc.params?.["name"] ?? "");
    const rawArgs = (rpc.params?.["arguments"] ?? {}) as Record<string, unknown>;
    const masker = createSecretMasker(ctx.runtimeSecretValues);

    // 1. Built-in memory_* tools
    if (name.startsWith("memory_")) {
      if (!ctx.memoryEnabled)
        return rpcError(-32601, "Centralized memories are disabled for this agent");
      const def = BUILTIN_MEMORY_TOOLS.find((t) => t.name === name);
      if (!def) return rpcError(-32601, `Unknown memory tool: ${name}`);
      const check = validateToolArguments(
        rawArgs,
        def.inputSchema as unknown as Record<string, unknown>,
      );
      if (!check.valid)
        return rpcError(-32602, `Invalid arguments: ${JSON.stringify(check.issues)}`);
      const maskedArgs = maskObjectValues(rawArgs, masker);
      try {
        const result = await deps.onMemoryTool(ctx, name, rawArgs, maskedArgs);
        await deps.logToolCall?.({
          orgId: ctx.orgId,
          agentId: ctx.agentId,
          toolName: name,
          toolKind: "memory",
          status: "succeeded",
          durationMs: Date.now() - startedAt,
        });
        return reply({
          content: [{ type: "text", text: masker.mask(JSON.stringify(result)) }],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Memory operation failed";
        return rpcError(-32000, masker.mask(msg));
      }
    }

    // 2. Built-in schedule_* tools
    if (name.startsWith("schedule_")) {
      if (!ctx.allowAgentSelfSchedule) {
        return rpcError(-32601, "Agent self-scheduling is disabled by schedulingPolicy");
      }
      const def = BUILTIN_SCHEDULE_TOOLS.find((t) => t.name === name);
      if (!def) return rpcError(-32601, `Unknown schedule tool: ${name}`);
      const check = validateToolArguments(
        rawArgs,
        def.inputSchema as unknown as Record<string, unknown>,
      );
      if (!check.valid)
        return rpcError(-32602, `Invalid arguments: ${JSON.stringify(check.issues)}`);
      if (name === "schedule_create" && rawArgs["kind"] === "cron") {
        const cronCheck = validateCronSchedule({
          expression: String(rawArgs["cronExpression"] ?? ""),
          timezone: typeof rawArgs["timezone"] === "string" ? rawArgs["timezone"] : "UTC",
          minIntervalSeconds: ctx.minScheduleIntervalSeconds,
        });
        if (!cronCheck.ok) return rpcError(-32602, cronCheck.error);
      }
      try {
        const result = await deps.onScheduleTool(ctx, name, rawArgs);
        await deps.logToolCall?.({
          orgId: ctx.orgId,
          agentId: ctx.agentId,
          toolName: name,
          toolKind: "schedule",
          status: "succeeded",
          durationMs: Date.now() - startedAt,
        });
        return reply({ content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch (err) {
        return rpcError(-32000, err instanceof Error ? err.message : "Schedule operation failed");
      }
    }

    // 3. Customer webhook tools
    const tool = ctx.webhookTools.find((t) => t.name === name);
    if (!tool) return rpcError(-32601, `Unknown tool: ${name}`);

    const validation = validateToolArguments(rawArgs, tool.inputSchema);
    if (!validation.valid) {
      return rpcError(-32602, `Invalid arguments: ${JSON.stringify(validation.issues)}`);
    }

    if (tool.requireApproval) {
      await deps.logToolCall?.({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        toolName: tool.name,
        toolKind: "webhook",
        status: "awaiting_approval",
        durationMs: Date.now() - startedAt,
      });
      return reply({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "awaiting_approval",
              tool: tool.name,
              message: "Tool requires human approval before execution.",
            }),
          },
        ],
      });
    }

    const allowedRate = await deps.checkToolRateLimit(
      ctx.agentId,
      tool.name,
      tool.maxCallsPerMinute,
    );
    if (!allowedRate) {
      await deps.logToolCall?.({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        toolName: tool.name,
        toolKind: "webhook",
        status: "rate_limited",
        durationMs: Date.now() - startedAt,
      });
      return rpcError(-32029, `Tool "${tool.name}" exceeded ${tool.maxCallsPerMinute} calls/min`);
    }

    const ssrf = validatePublicHttpsUrl(tool.webhookUrl);
    if (!ssrf.ok) {
      await deps.logToolCall?.({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        toolName: tool.name,
        toolKind: "webhook",
        status: "blocked_ssrf",
        durationMs: Date.now() - startedAt,
        errorMessage: ssrf.reason,
      });
      return rpcError(-32003, `Webhook URL blocked by SSRF guard: ${ssrf.reason}`);
    }

    const timestamp = String(Math.floor(Date.now() / 1000));
    const bodyText = JSON.stringify({
      tool: tool.name,
      agentId: ctx.agentId,
      runId: ctx.runId ?? null,
      arguments: rawArgs,
    });
    const signature = await hmacSha256Hex(tool.signingSecret, `${timestamp}.${bodyText}`);

    const headers = new Headers({
      "content-type": "application/json",
      "x-waitbox-signature": `t=${timestamp},v1=${signature}`,
      "x-waitbox-agent-id": ctx.agentId,
      "x-waitbox-run-id": ctx.runId ?? "",
      "x-waitbox-timestamp": timestamp,
    });
    if (tool.authHeader) {
      headers.set(tool.authHeader.name, tool.authHeader.value);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(tool.timeoutMs, 30_000));
    try {
      const fetcher = deps.fetcher ?? fetch;
      const res = await fetcher(ssrf.url.toString(), {
        method: tool.method,
        headers,
        body: bodyText,
        redirect: "error",
        signal: controller.signal,
      });
      const rawResponse = await res.text();
      const bounded = rawResponse.slice(0, tool.maxResponseBytes);
      const masked = masker.mask(bounded);

      await deps.logToolCall?.({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        toolName: tool.name,
        toolKind: "webhook",
        status: res.ok ? "succeeded" : "failed",
        httpStatus: res.status,
        durationMs: Date.now() - startedAt,
      });

      return reply({
        isError: !res.ok,
        content: [{ type: "text", text: masked }],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Webhook call failed";
      await deps.logToolCall?.({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        toolName: tool.name,
        toolKind: "webhook",
        status: "failed",
        durationMs: Date.now() - startedAt,
        errorMessage: masker.mask(msg),
      });
      return rpcError(-32000, masker.mask(msg));
    } finally {
      clearTimeout(timer);
    }
  }

  return rpcError(-32601, `Method not found: ${rpc.method}`);
}
