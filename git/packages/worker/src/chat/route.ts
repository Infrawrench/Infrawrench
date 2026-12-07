/**
 * `POST /api/repos/:owner/:repo/chats/:chatId/turn` (contract `chatTurnPath`):
 * one turn of a chat, streamed back as NDJSON (`ChatTurnEvent`).
 *
 * It is decided here, in this order, before anything is streamed: a signed-in
 * person (a write that rides on the cookie must come from this site, which
 * `authenticateRequest` holds), their rate budget, the repository and
 * `repoAccess` (a repository they cannot read is a missing one), the chat
 * (theirs, on this repository), who pays (`policy.ts`), their daily turns,
 * the chat's lease, and the organisation's AI spend pool. A refusal is an
 * ordinary JSON error with its status. Once the turn starts, the answer is
 * `200` and whatever goes wrong is an `error` line.
 *
 * The database scope lives as long as the turn: the response is handed back
 * from inside `withDb` and the scope closes when the stream does.
 */
import {
  AiSpendCapExceededError,
  recordWorkflowAiUsage,
  releaseAiSpendReservation,
  reserveAiSpend,
  touchAiSpendReservation,
} from "@infrawrench/server-core/billing/ai-usage";
import {
  CHAT_MESSAGE_MAX_CHARS,
  type ChatEffort,
  type ChatModelId,
  type ChatTurnEvent,
  DEFAULT_CHAT_EFFORT,
  isChatEffort,
  isChatModel,
} from "@infrawrench/git-contract";
import { type Authenticated, authenticateRequest } from "../auth/authenticate";
import { repoAccess } from "../auth/repo-access";
import { withDb } from "../db/client";
import { getNamespaceForUser } from "../db/namespaces";
import { getRepository, toRepoForAccess } from "../db/repositories";
import { type Env, siteOrigin } from "../env";
import { admissionFor } from "../http/admission";
import { describeError } from "../http/log";
import type { Ctx } from "../http/router";
import type { RepoReaderFactory } from "../repo/select";
import { actingApi } from "./acting-api";
import { type ChatModel, type TurnInput, anthropicChatModel, runTurn } from "./agent";
import { chatAutonomy } from "./autonomy";
import {
  CHAT_LIMITS,
  CHAT_MODEL,
  type ChatLimits,
  SPEND_CAP_REACHED,
  chatAvailability,
  chatUsageSource,
  personOf,
} from "./policy";
import { chatSystemPrompt } from "./prompts";
import { sandboxFor } from "./sandbox";
import {
  type ChatKey,
  addChatUsage,
  appendMessages,
  claimTurn,
  finishTurn,
  getChat,
  loadMessages,
  openAgentPages,
  renameChat,
  setChatAutonomy,
  touchTurn,
  turnsSince,
} from "./store";
import { chatTools } from "./tools";
import { titleFrom } from "./views";

export interface ChatTurnRoute {
  readonly owner: string;
  readonly repo: string;
  readonly chatId: string;
}

export interface ChatTurnDeps {
  readonly limits?: ChatLimits;
  /** Tests pass a script. */
  readonly model?: () => ChatModel;
  readonly configured?: boolean;
  /** Tests pass a fixed caller. */
  readonly authenticate?: (request: Request, env: Env) => Promise<Authenticated>;
  /** Tests pass fake repository storage. */
  readonly readers?: RepoReaderFactory;
  /**
   * Opens the database scope the turn runs in: `withDb`, unless the caller
   * already has one (the database suites), as `mcp/mount.ts` `serveMcp`.
   */
  readonly scope?: <T>(env: Env, ctx: Ctx, fn: () => Promise<T>) => Promise<T>;
}

const json = (status: number, error: string, code?: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error, ...(code ? { code } : {}) }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

/** The request's body as a turn's input, or why it is not one. */
export const parseTurnInput = (body: unknown): TurnInput | string => {
  if (typeof body !== "object" || body === null) return "The body must be a JSON object";
  const value = body as Record<string, unknown>;
  if (typeof value["message"] === "string") {
    const text = value["message"].trim();
    if (text === "") return "The message is empty";
    if (text.length > CHAT_MESSAGE_MAX_CHARS) {
      return `The message is longer than ${CHAT_MESSAGE_MAX_CHARS} characters`;
    }
    return { kind: "message", text };
  }
  if (typeof value["approve"] === "string" && value["approve"] !== "") {
    return { kind: "approve", toolUseId: value["approve"] };
  }
  if (typeof value["decline"] === "string" && value["decline"] !== "") {
    const reason = typeof value["reason"] === "string" ? value["reason"].trim().slice(0, 2000) : "";
    return { kind: "decline", toolUseId: value["decline"], reason: reason === "" ? null : reason };
  }
  return "Send `message`, `approve` or `decline`";
};

/**
 * The model and effort the request asks for, each defaulting when it is left
 * out, or why they cannot be had. Switching models between turns is safe: the
 * API drops thinking blocks a model cannot read.
 */
export const parseTurnOptions = (
  body: unknown,
): { readonly model: ChatModelId; readonly effort: ChatEffort } | string => {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const model = value["model"] ?? CHAT_MODEL;
  const effort = value["effort"] ?? DEFAULT_CHAT_EFFORT;
  if (!isChatModel(model)) return "There is no such model to chat with";
  if (!isChatEffort(effort)) return "There is no such effort";
  return { model, effort };
};

export const chatTurnFetch = (
  request: Request,
  env: Env,
  ctx: Ctx,
  route: ChatTurnRoute,
  deps: ChatTurnDeps = {},
): Promise<Response> => {
  if (request.method !== "POST") {
    return Promise.resolve(json(405, "Method not allowed", undefined, { allow: "POST" }));
  }
  return new Promise<Response>((answer) => {
    const scope = deps.scope ?? withDb;
    const work = scope(env, ctx, () => serveTurn(request, env, ctx, route, deps, answer)).catch(
      (error: unknown) => {
        console.error(`[git] chat turn failed: ${describeError(error)}`);
        answer(json(500, "The chat failed to answer"));
      },
    );
    ctx.waitUntil(work);
  });
};

const serveTurn = async (
  request: Request,
  env: Env,
  ctx: Ctx,
  route: ChatTurnRoute,
  deps: ChatTurnDeps,
  answer: (response: Response) => void,
): Promise<void> => {
  const limits = deps.limits ?? CHAT_LIMITS;
  const authed = await (deps.authenticate ?? authenticateRequest)(request, env);
  const userId = personOf(authed.principal);
  if (authed.refused || userId === null) return answer(json(401, "Sign in to chat"));
  const limited = await admissionFor(env).admit(request, authed.principal);
  if (limited) return answer(limited);

  const found = await getRepository(route.owner, route.repo);
  const access = found ? await repoAccess(authed.principal, toRepoForAccess(found)) : "none";
  if (!found || access === "none") return answer(json(404, "Not found"));
  const key: ChatKey = { id: route.chatId, userId, repositoryId: found.repository.id };
  const chat = await getChat(key);
  if (!chat) return answer(json(404, "No such chat"));

  const availability = await chatAvailability(env, authed.principal, found, access, {
    ...(deps.configured !== undefined ? { configured: deps.configured } : {}),
  });
  if (!availability.chat.ok) return answer(json(422, availability.chat.reason, "chat_unavailable"));
  const organizationId = availability.chat.organizationId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return answer(json(400, "The body must be JSON"));
  }
  const input = parseTurnInput(body);
  if (typeof input === "string") return answer(json(400, input));
  const options = parseTurnOptions(body);
  if (typeof options === "string") return answer(json(400, options));
  if (input.kind === "message") {
    if ((await turnsSince(userId, new Date(Date.now() - 24 * 60 * 60_000))) >= limits.turnsPerDay) {
      return answer(
        json(
          429,
          `You have sent ${limits.turnsPerDay} messages in the last day, the limit. Try again later.`,
        ),
      );
    }
  }

  const claimed = await claimTurn(key, limits.leaseMs);
  if (!claimed) return answer(json(409, "This chat is answering in another window", "chat_busy"));
  let held = claimed.runningSince!;
  const history = await loadMessages(chat.id);
  if (input.kind === "message" && history.length >= limits.maxMessages) {
    await finishTurn(key, held, {
      status: chat.status === "running" ? "idle" : chat.status,
      pendingAction: chat.pendingAction,
    });
    return answer(json(422, "This chat is full. Start a new chat to go on.", "chat_full"));
  }

  let reservation: string;
  try {
    reservation = await reserveAiSpend(organizationId, limits.reserveMicros);
  } catch (error) {
    await finishTurn(key, held, {
      status: chat.status === "running" ? "idle" : chat.status,
      pendingAction: chat.pendingAction,
    });
    if (error instanceof AiSpendCapExceededError) {
      return answer(json(422, SPEND_CAP_REACHED, "spend_cap_reached"));
    }
    throw error;
  }

  // ---- The turn streams from here ------------------------------------------
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const encoder = new TextEncoder();
  const stop = new AbortController();
  let open = true;
  const emit = (event: ChatTurnEvent): void => {
    if (!open) return;
    writer.write(encoder.encode(`${JSON.stringify(event)}\n`)).catch(() => {
      // The person went away: the turn stops at its next step.
      open = false;
      stop.abort();
    });
  };
  const headers = new Headers({
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  // A refreshed session, one line each.
  for (const cookie of authed.setCookies) headers.append("set-cookie", cookie);
  answer(new Response(stream.readable as unknown as BodyInit, { status: 200, headers }));

  let seq = history.length === 0 ? 0 : history[history.length - 1]!.seq;
  let current = claimed;
  const sandbox = availability.container.ok ? sandboxFor({ env, limits: limits.container }) : null;
  const owner = found.owner.slug;
  const name = found.repository.name;
  const username = (await getNamespaceForUser(userId))?.slug ?? null;
  const canWrite = access === "write" || access === "admin";
  // Autonomy is for what the person may change: without write access the chat asks, whatever it is set to.
  const autonomous = canWrite && claimed.autonomy === "full";
  const tools = chatTools(sandbox !== null);
  try {
    if (input.kind === "message" && history.length === 0 && chat.title === "New chat") {
      current = (await renameChat(key, titleFrom(input.text))) ?? current;
    }
    const outcome = await runTurn(input, {
      model: (deps.model ?? (() => anthropicChatModel(limits.stepTimeoutMs)))(),
      modelId: options.model,
      effort: options.effort,
      system: chatSystemPrompt({
        repository: `${owner}/${name}`,
        defaultBranch: found.repository.defaultBranch,
        ref: chat.ref,
        username,
        canWrite,
        autonomous: autonomous
          ? {
              agentPages: limits.autonomousAgentPages,
              budgetMicros: limits.autonomousBudgetMicros,
            }
          : null,
        container: sandbox !== null,
        containerReason: availability.container.ok ? null : availability.container.reason,
        site: siteOrigin(env),
      }),
      tools,
      autonomy: chatAutonomy({
        limits,
        repository: { owner, name },
        origin: siteOrigin(env),
        tools,
        atStart: autonomous ? "full" : "ask",
        // Read for each call: switching to `ask` stops this turn at its next change.
        mode: async () => (canWrite ? ((await getChat(key))?.autonomy ?? "ask") : "ask"),
        agentPages: (branches) => openAgentPages(found.repository.id, branches),
        drop: async (reason) => {
          await setChatAutonomy(key, "ask", reason);
          emit({ type: "autonomy", autonomy: "ask", reason });
        },
      }),
      toolContext: {
        api: actingApi(env, ctx, authed.principal, siteOrigin(env), deps.readers),
        principal: authed.principal,
        origin: siteOrigin(env),
        repository: { owner, name },
        chat: () => current,
        refreshChat: async () => (current = (await getChat(key)) ?? current),
        sandbox,
        limits,
        containerChanged: (running) => emit({ type: "container", running }),
      },
      limits,
      history: history.map((row) => ({ role: row.role, content: row.content })),
      pending: chat.status === "awaiting_approval" ? (chat.pendingAction ?? null) : null,
      spentMicros: chat.costMicros,
      append: async (messages) => {
        seq = await appendMessages(chat.id, seq, messages);
      },
      bill: async (usage) => {
        const costMicros = await recordWorkflowAiUsage({
          organizationId,
          workflowId: chatUsageSource(found.repository.id),
          runId: chat.id,
          model: options.model,
          usage,
        });
        await addChatUsage(chat.id, {
          inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
          outputTokens: usage.outputTokens,
          costMicros,
        });
        return costMicros;
      },
      heartbeat: async () => {
        const at = new Date();
        if (!(await touchTurn(key, held, at))) return false;
        held = at;
        await touchAiSpendReservation(reservation).catch(() => undefined);
        return true;
      },
      emit,
      signal: stop.signal,
    });
    await finishTurn(key, held, { status: outcome.status, pendingAction: outcome.pending });
    if (outcome.note) emit({ type: "error", message: outcome.note });
    emit({ type: "done", status: outcome.status, costMicros: outcome.costMicros });
  } catch (error) {
    console.error(`[git] chat turn ${chat.id} failed: ${describeError(error)}`);
    await finishTurn(key, held, { status: "idle", pendingAction: null }).catch(() => undefined);
    emit({
      type: "error",
      message: "The chat failed to answer. What it said so far is kept; try again.",
    });
    emit({ type: "done", status: "idle", costMicros: 0 });
  } finally {
    await releaseAiSpendReservation(reservation).catch(() => undefined);
    if (open) await writer.close().catch(() => undefined);
  }
};
