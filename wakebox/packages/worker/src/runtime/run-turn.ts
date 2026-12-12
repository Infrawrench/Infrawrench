/**
 * Live Wakebox agent turn execution loop:
 *  - Resolves the org's encrypted BYOK provider key (Anthropic, OpenAI, Google)
 *  - Injects centralized Postgres memories + recent session history
 *  - Executes real container tools (`bash`, `read_file`, `write_file`) inside
 *    the agent's running Cloudflare Container via `AgentContainerDO.execCommand`
 *  - Updates `wakebox_agent_runs` live and settles exact token usage & micro-USD
 *    cost into `wakebox_llm_usage_ledger`
 */
import { and, desc, eq } from "drizzle-orm";
import { buildAad, decrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRuns,
  wakeboxAgents,
  wakeboxLlmUsageLedger,
  wakeboxMemories,
  wakeboxProviderKeys,
} from "@infrawrench/server-core/db/wakebox-schema";
import {
  buildMemorySystemPromptBlock,
  computeLlmCostMicroUsd,
  createSecretMasker,
  parseModelSpec,
  PRICING_VERSION,
  type ProviderFamily,
} from "@infrawrench/wakebox-core";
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
    description: "Run a shell command inside the agent container in /workspace.",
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

async function runContainerTool(
  env: Env,
  agentId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (!env.AGENT_CONTAINER) return "Error: container runtime not configured";
  const stub = env.AGENT_CONTAINER.get(env.AGENT_CONTAINER.idFromName(agentId)) as unknown as {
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

interface TurnTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  toolCallsCount: number;
  outputText: string;
}

async function runAnthropicLoop(params: {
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
  readonly onProgress: (text: string, toolCalls: number) => Promise<void>;
}): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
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
    const json = (await res.json()) as {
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
      };
      readonly stop_reason?: string;
    };
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `Anthropic API error (${res.status})`);
    }

    totals.inputTokens += json.usage?.input_tokens ?? 0;
    totals.outputTokens += json.usage?.output_tokens ?? 0;
    totals.cachedTokens += json.usage?.cache_read_input_tokens ?? 0;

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
      await params.onProgress(totals.outputText, totals.toolCallsCount);
      const output = await params.execTool(tu.name!, tu.input ?? {});
      toolResults.push({ type: "tool_result", tool_use_id: tu.id!, content: output });
    }
    messages.push({ role: "user", content: toolResults });
  }

  return totals;
}

async function runOpenAiLoop(params: {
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
  readonly onProgress: (text: string, toolCalls: number) => Promise<void>;
}): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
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
    const json = (await res.json()) as {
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
    };
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `OpenAI API error (${res.status})`);
    }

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
      await params.onProgress(totals.outputText, totals.toolCallsCount);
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

async function runGoogleLoop(params: {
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
  readonly onProgress: (text: string, toolCalls: number) => Promise<void>;
}): Promise<TurnTotals> {
  const totals: TurnTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    toolCallsCount: 0,
    outputText: "",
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
    const json = (await res.json()) as {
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
      };
    };
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `Google Gemini API error (${res.status})`);
    }

    totals.inputTokens += json.usageMetadata?.promptTokenCount ?? 0;
    totals.outputTokens += json.usageMetadata?.candidatesTokenCount ?? 0;
    totals.cachedTokens += json.usageMetadata?.cachedContentTokenCount ?? 0;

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
      await params.onProgress(totals.outputText, totals.toolCallsCount);
      const output = await params.execTool(fc.name, fc.args ?? {});
      responseParts.push({
        functionResponse: { name: fc.name, response: { output } },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return totals;
}

export async function executeAgentTurn(params: {
  readonly env: Env;
  readonly orgId: string;
  readonly agent: typeof wakeboxAgents.$inferSelect;
  readonly runId: string;
  readonly sessionId: string;
  readonly model: string;
  readonly prompt: string;
}): Promise<void> {
  const startedMs = Date.now();
  const { env, orgId, agent, runId, sessionId, model, prompt } = params;

  try {
    await db
      .update(wakeboxAgentRuns)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(wakeboxAgentRuns.id, runId));

    const spec = parseModelSpec(model);
    const apiKey = await resolveProviderApiKey(orgId, spec.provider, agent.providerKeyId);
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

    const [memoryRows, prevRuns] = await Promise.all([
      db
        .select()
        .from(wakeboxMemories)
        .where(and(eq(wakeboxMemories.orgId, orgId), eq(wakeboxMemories.agentId, agent.id)))
        .orderBy(desc(wakeboxMemories.pinned), desc(wakeboxMemories.updatedAt))
        .limit(40),
      db
        .select()
        .from(wakeboxAgentRuns)
        .where(
          and(
            eq(wakeboxAgentRuns.agentId, agent.id),
            eq(wakeboxAgentRuns.sessionId, sessionId),
            eq(wakeboxAgentRuns.status, "completed"),
          ),
        )
        .orderBy(desc(wakeboxAgentRuns.createdAt))
        .limit(8),
    ]);

    const memoryBlock = buildMemorySystemPromptBlock({
      policy: {
        enabled: agent.memoryPolicyJson.enabled ?? true,
        agentAccess: agent.memoryPolicyJson.agentAccess ?? "read_write",
        endUserAccess: agent.memoryPolicyJson.endUserAccess ?? "disabled",
        orgAccess: agent.memoryPolicyJson.orgAccess ?? "read_only",
        maxPinnedTokens: agent.memoryPolicyJson.maxPinnedTokens ?? 2000,
      },
      pinned: memoryRows
        .filter((m) => m.pinned)
        .map((m) => ({
          id: m.id,
          scope: m.scope,
          namespace: m.namespace,
          key: m.key,
          content: m.content,
          locked: m.locked,
        })),
      keyIndex: memoryRows
        .filter((m) => !m.pinned)
        .map((m) => ({
          id: m.id,
          scope: m.scope,
          namespace: m.namespace,
          key: m.key,
          tags: m.tagsJson,
        })),
    });

    const basePrompt =
      agent.systemPrompt?.trim() ||
      `You are ${agent.name}, an autonomous Wakebox agent running inside a Linux container with working directory /workspace.`;
    const systemPrompt = [basePrompt, memoryBlock].filter(Boolean).join("\n\n");

    const history = [...prevRuns]
      .reverse()
      .flatMap((r) => [
        { role: "user" as const, content: r.promptPreview },
        ...(r.outputText ? [{ role: "assistant" as const, content: r.outputText }] : []),
      ]);

    const toolsEnabled = agent.runtimeMode === "managed" && Boolean(env.AGENT_CONTAINER);
    const activeTools = toolsEnabled
      ? CONTAINER_TOOLS.filter((t) => {
          if (t.name === "bash") return agent.builtinToolsJson.bash !== false;
          if (t.name === "read_file") return agent.builtinToolsJson.read !== false;
          if (t.name === "write_file") return agent.builtinToolsJson.write !== false;
          return true;
        })
      : [];

    const execTool = (name: string, args: Record<string, unknown>) =>
      runContainerTool(env, agent.id, name, args);

    const onProgress = async (text: string, toolCalls: number) => {
      await db
        .update(wakeboxAgentRuns)
        .set({
          outputText: text || null,
          toolCallsCount: toolCalls,
          computeActiveMs: Date.now() - startedMs,
        })
        .where(eq(wakeboxAgentRuns.id, runId));
    };

    const runnerArgs = {
      apiKey,
      model: spec.upstreamModel,
      systemPrompt,
      history,
      prompt,
      tools: activeTools,
      execTool,
      onProgress,
    };

    const totals =
      spec.provider === "anthropic"
        ? await runAnthropicLoop(runnerArgs)
        : spec.provider === "openai"
          ? await runOpenAiLoop(runnerArgs)
          : await runGoogleLoop(runnerArgs);

    const masker = createSecretMasker([apiKey]);
    const cleanOutput = masker.mask(totals.outputText || "(completed with no text output)");
    const costMicroUsd = computeLlmCostMicroUsd(spec.canonicalId, {
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cachedInputTokens: totals.cachedTokens,
      reasoningTokens: totals.reasoningTokens,
    });
    const elapsedMs = Date.now() - startedMs;

    await Promise.all([
      db
        .update(wakeboxAgentRuns)
        .set({
          status: "completed",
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
        agentId: agent.id,
        runId,
        provider: spec.provider,
        model: spec.canonicalId,
        pricingVersion: PRICING_VERSION,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        cachedInputTokens: totals.cachedTokens,
        reasoningTokens: totals.reasoningTokens,
        costMicroUsd,
        latencyMs: elapsedMs,
        statusCode: 200,
      }),
    ]);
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
