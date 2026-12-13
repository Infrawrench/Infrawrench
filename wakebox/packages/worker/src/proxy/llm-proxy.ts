/**
 * `proxy.wakebox.io` LLM Credential Proxy with:
 *  - Wake-epoch `PROXY_TOKEN` (`wbt_...`) verification (zero BYOK keys in containers)
 *  - Zero-restart live model hot-swapping (rewrites `model` in upstream payload)
 *  - Inline atomic DO budget reservation & post-flight settlement
 *  - **Sentence-buffered LLM output streaming**: parses upstream SSE token deltas
 *    (Anthropic, OpenAI, Google), buffers text by complete sentence via
 *    `createSentenceStreamBuffer` + streaming secret masker, and emits clean
 *    sentence-framed SSE chunks (`event: sentence`) while also extracting
 *    exact token usage for ledger settlement & Stripe Billing Meters!
 */
import {
  computeLlmCostMicroUsd,
  createSecretMasker,
  createSentenceStreamBuffer,
  estimatePreflightCostMicroUsd,
  parseModelSpec,
  PRICING_VERSION,
  verifyProxyToken,
  type LlmTokenUsage,
  type ProviderFamily,
} from "@infrawrench/wakebox-core";

export interface LlmProxyAgentContext {
  readonly agentId: string;
  readonly orgId: string;
  readonly activeWakeEpoch: number;
  readonly targetModel: string;
  readonly decryptedApiKey: string;
  readonly runtimeSecretValues: ReadonlyArray<string>;
}

export interface LlmProxyDeps {
  readonly signingKey: string;
  readonly resolveAgent: (
    agentId: string,
    provider: ProviderFamily,
  ) => Promise<LlmProxyAgentContext | null>;
  readonly reserveBudget: (
    agentId: string,
    reservationId: string,
    reserveMicroUsd: number,
  ) => Promise<
    { readonly ok: true } | { readonly ok: false; readonly code: string; readonly detail: string }
  >;
  readonly settleUsage: (settlement: {
    readonly agentId: string;
    readonly orgId: string;
    readonly reservationId: string;
    readonly provider: ProviderFamily;
    readonly model: string;
    readonly pricingVersion: string;
    readonly usage: LlmTokenUsage;
    readonly costMicroUsd: number;
    readonly latencyMs: number;
    readonly statusCode: number;
  }) => Promise<void>;
  readonly fetcher?: typeof fetch;
}

const UPSTREAM_BASES: Record<ProviderFamily, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  google: "https://generativelanguage.googleapis.com",
};

/**
 * Extracts text delta and usage counters from a parsed upstream SSE JSON event
 * across Anthropic Messages, OpenAI Chat/Responses, and Google Gemini formats.
 */
export function extractUpstreamSseFrame(
  provider: ProviderFamily,
  data: Record<string, unknown>,
): { readonly textDelta: string; readonly usage?: Partial<LlmTokenUsage> } {
  let textDelta = "";
  let usage: Partial<LlmTokenUsage> | undefined;

  if (provider === "anthropic") {
    const delta = data["delta"] as Record<string, unknown> | undefined;
    if (delta && typeof delta["text"] === "string") {
      textDelta = delta["text"];
    }
    const rawUsage = (data["usage"] ??
      (data["message"] as Record<string, unknown> | undefined)?.["usage"]) as
      Record<string, unknown> | undefined;
    if (rawUsage) {
      usage = {
        ...(typeof rawUsage["input_tokens"] === "number"
          ? { inputTokens: rawUsage["input_tokens"] }
          : {}),
        ...(typeof rawUsage["output_tokens"] === "number"
          ? { outputTokens: rawUsage["output_tokens"] }
          : {}),
        ...(typeof rawUsage["cache_read_input_tokens"] === "number"
          ? { cachedInputTokens: rawUsage["cache_read_input_tokens"] }
          : {}),
        ...(typeof rawUsage["cache_creation_input_tokens"] === "number"
          ? { cacheCreationTokens: rawUsage["cache_creation_input_tokens"] }
          : {}),
      };
    }
  } else if (provider === "openai") {
    const choices = data["choices"] as Array<Record<string, unknown>> | undefined;
    const choiceDelta = choices?.[0]?.["delta"] as Record<string, unknown> | undefined;
    if (choiceDelta && typeof choiceDelta["content"] === "string") {
      textDelta = choiceDelta["content"];
    } else if (typeof data["delta"] === "string") {
      textDelta = data["delta"];
    }
    const rawUsage = data["usage"] as Record<string, unknown> | undefined;
    if (rawUsage) {
      const promptDetails = rawUsage["prompt_tokens_details"] as
        Record<string, unknown> | undefined;
      const completionDetails = rawUsage["completion_tokens_details"] as
        Record<string, unknown> | undefined;
      usage = {
        inputTokens: Number(rawUsage["prompt_tokens"] ?? rawUsage["input_tokens"] ?? 0),
        outputTokens: Number(rawUsage["completion_tokens"] ?? rawUsage["output_tokens"] ?? 0),
        cachedInputTokens: Number(promptDetails?.["cached_tokens"] ?? 0),
        reasoningTokens: Number(completionDetails?.["reasoning_tokens"] ?? 0),
      };
    }
  } else if (provider === "google") {
    const candidates = data["candidates"] as Array<Record<string, unknown>> | undefined;
    const content = candidates?.[0]?.["content"] as Record<string, unknown> | undefined;
    const parts = content?.["parts"] as Array<Record<string, unknown>> | undefined;
    if (parts) {
      for (const part of parts) {
        if (typeof part["text"] === "string") textDelta += part["text"];
      }
    }
    const meta = data["usageMetadata"] as Record<string, unknown> | undefined;
    if (meta) {
      usage = {
        inputTokens: Number(meta["promptTokenCount"] ?? 0),
        outputTokens: Number(meta["candidatesTokenCount"] ?? 0),
        cachedInputTokens: Number(meta["cachedContentTokenCount"] ?? 0),
        reasoningTokens: Number(meta["thoughtsTokenCount"] ?? 0),
      };
    }
  }

  return usage ? { textDelta, usage } : { textDelta };
}

/**
 * Transforms an upstream provider SSE stream into a sentence-buffered SSE
 * stream (`event: sentence`) while applying the streaming secret masker and
 * accumulating exact usage metrics for settlement on stream completion.
 */
export function createSentenceBufferedSseStream(params: {
  readonly upstreamBody: ReadableStream<Uint8Array>;
  readonly provider: ProviderFamily;
  readonly secretValues: ReadonlyArray<string>;
  readonly onComplete: (usage: LlmTokenUsage) => Promise<void>;
}): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const masker = createSecretMasker(params.secretValues);
  const sentenceBuffer = createSentenceStreamBuffer({ masker });

  const usageAcc = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
  };

  let sseLineBuffer = "";

  const emitSentence = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    chunk: { readonly index: number; readonly sentence: string; readonly final: boolean },
  ) => {
    const frame = `event: sentence\ndata: ${JSON.stringify(chunk)}\n\n`;
    controller.enqueue(encoder.encode(frame));
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = params.upstreamBody.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          sseLineBuffer += decoder.decode(value, { stream: true });

          let newlineIdx = sseLineBuffer.indexOf("\n");
          while (newlineIdx >= 0) {
            const line = sseLineBuffer.slice(0, newlineIdx).replace(/\r$/, "");
            sseLineBuffer = sseLineBuffer.slice(newlineIdx + 1);
            newlineIdx = sseLineBuffer.indexOf("\n");

            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;

            try {
              const parsed = JSON.parse(payload) as Record<string, unknown>;
              const { textDelta, usage } = extractUpstreamSseFrame(params.provider, parsed);
              if (usage) {
                if (usage.inputTokens !== undefined)
                  usageAcc.inputTokens = Math.max(usageAcc.inputTokens, usage.inputTokens);
                if (usage.outputTokens !== undefined)
                  usageAcc.outputTokens = Math.max(usageAcc.outputTokens, usage.outputTokens);
                if (usage.cachedInputTokens !== undefined)
                  usageAcc.cachedInputTokens = Math.max(
                    usageAcc.cachedInputTokens,
                    usage.cachedInputTokens,
                  );
                if (usage.cacheCreationTokens !== undefined)
                  usageAcc.cacheCreationTokens = Math.max(
                    usageAcc.cacheCreationTokens,
                    usage.cacheCreationTokens,
                  );
                if (usage.reasoningTokens !== undefined)
                  usageAcc.reasoningTokens = Math.max(
                    usageAcc.reasoningTokens,
                    usage.reasoningTokens,
                  );
              }
              if (textDelta) {
                for (const sentence of sentenceBuffer.push(textDelta)) {
                  emitSentence(controller, sentence);
                }
              }
            } catch {
              // Ignore non-JSON SSE keepalives
            }
          }
        }

        // Flush any final partial sentence at EOF
        for (const tail of sentenceBuffer.flush()) {
          emitSentence(controller, tail);
        }
        controller.enqueue(
          encoder.encode(
            `event: usage\ndata: ${JSON.stringify(usageAcc)}\n\nevent: done\ndata: {}\n\n`,
          ),
        );
        await params.onComplete(usageAcc);
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

function extractProxyToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  const xApiKey = request.headers.get("x-api-key");
  if (xApiKey) return xApiKey.trim();
  const url = new URL(request.url);
  return url.searchParams.get("key");
}

export async function handleLlmProxyRequest(
  request: Request,
  provider: ProviderFamily,
  upstreamPath: string,
  deps: LlmProxyDeps,
): Promise<Response> {
  const startedAt = Date.now();
  const token = extractProxyToken(request);
  if (!token) {
    return Response.json({ error: "Missing PROXY_TOKEN" }, { status: 401 });
  }

  const verified = await verifyProxyToken(token, deps.signingKey);
  if (!verified.valid) {
    return Response.json({ error: verified.reason, code: "invalid_proxy_token" }, { status: 401 });
  }

  const agentCtx = await deps.resolveAgent(verified.claims.agentId, provider);
  if (!agentCtx) {
    return Response.json({ error: "Agent or provider key not found" }, { status: 404 });
  }
  if (agentCtx.activeWakeEpoch !== verified.claims.wakeEpoch) {
    return Response.json(
      { error: "Stale wake epoch token", code: "stale_wake_epoch" },
      { status: 401 },
    );
  }

  const spec = parseModelSpec(agentCtx.targetModel);
  const rawBody = await request.text();
  let parsedBody: Record<string, unknown> = {};
  try {
    parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  // Zero-restart live model hot-swapping: rewrite `model` to the active target upstream model
  // for Anthropic & OpenAI (Google Gemini encodes the model in the URL path instead).
  let effectiveUpstreamPath = upstreamPath;
  if (provider === "google") {
    if (spec.provider === "google") {
      effectiveUpstreamPath = upstreamPath.replace(
        /(\/models\/)([^/:]+)/,
        `$1${encodeURIComponent(spec.upstreamModel)}`,
      );
    }
  } else if (spec.provider === provider) {
    parsedBody["model"] = spec.upstreamModel;
  }

  const estimatedInputTokens = Math.max(1, Math.ceil(rawBody.length / 4));
  const maxOutputTokens =
    typeof parsedBody["max_tokens"] === "number"
      ? parsedBody["max_tokens"]
      : typeof parsedBody["max_output_tokens"] === "number"
        ? parsedBody["max_output_tokens"]
        : spec.pricing.defaultMaxOutputTokens;

  const reserveMicroUsd = estimatePreflightCostMicroUsd(
    spec.canonicalId,
    estimatedInputTokens,
    maxOutputTokens,
  );
  const reservationId = crypto.randomUUID();
  const reservation = await deps.reserveBudget(agentCtx.agentId, reservationId, reserveMicroUsd);
  if (!reservation.ok) {
    return Response.json({ error: reservation.detail, code: reservation.code }, { status: 402 });
  }

  const upstreamHeaders = new Headers({ "content-type": "application/json" });
  if (provider === "anthropic") {
    upstreamHeaders.set("x-api-key", agentCtx.decryptedApiKey);
    upstreamHeaders.set(
      "anthropic-version",
      request.headers.get("anthropic-version") ?? "2023-06-01",
    );
  } else if (provider === "openai") {
    upstreamHeaders.set("authorization", `Bearer ${agentCtx.decryptedApiKey}`);
  } else if (provider === "google") {
    upstreamHeaders.set("x-goog-api-key", agentCtx.decryptedApiKey);
  }

  const upstreamUrl = `${UPSTREAM_BASES[provider]}${effectiveUpstreamPath}`;
  const fetcher = deps.fetcher ?? fetch;
  const upstreamRes = await fetcher(upstreamUrl, {
    method: request.method,
    headers: upstreamHeaders,
    body: JSON.stringify(parsedBody),
  });

  const contentType = upstreamRes.headers.get("content-type") ?? "";
  if (upstreamRes.ok && upstreamRes.body && contentType.includes("text/event-stream")) {
    const stream = createSentenceBufferedSseStream({
      upstreamBody: upstreamRes.body,
      provider,
      secretValues: agentCtx.runtimeSecretValues,
      onComplete: async (usage) => {
        const costMicroUsd = computeLlmCostMicroUsd(spec.canonicalId, usage);
        await deps.settleUsage({
          agentId: agentCtx.agentId,
          orgId: agentCtx.orgId,
          reservationId,
          provider: spec.provider,
          model: spec.canonicalId,
          pricingVersion: PRICING_VERSION,
          usage,
          costMicroUsd,
          latencyMs: Date.now() - startedAt,
          statusCode: upstreamRes.status,
        });
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-wakebox-stream-mode": "sentence-buffered",
        "x-wakebox-model": spec.canonicalId,
      },
    });
  }

  // Non-streaming JSON response: still settle exact usage and redact secrets.
  const text = await upstreamRes.text();
  const masker = createSecretMasker(agentCtx.runtimeSecretValues);
  let usage: LlmTokenUsage = {
    inputTokens: estimatedInputTokens,
    outputTokens: Math.ceil(text.length / 4),
  };
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const extracted = extractUpstreamSseFrame(provider, json);
    if (extracted.usage) {
      usage = {
        inputTokens: extracted.usage.inputTokens ?? usage.inputTokens,
        outputTokens: extracted.usage.outputTokens ?? usage.outputTokens,
        cachedInputTokens: extracted.usage.cachedInputTokens,
        cacheCreationTokens: extracted.usage.cacheCreationTokens,
        reasoningTokens: extracted.usage.reasoningTokens,
      };
    }
  } catch {
    // Keep estimated usage
  }

  const costMicroUsd = upstreamRes.ok ? computeLlmCostMicroUsd(spec.canonicalId, usage) : 0;
  await deps.settleUsage({
    agentId: agentCtx.agentId,
    orgId: agentCtx.orgId,
    reservationId,
    provider: spec.provider,
    model: spec.canonicalId,
    pricingVersion: PRICING_VERSION,
    usage,
    costMicroUsd,
    latencyMs: Date.now() - startedAt,
    statusCode: upstreamRes.status,
  });

  return new Response(masker.mask(text), {
    status: upstreamRes.status,
    headers: {
      "content-type": contentType || "application/json",
      "x-wakebox-model": spec.canonicalId,
    },
  });
}
