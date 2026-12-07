/**
 * The chats' rows (server-core `db/git-chat-schema.ts`). Every read is by
 * the chat's id *and* its person *and* its repository, so a chat is never
 * found by anyone else, whatever id they guess.
 *
 * A turn holds the chat by a lease on `running_since`: {@link claimTurn}
 * takes it with a conditional update, so two tabs cannot run two turns of
 * one conversation at once, and a turn that died is taken over once its
 * lease is old.
 *
 * A chat is owed a turn the forge starts by itself while `wake_at` is set
 * (`events.ts`, `wake.ts`). The mark is cleared in the transaction that
 * writes the events into the conversation ({@link appendMessages}), so a turn
 * that dies before it has told them leaves the chat still owed one.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import {
  type GitChatAutonomy,
  type GitChatBootstrap,
  type GitChatMessageEvents,
  type GitChatPendingAction,
  type GitChatRole,
  type GitChatStatus,
  gitAgentLinks,
  gitChatEvents,
  gitChatMessages,
  gitChats,
  gitIssues,
  gitNamespaces,
  gitPullRequests,
} from "@infrawrench/server-core/db/schema";
import { CHAT_WAKE_DELAY_MS } from "@infrawrench/server-core/git/chat-events";
import { liveGitWorkspaceId } from "@infrawrench/server-core/git/workspace";
import { db } from "../db/client";

export type ChatRow = typeof gitChats.$inferSelect;
export type ChatMessageRow = typeof gitChatMessages.$inferSelect;

export interface ChatKey {
  readonly id: string;
  readonly userId: string;
  readonly repositoryId: string;
}

const byKey = (key: ChatKey) =>
  and(
    eq(gitChats.id, key.id),
    eq(gitChats.userId, key.userId),
    eq(gitChats.repositoryId, key.repositoryId),
  );

/** The organisation a person's own namespace is connected to, while they are still in it. */
export const personalWorkspaceOrganization = async (userId: string): Promise<string | null> => {
  const [row] = await db
    .select({ organizationId: liveGitWorkspaceId })
    .from(gitNamespaces)
    .where(and(eq(gitNamespaces.userId, userId), eq(gitNamespaces.kind, "user")))
    .limit(1);
  return row?.organizationId ?? null;
};

export const newChatId = (): string => `chat_${crypto.randomUUID().replaceAll("-", "")}`;

/** A new chat, and the person's oldest on this repository removed past `keep`. */
export const createChat = async (
  input: {
    readonly repositoryId: string;
    readonly userId: string;
    readonly title: string;
    readonly ref: string;
    /** `ask` when omitted. */
    readonly autonomy?: GitChatAutonomy;
    /** For a chat that builds a project (`bootstrap.ts`). */
    readonly bootstrap?: GitChatBootstrap;
  },
  keep: number,
): Promise<ChatRow> => {
  const [row] = await db
    .insert(gitChats)
    .values({ id: newChatId(), ...input })
    .returning();
  const older = await db
    .select({ id: gitChats.id })
    .from(gitChats)
    .where(and(eq(gitChats.userId, input.userId), eq(gitChats.repositoryId, input.repositoryId)))
    .orderBy(desc(gitChats.updatedAt))
    .offset(keep);
  if (older.length > 0) {
    await db.delete(gitChats).where(
      inArray(
        gitChats.id,
        older.map((chat) => chat.id),
      ),
    );
  }
  return row!;
};

export const listChats = (
  userId: string,
  repositoryId: string,
  limit: number,
): Promise<ChatRow[]> =>
  db
    .select()
    .from(gitChats)
    .where(and(eq(gitChats.userId, userId), eq(gitChats.repositoryId, repositoryId)))
    .orderBy(desc(gitChats.updatedAt))
    .limit(limit);

export const getChat = async (key: ChatKey): Promise<ChatRow | null> => {
  const [row] = await db.select().from(gitChats).where(byKey(key)).limit(1);
  return row ?? null;
};

/**
 * A chat by its id alone: for the forge's own work on it (a turn it starts
 * for the chat's person), never for a request, which names its person.
 */
export const getChatById = async (id: string): Promise<ChatRow | null> => {
  const [row] = await db.select().from(gitChats).where(eq(gitChats.id, id)).limit(1);
  return row ?? null;
};

export const renameChat = async (key: ChatKey, title: string): Promise<ChatRow | null> => {
  const [row] = await db
    .update(gitChats)
    .set({ title, updatedAt: new Date() })
    .where(byKey(key))
    .returning();
  return row ?? null;
};

/**
 * Sets who decides on the chat's changes. `note` is why, when a limit put it
 * back to `ask`; the person setting the mode clears it.
 */
export const setChatAutonomy = async (
  key: ChatKey,
  autonomy: GitChatAutonomy,
  note: string | null,
): Promise<ChatRow | null> => {
  const [row] = await db
    .update(gitChats)
    .set({ autonomy, autonomyNote: note })
    .where(byKey(key))
    .returning();
  return row ?? null;
};

/**
 * Which of these branches of a repository have an open branch page with an
 * agent named on it now: what an autonomous chat's limit counts
 * (`autonomy.ts`). A fork's branch of the same name is not one of them.
 */
export const openAgentPages = async (
  repositoryId: string,
  branches: readonly string[],
): Promise<string[]> => {
  if (branches.length === 0) return [];
  const rows = await db
    .select({ branch: gitPullRequests.headRef })
    .from(gitPullRequests)
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .innerJoin(gitAgentLinks, eq(gitAgentLinks.pullRequestId, gitPullRequests.issueId))
    .where(
      and(
        eq(gitPullRequests.repositoryId, repositoryId),
        eq(gitPullRequests.headRepositoryId, repositoryId),
        inArray(gitPullRequests.headRef, [...branches]),
        eq(gitIssues.state, "open"),
      ),
    )
    .orderBy(asc(gitPullRequests.headRef));
  return [...new Set(rows.map((row) => row.branch))];
};

export const deleteChat = async (key: ChatKey): Promise<boolean> =>
  (await db.delete(gitChats).where(byKey(key)).returning({ id: gitChats.id })).length > 0;

export const loadMessages = (chatId: string): Promise<ChatMessageRow[]> =>
  db
    .select()
    .from(gitChatMessages)
    .where(eq(gitChatMessages.chatId, chatId))
    .orderBy(asc(gitChatMessages.seq));

/**
 * Appends messages after `afterSeq`. The primary key refuses a second writer at the same place.
 *
 * A message that carries the forge's events (`forgeEvents`) is written in one
 * transaction with marking `told`, the rows it was made from, as told, and
 * with the chat's `wake_at`: cleared, or moved on when more wait (an event
 * queued since these were read). So the events are in the conversation
 * exactly when they stop waiting, whatever dies in between.
 */
export const appendMessages = async (
  chatId: string,
  afterSeq: number,
  messages: ReadonlyArray<{
    readonly role: GitChatRole;
    readonly content: unknown[];
    readonly autoRan?: readonly string[];
    readonly forgeEvents?: GitChatMessageEvents;
  }>,
  told: readonly string[] = [],
): Promise<number> => {
  if (messages.length === 0) return afterSeq;
  const rows = messages.map((message, index) => ({
    chatId,
    seq: afterSeq + index + 1,
    role: message.role,
    content: message.content,
    ...(message.autoRan && message.autoRan.length > 0 ? { autoRan: [...message.autoRan] } : {}),
    forgeEvents: message.forgeEvents ?? null,
  }));
  if (!messages.some((message) => message.forgeEvents !== undefined)) {
    await db.insert(gitChatMessages).values(rows);
    return afterSeq + messages.length;
  }
  await db.transaction(async (tx) => {
    await tx.insert(gitChatMessages).values(rows);
    await markTold(tx, chatId, told);
  });
  return afterSeq + messages.length;
};

type Executor = Pick<typeof db, "update">;

/**
 * Marks events as told and sets when the chat is next owed a turn: never,
 * or a burst's wait from now when others still wait. The rows first, then
 * the chat, whose update looks for rows still waiting: `queueChatEvent`
 * writes its row before it marks the chat, so one of the two sees the other.
 */
const markTold = async (
  executor: Executor,
  chatId: string,
  ids: readonly string[],
  now: Date = new Date(),
): Promise<void> => {
  if (ids.length > 0) {
    await executor
      .update(gitChatEvents)
      .set({ deliveredAt: now })
      .where(
        and(
          eq(gitChatEvents.chatId, chatId),
          inArray(gitChatEvents.id, [...ids]),
          isNull(gitChatEvents.deliveredAt),
        ),
      );
  }
  const next = new Date(now.getTime() + CHAT_WAKE_DELAY_MS);
  await executor
    .update(gitChats)
    .set({
      wakeAt: sql`case when exists (
        select 1 from git_chat_events waiting
        where waiting.chat_id = ${chatId} and waiting.delivered_at is null
      ) then ${next.toISOString()}::timestamp else null end`,
    })
    .where(eq(gitChats.id, chatId));
};

/**
 * Takes events off a chat's queue without a message: the ones a turn found
 * it could not tell (a repository its person can no longer read), or none,
 * to set `wake_at` from what is left.
 */
export const settleWake = (chatId: string, ids: readonly string[] = []): Promise<void> =>
  markTold(db, chatId, ids);

/**
 * The chat is owed no turn of the forge's any more, though events wait: it
 * cannot run one now (nobody to bill, its budget spent, full, its person
 * gone from the repository). They go with the person's next turn.
 */
export const leaveWake = async (chatId: string): Promise<void> => {
  await db.update(gitChats).set({ wakeAt: null }).where(eq(gitChats.id, chatId));
};

/** The chat's turn is put off until `at`. */
export const postponeWake = async (chatId: string, at: Date): Promise<void> => {
  await db
    .update(gitChats)
    .set({ wakeAt: at })
    .where(and(eq(gitChats.id, chatId), isNotNull(gitChats.wakeAt)));
};

/** Keeps the model and effort of the person's turn, for the turns the forge starts. */
export const rememberChoice = async (
  chatId: string,
  choice: { readonly model: string; readonly effort: string },
): Promise<void> => {
  await db.update(gitChats).set(choice).where(eq(gitChats.id, chatId));
};

/**
 * Takes the chat for a turn: from `idle` or `awaiting_approval`, or from a
 * `running` whose lease is older than `leaseMs`. Null when another turn
 * holds it.
 */
export const claimTurn = async (
  key: ChatKey,
  leaseMs: number,
  now: Date = new Date(),
): Promise<ChatRow | null> => {
  const stale = new Date(now.getTime() - leaseMs);
  const [row] = await db
    .update(gitChats)
    .set({ status: "running", runningSince: now, updatedAt: now })
    .where(
      and(
        byKey(key),
        or(
          inArray(gitChats.status, ["idle", "awaiting_approval"]),
          and(eq(gitChats.status, "running"), lt(gitChats.runningSince, stale)),
        ),
      ),
    )
    .returning();
  return row ?? null;
};

/**
 * Takes the chat for a turn the forge starts: only a chat that is owed one
 * whose time has come, from `idle` or from a `running` whose lease is older
 * than `leaseMs`. Never from `awaiting_approval`: what is queued then goes
 * with the person's answer. Null when it is not owed one, not yet, or another
 * turn holds it; one conditional update, so two deliveries of a job take it
 * once.
 */
export const claimWake = async (
  chatId: string,
  leaseMs: number,
  now: Date = new Date(),
): Promise<ChatRow | null> => {
  const stale = new Date(now.getTime() - leaseMs);
  const [row] = await db
    .update(gitChats)
    .set({ status: "running", runningSince: now, updatedAt: now })
    .where(
      and(
        eq(gitChats.id, chatId),
        isNotNull(gitChats.wakeAt),
        lte(gitChats.wakeAt, now),
        or(
          eq(gitChats.status, "idle"),
          and(eq(gitChats.status, "running"), lt(gitChats.runningSince, stale)),
        ),
      ),
    )
    .returning();
  return row ?? null;
};

/** Gives the lease back, with what the chat waits on next. Only the turn that holds it can. */
export const finishTurn = async (
  key: ChatKey,
  heldSince: Date,
  next: {
    readonly status: Exclude<GitChatStatus, "running">;
    readonly pendingAction: GitChatPendingAction | null;
  },
): Promise<void> => {
  await db
    .update(gitChats)
    .set({
      status: next.status,
      pendingAction: next.pendingAction,
      runningSince: null,
      updatedAt: new Date(),
    })
    .where(and(byKey(key), eq(gitChats.status, "running"), eq(gitChats.runningSince, heldSince)));
};

/** Keeps the lease from aging out under a long turn. */
export const touchTurn = async (key: ChatKey, heldSince: Date, now: Date): Promise<boolean> =>
  (
    await db
      .update(gitChats)
      .set({ runningSince: now })
      .where(and(byKey(key), eq(gitChats.status, "running"), eq(gitChats.runningSince, heldSince)))
      .returning({ id: gitChats.id })
  ).length > 0;

export const addChatUsage = async (
  chatId: string,
  usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costMicros: number;
  },
): Promise<void> => {
  await db
    .update(gitChats)
    .set({
      inputTokens: sql`${gitChats.inputTokens} + ${usage.inputTokens}`,
      outputTokens: sql`${gitChats.outputTokens} + ${usage.outputTokens}`,
      costMicros: sql`${gitChats.costMicros} + ${usage.costMicros}`,
    })
    .where(eq(gitChats.id, chatId));
};

/**
 * Messages a person has sent to any chat since `since`: a user message whose
 * first block is text (a tool's answer is a user message too, and is not
 * one), and that the forge did not start (its events are a text block too).
 */
export const turnsSince = async (userId: string, since: Date): Promise<number> => {
  const [row] = await db
    .select({ n: count() })
    .from(gitChatMessages)
    .innerJoin(gitChats, eq(gitChats.id, gitChatMessages.chatId))
    .where(
      and(
        eq(gitChats.userId, userId),
        eq(gitChatMessages.role, "user"),
        gt(gitChatMessages.createdAt, since),
        sql`${gitChatMessages.content}->0->>'type' = 'text'`,
        sql`coalesce((${gitChatMessages.forgeEvents}->>'woke')::boolean, false) = false`,
      ),
    );
  return row?.n ?? 0;
};

/** Turns the forge has started in any chat of a person's since `since`. */
export const wakesSince = async (userId: string, since: Date): Promise<number> => {
  const [row] = await db
    .select({ n: count() })
    .from(gitChatMessages)
    .innerJoin(gitChats, eq(gitChats.id, gitChatMessages.chatId))
    .where(
      and(
        eq(gitChats.userId, userId),
        gt(gitChatMessages.createdAt, since),
        sql`(${gitChatMessages.forgeEvents}->>'woke')::boolean`,
      ),
    );
  return row?.n ?? 0;
};

/** A person's containers: those started after `runningSince` and still marked, and those started after `daySince`. */
export const containerCounts = async (
  userId: string,
  runningSince: Date,
  daySince: Date,
): Promise<{ readonly running: number; readonly today: number }> => {
  const [row] = await db
    .select({
      running:
        sql<number>`count(*) filter (where ${and(isNotNull(gitChats.sandboxCommit), gt(gitChats.sandboxStartedAt, runningSince))})`.mapWith(
          Number,
        ),
      // The comparisons go through `gt`, so the column encodes the dates: a
      // bare `Date` in a `sql` template reaches postgres-js unencoded and the
      // query throws.
      today:
        sql<number>`count(*) filter (where ${gt(gitChats.sandboxStartedAt, daySince)})`.mapWith(
          Number,
        ),
    })
    .from(gitChats)
    .where(and(eq(gitChats.userId, userId), isNotNull(gitChats.sandboxStartedAt)));
  return { running: row?.running ?? 0, today: row?.today ?? 0 };
};

export const markContainer = async (
  chatId: string,
  commit: string,
  startedAt: Date,
): Promise<void> => {
  await db
    .update(gitChats)
    .set({
      sandboxCommit: commit,
      sandboxStartedAt: startedAt,
      sandboxStarts: sql`${gitChats.sandboxStarts} + 1`,
    })
    .where(eq(gitChats.id, chatId));
};

/** The chat has no container any more. `sandbox_started_at` stays: the daily count reads it. */
export const clearContainer = async (chatId: string): Promise<void> => {
  await db.update(gitChats).set({ sandboxCommit: null }).where(eq(gitChats.id, chatId));
};
