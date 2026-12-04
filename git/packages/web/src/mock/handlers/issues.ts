import type { ThreadComment } from "@infrawrench/git-contract";
import {
  badRequest,
  defineMockHandlers,
  notFound,
  ok,
  paginate,
  unprocessable,
  type Mutable,
} from "../define";
import { findRepository, requireUser, type RepositoryRecord } from "../db";
import { newId } from "../settings-data";
import {
  anyThread,
  event,
  filterThreads,
  findThread,
  presentComment,
  syncCounts,
  threadsOf,
  timelineOf,
  toIssue,
  toIssueSummary,
  toThreadReference,
  touch,
  viewerOf,
  type ThreadRecord,
} from "../threads-data";
import { applyThreadChange } from "../threads-write";
import { addBlock, removeBlock, threadBlocksOf } from "../blocks-data";

function commentIn(repo: RepositoryRecord, commentId: string) {
  for (const thread of threadsOf(repo).threads) {
    const index = thread.items.findIndex(
      (item) => item.type === "comment" && item.id === commentId,
    );
    const item = thread.items[index];
    if (item && item.type === "comment") {
      return { thread, index, comment: item.comment as Mutable<ThreadComment> };
    }
  }
  throw notFound("Comment not found");
}

const commentsOf = (repo: RepositoryRecord, thread: ThreadRecord) =>
  thread.items.flatMap((item) =>
    item.type === "comment" ? [presentComment(repo, thread, item.comment)] : [],
  );

export default defineMockHandlers({
  issues: {
    list: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      const issues = threadsOf(repo).threads.filter((thread) => thread.page === null);
      const matching = filterThreads(repo, issues, query ?? {});
      const state = query?.state ?? "open";
      const shown = state === "all" ? matching : matching.filter((t) => t.state === state);
      return {
        ...paginate(
          shown.map((thread) => toIssueSummary(repo, thread)),
          query,
        ),
        counts: {
          open: matching.filter((thread) => thread.state === "open").length,
          closed: matching.filter((thread) => thread.state === "closed").length,
        },
      };
    },
    create: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const author = requireUser();
      if (payload.title.trim() === "") throw badRequest("A title is required");
      const store = threadsOf(repo);
      const now = new Date().toISOString();
      const thread: ThreadRecord = {
        id: newId("thread"),
        number: store.nextNumber++,
        title: payload.title.trim(),
        body: payload.body ?? "",
        bodyEditedAt: null,
        author,
        labelIds: [],
        assignees: [],
        milestone: null,
        state: "open",
        stateReason: null,
        locked: false,
        lockReason: null,
        createdAt: now,
        updatedAt: now,
        closedAt: null,
        closedBy: null,
        items: [],
        page: null,
      };
      store.threads.push(thread);
      if (viewerOf(repo).canTriage) {
        applyThreadChange(repo, thread, {
          labels: payload.labels,
          assignees: payload.assignees,
          milestone: payload.milestone,
        });
      }
      syncCounts(repo);
      return toIssue(repo, thread);
    },
    get: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      return toIssue(repo, findThread(repo, params.number, false));
    },
    references: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      const threads = threadsOf(repo).threads;
      const { numbers: list, q } = query ?? {};
      if (list !== undefined) {
        const numbers = list.split(",").map((part) => part.trim().replace(/^#/, ""));
        if (numbers.length > 50 || numbers.some((part) => !/^\d{1,9}$/.test(part))) {
          throw badRequest("numbers takes up to 50 thread numbers");
        }
        const items = [...new Set(numbers.map(Number))].flatMap((number) => {
          const thread = threads.find((each) => each.number === number);
          return thread ? [toThreadReference(repo, thread)] : [];
        });
        return { items };
      }
      if (q === undefined) throw badRequest("Give numbers or q");
      const text = q.trim().replace(/^#/, "").toLowerCase();
      const words = text.split(/\s+/).filter(Boolean);
      const items = threads
        .filter(
          (thread) =>
            words.length === 0 ||
            String(thread.number) === text ||
            words.every(
              (word) =>
                thread.title.toLowerCase().includes(word) ||
                (thread.page?.headRef.toLowerCase().includes(word) ?? false),
            ),
        )
        .sort(
          (a, b) =>
            Number(String(b.number) === text) - Number(String(a.number) === text) ||
            Number(b.state === "open") - Number(a.state === "open") ||
            b.updatedAt.localeCompare(a.updatedAt),
        )
        .slice(0, 8)
        .map((thread) => toThreadReference(repo, thread));
      return { items };
    },
    update: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const thread = findThread(repo, params.number, false);
      applyThreadChange(repo, thread, payload);
      return toIssue(repo, thread);
    },
    lock: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const thread = anyThread(repo, params.number);
      thread.locked = true;
      thread.lockReason = payload.reason ?? null;
      thread.items.push(
        event("locked", requireUser(), new Date().toISOString(), { reason: thread.lockReason }),
      );
      touch(thread);
      return ok;
    },
    unlock: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      const thread = anyThread(repo, params.number);
      thread.locked = false;
      thread.lockReason = null;
      thread.items.push(event("unlocked", requireUser(), new Date().toISOString(), {}));
      touch(thread);
      return ok;
    },
    listBlocks: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      return threadBlocksOf(repo, anyThread(repo, params.number));
    },
    addBlock: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      if ((payload.number === undefined) === (payload.branch === undefined)) {
        throw badRequest("Give the blocking thread's number or its branch, not both");
      }
      return addBlock(repo, anyThread(repo, params.number), payload);
    },
    removeBlock: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      return removeBlock(repo, anyThread(repo, params.number), params.blockId);
    },
    timeline: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      return paginate(timelineOf(repo, anyThread(repo, params.number)), query);
    },
    listComments: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      return paginate(commentsOf(repo, anyThread(repo, params.number)), query);
    },
    createComment: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const author = requireUser();
      const thread = anyThread(repo, params.number);
      if (thread.locked && !viewerOf(repo).canTriage) {
        throw unprocessable("This conversation is locked", "locked");
      }
      const id = newId("c");
      const now = new Date().toISOString();
      const comment = {
        id,
        author,
        body: payload.body,
        createdAt: now,
        updatedAt: now,
        edited: false,
        authorAccess: null,
        viewerCanEdit: true,
        viewerCanDelete: true,
      };
      thread.items.push({ type: "comment", id, comment });
      touch(thread);
      return presentComment(repo, thread, comment);
    },
    updateComment: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const found = commentIn(repo, params.commentId);
      found.comment.body = payload.body;
      found.comment.edited = true;
      found.comment.updatedAt = new Date().toISOString();
      return presentComment(repo, found.thread, found.comment);
    },
    deleteComment: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const found = commentIn(repo, params.commentId);
      found.thread.items.splice(found.index, 1);
      return ok;
    },
  },
});
