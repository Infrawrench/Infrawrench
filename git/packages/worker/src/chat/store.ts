/**
 * The chats' rows (server-core `db/git-chat-schema.ts`). Every read is by
 * the chat's id *and* its person *and* its repository, so a chat is never
 * found by anyone else, whatever id they guess.
 *
 * A turn holds the chat by a lease on `running_since`: {@link claimTurn}
 * takes it with a conditional update, so two tabs cannot run two turns of
 * one conversation at once, and a turn that died is taken over once its
 * lease is old.
 */
import { and, asc, count, desc, eq, gt, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  type GitChatAutonomy,
  type GitChatPendingAction,
  type GitChatRole,
  type GitChatStatus,
  gitAgentLinks,
  gitChatMessages,
  gitChats,
  gitIssues,
  gitNamespaces,
  gitPullRequests,
} from "@infrawrench/server-core/db/schema";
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

/** Appends messages after `afterSeq`. The primary key refuses a second writer at the same place. */
export const appendMessages = async (
  chatId: string,
  afterSeq: number,
  messages: ReadonlyArray<{
    readonly role: GitChatRole;
    readonly content: unknown[];
    readonly autoRan?: readonly string[];
  }>,
): Promise<number> => {
  if (messages.length === 0) return afterSeq;
  await db.insert(gitChatMessages).values(
    messages.map((message, index) => ({
      chatId,
      seq: afterSeq + index + 1,
      role: message.role,
      content: message.content,
      ...(message.autoRan && message.autoRan.length > 0 ? { autoRan: [...message.autoRan] } : {}),
    })),
  );
  return afterSeq + messages.length;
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
 * first block is text (a tool's answer is a user message too, and is not one).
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
