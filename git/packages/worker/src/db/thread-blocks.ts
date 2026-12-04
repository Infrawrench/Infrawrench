/**
 * One thread waiting on another (`git_thread_blocks`): a branch page that
 * cannot merge, or an issue that cannot start, until another thread is
 * closed. The two ends may be in different repositories, so nothing here
 * decides who may see either end: `api/views/thread-blocks.ts` does, per
 * reader.
 *
 * A link and its two timeline events are written in one transaction, and so
 * is their removal, so a timeline never says a link exists that does not.
 */
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { gitIssues, gitThreadBlocks } from "@infrawrench/server-core/db/schema";
import { db, isUniqueViolation, newId } from "./client";
import { type IssueRow, addTimelineEvent } from "./threads";

export type ThreadBlockRow = typeof gitThreadBlocks.$inferSelect;

/** What a thread waits on, oldest link first. */
export const blockersOf = (issueId: string): Promise<ThreadBlockRow[]> =>
  db
    .select()
    .from(gitThreadBlocks)
    .where(eq(gitThreadBlocks.blockedIssueId, issueId))
    .orderBy(asc(gitThreadBlocks.createdAt), asc(gitThreadBlocks.id));

/** The most links read on the side nobody caps: the threads one thread blocks. */
const BLOCKING_READ = 200;

/** What waits on a thread, oldest link first. */
export const blockedByThis = (issueId: string): Promise<ThreadBlockRow[]> =>
  db
    .select()
    .from(gitThreadBlocks)
    .where(eq(gitThreadBlocks.blockingIssueId, issueId))
    .orderBy(asc(gitThreadBlocks.createdAt), asc(gitThreadBlocks.id))
    .limit(BLOCKING_READ);

/** How many open threads a thread waits on, wherever they are. What holds its merge. */
export const openBlockerCount = async (issueId: string): Promise<number> => {
  const [row] = await db
    .select({ n: count() })
    .from(gitThreadBlocks)
    .innerJoin(gitIssues, eq(gitIssues.id, gitThreadBlocks.blockingIssueId))
    .where(and(eq(gitThreadBlocks.blockedIssueId, issueId), eq(gitIssues.state, "open")));
  return Number(row?.n ?? 0);
};

export const getThreadBlock = async (
  blockedIssueId: string,
  blockId: string,
): Promise<ThreadBlockRow | null> => {
  const [row] = await db
    .select()
    .from(gitThreadBlocks)
    .where(and(eq(gitThreadBlocks.id, blockId), eq(gitThreadBlocks.blockedIssueId, blockedIssueId)))
    .limit(1);
  return row ?? null;
};

/** How many links {@link waitsOn} follows before it gives up and says yes. */
const CYCLE_SEARCH_LIMIT = 2000;

/**
 * Whether `from` already waits on `target`, directly or through other
 * threads: then making `target` wait on `from` would leave both waiting for
 * ever. A search that runs past its limit says yes, which refuses the link
 * rather than risk the deadlock.
 */
export const waitsOn = async (from: string, target: string): Promise<boolean> => {
  if (from === target) return true;
  const seen = new Set<string>([from]);
  let frontier = [from];
  let read = 0;
  while (frontier.length > 0) {
    const rows = await db
      .select({ blocking: gitThreadBlocks.blockingIssueId })
      .from(gitThreadBlocks)
      .where(inArray(gitThreadBlocks.blockedIssueId, frontier));
    read += rows.length;
    if (read > CYCLE_SEARCH_LIMIT) return true;
    const next: string[] = [];
    for (const { blocking } of rows) {
      if (blocking === target) return true;
      if (seen.has(blocking)) continue;
      seen.add(blocking);
      next.push(blocking);
    }
    frontier = next;
  }
  return false;
};

/**
 * Makes `blocked` wait on `blocking`, with an event on each thread's
 * timeline. Null when the two are already linked.
 */
export const addThreadBlock = async (
  blocked: Pick<IssueRow, "id" | "repositoryId">,
  blocking: Pick<IssueRow, "id" | "repositoryId">,
  actorUserId: string | null,
): Promise<ThreadBlockRow | null> => {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(gitThreadBlocks)
        .values({
          id: newId(),
          blockedIssueId: blocked.id,
          blockingIssueId: blocking.id,
          createdByUserId: actorUserId,
        })
        .returning();
      await addTimelineEvent(tx, {
        issueId: blocked.id,
        repositoryId: blocked.repositoryId,
        actorUserId,
        type: "blocked_by_added",
        payload: { linkedIssueId: blocking.id },
      });
      await addTimelineEvent(tx, {
        issueId: blocking.id,
        repositoryId: blocking.repositoryId,
        actorUserId,
        type: "blocking_added",
        payload: { linkedIssueId: blocked.id },
      });
      return row!;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
};

/** Removes a link, with an event on each thread's timeline. False when it was already gone. */
export const removeThreadBlock = (
  link: ThreadBlockRow,
  threads: {
    readonly blocked: Pick<IssueRow, "id" | "repositoryId">;
    readonly blocking: Pick<IssueRow, "id" | "repositoryId"> | null;
  },
  actorUserId: string | null,
): Promise<boolean> =>
  db.transaction(async (tx) => {
    const removed = await tx
      .delete(gitThreadBlocks)
      .where(eq(gitThreadBlocks.id, link.id))
      .returning({ id: gitThreadBlocks.id });
    if (removed.length === 0) return false;
    await addTimelineEvent(tx, {
      issueId: threads.blocked.id,
      repositoryId: threads.blocked.repositoryId,
      actorUserId,
      type: "blocked_by_removed",
      payload: { linkedIssueId: link.blockingIssueId },
    });
    if (threads.blocking) {
      await addTimelineEvent(tx, {
        issueId: threads.blocking.id,
        repositoryId: threads.blocking.repositoryId,
        actorUserId,
        type: "blocking_removed",
        payload: { linkedIssueId: link.blockedIssueId },
      });
    }
    return true;
  });
