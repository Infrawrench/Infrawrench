/**
 * What a thread waits on and what waits on it, as one reader is shown it.
 *
 * Either end of a link can be in another repository, so every other thread
 * is shown only to someone who can read its repository (`repoAccess`, through
 * {@link readableThreads}); one they cannot read is never named, linked or
 * described. The threads this one waits on still hold its merge while they
 * are open, so each of those is listed as a link with no thread and no
 * person (`thread: null`), which someone who may edit can still remove: it
 * says neither which repository nor which thread, nor who linked it.
 */
import {
  type ThreadBlockLink,
  type ThreadBlocks,
  type ThreadMention,
  accessAtLeast,
} from "@infrawrench/git-contract";
import { pageKeys } from "../../db/branch-pages";
import { pullRequestsFor } from "../../db/pulls";
import { type RepositoryWithOwner, getRepositoryById } from "../../db/repositories";
import { type ThreadBlockRow, blockedByThis, blockersOf } from "../../db/thread-blocks";
import { type IssueRow, threadsById } from "../../db/threads";
import type { RepoCx } from "../context";
import { accessTo } from "../repos";
import { iso, peopleById } from "./repositories";

export interface ReadableThreads {
  /** Every thread asked for that exists, readable or not. */
  readonly rows: ReadonlyMap<string, IssueRow>;
  /** Those the reader may be shown, as a link names them. */
  readonly mentions: ReadonlyMap<string, ThreadMention>;
}

/**
 * Threads by id, and which of them this reader may be shown: those in the
 * repository in the path, and those in another repository they can read.
 */
export const readableThreads = async (
  cx: RepoCx,
  ids: readonly string[],
): Promise<ReadableThreads> => {
  const rows = await threadsById(ids);
  const repositories = new Map<string, RepositoryWithOwner | null>();
  for (const row of rows.values()) {
    if (repositories.has(row.repositoryId)) continue;
    if (row.repositoryId === cx.repo.repository.id) {
      repositories.set(row.repositoryId, cx.repo);
      continue;
    }
    const found = await getRepositoryById(row.repositoryId);
    repositories.set(
      row.repositoryId,
      found && (await accessTo(cx, found)) !== "none" ? found : null,
    );
  }
  const readable = [...rows.values()].filter((row) => repositories.get(row.repositoryId));
  const pulls = await pullRequestsFor(
    readable.filter((row) => row.isPullRequest).map((row) => row.id),
  );
  const keys = await pageKeys([...pulls.values()]);
  const mentions = new Map<string, ThreadMention>();
  for (const row of readable) {
    const repo = repositories.get(row.repositoryId)!;
    const pull = pulls.get(row.id);
    mentions.set(row.id, {
      repository: { owner: repo.owner.slug, name: repo.repository.name },
      number: row.number,
      title: row.title,
      branch: pull ? (keys.get(pull.issueId) ?? null) : null,
      state: pull?.mergedAt ? "merged" : row.state,
    });
  }
  return { rows, mentions };
};

/** Whether the reader may add and remove what this thread waits on. */
export const mayEditBlocks = (cx: RepoCx, thread: IssueRow): boolean => {
  if (cx.userId === null || cx.username === null || cx.repo.repository.archived) return false;
  const triage = accessAtLeast(cx.access, "triage");
  if (thread.locked && !triage) return false;
  return triage || thread.authorUserId === cx.userId;
};

const isOpen = (rows: ReadonlyMap<string, IssueRow>, id: string): boolean =>
  rows.get(id)?.state === "open";

export const threadBlocksView = async (cx: RepoCx, thread: IssueRow): Promise<ThreadBlocks> => {
  const [blockers, blocking] = await Promise.all([blockersOf(thread.id), blockedByThis(thread.id)]);
  const { rows, mentions } = await readableThreads(cx, [
    ...blockers.map((link) => link.blockingIssueId),
    ...blocking.map((link) => link.blockedIssueId),
  ]);
  const person = await peopleById([...blockers, ...blocking].map((link) => link.createdByUserId));
  const view = (link: ThreadBlockRow, other: string, hiddenIfOpen: boolean): ThreadBlockLink[] => {
    const mention = mentions.get(other);
    if (mention) {
      return [
        {
          id: link.id,
          thread: mention,
          addedBy: person(link.createdByUserId),
          createdAt: iso(link.createdAt),
        },
      ];
    }
    // Unreadable: only an open blocker is listed, and then as nothing but the link.
    return hiddenIfOpen && isOpen(rows, other)
      ? [{ id: link.id, thread: null, addedBy: null, createdAt: iso(link.createdAt) }]
      : [];
  };
  // Open ones first: those are what the thread is waiting on now.
  const ordered = [...blockers].sort(
    (a, b) => Number(isOpen(rows, b.blockingIssueId)) - Number(isOpen(rows, a.blockingIssueId)),
  );
  const open = blockers.filter((link) => isOpen(rows, link.blockingIssueId));
  return {
    blockedBy: ordered.flatMap((link) => view(link, link.blockingIssueId, true)),
    blocking: blocking.flatMap((link) => view(link, link.blockedIssueId, false)),
    hiddenOpenBlockers: open.filter((link) => !mentions.has(link.blockingIssueId)).length,
    openBlockers: open.length,
    canEdit: mayEditBlocks(cx, thread),
  };
};
