/**
 * Branch page rows as the contract's shapes: summaries for a list, the
 * detail with its mergeability, reviews and review threads.
 *
 * {@link mergeabilityDetail} is the one place "can this merge, and why not"
 * is decided. `branches.get`, `branches.mergeability` and `branches.merge`
 * all read it, so the merge box and the merge cannot disagree.
 */
import {
  type CommitStatus,
  type DiffHunk,
  type MergeMethod,
  type Mergeability,
  type BranchPage,
  type BranchPageSummary,
  type Review,
  type ReviewComment,
  type ReviewDecision,
  type ReviewThread,
  type UserRef,
  MERGE_METHODS,
  accessAtLeast,
} from "@infrawrench/git-contract";
import {
  type BranchProtection,
  type CommitStatusRow,
  combinedState,
  combinedStatesFor,
  listProtectedBranches,
  protectionFor,
  statusPasses,
  statusesForCommit,
} from "../../db/policy";
import {
  type PullRequestWithThread,
  type ReviewCommentRow,
  type ReviewRow,
  getPendingReview,
  listReviewComments,
  setMergeable,
  standingReviews,
  standingReviewsFor,
} from "../../db/pulls";
import { pageKeys } from "../../db/branch-pages";
import { visibleRepositoriesById } from "../../db/repository-lists";
import { findingsCount, getReviewSettings, latestVersionNumbers } from "../../db/review";
import { openBlockerCount } from "../../db/thread-blocks";
import { type ReaderMergeability, RepoReaderError } from "../../repo/reader";
import type { RepoCx } from "../context";
import { bypasses, mayPush } from "../protection";
import { headRepositoryOf } from "../repos";
import { closedIssues } from "./references";
import { threadBlocksView } from "./thread-blocks";
import { iso, isoOrNull, peopleById, toRepositoryRef } from "./repositories";
import { mayChangeOwn, threadBody, threadFieldsFor, threadViewer } from "./threads";
import { githubCounterpartOf } from "../../github/threads-store";

export const statusViews = async (rows: readonly CommitStatusRow[]): Promise<CommitStatus[]> => {
  const person = await peopleById(rows.map((row) => row.creatorUserId));
  return rows.map((row) => ({
    id: row.id,
    context: row.context,
    state: row.state,
    description: row.description,
    targetUrl: row.targetUrl,
    runId: row.ciRunId,
    creator: person(row.creatorUserId),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }));
};

const decisionOf = (
  standing: ReadonlyArray<{ readonly state: "approved" | "changes_requested" }>,
  requiredApprovals: number,
): ReviewDecision | null => {
  const approvals = standing.filter((review) => review.state === "approved").length;
  if (standing.some((review) => review.state === "changes_requested")) return "changes_requested";
  if (requiredApprovals > 0) return approvals >= requiredApprovals ? "approved" : "review_required";
  return approvals > 0 ? "approved" : null;
};

export const pageSummaries = async (
  cx: RepoCx,
  rows: readonly PullRequestWithThread[],
): Promise<BranchPageSummary[]> => {
  const { repository } = cx.repo;
  const viewer = await cx.viewer();
  const [{ fields }, states, standing, rules, heads, versions, keys] = await Promise.all([
    threadFieldsFor(rows.map((row) => row.thread)),
    combinedStatesFor(repository.id, [...new Set(rows.map((row) => row.pull.headOid))]),
    standingReviewsFor(rows.map((row) => row.pull.issueId)),
    listProtectedBranches(repository.id),
    visibleRepositoriesById(
      rows.flatMap((row) =>
        row.pull.headRepositoryId && row.pull.headRepositoryId !== repository.id
          ? [row.pull.headRepositoryId]
          : [],
      ),
      viewer,
    ),
    latestVersionNumbers(rows.map((row) => row.pull.issueId)),
    pageKeys(rows.map((row) => row.pull)),
  ]);
  return rows.map(({ thread, pull }) => {
    const head =
      pull.headRepositoryId === repository.id
        ? cx.repo
        : pull.headRepositoryId
          ? heads.get(pull.headRepositoryId)
          : undefined;
    return {
      ...fields(thread),
      key: keys.get(pull.issueId)!,
      state: pull.mergedAt ? "merged" : thread.state,
      draft: pull.draft,
      readyWhenChecksPass: pull.draft && pull.readyWhenChecksPass,
      baseRef: pull.baseRef,
      headRef: pull.headRef,
      headRepository: head ? toRepositoryRef(head) : null,
      crossRepository: pull.headRepositoryId !== repository.id,
      headOid: pull.headOid,
      status: states.get(pull.headOid) ?? null,
      reviewDecision: decisionOf(
        standing.get(pull.issueId) ?? [],
        protectionFor(rules, pull.baseRef)?.requiredApprovals ?? 0,
      ),
      mergedAt: isoOrNull(pull.mergedAt),
      latestVersion: versions.get(pull.issueId) ?? null,
    };
  });
};

type Blocker = Mergeability["blockers"][number];

/** Blockers an administrator may override where the rule does not bind administrators. */
export const BYPASSABLE: ReadonlySet<Blocker["code"]> = new Set([
  "checks_pending",
  "checks_failed",
  "approvals_required",
  "changes_requested",
]);

const BLOCKER_MESSAGES: Record<Blocker["code"], string> = {
  merged: "This branch has been merged",
  closed: "This branch page is closed",
  draft: "This branch is a draft",
  conflicts: "The branch has conflicts with the base branch",
  checking: "Checking whether the branch can merge",
  head_missing: "The head branch has been deleted",
  checks_pending: "Required checks have not finished",
  checks_failed: "Required checks have failed",
  approvals_required: "Approving reviews are required",
  changes_requested: "A reviewer has requested changes",
  push_restricted: "Only listed people may merge into this branch",
  archived: "This repository is archived",
  no_permission: "Merging needs write access",
  must_fix_findings: "Review agents found problems that must be fixed",
  blocked: "It waits on threads that are still open",
};

export const allowedMethodsOf = (repository: RepoCx["repo"]["repository"]): MergeMethod[] =>
  MERGE_METHODS.filter(
    (method) =>
      ({
        merge: repository.allowMergeCommit,
        squash: repository.allowSquash,
        rebase: repository.allowRebase,
      })[method],
  );

/**
 * How long a page waits for its trial merge before it says `checking`. A
 * repository's object answers in well under this once it is awake; waking
 * one (reading its packs back) is what takes seconds, and the page should
 * not be blank for that.
 */
export const PAGE_TRIAL_WAIT_MS = 750;

export interface MergeabilityDetail {
  readonly mergeability: Mergeability;
  readonly protection: BranchProtection | null;
}

/**
 * Whether a branch page can merge and everything that says why not. An open
 * page's trial merge is asked of the `RepoReader` (which caches it by
 * the two heads) and the answer kept on the row; while the storage does not
 * answer, the state is `unknown` and merging waits.
 */
export const mergeabilityDetail = async (
  cx: RepoCx,
  { thread, pull }: PullRequestWithThread,
  options: {
    /**
     * How long to wait for the trial merge before answering `checking`, for
     * a page that shows the answer and asks again while it is `checking`
     * (the page and its state). The trial carries on, its answer is kept on
     * the row and by the repository's object, and the next ask finds it.
     * Unset waits for it: merging decides on this answer.
     */
    readonly trialWaitMs?: number;
  } = {},
): Promise<MergeabilityDetail> => {
  const { repository } = cx.repo;
  const open = thread.state === "open";
  // The trial merge is the repository's object's to run, and needs nothing
  // read below: it goes out first, beside the reads, not after them.
  const trial =
    open && pull.headRepositoryId !== null
      ? cx.git
          .mergeability({
            baseRef: pull.baseRef,
            headRepositoryId: pull.headRepositoryId,
            headOid: pull.headOid,
          })
          .then(
            (answer) => ({ answer, error: null }),
            (error: unknown) => ({ answer: null, error }),
          )
      : null;
  // Keeps the trial's answer on the row when it differs from what is there.
  const keep = async (answer: ReaderMergeability): Promise<void> => {
    if (
      pull.mergeableState !== answer.state ||
      pull.mergeableHeadOid !== answer.headOid ||
      pull.mergeableBaseOid !== answer.baseOid
    ) {
      await setMergeable(pull.issueId, answer);
    }
  };
  const waited =
    trial === null || options.trialWaitMs === undefined
      ? trial
      : Promise.race([
          trial,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), options.trialWaitMs)),
        ]);
  const [rules, statusRows, standing, head, findings, reviewSettings, openBlockers, tried] =
    await Promise.all([
      listProtectedBranches(repository.id),
      statusesForCommit(repository.id, pull.headOid),
      standingReviews(pull.issueId),
      headRepositoryOf(cx, pull.headRepositoryId),
      findingsCount(pull.issueId),
      getReviewSettings(repository.id),
      open ? openBlockerCount(pull.issueId) : Promise.resolve(0),
      waited,
    ]);
  const protection = protectionFor(rules, pull.baseRef);
  const headExists = pull.headRepositoryId !== null && pull.headRefExists;

  let state = pull.mergeableState;
  let conflictFiles: readonly string[] = pull.conflictFiles;
  let behindBy = 0;
  if (trial !== null && tried === null) {
    // Still running: said as `checking`, and kept on the row when it lands.
    state = "checking";
    conflictFiles = [];
    cx.background(trial.then(({ answer }) => (answer === null ? undefined : keep(answer))));
  } else if (tried !== null) {
    if (tried.answer !== null) {
      const answer = tried.answer;
      state = answer.state;
      conflictFiles = answer.conflictFiles;
      behindBy = answer.behindBy;
      await keep(answer);
    } else {
      if (!(tried.error instanceof RepoReaderError)) throw tried.error;
      // Not known right now is not the stored answer for an older pair of heads.
      state = "unknown";
      conflictFiles = [];
    }
  }

  // A conflict in a secret file is resolved locally by someone who can read it; the page says so.
  let secretConflictFiles: string[] = [];
  if (conflictFiles.length > 0 && pull.headRepositoryId === repository.id) {
    const versions = await cx.git
      .secretVersions({ commit: pull.headOid, paths: conflictFiles.slice(0, 100) })
      .catch(() => []);
    secretConflictFiles = versions
      .filter((version) => version.mode !== null)
      .map((version) => version.path);
  }

  const statuses = await statusViews(statusRows);
  const required = (protection?.requiredStatusContexts ?? []).map((context) => ({
    context,
    state: statusRows.find((row) => row.context === context)?.state ?? null,
  }));
  const requiredApprovals = protection?.requiredApprovals ?? 0;
  const approvals = standing.filter((review) => review.state === "approved").length;
  const changesRequested = standing.filter((review) => review.state === "changes_requested").length;

  const codes: Blocker["code"][] = [];
  if (pull.mergedAt) codes.push("merged");
  else if (!open) codes.push("closed");
  else {
    if (repository.archived) codes.push("archived");
    if (!accessAtLeast(cx.access, "write")) codes.push("no_permission");
    if (pull.draft) codes.push("draft");
    if (!headExists) codes.push("head_missing");
    if (state === "conflicting") codes.push("conflicts");
    if (state === "checking" || state === "unknown") codes.push("checking");
    if (required.some((check) => check.state === "failure" || check.state === "error")) {
      codes.push("checks_failed");
    } else if (required.some((check) => !statusPasses(check.state))) codes.push("checks_pending");
    if (approvals < requiredApprovals) codes.push("approvals_required");
    if (requiredApprovals > 0 && changesRequested > 0) codes.push("changes_requested");
    if (!mayPush(protection, cx.access, cx.userId)) codes.push("push_restricted");
    // Held until the findings are fixed or dismissed, or an administrator overrides them.
    if (reviewSettings.mustFixBlocksMerge && findings.mustFixOpen > 0) {
      codes.push("must_fix_findings");
    }
    // Held until every thread it waits on, wherever it is, is closed or merged.
    if (openBlockers > 0) codes.push("blocked");
  }

  const allowedMethods = allowedMethodsOf(repository);
  return {
    protection,
    mergeability: {
      state,
      conflictFiles: [...conflictFiles],
      secretConflictFiles,
      behindBy,
      checks: {
        state: combinedState(statusRows.map((row) => row.state)),
        statuses,
        required,
      },
      reviews: {
        decision: decisionOf(standing, requiredApprovals),
        requiredApprovals,
        approvals,
        changesRequested,
      },
      protection: protection
        ? { pattern: protection.patterns[0] ?? "", enforceAdmins: protection.enforceAdmins }
        : null,
      blockers: codes.map((code) => ({ code, message: BLOCKER_MESSAGES[code] })),
      canMerge: codes.length === 0,
      canBypass: open && protection !== null && bypasses(protection, cx.access),
      allowedMethods,
      defaultMethod: allowedMethods.includes(repository.defaultMergeMethod)
        ? repository.defaultMergeMethod
        : (allowedMethods[0] ?? "merge"),
      canUpdateBranch:
        open &&
        headExists &&
        behindBy > 0 &&
        state !== "conflicting" &&
        head !== null &&
        accessAtLeast(head.access, "write"),
      findings: {
        mustFixOpen: findings.mustFixOpen,
        blocks: reviewSettings.mustFixBlocksMerge,
        canOverride: accessAtLeast(cx.access, "admin"),
      },
    },
  };
};

export const pageDetail = async (cx: RepoCx, found: PullRequestWithThread): Promise<BranchPage> => {
  const { thread, pull } = found;
  const [[summary], { person }, { mergeability }, head, pending, extra, closes, blocks, github] =
    await Promise.all([
      pageSummaries(cx, [found]),
      threadFieldsFor([thread]),
      mergeabilityDetail(cx, found, { trialWaitMs: PAGE_TRIAL_WAIT_MS }),
      headRepositoryOf(cx, pull.headRepositoryId),
      cx.userId ? getPendingReview(pull.issueId, cx.userId) : Promise.resolve(null),
      peopleById([pull.mergedByUserId]),
      closedIssues(cx, thread),
      threadBlocksView(cx, thread),
      githubCounterpartOf(thread.id),
    ]);
  const viewer = threadViewer(cx, thread);
  const canReview = viewer.canComment || (cx.userId !== null && cx.username !== null);
  return {
    ...summary!,
    ...threadBody(thread, person),
    baseOid: pull.baseOid,
    mergeBaseOid: pull.mergeBaseOid,
    headRefExists: pull.headRefExists,
    commitCount: pull.commitsCount,
    stats: {
      filesChanged: pull.changedFiles,
      additions: pull.additions,
      deletions: pull.deletions,
    },
    mergedBy: extra(pull.mergedByUserId),
    mergeCommitOid: pull.mergeCommitOid,
    mergeMethod: pull.mergeMethod,
    mergeability,
    closes,
    blocks,
    viewer: {
      ...viewer,
      canReview,
      canApprove: canReview && thread.authorUserId !== cx.userId && thread.state === "open",
      pendingReviewId: pending?.id ?? null,
      canDeleteHeadBranch:
        thread.state === "closed" &&
        pull.headRefExists &&
        head !== null &&
        accessAtLeast(head.access, "write") &&
        pull.headRef !== head.repo.repository.defaultBranch,
    },
    github,
  };
};

// ---------------------------------------------------------------------------
// Reviews and review threads
// ---------------------------------------------------------------------------

export const reviewViews = async (
  cx: RepoCx,
  found: PullRequestWithThread,
  rows: readonly ReviewRow[],
  comments: ReadonlyArray<ReviewCommentRow>,
): Promise<Review[]> => {
  const person = await peopleById(rows.flatMap((row) => [row.authorUserId, row.dismissedByUserId]));
  return rows.map((row) => ({
    id: row.id,
    author: person(row.authorUserId),
    state: row.state,
    body: row.body,
    commitOid: row.commitOid,
    stale: row.commitOid !== found.pull.headOid,
    commentCount: comments.filter((comment) => comment.reviewId === row.id).length,
    createdAt: iso(row.createdAt),
    submittedAt: isoOrNull(row.submittedAt),
    dismissedBy: person(row.dismissedByUserId),
    dismissalReason: row.dismissalReason,
    viewerCanDismiss:
      accessAtLeast(cx.access, "write") &&
      (row.state === "approved" || row.state === "changes_requested"),
    viewerCanEdit: row.state === "pending" && row.authorUserId === cx.userId,
  }));
};

const hunkOf = (stored: string | null): DiffHunk | null => {
  if (!stored) return null;
  try {
    return JSON.parse(stored) as DiffHunk;
  } catch {
    return null;
  }
};

type VisibleComment = ReviewCommentRow & { readonly pending: boolean };

const reviewCommentView = (
  cx: RepoCx,
  row: VisibleComment,
  person: (id: string | null) => UserRef | null,
): ReviewComment => {
  const mine = mayChangeOwn(cx, row.authorUserId);
  return {
    id: row.id,
    reviewId: row.reviewId,
    threadId: row.inReplyToId ?? row.id,
    inReplyToId: row.inReplyToId,
    author: person(row.authorUserId),
    body: row.body,
    pending: row.pending,
    version: row.versionNumber,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    edited: row.editedAt !== null,
    viewerCanEdit: mine,
    viewerCanDelete: mine,
  };
};

/** Whether the viewer may resolve a thread: the page's author, its starter, or `write`. */
export const mayResolve = (
  cx: RepoCx,
  found: PullRequestWithThread,
  starterUserId: string | null,
): boolean =>
  cx.userId !== null &&
  (found.thread.authorUserId === cx.userId ||
    starterUserId === cx.userId ||
    accessAtLeast(cx.access, "write"));

/** Group the review comments the viewer may see into threads, in file then line order. */
export const reviewThreadViews = async (
  cx: RepoCx,
  found: PullRequestWithThread,
  comments: readonly VisibleComment[],
): Promise<ReviewThread[]> => {
  const person = await peopleById(
    comments.flatMap((comment) => [comment.authorUserId, comment.resolvedByUserId]),
  );
  const canReply = threadViewer(cx, found.thread).canComment;
  const roots = comments.filter((comment) => comment.inReplyToId === null);
  return roots.map((root) => {
    const members = comments
      .filter((comment) => comment.id === root.id || comment.inReplyToId === root.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return {
      id: root.id,
      path: root.path,
      side: root.side,
      line: root.outdated ? null : root.line,
      startLine: root.outdated ? null : root.startLine,
      startSide: root.startSide,
      commitOid: root.commitOid,
      originalCommitOid: root.originalCommitOid,
      originalLine: root.originalLine,
      originalStartLine: root.originalStartLine,
      outdated: root.outdated,
      version: root.versionNumber,
      answeredInVersion: root.answeredInVersion,
      hunk: hunkOf(root.diffHunk),
      resolved: root.resolvedAt !== null,
      resolvedBy: person(root.resolvedByUserId),
      comments: members.map((member) => reviewCommentView(cx, member, person)),
      viewerCanResolve: mayResolve(cx, found, root.authorUserId),
      viewerCanReply: canReply,
    };
  });
};

export const reviewCommentViewOf = async (
  cx: RepoCx,
  row: VisibleComment,
): Promise<ReviewComment> => reviewCommentView(cx, row, await peopleById([row.authorUserId]));

/** A page's review threads as the viewer sees them. */
export const threadsOf = async (cx: RepoCx, found: PullRequestWithThread) =>
  reviewThreadViews(cx, found, await listReviewComments(found.pull.issueId, cx.userId));
