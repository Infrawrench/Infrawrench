/**
 * A turn of a chat that the forge starts: something happened to a branch
 * page the chat watches (`events.ts`), nobody is typing, and the chat should
 * hear about it and carry on. The `chat-wake` job of the jobs queue
 * (`jobs/consumer.ts`), sent with a burst's wait when an event is queued
 * and again by the sweep for a chat that is owed a turn and has no message
 * on its way.
 *
 * **It acts as the chat's person and nobody else.** The turn runs through
 * the same runner as one they sent (`run.ts`): `repoAccess` for them now,
 * the organisation that would pay for a turn they sent, the same tools
 * through `acting-api.ts`. So it does what they may do today, not what they
 * could when the chat began, and a tool that changes the forge follows the
 * chat's autonomy mode: it parks for approval in `ask`, or runs within
 * `autonomy.ts`'s bounds in `full`. Nothing here reads a credential: the person
 * is the chat's `user_id`, as a session of theirs would say.
 *
 * **Safe to repeat.** The lease is one conditional update (`claimWake`):
 * only an idle chat that is owed a turn whose time has come is taken, so a
 * message delivered twice runs one turn, and the second finds the chat
 * running, or no longer owed anything. The events stop waiting in the
 * transaction that writes them into the conversation, so a turn that dies
 * before it leaves them queued and one that dies after never tells them
 * again.
 *
 * **When it does not run.**
 * - The chat waits on its person (`awaiting_approval`): the events stay
 *   queued and go with their answer, since a call they have not answered is
 *   still open in the conversation.
 * - A turn is running: the message is sent again a little later.
 * - The chat cannot run a turn now (its person lost the repository, nobody
 *   to bill, the spend cap, its budget, full): it stops being owed one
 *   (`leaveWake`), and what is queued goes with its person's next turn.
 * - Its person's chats were woken `wakesPerDay` times in a day: it waits an
 *   hour.
 */
import { AiSpendCapExceededError, reserveAiSpend } from "@infrawrench/server-core/billing/ai-usage";
import { DEFAULT_CHAT_EFFORT, isChatEffort, isChatModel } from "@infrawrench/git-contract";
import type { Principal } from "../auth/principal";
import { repoAccess } from "../auth/repo-access";
import { getRepositoryById, toRepoForAccess } from "../db/repositories";
import type { Env } from "../env";
import type { Ctx } from "../http/router";
import type { JobOutcome } from "../jobs/consumer";
import type { RepoReaderFactory } from "../repo/select";
import { type ChatModel, anthropicChatModel } from "./agent";
import { CHAT_LIMITS, CHAT_MODEL, type ChatLimits, chatAvailability } from "./policy";
import { runClaimedTurn } from "./run";
import {
  type ChatKey,
  claimWake,
  finishTurn,
  getChatById,
  leaveWake,
  loadMessages,
  postponeWake,
  wakesSince,
} from "./store";

/** How long until a message is tried again when its chat is busy. */
const BUSY_RETRY_SECONDS = 30;

/** A wait the message itself carries. A longer one is the sweep's to end. */
const LONGEST_CARRIED_WAIT_SECONDS = 120;

export interface ChatWakeDeps {
  readonly limits?: ChatLimits;
  /** The model to talk to. Tests pass a scripted one. */
  readonly model?: () => ChatModel;
  readonly configured?: boolean;
  readonly readers?: RepoReaderFactory;
  readonly now?: () => Date;
}

/** The chat's person, as a session of theirs would be. */
const personPrincipal = (userId: string): Principal => ({
  kind: "user",
  userId,
  via: "session",
  scopes: null,
  credentialId: null,
});

/**
 * Runs the turn a chat is owed, if it is owed one and can run it now.
 * Answers `again` when the message should come back by itself.
 */
export const runChatWakeJob = async (
  env: Env,
  ctx: Ctx,
  chatId: string,
  deps: ChatWakeDeps = {},
): Promise<JobOutcome> => {
  const limits = deps.limits ?? CHAT_LIMITS;
  const now = (deps.now ?? (() => new Date()))();
  const chat = await getChatById(chatId);
  if (!chat || chat.wakeAt === null) return {};
  // Its person answers a call first; what is queued goes with their answer.
  if (chat.status === "awaiting_approval") return {};
  const wait = Math.ceil((chat.wakeAt.getTime() - now.getTime()) / 1000);
  if (wait > 0) return wait <= LONGEST_CARRIED_WAIT_SECONDS ? { again: wait } : {};

  const principal = personPrincipal(chat.userId);
  const found = await getRepositoryById(chat.repositoryId);
  const access = found ? await repoAccess(principal, toRepoForAccess(found)) : "none";
  if (!found || access === "none") {
    await leaveWake(chat.id);
    return {};
  }
  const availability = await chatAvailability(env, principal, found, access, {
    ...(deps.configured !== undefined ? { configured: deps.configured } : {}),
  });
  if (!availability.chat.ok || chat.costMicros >= limits.chatBudgetMicros) {
    await leaveWake(chat.id);
    return {};
  }
  const day = new Date(now.getTime() - 24 * 60 * 60_000);
  if ((await wakesSince(chat.userId, day)) >= limits.wakesPerDay) {
    await postponeWake(chat.id, new Date(now.getTime() + 60 * 60_000));
    return {};
  }

  const key: ChatKey = { id: chat.id, userId: chat.userId, repositoryId: chat.repositoryId };
  const claimed = await claimWake(chat.id, limits.leaseMs, now);
  // Another turn holds it, or took what was owed since it was read.
  if (!claimed) return { again: BUSY_RETRY_SECONDS };
  const held = claimed.runningSince!;
  const history = await loadMessages(chat.id);
  if (history.length >= limits.maxMessages) {
    await finishTurn(key, held, { status: "idle", pendingAction: null });
    await leaveWake(chat.id);
    return {};
  }
  let reservation: string;
  try {
    reservation = await reserveAiSpend(availability.chat.organizationId, limits.reserveMicros);
  } catch (error) {
    await finishTurn(key, held, { status: "idle", pendingAction: null });
    if (!(error instanceof AiSpendCapExceededError)) throw error;
    await leaveWake(chat.id);
    return {};
  }

  // A queue consumer is not given forever: the turn stops at its next step past the deadline.
  const stop = new AbortController();
  const deadline = setTimeout(() => stop.abort(), limits.wakeDeadlineMs);
  try {
    await runClaimedTurn({
      env,
      ctx,
      principal,
      found,
      access,
      availability,
      organizationId: availability.chat.organizationId,
      key,
      chat,
      claimed,
      history,
      input: { kind: "wake" },
      options: {
        model: isChatModel(chat.model) ? chat.model : CHAT_MODEL,
        effort: isChatEffort(chat.effort) ? chat.effort : DEFAULT_CHAT_EFFORT,
      },
      limits,
      reservation,
      model: (deps.model ?? (() => anthropicChatModel(limits.stepTimeoutMs)))(),
      readers: deps.readers,
      // Nobody is connected: an open page follows the chat as it is stored (`web` `live.ts`).
      emit: () => undefined,
      signal: stop.signal,
    });
  } finally {
    clearTimeout(deadline);
  }
  return {};
};
