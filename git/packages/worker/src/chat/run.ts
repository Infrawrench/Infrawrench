/**
 * A turn of a chat, once it is decided that it runs and the chat's lease is
 * taken: the same for a turn the person sent (`route.ts`) and one the forge
 * starts for what happened to the pages the chat watches (`wake.ts`). Both
 * act as the chat's person through the same tool context, are billed to the
 * same organisation and write the same conversation, so a turn nobody was
 * there for can do nothing one of theirs could not.
 *
 * What the forge has queued for the chat is read here, for either kind: it
 * is the whole of a turn the forge starts, and goes with a turn the person
 * starts. It is taken off the queue in the transaction that writes it into
 * the conversation (`store.ts` `appendMessages`).
 */
import {
  recordWorkflowAiUsage,
  releaseAiSpendReservation,
  touchAiSpendReservation,
} from "@infrawrench/server-core/billing/ai-usage";
import type { ChatEffort, ChatModelId, ChatTurnEvent } from "@infrawrench/git-contract";
import type { RepoAccess } from "../auth/access";
import type { Principal } from "../auth/principal";
import { repoAccess } from "../auth/repo-access";
import { getNamespaceForUser } from "../db/namespaces";
import { type RepositoryWithOwner, getRepositoryById, toRepoForAccess } from "../db/repositories";
import { type Env, siteOrigin } from "../env";
import { describeError } from "../http/log";
import type { Ctx } from "../http/router";
import type { RepoReaderFactory } from "../repo/select";
import { actingApi } from "./acting-api";
import { type ChatModel, type TurnInput, runTurn } from "./agent";
import { chatAutonomy } from "./autonomy";
import { waitingEvents, wakeChats } from "./events";
import { type Availability, type ChatLimits, chatUsageSource } from "./policy";
import { bootstrapSystemPrompt, chatSystemPrompt } from "./prompts";
import { sandboxFor } from "./sandbox";
import {
  type ChatKey,
  type ChatMessageRow,
  type ChatRow,
  addChatUsage,
  appendMessages,
  finishTurn,
  getChat,
  getChatById,
  openAgentPages,
  rememberChoice,
  renameChat,
  setChatAutonomy,
  settleWake,
  touchTurn,
} from "./store";
import { chatTools } from "./tools";
import { titleFrom } from "./views";

/** What the person sent. */
export type PersonInput = Exclude<TurnInput, { readonly kind: "event" }>;

export interface ClaimedTurn {
  readonly env: Env;
  readonly ctx: Ctx;
  /** Who the turn acts as: the chat's person. */
  readonly principal: Principal;
  readonly found: RepositoryWithOwner;
  /** `repoAccess` for them now. */
  readonly access: RepoAccess;
  readonly availability: Availability;
  /** Who pays. */
  readonly organizationId: string;
  readonly key: ChatKey;
  /** The chat as it was before the lease was taken: what it waited on. */
  readonly chat: ChatRow;
  /** The chat as the claim answered it. */
  readonly claimed: ChatRow;
  readonly history: readonly ChatMessageRow[];
  /** What the person sent, or `wake`: the forge's turn, made of what is queued for the chat. */
  readonly input: PersonInput | { readonly kind: "wake" };
  readonly options: { readonly model: ChatModelId; readonly effort: ChatEffort };
  readonly limits: ChatLimits;
  /** The hold on the organisation's pool, released when the turn ends. */
  readonly reservation: string;
  readonly model: ChatModel;
  readonly readers?: RepoReaderFactory | undefined;
  /** Tells whoever watches the turn. A turn nobody watches is given one that does nothing. */
  emit(event: ChatTurnEvent): void;
  readonly signal: AbortSignal;
}

/**
 * Runs the turn to its end and gives the lease back. Never throws: a failure
 * is logged, told through `emit`, and leaves the chat idle with what it said
 * so far.
 */
export const runClaimedTurn = async (turn: ClaimedTurn): Promise<void> => {
  const { env, ctx, principal, found, access, availability, key, chat, history, limits, emit } =
    turn;
  const { organizationId, options, reservation } = turn;
  let held = turn.claimed.runningSince!;
  let current = turn.claimed;
  let seq = history.length === 0 ? 0 : history[history.length - 1]!.seq;
  const sandbox = availability.container.ok ? sandboxFor({ env, limits: limits.container }) : null;
  const owner = found.owner.slug;
  const name = found.repository.name;
  const canWrite = access === "write" || access === "admin";
  // Autonomy is for what the person may change: without write access the chat asks, whatever it is set to.
  const autonomous = canWrite && turn.claimed.autonomy === "full";
  const tools = chatTools(sandbox !== null);
  try {
    const username = (await getNamespaceForUser(key.userId))?.slug ?? null;
    // A page's name is as private as its repository: only what the person can still read is told.
    const waiting = await waitingEvents(chat.id, async (repositoryId) => {
      if (repositoryId === found.repository.id) return true;
      const other = await getRepositoryById(repositoryId);
      return other !== null && (await repoAccess(principal, toRepoForAccess(other))) !== "none";
    });
    if (waiting.events.length === 0) {
      // Nothing to tell, or only what cannot be told: those stop waiting.
      await settleWake(chat.id, waiting.ids);
      if (turn.input.kind === "wake") {
        await finishTurn(key, held, { status: "idle", pendingAction: null });
        emit({ type: "done", status: "idle", costMicros: 0 });
        return;
      }
    }
    const input: TurnInput =
      turn.input.kind === "wake" ? { kind: "event", events: waiting.events } : turn.input;
    if (input.kind === "message" && history.length === 0 && chat.title === "New chat") {
      current = (await renameChat(key, titleFrom(input.text))) ?? current;
    }
    // What the person chose is what a turn the forge starts answers with.
    if (
      turn.input.kind !== "wake" &&
      (chat.model !== options.model || chat.effort !== options.effort)
    ) {
      await rememberChoice(chat.id, options);
    }
    const prompt = {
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
    };
    const outcome = await runTurn(input, {
      model: turn.model,
      modelId: options.model,
      effort: options.effort,
      // A chat that builds a project is told the project too (`bootstrap.ts`), for both person and woken turns.
      system: chat.bootstrap
        ? bootstrapSystemPrompt(prompt, {
            bootstrap: chat.bootstrap,
            autonomy: turn.claimed.autonomy,
          })
        : chatSystemPrompt(prompt),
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
        api: actingApi(env, ctx, principal, siteOrigin(env), turn.readers),
        principal,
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
      events: waiting.events,
      spentMicros: chat.costMicros,
      append: async (messages) => {
        seq = await appendMessages(chat.id, seq, messages, waiting.ids);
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
      signal: turn.signal,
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
    // An event queued while the turn ran (after it had read what waited) is owed its own.
    await wakeIfOwed(env, chat.id);
  }
};

/** Sends the chat to the jobs queue when it is still owed a turn. Never throws: the sweep sends it otherwise. */
const wakeIfOwed = async (env: Env, chatId: string): Promise<void> => {
  try {
    const after = await getChatById(chatId);
    if (after && after.wakeAt !== null && after.status === "idle") await wakeChats(env, [chatId]);
  } catch (error) {
    console.error(
      `[git] chat ${chatId} could not be looked at after its turn: ${describeError(error)}`,
    );
  }
};
