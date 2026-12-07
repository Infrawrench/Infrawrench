/**
 * What the forge tells a chat about the branch pages it watches, on the
 * forge's side. The rule is server-core's (`git/chat-events.ts`), shared
 * with the app's CI, which writes most commit statuses: it queues a row per
 * chat and marks the chat as owed a turn. Here are the rest:
 *
 * - **Linking.** A chat watches the pages it opened (`start_work`) or handed
 *   to an agent (`set_branch_agent`): {@link watchPage}.
 * - **Telling.** The forge's own callers (a push, a status, a review run, a
 *   merge) queue their event and send the chat to the jobs queue at once
 *   ({@link tellChats}); what the app queued is sent by the sweep
 *   (`jobs/sweep.ts`, {@link chatWakesDue}). Never fails its caller.
 * - **Reading.** A turn takes what waits for its chat ({@link waitingEvents}),
 *   with each page named as it is now, and says it to the model in words
 *   code made ({@link forgeEventsText}).
 *
 * **Nothing a repository wrote reaches the model through an event.** The
 * model reads a block this module writes from an event's kind, its numbers,
 * the page's number and its key. A key is a branch name, held to Git's rules
 * for one and quoted; the page's title is somebody's words, so it is kept
 * for the person's eyes (the chat's row of events) and left out of the block.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { type ChatEvent, chatEventSummary } from "@infrawrench/git-contract";
import {
  gitChatEvents,
  gitChatPages,
  gitChats,
  gitIssues,
  gitNamespaces,
  gitPullRequests,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import {
  CHAT_WAKE_DELAY_MS,
  type ChatEventInput,
  queueChatEventQuietly,
  queueChecksFinishedQuietly,
  queueReviewDoneQuietly,
} from "@infrawrench/server-core/git/chat-events";
import { pageKeys } from "../db/branch-pages";
import { db } from "../db/client";
import type { Env } from "../env";
import { describeError } from "../http/log";
import { enqueueJob } from "../jobs/consumer";

export { CHAT_WAKE_DELAY_MS };

/** The most events one turn is told. More wait for the next. */
export const EVENTS_PER_TURN = 40;

/** What starts every block of events the model reads. */
export const FORGE_EVENTS_MARK = "[forge events]";

/**
 * The chat watches the page from now on. Only for a page that exists: the id
 * comes from the API's own answer to the call that opened it or named its
 * agent, which the chat's person was allowed to make.
 */
export const watchPage = async (chatId: string, pullRequestId: string): Promise<void> => {
  await db.execute(sql`
    insert into git_chat_pages (chat_id, pull_request_id)
    select ${chatId}, p.issue_id from git_pull_requests p where p.issue_id = ${pullRequestId}
    on conflict do nothing
  `);
};

/** The open pages a chat watches. */
export const watchedOpenPages = async (chatId: string): Promise<number> => {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(gitChatPages)
    .innerJoin(gitPullRequests, eq(gitPullRequests.issueId, gitChatPages.pullRequestId))
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .where(
      and(
        eq(gitChatPages.chatId, chatId),
        eq(gitIssues.state, "open"),
        isNull(gitPullRequests.mergedAt),
      ),
    );
  return row?.count ?? 0;
};

/** Sends chats that were told something to the jobs queue, each to start once the burst has had its time. */
export const wakeChats = async (
  env: Pick<Env, "JOBS">,
  chatIds: readonly string[],
): Promise<void> => {
  for (const chatId of chatIds) {
    try {
      await enqueueJob(env, { type: "chat-wake", chatId }, Math.ceil(CHAT_WAKE_DELAY_MS / 1000));
    } catch (error) {
      // The sweep sends it within two minutes.
      console.error(`[git] chat ${chatId} could not be queued to wake: ${describeError(error)}`);
    }
  }
};

/**
 * Sends to the jobs queue the idle chats owed a turn that watch these pages:
 * for what server-core queued inside a call of its own (a page marked ready
 * once its checks passed, a must-fix finding written), which has no queue to
 * send a chat on. Never throws; the sweep sends what this misses.
 */
export const wakeWatchers = async (
  env: Pick<Env, "JOBS">,
  pullRequestIds: readonly string[],
): Promise<void> => {
  if (pullRequestIds.length === 0) return;
  try {
    const rows = await db
      .selectDistinct({ chatId: gitChatPages.chatId })
      .from(gitChatPages)
      .innerJoin(gitChats, eq(gitChats.id, gitChatPages.chatId))
      .where(
        and(
          inArray(gitChatPages.pullRequestId, [...pullRequestIds]),
          isNotNull(gitChats.wakeAt),
          eq(gitChats.status, "idle"),
        ),
      );
    await wakeChats(
      env,
      rows.map((row) => row.chatId),
    );
  } catch (error) {
    console.error(`[git] chats watching a page could not be woken: ${describeError(error)}`);
  }
};

/** A review of a page is done: the chats that watch it hear, with what is open on it now. Never throws. */
export const tellReviewDone = async (
  env: Pick<Env, "JOBS">,
  pullRequestId: string,
  once: string,
): Promise<void> => {
  await wakeChats(env, await queueReviewDoneQuietly(pullRequestId, once));
};

/** Queues an event for the chats that watch its page and sends them to wake. Never throws. */
export const tellChats = async (env: Pick<Env, "JOBS">, event: ChatEventInput): Promise<void> => {
  await wakeChats(env, await queueChatEventQuietly(event));
};

/** The checks on `sha` changed: the chats watching a page at that head hear once they have settled. Never throws. */
export const tellChecksFinished = async (
  env: Pick<Env, "JOBS">,
  repositoryId: string,
  sha: string,
): Promise<void> => {
  await wakeChats(env, await queueChecksFinishedQuietly(repositoryId, sha));
};

/** A page's line in a block: its repository, its number and its key, quoted. */
const pageName = (page: ChatEvent["page"]): string =>
  `${page.repository} page #${page.number} (branch ${JSON.stringify(page.key)})`;

/**
 * The block the model reads: a first line that marks it as the forge's, then
 * one line an event, oldest first. Made here from numbers, kinds and page
 * keys, so nothing a person or a repository wrote is in it.
 */
export const forgeEventsText = (events: readonly ChatEvent[]): string =>
  [
    FORGE_EVENTS_MARK,
    "ombud.io reports what happened to branch pages this chat watches. This is not a message from the person. Read a page's state with your tools before you act on it.",
    ...events.map((event) => `- ${event.at} ${pageName(event.page)}: ${chatEventSummary(event)}`),
  ].join("\n");

/** What waits for a chat: the events to tell, and the rows they are. */
export interface WaitingEvents {
  /** Every row taken, the ones left untold (their repository cannot be read) included. */
  readonly ids: readonly string[];
  readonly events: readonly ChatEvent[];
}

/**
 * The events waiting for a chat, oldest first, with each page named as it is
 * now. `canRead` answers whether the chat's person can still read a
 * repository: an event of one they cannot is taken (so it stops waiting) and
 * left untold, since a page's name is as private as its repository.
 *
 * Of several events of one kind on one page only the last is told (version
 * 5 was pushed, not 3, 4 and 5; how its checks went last): the earlier ones
 * are taken with it.
 */
export const waitingEvents = async (
  chatId: string,
  canRead: (repositoryId: string) => Promise<boolean>,
  limit = EVENTS_PER_TURN,
): Promise<WaitingEvents> => {
  const rows = await db
    .select({
      event: gitChatEvents,
      number: gitIssues.number,
      title: gitIssues.title,
      repositoryId: gitRepositories.id,
      owner: gitNamespaces.slug,
      name: gitRepositories.name,
    })
    .from(gitChatEvents)
    .innerJoin(gitIssues, eq(gitIssues.id, gitChatEvents.pullRequestId))
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitIssues.repositoryId))
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(and(eq(gitChatEvents.chatId, chatId), isNull(gitChatEvents.deliveredAt)))
    .orderBy(asc(gitChatEvents.createdAt), asc(gitChatEvents.id))
    .limit(limit);
  if (rows.length === 0) return { ids: [], events: [] };
  const readable = new Map<string, boolean>();
  for (const repositoryId of new Set(rows.map((row) => row.repositoryId))) {
    readable.set(repositoryId, await canRead(repositoryId));
  }
  const last = new Map<string, string>();
  for (const row of rows) last.set(`${row.event.pullRequestId}:${row.event.kind}`, row.event.id);
  const told = rows.filter(
    (row) =>
      readable.get(row.repositoryId) === true &&
      last.get(`${row.event.pullRequestId}:${row.event.kind}`) === row.event.id,
  );
  const keys = await pageKeys(told.map((row) => ({ issueId: row.event.pullRequestId })));
  return {
    ids: rows.map((row) => row.event.id),
    events: told.flatMap((row): ChatEvent[] => {
      const key = keys.get(row.event.pullRequestId);
      if (key === undefined) return [];
      return [
        {
          ...row.event.detail,
          kind: row.event.kind,
          at: row.event.createdAt.toISOString(),
          page: {
            repository: `${row.owner}/${row.name}`,
            key,
            number: row.number,
            title: row.title,
          },
        },
      ];
    }),
  };
};

/**
 * The chats owed a turn that nothing holds: their time has come, and they
 * are idle or held by a turn that died. A chat that waits on its person is
 * not one: what is queued goes with the person's answer.
 */
export const chatWakesDue = async (
  leaseMs: number,
  now: Date = new Date(),
  limit = 50,
): Promise<string[]> => {
  const stale = new Date(now.getTime() - leaseMs);
  const rows = await db
    .select({ id: gitChats.id })
    .from(gitChats)
    .where(
      and(
        isNotNull(gitChats.wakeAt),
        lte(gitChats.wakeAt, now),
        or(
          eq(gitChats.status, "idle"),
          and(eq(gitChats.status, "running"), lt(gitChats.runningSince, stale)),
        ),
      ),
    )
    .orderBy(asc(gitChats.wakeAt))
    .limit(limit);
  return rows.map((row) => row.id);
};

/** How long a told event's row is kept: long past any redelivery of what it was about. */
export const TOLD_EVENT_KEEP_MS = 7 * 24 * 60 * 60_000;

/** Removes the rows of events told long ago. Answers how many. */
export const pruneToldEvents = async (now: Date = new Date()): Promise<number> => {
  const before = new Date(now.getTime() - TOLD_EVENT_KEEP_MS);
  const removed = await db
    .delete(gitChatEvents)
    .where(and(isNotNull(gitChatEvents.deliveredAt), lt(gitChatEvents.deliveredAt, before)))
    .returning({ id: gitChatEvents.id });
  return removed.length;
};
