/**
 * Telling a chat what happened to a branch page it watches: a chat on
 * ombud.io that opened a page, or handed one to an agent, is
 * linked to it (`git_chat_pages`), and from then on a version pushed to it,
 * its checks finishing, a review of it done, it being marked ready, merged
 * or closed is queued for the chat (`git_chat_events`) and starts a turn of
 * the chat by itself, so a chat that started several agents is called back
 * when one of them is done.
 *
 * This module only queues: it writes the event's row and says when the chat
 * is owed a turn (`git_chats.wake_at`). Running the turn is the forge's
 * (`worker/src/chat/wake.ts`): its own callers send the chat to the jobs
 * queue at once, and its sweep (every two minutes) sends what the app
 * queued, since commit statuses are written in two places, the app's CI
 * (`ci/status.ts` `writeGitCommitStatus`) and the forge's status API, like
 * `ready-when-checks-pass.ts` and `ci-failures-to-agent.ts`.
 *
 * - **Once.** An event has a key (`dedupe_key`), unique per chat, and its row
 *   is kept after the chat was told, so a push, a status or a run delivered
 *   twice tells the chat once.
 * - **Numbers and flags only.** An event holds its kind, the page's id and
 *   counts, never anything a person or a repository wrote: what the chat's
 *   model reads of it is made by code (`worker/src/chat/events.ts`).
 * - **Bursts are one turn.** The chat is owed a turn {@link CHAT_WAKE_DELAY_MS}
 *   after the first event that waits, however many follow.
 * - **Not for what the chat did itself.** An event a person causes while
 *   their own chat's turn runs (`byUserId`) is the chat's own doing, through
 *   one of its tools: it already has the answer, and is not woken to hear it.
 *
 * Light on purpose, like the rest of `git/`: the forge's Worker imports it.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { db } from "../db/client.js";
import {
  type GitChatEventDetail,
  type GitChatEventKind,
  gitChatEvents,
  gitChatPages,
  gitChats,
  gitIssues,
  gitPullRequests,
  gitReviewFindings,
} from "../db/schema.js";
import { checksVerdict, headStatuses } from "./ci-failures-to-agent.js";

/** How long after the first waiting event a chat's turn starts, so a burst is one turn. */
export const CHAT_WAKE_DELAY_MS = 30_000;

export interface ChatEventInput {
  /** The page: `git_pull_requests.issue_id`. */
  readonly pullRequestId: string;
  readonly kind: GitChatEventKind;
  readonly detail?: GitChatEventDetail;
  /**
   * What tells this happening from another of its kind on the same page (a
   * version's number, a run's id). Left out for what happens once by
   * construction (a conditional update that only one writer wins).
   */
  readonly once?: string;
  /**
   * Who caused it, when a person did through the API. A chat of theirs whose
   * turn is running caused it itself and is not told.
   */
  readonly byUserId?: string | null;
  readonly at?: Date;
}

/**
 * Queues an event for every chat that watches the page, and marks each as
 * owed a turn. Answers the chats this made owed one (they were owed none),
 * for a caller that can to send them to the jobs queue: a chat already owed
 * a turn has a message on its way, or waits on its person.
 *
 * The event's row is written, and committed, before the chat is marked: the
 * turn that clears the mark looks for rows still waiting in the statement
 * that clears it (`worker/src/chat/store.ts` `markTold`), so a row written
 * while a turn starts is never left without a mark.
 */
export const queueChatEvent = async (event: ChatEventInput): Promise<string[]> => {
  const watching = await db
    .select({ chatId: gitChatPages.chatId, status: gitChats.status, userId: gitChats.userId })
    .from(gitChatPages)
    .innerJoin(gitChats, eq(gitChats.id, gitChatPages.chatId))
    .where(eq(gitChatPages.pullRequestId, event.pullRequestId));
  const told = watching.filter(
    (chat) =>
      !(event.byUserId != null && chat.status === "running" && chat.userId === event.byUserId),
  );
  if (told.length === 0) return [];
  const at = event.at ?? new Date();
  const key = `${event.pullRequestId}:${event.kind}:${event.once ?? crypto.randomUUID()}`;
  const queued = await db
    .insert(gitChatEvents)
    .values(
      told.map((chat) => ({
        id: crypto.randomUUID(),
        chatId: chat.chatId,
        pullRequestId: event.pullRequestId,
        kind: event.kind,
        detail: event.detail ?? {},
        dedupeKey: key,
        createdAt: at,
      })),
    )
    .onConflictDoNothing({ target: [gitChatEvents.chatId, gitChatEvents.dedupeKey] })
    .returning({ chatId: gitChatEvents.chatId });
  const chatIds = [...new Set(queued.map((row) => row.chatId))];
  if (chatIds.length === 0) return [];
  // The wait runs from the first event that waits: later ones join its turn.
  const owed = await db
    .update(gitChats)
    .set({ wakeAt: new Date(Date.now() + CHAT_WAKE_DELAY_MS) })
    .where(and(inArray(gitChats.id, chatIds), isNull(gitChats.wakeAt)))
    .returning({ id: gitChats.id });
  return owed.map((row) => row.id);
};

/**
 * {@link queueChatEvent} for a writer that must not fail because of it (a
 * push is handled, a status written, a page merged either way): logs and
 * moves on.
 */
export const queueChatEventQuietly = async (event: ChatEventInput): Promise<string[]> => {
  try {
    return await queueChatEvent(event);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(`[git] could not queue a ${event.kind} event for a chat: ${reason}`);
    return [];
  }
};

/** Whether any chat watches the page: asked before work that is only for an event. */
export const pageIsWatched = async (pullRequestId: string): Promise<boolean> => {
  const [row] = await db
    .select({ chatId: gitChatPages.chatId })
    .from(gitChatPages)
    .where(eq(gitChatPages.pullRequestId, pullRequestId))
    .limit(1);
  return row !== undefined;
};

/**
 * The checks on `sha` in the repository changed (a status was written, or a
 * page's head moved onto it): once they have settled, every chat watching an
 * open page whose head it is hears how they went. `passed` is every check
 * succeeding; a check that failed, or did not finish (cancelled, not run),
 * makes it not.
 *
 * Once per head and outcome: a rerun that turns a failing head green tells
 * the chat again, a second failure of the same head does not.
 */
export const queueChecksFinished = async (repositoryId: string, sha: string): Promise<string[]> => {
  const pages = await db
    .selectDistinct({ issueId: gitPullRequests.issueId })
    .from(gitPullRequests)
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .innerJoin(gitChatPages, eq(gitChatPages.pullRequestId, gitPullRequests.issueId))
    .where(
      and(
        eq(gitPullRequests.repositoryId, repositoryId),
        eq(gitPullRequests.headOid, sha),
        isNull(gitPullRequests.mergedAt),
        eq(gitIssues.state, "open"),
      ),
    );
  if (pages.length === 0) return [];
  const statuses = await headStatuses(repositoryId, sha);
  const verdict = checksVerdict(statuses);
  if (verdict === "none" || verdict === "pending") return [];
  const detail: GitChatEventDetail = {
    passed: verdict === "passed",
    failed: statuses.filter((status) => status.state === "failure").length,
    errored: statuses.filter((status) => status.state === "error").length,
  };
  const chats = new Set<string>();
  for (const page of pages) {
    for (const chatId of await queueChatEvent({
      pullRequestId: page.issueId,
      kind: "checks_finished",
      detail,
      once: `${sha}:${verdict}`,
    })) {
      chats.add(chatId);
    }
  }
  return [...chats];
};

/** {@link queueChecksFinished} for a writer that must not fail because of it. */
export const queueChecksFinishedQuietly = async (
  repositoryId: string,
  sha: string,
): Promise<string[]> => {
  try {
    return await queueChecksFinished(repositoryId, sha);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(`[git] could not queue finished checks on ${repositoryId}@${sha}: ${reason}`);
    return [];
  }
};

/**
 * A review of a page is done (a run of the forge's reviewers or of one
 * outside ended, or findings were written with no run to end): the chats
 * watching it hear, with what is open on the page now. `once` is the run.
 * Never throws.
 */
export const queueReviewDoneQuietly = async (
  pullRequestId: string,
  once?: string,
): Promise<string[]> => {
  try {
    if (!(await pageIsWatched(pullRequestId))) return [];
    return await queueChatEvent({
      pullRequestId,
      kind: "review_done",
      detail: await openFindingsTally(pullRequestId),
      ...(once === undefined ? {} : { once }),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(`[git] could not queue a finished review for a chat: ${reason}`);
    return [];
  }
};

/** A page's open findings, counted by how much they matter. */
export const openFindingsTally = async (
  pullRequestId: string,
): Promise<Required<Pick<GitChatEventDetail, "mustFix" | "shouldFix" | "notes">>> => {
  const rows = await db
    .select({ severity: gitReviewFindings.severity, count: sql<number>`count(*)::int` })
    .from(gitReviewFindings)
    .where(
      and(eq(gitReviewFindings.pullRequestId, pullRequestId), eq(gitReviewFindings.status, "open")),
    )
    .groupBy(gitReviewFindings.severity);
  const count = (severity: string): number =>
    rows.find((row) => row.severity === severity)?.count ?? 0;
  return { mustFix: count("must_fix"), shouldFix: count("should_fix"), notes: count("note") };
};
