/**
 * Live Wakebox machine turn execution loop:
 *  - Resolves the org's encrypted BYOK provider key (Anthropic, OpenAI, Google)
 *  - Loads full multi-turn thread history (`promptFull ?? promptPreview`),
 *    thread model/prompt overrides, and multi-scope centralized memories
 *  - Enforces atomic budget caps via `AgentContainerDO` and honors run cancellation
 *  - Executes real container tools (`bash`, `read_file`, `write_file`, `edit_file`,
 *    `webfetch`), memory tools (`memory_list`, `memory_add`), and customer webhook tools
 *  - Masks provider keys & runtime secrets from outputs
 *  - Settles token usage into `wakebox_llm_usage_ledger`, updates monthly
 *    `periodAwakeSeconds` with the 30h compute down-ramp, and emits B2B2C
 *    customer Stripe Billing Meter events
 */
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { buildAad, decrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRuns,
  wakeboxAgents,
  wakeboxAgentSecrets,
  wakeboxAgentTools,
  wakeboxLlmUsageLedger,
  wakeboxMemories,
  wakeboxOrgSecrets,
  wakeboxProviderKeys,
  wakeboxStripeIntegrations,
  wakeboxStripeMeterOutbox,
  wakeboxStripeMeterRules,
  wakeboxThreads,
  wakeboxToolCallLogs,
} from "@infrawrench/server-core/db/wakebox-schema";
import {
  buildMemorySystemPromptBlock,
  buildStripeMeterPayload,
  computeAwakeCostMicroUsd,
  computeLlmCostMicroUsd,
  createSecretMasker,
  estimatePreflightCostMicroUsd,
  parseModelSpec,
  PRICING_VERSION,
  stripeMeterIdentifier,
  validatePublicHttpsUrl,
  type InstanceTier,
  type ProviderFamily,
} from "@infrawrench/wakebox-core";
import { recordAndReportPlatformUsage } from "../billing/platform-stripe";
import { db, newId } from "../db/client";
import type { Env } from "../env";

const MAX_TOOL_STEPS = 8;

interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface TurnTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

const CONTAINER_TOOLS: readonly TurnTool[] = [
  {
    name: "bash",
    description: "Run a shell command inside the machine container in /workspace.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute" },
      },
      required: ["command"],
    },
  },
  {
    name: "write_file",
    description: "Write UTF-8 text content to a file inside /workspace (creates parent dirs).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or absolute path under /workspace" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "read_file",
    description: "Read a file inside /workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or absolute path under /workspace" },
      },
      required: ["path"],
    },
  },
  {
    name: "edit_file",
    description: "Replace an exact string occurrence inside a file in /workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path under /workspace" },
        old_text: { type: "string", description: "Exact text to replace" },
        new_text: { type: "string", description: "Replacement text" },
      },
      required: ["path", "old_text", "new_text"],
    },
  },
  {
    name: "webfetch",
    description: "Fetch a public HTTPS URL (SSRF-guarded, max 32 KiB text response).",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public https:// URL to fetch" },
      },
      required: ["url"],
    },
  },
];

const MEMORY_TOOLS: readonly TurnTool[] = [
  {
    name: "memory_list",
    description: "List centralized memories visible to this machine.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "memory_add",
    description: "Persist a durable fact in centralized machine memory (never store secrets).",
    parameters: {
      type: "object",
      properties: {
        key: { type: "string", description: "Optional stable key for idempotent upsert" },
        content: { type: "string", description: "Memory fact to persist" },
        pinned: { type: "boolean", description: "Pin into system prompt" },
      },
      required: ["content"],
    },
  },
];

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function safeParseJson<T>(res: Response): Promise<T | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function runContainerTool(
  env: Env,
  machineId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (toolName === "webfetch") {
    const rawUrl = typeof args["url"] === "string" ? args["url"].trim() : "";
    const guard = validatePublicHttpsUrl(rawUrl);
    if (!guard.ok) return `Error: ${guard.reason}`;
    try {
      const res = await fetch(guard.url.toString(), {
        headers: { accept: "text/plain, text/html, application/json;q=0.9" },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      return `status: ${res.status}\n${text.slice(0, 32_768)}`;
    } catch (err) {
      return `Error fetching URL: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  if (!env.AGENT_CONTAINER) return "Error: container runtime not configured";
  const stub = env.AGENT_CONTAINER.get(env.AGENT_CONTAINER.idFromName(machineId)) as unknown as {
    execCommand(command: string, cwd?: string): Promise<ExecResult>;
  };

  let cmd: string;
  if (toolName === "bash") {
    const command = typeof args["command"] === "string" ? args["command"] : "";
    if (!command.trim()) return "Error: command is required";
    cmd = command;
  } else if (toolName === "write_file") {
    const path = typeof args["path"] === "string" ? args["path"].trim() : "";
    const content = typeof args["content"] === "string" ? args["content"] : "";
    if (!path) return "Error: path is required";
    const b64 = toBase64(content);
    cmd = `mkdir -p "$(dirname ${shellEscape(path)})" && printf '%s' ${shellEscape(b64)} | base64 -d > ${shellEscape(path)} && ls -la ${shellEscape(path)}`;
  } else if (toolName === "read_file") {
    const path = typeof args["path"] === "string" ? args["path"].trim() : "";
    if (!path) return "Error: path is required";
    cmd = `cat ${shellEscape(path)}`;
  } else if (toolName === "edit_file") {
    const path = typeof args["path"] === "string" ? args["path"].trim() : "";
    const oldText = typeof args["old_text"] === "string" ? args["old_text"] : "";
    const newText = typeof args["new_text"] === "string" ? args["new_text"] : "";
    if (!path || !oldText) return "Error: path and old_text are required";
    const readRes = await stub.execCommand(`cat ${shellEscape(path)}`, "/workspace");
    if (readRes.exitCode !== 0) return `Error reading ${path}: ${readRes.stderr}`;
    if (!readRes.stdout.includes(oldText)) return `Error: old_text not found in ${path}`;
    const replaced = readRes.stdout.replace(oldText, newText);
    const b64 = toBase64(replaced);
    cmd = `printf '%s' ${shellEscape(b64)} | base64 -d > ${shellEscape(path)} && echo "updated ${path}"`;
  } else {
    return `Error: unknown tool ${toolName}`;
  }

  try {
    const res = await stub.execCommand(cmd, "/workspace");
    const parts = [`exit_code: ${res.exitCode}`];
    if (res.stdout) parts.push(`stdout:\n${res.stdout}`);
    if (res.stderr) parts.push(`stderr:\n${res.stderr}`);
    return parts.join("\n").slice(0, 16_000);
  } catch (err) {
    return `Error executing ${toolName}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function resolveProviderApiKey(
  orgId: string,
  provider: ProviderFamily,
  preferredKeyId: string | null,
): Promise<string | null> {
  const keys = await db
    .select()
    .from(wakeboxProviderKeys)
    .where(and(eq(wakeboxProviderKeys.orgId, orgId), eq(wakeboxProviderKeys.provider, provider)))
    .orderBy(desc(wakeboxProviderKeys.isDefault), desc(wakeboxProviderKeys.createdAt));

  const picked =
    (preferredKeyId ? keys.find((k) => k.id === preferredKeyId) : undefined) ?? keys[0];
  if (!picked) return null;
  return decrypt(picked.ciphertext, picked.iv, buildAad("wakeboxProviderKey", picked.id, "apiKey"));
}

async function loadMachineSecretsForMasking(orgId: string, machineId: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(wakeboxAgentSecrets)
    .where(eq(wakeboxAgentSecrets.agentId, machineId));
  const out: string[] = [];
  for (const s of rows) {
    try {
      if (s.ciphertext && s.iv) {
        out.push(
          await decrypt(
            s.ciphertext,
            s.iv,
            buildAad("wakeboxAgentSecret", `${machineId}:${s.name}`, "value"),
          ),
        );
      } else if (s.secretRefId) {
        const [orgSec] = await db
          .select()
          .from(wakeboxOrgSecrets)
          .where(and(eq(wakeboxOrgSecrets.id, s.secretRefId), eq(wakeboxOrgSecrets.orgId, orgId)))
          .limit(1);
        if (orgSec) {
          out.push(
            await decrypt(
              orgSec.ciphertext,
              orgSec.iv,
              buildAad("wakeboxOrgSecret", orgSec.id, "value"),
            ),
          );
        }
      }
    } catch {
      // Skip unreadable secret.
    }
  }
  return out;
}

interface TurnTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheCreationTokens: number;
  reasoningTokens: number;
  toolCallsCount: number;
  outputText: string;
  cancelled: boolean;
}

interface ProviderLoopParams {
  readonly apiKey: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly history: ReadonlyArray<{
    readonly role: "user" | "assistant";
    readonly content: string;
  }>;
  readonly prompt: string;
  readonly tools: readonly TurnTool[];
  readonly execTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  readonly onProgress: (text: string, toolCalls: number) => Promise<boolean>;
}

async function runAnthropicLoop(params: ProviderLoopParams): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
    cancelled: false,
  };

  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [
    ...params.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: params.prompt },
  ];

  const anthropicTools = params.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": params.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 4096,
        system: params.systemPrompt,
        messages,
        ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
      }),
    });
    const json = await safeParseJson<{
      readonly error?: { readonly message?: string };
      readonly content?: ReadonlyArray<{
        readonly type: string;
        readonly text?: string;
        readonly id?: string;
        readonly name?: string;
        readonly input?: Record<string, unknown>;
      }>;
      readonly usage?: {
        readonly input_tokens?: number;
        readonly output_tokens?: number;
        readonly cache_read_input_tokens?: number;
        readonly cache_creation_input_tokens?: number;
      };
      readonly stop_reason?: string;
    }>(res);
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `Anthropic API error (${res.status})`);
    }
    if (!json) throw new Error("Anthropic returned an empty or non-JSON response");

    totals.inputTokens += json.usage?.input_tokens ?? 0;
    totals.outputTokens += json.usage?.output_tokens ?? 0;
    totals.cachedTokens += json.usage?.cache_read_input_tokens ?? 0;
    totals.cacheCreationTokens += json.usage?.cache_creation_input_tokens ?? 0;

    const blocks = json.content ?? [];
    const textParts = blocks
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string);
    if (textParts.length > 0) {
      totals.outputText = totals.outputText
        ? `${totals.outputText}\n\n${textParts.join("\n")}`
        : textParts.join("\n");
    }

    const toolUses = blocks.filter((b) => b.type === "tool_use" && b.id && b.name);
    if (toolUses.length === 0 || json.stop_reason !== "tool_use") {
      break;
    }

    messages.push({ role: "assistant", content: blocks });
    const toolResults: Array<{ type: "tool_result"; tool_use_id: string; content: string }> = [];
    for (const tu of toolUses) {
      totals.toolCallsCount += 1;
      const shouldContinue = await params.onProgress(totals.outputText, totals.toolCallsCount);
      if (!shouldContinue) {
        totals.cancelled = true;
        return totals;
      }
      const output = await params.execTool(tu.name!, tu.input ?? {});
      toolResults.push({ type: "tool_result", tool_use_id: tu.id!, content: output });
    }
    messages.push({ role: "user", content: toolResults });
  }

  return totals;
}

async function runOpenAiLoop(params: ProviderLoopParams): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
    cancelled: false,
  };

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: params.systemPrompt },
    ...params.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: params.prompt },
  ];

  const openAiTools = params.tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${params.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: params.model,
        messages,
        ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
      }),
    });
    const json = await safeParseJson<{
      readonly error?: { readonly message?: string };
      readonly choices?: ReadonlyArray<{
        readonly message?: {
          readonly role?: string;
          readonly content?: string | null;
          readonly tool_calls?: ReadonlyArray<{
            readonly id: string;
            readonly function: { readonly name: string; readonly arguments: string };
          }>;
        };
      }>;
      readonly usage?: {
        readonly prompt_tokens?: number;
        readonly completion_tokens?: number;
        readonly prompt_tokens_details?: { readonly cached_tokens?: number };
        readonly completion_tokens_details?: { readonly reasoning_tokens?: number };
      };
    }>(res);
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `OpenAI API error (${res.status})`);
    }
    if (!json) throw new Error("OpenAI returned an empty or non-JSON response");

    totals.inputTokens += json.usage?.prompt_tokens ?? 0;
    totals.outputTokens += json.usage?.completion_tokens ?? 0;
    totals.cachedTokens += json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    totals.reasoningTokens += json.usage?.completion_tokens_details?.reasoning_tokens ?? 0;

    const msg = json.choices?.[0]?.message;
    if (msg?.content) {
      totals.outputText = totals.outputText
        ? `${totals.outputText}\n\n${msg.content}`
        : msg.content;
    }

    const calls = msg?.tool_calls ?? [];
    if (calls.length === 0) break;

    messages.push({
      role: "assistant",
      content: msg?.content ?? null,
      tool_calls: calls,
    });
    for (const tc of calls) {
      totals.toolCallsCount += 1;
      const shouldContinue = await params.onProgress(totals.outputText, totals.toolCallsCount);
      if (!shouldContinue) {
        totals.cancelled = true;
        return totals;
      }
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      const output = await params.execTool(tc.function.name, parsedArgs);
      messages.push({ role: "tool", tool_call_id: tc.id, content: output });
    }
  }

  return totals;
}

async function runGoogleLoop(params: ProviderLoopParams): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
    cancelled: false,
  };

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [
    ...params.history.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    })),
    { role: "user", parts: [{ text: params.prompt }] },
  ];

  const geminiTools =
    params.tools.length > 0
      ? [
          {
            functionDeclarations: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          },
        ]
      : undefined;

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents,
        ...(geminiTools ? { tools: geminiTools } : {}),
      }),
    });
    const json = await safeParseJson<{
      readonly error?: { readonly message?: string };
      readonly candidates?: ReadonlyArray<{
        readonly content?: {
          readonly parts?: ReadonlyArray<{
            readonly text?: string;
            readonly functionCall?: {
              readonly name: string;
              readonly args?: Record<string, unknown>;
            };
          }>;
        };
      }>;
      readonly usageMetadata?: {
        readonly promptTokenCount?: number;
        readonly candidatesTokenCount?: number;
        readonly cachedContentTokenCount?: number;
        readonly thoughtsTokenCount?: number;
      };
    }>(res);
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `Google Gemini API error (${res.status})`);
    }
    if (!json) throw new Error("Google Gemini returned an empty or non-JSON response");

    totals.inputTokens += json.usageMetadata?.promptTokenCount ?? 0;
    totals.outputTokens += json.usageMetadata?.candidatesTokenCount ?? 0;
    totals.cachedTokens += json.usageMetadata?.cachedContentTokenCount ?? 0;
    totals.reasoningTokens += json.usageMetadata?.thoughtsTokenCount ?? 0;

    const parts = json.candidates?.[0]?.content?.parts ?? [];
    const textParts = parts.filter((p) => typeof p.text === "string").map((p) => p.text as string);
    if (textParts.length > 0) {
      totals.outputText = totals.outputText
        ? `${totals.outputText}\n\n${textParts.join("\n")}`
        : textParts.join("\n");
    }

    const fnCalls = parts.filter((p) => p.functionCall?.name);
    if (fnCalls.length === 0) break;

    contents.push({ role: "model", parts: parts as Array<Record<string, unknown>> });
    const responseParts: Array<Record<string, unknown>> = [];
    for (const part of fnCalls) {
      const fc = part.functionCall!;
      totals.toolCallsCount += 1;
      const shouldContinue = await params.onProgress(totals.outputText, totals.toolCallsCount);
      if (!shouldContinue) {
        totals.cancelled = true;
        return totals;
      }
      const output = await params.execTool(fc.name, fc.args ?? {});
      responseParts.push({
        functionResponse: { name: fc.name, response: { output } },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return totals;
}

export function currentBillingMonthKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Increments a machine's monthly `periodAwakeSeconds` and reports platform
 * compute usage using the 30-hour monthly down-ramp.
 */
export async function settleMachineAwakeCompute(params: {
  readonly env: Env;
  readonly orgId: string;
  readonly machine: typeof wakeboxAgents.$inferSelect;
  readonly awakeSeconds: number;
  readonly idempotencySeed: string;
}): Promise<void> {
  const sec = Math.max(0, Math.round(params.awakeSeconds));
  if (params.machine.runtimeMode !== "managed" || sec <= 0) return;

  const monthKey = currentBillingMonthKey();
  const priorSec =
    params.machine.periodAwakeMonth === monthKey ? (params.machine.periodAwakeSeconds ?? 0) : 0;

  await db
    .update(wakeboxAgents)
    .set({
      periodAwakeMonth: monthKey,
      periodAwakeSeconds: priorSec + sec,
      updatedAt: new Date(),
    })
    .where(eq(wakeboxAgents.id, params.machine.id));

  const costMicros = computeAwakeCostMicroUsd(
    params.machine.instanceTier as InstanceTier,
    sec,
    sec * 0.25,
    priorSec,
  );
  if (costMicros > 0) {
    await recordAndReportPlatformUsage({
      env: params.env,
      orgId: params.orgId,
      agentId: params.machine.id,
      kind: "compute",
      grossMicroUsd: costMicros,
      idempotencySeed: params.idempotencySeed,
    });
  }
}

async function enqueueCustomerStripeMeterEvents(params: {
  readonly env: Env;
  readonly orgId: string;
  readonly machineId: string;
  readonly stripeCustomerId: string;
  readonly model: string;
  readonly provider: ProviderFamily;
  readonly totals: TurnTotals;
  readonly costMicroUsd: number;
  readonly computeActiveSec: number;
}): Promise<void> {
  const [integration] = await db
    .select()
    .from(wakeboxStripeIntegrations)
    .where(
      and(
        eq(wakeboxStripeIntegrations.orgId, params.orgId),
        eq(wakeboxStripeIntegrations.enabled, true),
      ),
    )
    .limit(1);
  if (!integration) return;

  const rules = await db
    .select()
    .from(wakeboxStripeMeterRules)
    .where(
      and(
        eq(wakeboxStripeMeterRules.orgId, params.orgId),
        eq(wakeboxStripeMeterRules.enabled, true),
      ),
    );
  if (rules.length === 0) return;

  const metricValues: Record<string, number> = {
    ai_input_tokens: params.totals.inputTokens,
    ai_output_tokens: params.totals.outputTokens,
    ai_cached_tokens: params.totals.cachedTokens,
    ai_reasoning_tokens: params.totals.reasoningTokens,
    ai_total_tokens: params.totals.inputTokens + params.totals.outputTokens,
    ai_cost_microusd: params.costMicroUsd,
    container_active_seconds: params.computeActiveSec,
    webhook_tool_calls: params.totals.toolCallsCount,
    agent_turns: 1,
    machine_turns: 1,
  };

  for (const rule of rules) {
    const rawUnits = metricValues[rule.metric] ?? 0;
    if (rawUnits <= 0) continue;

    let emitValue = 0;
    if (params.env.AGENT_CONTAINER) {
      const stub = params.env.AGENT_CONTAINER.get(
        params.env.AGENT_CONTAINER.idFromName(params.machineId),
      ) as unknown as {
        accumulateStripeMeter(
          ruleId: string,
          units: number,
          unitDivisor: number,
          markupBps: number,
        ): Promise<{ readonly emitValue: number }>;
      };
      const acc = await stub
        .accumulateStripeMeter(rule.id, rawUnits, rule.unitDivisor, rule.markupBps)
        .catch(() => ({ emitValue: 0 }));
      emitValue = acc.emitValue;
    } else {
      emitValue = Math.floor((rawUnits * rule.markupBps) / (10000 * Math.max(1, rule.unitDivisor)));
    }
    if (emitValue <= 0) continue;

    const outboxId = newId("wbsm");
    const identifier = stripeMeterIdentifier(outboxId);
    const payload = buildStripeMeterPayload({
      stripeCustomerId: params.stripeCustomerId,
      customerPayloadKey: rule.customerPayloadKey,
      valuePayloadKey: rule.valuePayloadKey,
      emitValue,
      enabledDimensions: rule.dimensionsJson,
      dimensions: {
        model: params.model,
        provider: params.provider,
        agent_id: params.machineId,
      },
    });

    await db.insert(wakeboxStripeMeterOutbox).values({
      id: outboxId,
      orgId: params.orgId,
      agentId: params.machineId,
      ruleId: rule.id,
      identifier,
      stripeCustomerId: params.stripeCustomerId,
      eventName: rule.eventName,
      value: emitValue,
      payloadJson: payload,
      eventTimestamp: new Date(),
      status: "pending",
    });

    await params.env.STRIPE_METERS.send({
      outboxId,
      orgId: params.orgId,
      stripeCustomerId: params.stripeCustomerId,
      eventName: rule.eventName,
    }).catch(() => {});
  }
}

export async function executeMachineTurn(params: {
  readonly env: Env;
  readonly orgId: string;
  readonly machine: typeof wakeboxAgents.$inferSelect;
  readonly runId: string;
  readonly threadId: string;
  readonly model: string;
  readonly prompt: string;
  readonly threadSystemPrompt?: string | null;
  readonly maxCostMicroUsd?: number | undefined;
  readonly stripeCustomerId?: string | null;
}): Promise<void> {
  const startedMs = Date.now();
  const { env, orgId, machine, runId, threadId, model, prompt } = params;

  try {
    await db
      .update(wakeboxAgentRuns)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(wakeboxAgentRuns.id, runId));

    const spec = parseModelSpec(model);
    const apiKey = await resolveProviderApiKey(orgId, spec.provider, machine.providerKeyId);
    if (!apiKey) {
      await db
        .update(wakeboxAgentRuns)
        .set({
          status: "failed",
          errorMessage: `No ${spec.provider} API key configured. Add one in Settings > Provider Keys.`,
          completedAt: new Date(),
          computeActiveMs: Date.now() - startedMs,
        })
        .where(eq(wakeboxAgentRuns.id, runId));
      return;
    }

    // Reserve budget atomically in AgentContainerDO before calling upstream LLM.
    const reservationId = `run_${runId}`;
    if (env.AGENT_CONTAINER) {
      const estMicroUsd = estimatePreflightCostMicroUsd(
        spec.canonicalId,
        Math.max(100, Math.ceil(prompt.length / 4)),
        Math.min(4096, spec.pricing.defaultMaxOutputTokens),
      );
      const stub = env.AGENT_CONTAINER.get(
        env.AGENT_CONTAINER.idFromName(machine.id),
      ) as unknown as {
        reserveBudget(input: {
          reservationId: string;
          caps: typeof machine.budgetJson;
          reserveMicroUsd: number;
          maxLlmCallsPerMinute?: number;
          maxToolErrorStreak?: number;
        }): Promise<
          | { readonly ok: true }
          | { readonly ok: false; readonly code: string; readonly detail: string }
        >;
      };
      const caps = {
        ...machine.budgetJson,
        ...(params.maxCostMicroUsd !== undefined
          ? { maxPerTurnMicroUsd: params.maxCostMicroUsd }
          : {}),
      };
      const reserved = await stub.reserveBudget({
        reservationId,
        caps,
        reserveMicroUsd: estMicroUsd,
        ...(machine.budgetJson.maxLlmCallsPerMinute !== undefined
          ? { maxLlmCallsPerMinute: machine.budgetJson.maxLlmCallsPerMinute }
          : {}),
        ...(machine.budgetJson.maxToolErrorStreak !== undefined
          ? { maxToolErrorStreak: machine.budgetJson.maxToolErrorStreak }
          : {}),
      });
      if (!reserved.ok) {
        await Promise.all([
          db
            .update(wakeboxAgentRuns)
            .set({
              status: "budget_exceeded",
              errorMessage: reserved.detail,
              completedAt: new Date(),
              computeActiveMs: Date.now() - startedMs,
            })
            .where(eq(wakeboxAgentRuns.id, runId)),
          db
            .update(wakeboxAgents)
            .set({ status: "paused_budget", updatedAt: new Date() })
            .where(eq(wakeboxAgents.id, machine.id)),
        ]);
        return;
      }
    }

    // Load multi-scope memories (machine/agent, org, end_user), full thread history, webhook tools, and runtime secrets.
    const memoryScopeConditions = [
      eq(wakeboxMemories.agentId, machine.id),
      eq(wakeboxMemories.scope, "org"),
      ...(machine.billingJson.endUserId
        ? [eq(wakeboxMemories.endUserId, machine.billingJson.endUserId)]
        : []),
    ];

    const [memoryRows, prevRuns, webhookToolRows, secretValues] = await Promise.all([
      db
        .select()
        .from(wakeboxMemories)
        .where(and(eq(wakeboxMemories.orgId, orgId), or(...memoryScopeConditions)))
        .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt))
        .limit(40),
      db
        .select()
        .from(wakeboxAgentRuns)
        .where(
          and(
            eq(wakeboxAgentRuns.agentId, machine.id),
            eq(wakeboxAgentRuns.threadId, threadId),
            eq(wakeboxAgentRuns.status, "completed"),
          ),
        )
        .orderBy(desc(wakeboxAgentRuns.createdAt))
        .limit(20),
      db
        .select()
        .from(wakeboxAgentTools)
        .where(and(eq(wakeboxAgentTools.agentId, machine.id), eq(wakeboxAgentTools.enabled, true))),
      loadMachineSecretsForMasking(orgId, machine.id),
    ]);

    const nowMs = Date.now();
    const activeMemories = memoryRows.filter((m) => !m.expiresAt || m.expiresAt.getTime() > nowMs);
    const normalizeScope = (s: string): "agent" | "end_user" | "org" =>
      s === "org" ? "org" : s === "end_user" ? "end_user" : "agent";

    const memoryBlock = buildMemorySystemPromptBlock({
      policy: {
        enabled: machine.memoryPolicyJson.enabled ?? true,
        agentAccess: machine.memoryPolicyJson.agentAccess ?? "read_write",
        endUserAccess: machine.memoryPolicyJson.endUserAccess ?? "disabled",
        orgAccess: machine.memoryPolicyJson.orgAccess ?? "read_only",
        maxPinnedTokens: machine.memoryPolicyJson.maxPinnedTokens ?? 2000,
      },
      pinned: activeMemories
        .filter((m) => m.pinned)
        .map((m) => ({
          id: m.id,
          scope: normalizeScope(m.scope),
          namespace: m.namespace,
          key: m.key,
          content: m.content,
          locked: m.locked,
        })),
      keyIndex: activeMemories
        .filter((m) => !m.pinned)
        .map((m) => ({
          id: m.id,
          scope: normalizeScope(m.scope),
          namespace: m.namespace,
          key: m.key,
          tags: m.tagsJson,
        })),
    });

    const basePrompt =
      params.threadSystemPrompt?.trim() ||
      machine.systemPrompt?.trim() ||
      `You are ${machine.name}, an addressable Wakebox machine running inside a Linux container with working directory /workspace.`;
    const systemPrompt = [basePrompt, memoryBlock].filter(Boolean).join("\n\n");

    const history = [...prevRuns]
      .reverse()
      .flatMap((r) => [
        { role: "user" as const, content: r.promptFull ?? r.promptPreview },
        ...(r.outputText ? [{ role: "assistant" as const, content: r.outputText }] : []),
      ]);

    const toolsEnabled = machine.runtimeMode === "managed" && Boolean(env.AGENT_CONTAINER);
    const activeContainerTools = toolsEnabled
      ? CONTAINER_TOOLS.filter((t) => {
          if (t.name === "bash") return machine.builtinToolsJson.bash !== false;
          if (t.name === "read_file") return machine.builtinToolsJson.read !== false;
          if (t.name === "write_file") return machine.builtinToolsJson.write !== false;
          if (t.name === "edit_file") return machine.builtinToolsJson.edit !== false;
          if (t.name === "webfetch") return machine.builtinToolsJson.webfetch !== false;
          return true;
        })
      : [];

    const activeMemoryTools = machine.memoryPolicyJson.enabled !== false ? MEMORY_TOOLS : [];
    const webhookTools: TurnTool[] = webhookToolRows.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.inputSchemaJson,
    }));
    const allTools = [...activeContainerTools, ...activeMemoryTools, ...webhookTools];

    const masker = createSecretMasker([apiKey, ...secretValues]);
    const webhookByName = new Map(webhookToolRows.map((t) => [t.name, t]));

    const execTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const toolStart = Date.now();
      if (name === "memory_list") {
        const rows = await db
          .select()
          .from(wakeboxMemories)
          .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, machine.id)))
          .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt))
          .limit(20);
        return JSON.stringify(
          rows.map((r) => ({ id: r.id, key: r.key, namespace: r.namespace, content: r.content })),
        );
      }
      if (name === "memory_add") {
        const content = masker.mask(typeof args["content"] === "string" ? args["content"] : "");
        const key =
          typeof args["key"] === "string" && args["key"].trim() ? args["key"].trim() : null;
        const pinned = Boolean(args["pinned"]);
        if (!content.trim()) return "Error: content is required";
        if (key) {
          const [existing] = await db
            .select()
            .from(wakeboxMemories)
            .where(
              and(
                eq(wakeboxMemories.orgId, orgId),
                eq(wakeboxMemories.agentId, machine.id),
                eq(wakeboxMemories.key, key),
              ),
            )
            .limit(1);
          if (existing) {
            if (existing.locked) return "Error: memory is locked";
            await db
              .update(wakeboxMemories)
              .set({ content, pinned, updatedAt: new Date() })
              .where(eq(wakeboxMemories.id, existing.id));
            return `Updated memory ${key}`;
          }
        }
        const [created] = await db
          .insert(wakeboxMemories)
          .values({
            id: newId("wbmem"),
            orgId,
            scope: "machine",
            agentId: machine.id,
            namespace: "default",
            key,
            content,
            pinned,
            origin: "machine",
          })
          .returning();
        return `Saved memory ${created!.id}`;
      }

      const webhookTool = webhookByName.get(name);
      if (webhookTool) {
        const guard = validatePublicHttpsUrl(webhookTool.webhookJson.url);
        if (!guard.ok) return `Error: SSRF blocked (${guard.reason})`;
        const payloadBody = JSON.stringify({ tool: name, arguments: args });
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = await hmacHex(env.WAKEBOX_PROXY_SIGNING_KEY, `${ts}.${payloadBody}`);
        try {
          const res = await fetch(guard.url.toString(), {
            method: webhookTool.webhookJson.method ?? "POST",
            headers: {
              "content-type": "application/json",
              "x-wakebox-machine-id": machine.id,
              "x-wakebox-timestamp": ts,
              "x-wakebox-signature": `t=${ts},v1=${sig}`,
            },
            body: payloadBody,
            redirect: "error",
            signal: AbortSignal.timeout(webhookTool.webhookJson.timeoutMs ?? 15_000),
          });
          const bodyText = masker.mask(
            (await res.text()).slice(0, webhookTool.policyJson.maxResponseBytes ?? 65536),
          );
          await db
            .insert(wakeboxToolCallLogs)
            .values({
              id: newId("wbtc"),
              orgId,
              agentId: machine.id,
              runId,
              toolName: name,
              toolKind: "webhook",
              status: res.ok ? "succeeded" : "failed",
              httpStatus: res.status,
              durationMs: Date.now() - toolStart,
            })
            .catch(() => {});
          return `status: ${res.status}\n${bodyText}`;
        } catch (err) {
          return `Error calling webhook tool ${name}: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      const out = await runContainerTool(env, machine.id, name, args);
      return masker.mask(out);
    };

    const onProgress = async (text: string, toolCalls: number): Promise<boolean> => {
      const [current] = await db
        .select({ status: wakeboxAgentRuns.status })
        .from(wakeboxAgentRuns)
        .where(eq(wakeboxAgentRuns.id, runId))
        .limit(1);
      if (current?.status === "cancelled") return false;
      await db
        .update(wakeboxAgentRuns)
        .set({
          outputText: text ? masker.mask(text) : null,
          toolCallsCount: toolCalls,
          computeActiveMs: Date.now() - startedMs,
        })
        .where(eq(wakeboxAgentRuns.id, runId));
      return true;
    };

    const runnerArgs: ProviderLoopParams = {
      apiKey,
      model: spec.upstreamModel,
      systemPrompt,
      history,
      prompt,
      tools: allTools,
      execTool,
      onProgress,
    };

    const totals =
      spec.provider === "anthropic"
        ? await runAnthropicLoop(runnerArgs)
        : spec.provider === "openai"
          ? await runOpenAiLoop(runnerArgs)
          : await runGoogleLoop(runnerArgs);

    // Check cancellation before overwriting final run status.
    const [latestRun] = await db
      .select({ status: wakeboxAgentRuns.status })
      .from(wakeboxAgentRuns)
      .where(eq(wakeboxAgentRuns.id, runId))
      .limit(1);

    const cleanOutput = masker.mask(totals.outputText || "(completed with no text output)");
    const costMicroUsd = computeLlmCostMicroUsd(spec.canonicalId, {
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cachedInputTokens: totals.cachedTokens,
      cacheCreationTokens: totals.cacheCreationTokens,
      reasoningTokens: totals.reasoningTokens,
    });
    const elapsedMs = Date.now() - startedMs;

    if (env.AGENT_CONTAINER) {
      const stub = env.AGENT_CONTAINER.get(
        env.AGENT_CONTAINER.idFromName(machine.id),
      ) as unknown as {
        settleBudget(input: {
          reservationId: string;
          actualCostMicroUsd: number;
          cap24hMicroUsd?: number;
        }): Promise<unknown>;
      };
      await stub
        .settleBudget({
          reservationId,
          actualCostMicroUsd: costMicroUsd,
          ...(machine.budgetJson.max24hMicroUsd !== undefined
            ? { cap24hMicroUsd: machine.budgetJson.max24hMicroUsd }
            : {}),
        })
        .catch(() => {});
    }

    const finalStatus =
      totals.cancelled || latestRun?.status === "cancelled" ? "cancelled" : "completed";

    await Promise.all([
      db
        .update(wakeboxAgentRuns)
        .set({
          status: finalStatus,
          outputText: cleanOutput,
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          cachedTokens: totals.cachedTokens,
          reasoningTokens: totals.reasoningTokens,
          costMicroUsd,
          toolCallsCount: totals.toolCallsCount,
          computeActiveMs: elapsedMs,
          completedAt: new Date(),
        })
        .where(eq(wakeboxAgentRuns.id, runId)),
      db.insert(wakeboxLlmUsageLedger).values({
        id: newId("wbl"),
        orgId,
        agentId: machine.id,
        runId,
        provider: spec.provider,
        model: spec.canonicalId,
        pricingVersion: PRICING_VERSION,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        cachedInputTokens: totals.cachedTokens,
        cacheCreationTokens: totals.cacheCreationTokens,
        reasoningTokens: totals.reasoningTokens,
        costMicroUsd,
        latencyMs: elapsedMs,
        statusCode: 200,
      }),
      db
        .update(wakeboxThreads)
        .set({
          lastMessageAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(wakeboxThreads.id, threadId)),
    ]);

    const customerId = params.stripeCustomerId ?? machine.billingJson.stripeCustomerId;
    if (customerId) {
      await enqueueCustomerStripeMeterEvents({
        env,
        orgId,
        machineId: machine.id,
        stripeCustomerId: customerId,
        model: spec.canonicalId,
        provider: spec.provider,
        totals,
        costMicroUsd,
        computeActiveSec: Math.max(1, Math.round(elapsedMs / 1000)),
      }).catch(() => {});
    }
  } catch (err) {
    await db
      .update(wakeboxAgentRuns)
      .set({
        status: "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
        completedAt: new Date(),
        computeActiveMs: Date.now() - startedMs,
      })
      .where(eq(wakeboxAgentRuns.id, runId));
  }
}

// Keep alias export for backwards compatibility in internal tests if any
export const executeAgentTurn = executeMachineTurn;
