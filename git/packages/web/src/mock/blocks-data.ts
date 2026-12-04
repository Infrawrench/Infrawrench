/**
 * Threads waiting on threads, as the mock keeps them: each end is a
 * repository and a thread number, so a link can cross repositories as it does
 * on the forge. A thread in a repository the viewer cannot read is listed only
 * while it is open, and then as nothing but the link.
 */
import type {
  ThreadBlockLink,
  ThreadBlocks,
  ThreadMention,
  UserRef,
} from "@infrawrench/git-contract";
import { THREAD_BLOCKERS_LIMIT } from "@infrawrench/git-contract";
import { conflict, notFound, unprocessable } from "./define";
import { accessTo, repositories, requireUser, type RepositoryRecord } from "./db";
import { newId } from "./settings-data";
import {
  event,
  threadsOf,
  toThreadReference,
  touch,
  viewerOf,
  type ThreadRecord,
} from "./threads-data";

interface End {
  readonly repositoryId: string;
  readonly number: number;
}

interface BlockRecord {
  readonly id: string;
  readonly blocked: End;
  readonly blocking: End;
  readonly addedBy: UserRef | null;
  readonly createdAt: string;
}

let records: BlockRecord[] | null = null;

const resolve = (end: End): { repo: RepositoryRecord; thread: ThreadRecord } | null => {
  const repo = repositories.find((item) => item.id === end.repositoryId);
  const thread = repo
    ? threadsOf(repo).threads.find((item) => item.number === end.number)
    : undefined;
  return repo && thread ? { repo, thread } : null;
};

/**
 * One open issue of acme/infra waits on an open branch page of
 * acme/edge-router: an issue, so no seeded page's merge is held by it.
 */
function seed(): BlockRecord[] {
  const found: BlockRecord[] = [];
  const infra = repositories.find((r) => `${r.owner.slug}/${r.name}` === "acme/infra");
  const edge = repositories.find((r) => `${r.owner.slug}/${r.name}` === "acme/edge-router");
  const openOne = (repo: RepositoryRecord | undefined, page: boolean) =>
    repo
      ? threadsOf(repo).threads.find(
          (thread) => (thread.page !== null) === page && thread.state === "open",
        )
      : undefined;
  const waiting = openOne(infra, false);
  const blocker = openOne(edge, true);
  if (infra && edge && waiting && blocker) {
    found.push({
      id: "block_seed_1",
      blocked: { repositoryId: infra.id, number: waiting.number },
      blocking: { repositoryId: edge.id, number: blocker.number },
      addedBy: waiting.author,
      createdAt: waiting.createdAt,
    });
  }
  return found;
}

const store = (): BlockRecord[] => (records ??= seed());

const mentionOf = (repo: RepositoryRecord, thread: ThreadRecord): ThreadMention => {
  const reference = toThreadReference(repo, thread);
  return {
    repository: { owner: repo.owner.slug, name: repo.name },
    number: reference.number,
    title: reference.title,
    branch: reference.branch,
    state: reference.state,
  };
};

const readable = (repo: RepositoryRecord): boolean => accessTo(repo) !== "none";

const same = (end: End, repo: RepositoryRecord, thread: ThreadRecord): boolean =>
  end.repositoryId === repo.id && end.number === thread.number;

/** How many open threads this one waits on, wherever they are. */
export function openBlockerCount(repo: RepositoryRecord, thread: ThreadRecord): number {
  return store().filter(
    (link) => same(link.blocked, repo, thread) && resolve(link.blocking)?.thread.state === "open",
  ).length;
}

export function threadBlocksOf(repo: RepositoryRecord, thread: ThreadRecord): ThreadBlocks {
  const viewer = viewerOf(repo);
  const canEdit =
    viewer.signedIn &&
    !repo.archived &&
    (!thread.locked || viewer.canTriage) &&
    (viewer.canTriage || viewer.is(thread.author));
  const view = (link: BlockRecord, other: End, hiddenIfOpen: boolean): ThreadBlockLink[] => {
    const found = resolve(other);
    if (!found) return [];
    if (readable(found.repo)) {
      return [
        {
          id: link.id,
          thread: mentionOf(found.repo, found.thread),
          addedBy: link.addedBy,
          createdAt: link.createdAt,
        },
      ];
    }
    return hiddenIfOpen && found.thread.state === "open"
      ? [{ id: link.id, thread: null, addedBy: null, createdAt: link.createdAt }]
      : [];
  };
  const blockers = store()
    .filter((link) => same(link.blocked, repo, thread))
    .sort(
      (a, b) =>
        Number(resolve(b.blocking)?.thread.state === "open") -
        Number(resolve(a.blocking)?.thread.state === "open"),
    );
  const blockedBy = blockers.flatMap((link) => view(link, link.blocking, true));
  return {
    blockedBy,
    blocking: store()
      .filter((link) => same(link.blocking, repo, thread))
      .flatMap((link) => view(link, link.blocked, false)),
    hiddenOpenBlockers: blockedBy.filter((link) => link.thread === null).length,
    openBlockers: openBlockerCount(repo, thread),
    canEdit,
  };
}

/** Whether `from` already waits on `target`, directly or through others. */
const waitsOn = (from: End, target: End): boolean => {
  const key = (end: End) => `${end.repositoryId}#${end.number}`;
  const seen = new Set([key(from)]);
  let frontier = [from];
  while (frontier.length > 0) {
    const next: End[] = [];
    for (const end of frontier) {
      for (const link of store().filter((item) => key(item.blocked) === key(end))) {
        if (key(link.blocking) === key(target)) return true;
        if (!seen.has(key(link.blocking))) {
          seen.add(key(link.blocking));
          next.push(link.blocking);
        }
      }
    }
    frontier = next;
  }
  return false;
};

export function addBlock(
  repo: RepositoryRecord,
  thread: ThreadRecord,
  payload: { readonly repository?: string; readonly number?: number; readonly branch?: string },
): ThreadBlocks {
  if (!threadBlocksOf(repo, thread).canEdit) {
    throw unprocessable(
      "Only its author or someone with triage access can change what it waits on",
    );
  }
  let other = repo;
  if (payload.repository !== undefined) {
    const [owner, name] = payload.repository.split("/");
    const found = repositories.find(
      (r) =>
        r.owner.slug.toLowerCase() === (owner ?? "").toLowerCase() &&
        r.name.toLowerCase() === (name ?? "").toLowerCase(),
    );
    if (!found || !readable(found)) throw unprocessable("No such repository", "ref_not_found");
    other = found;
  }
  const blocking = threadsOf(other).threads.find((item) =>
    payload.number !== undefined
      ? item.number === payload.number
      : item.page !== null && toThreadReference(other, item).branch === payload.branch,
  );
  if (!blocking) throw unprocessable("No such issue or branch page", "issue_not_found");
  const blockedEnd = { repositoryId: repo.id, number: thread.number };
  const blockingEnd = { repositoryId: other.id, number: blocking.number };
  if (other.id === repo.id && blocking.number === thread.number) {
    throw unprocessable("A thread cannot wait on itself", "blocks_cycle");
  }
  const existing = store().filter((link) => same(link.blocked, repo, thread));
  if (existing.some((link) => same(link.blocking, other, blocking))) {
    throw conflict("It already waits on that thread");
  }
  if (existing.length >= THREAD_BLOCKERS_LIMIT) {
    throw unprocessable(
      `A thread can wait on at most ${THREAD_BLOCKERS_LIMIT} others`,
      "too_large",
    );
  }
  if (waitsOn(blockingEnd, blockedEnd)) {
    throw unprocessable(
      "That thread already waits on this one, so neither could ever finish",
      "blocks_cycle",
    );
  }
  const user = requireUser();
  const now = new Date().toISOString();
  store().push({
    id: newId("block"),
    blocked: blockedEnd,
    blocking: blockingEnd,
    addedBy: user,
    createdAt: now,
  });
  thread.items.push(event("blocked_by_added", user, now, { thread: mentionOf(other, blocking) }));
  blocking.items.push(event("blocking_added", user, now, { thread: mentionOf(repo, thread) }));
  touch(thread);
  return threadBlocksOf(repo, thread);
}

export function removeBlock(
  repo: RepositoryRecord,
  thread: ThreadRecord,
  blockId: string,
): ThreadBlocks {
  if (!threadBlocksOf(repo, thread).canEdit) {
    throw unprocessable(
      "Only its author or someone with triage access can change what it waits on",
    );
  }
  const all = store();
  const index = all.findIndex((link) => link.id === blockId && same(link.blocked, repo, thread));
  if (index < 0) throw notFound("It does not wait on that thread");
  const [link] = all.splice(index, 1);
  const user = requireUser();
  const now = new Date().toISOString();
  const other = resolve(link!.blocking);
  if (other) {
    thread.items.push(
      event("blocked_by_removed", user, now, { thread: mentionOf(other.repo, other.thread) }),
    );
    other.thread.items.push(
      event("blocking_removed", user, now, { thread: mentionOf(repo, thread) }),
    );
  }
  touch(thread);
  return threadBlocksOf(repo, thread);
}
