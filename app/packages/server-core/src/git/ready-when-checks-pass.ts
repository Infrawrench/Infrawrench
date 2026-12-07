/**
 * "Ready for review once the checks pass": a draft branch page on
 * git.infrawrench.com that its agent (or a person) asked to leave draft by
 * itself when its tests are green (`git_pull_requests.ready_when_checks_pass`).
 *
 * Commit statuses are written in two places, the app's CI
 * (`ci/status.ts` `writeGitCommitStatus`) and the forge's status API, and a
 * page's head moves when the forge's queue consumer synchronises a push.
 * Each calls {@link markReadyWhereChecksPass} after its write, so whichever
 * status lands last flips the page, and the forge's handler for the request
 * itself calls it too, for checks that had already passed.
 *
 * Passed means what the merge box reads: every status reported on the head
 * succeeded (at least one was), and every context the base branch's
 * protection requires is among them. A required check that has not reported
 * yet keeps the page a draft.
 *
 * Light on purpose, like the rest of `git/`: the forge's Worker imports it.
 */
import { and, asc, eq } from "drizzle-orm";

import { db } from "../db/client.js";
import {
  type GitStatusState,
  gitCommitStatuses,
  gitIssues,
  gitProtectedBranches,
  gitPullRequests,
  gitTimelineEvents,
} from "../db/schema.js";
import {
  combinedState,
  protectionFor,
  statusPasses,
  type ProtectedBranchRule,
} from "./branch-rules.js";
import { queueChatEventQuietly } from "./chat-events.js";

/** One status on a commit, as the rule reads it. */
export interface ReportedStatus {
  readonly context: string;
  readonly state: GitStatusState;
}

/**
 * Whether a head's checks have passed: every reported status succeeded,
 * there is at least one, and each required context reported success.
 */
export const checksPassed = (
  statuses: readonly ReportedStatus[],
  requiredContexts: readonly string[],
): boolean =>
  combinedState(statuses.map((status) => status.state)) === "success" &&
  requiredContexts.every((context) =>
    statuses.some((status) => status.context === context && statusPasses(status.state)),
  );

/**
 * Marks ready for review every open draft in the repository whose head is
 * `sha`, that asked to be, and whose checks on `sha` have passed. Returns
 * the thread ids it marked. Each page is flipped by a conditional update, so
 * two writers racing mark it (and write its timeline event, and tell the
 * chats that watch it) once.
 */
export const markReadyWhereChecksPass = async (
  repositoryId: string,
  sha: string,
): Promise<string[]> => {
  const waiting = await db
    .select({
      issueId: gitPullRequests.issueId,
      baseRef: gitPullRequests.baseRef,
    })
    .from(gitPullRequests)
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .where(
      and(
        eq(gitPullRequests.repositoryId, repositoryId),
        eq(gitPullRequests.headOid, sha),
        eq(gitPullRequests.draft, true),
        eq(gitPullRequests.readyWhenChecksPass, true),
        eq(gitIssues.state, "open"),
      ),
    );
  if (waiting.length === 0) return [];

  const [statuses, rules] = await Promise.all([
    db
      .select({ context: gitCommitStatuses.context, state: gitCommitStatuses.state })
      .from(gitCommitStatuses)
      .where(and(eq(gitCommitStatuses.repositoryId, repositoryId), eq(gitCommitStatuses.sha, sha))),
    db
      .select()
      .from(gitProtectedBranches)
      .where(eq(gitProtectedBranches.repositoryId, repositoryId))
      .orderBy(asc(gitProtectedBranches.pattern)),
  ]);

  const marked: string[] = [];
  for (const page of waiting) {
    const required =
      protectionFor(rules as readonly ProtectedBranchRule[], page.baseRef)
        ?.requiredStatusContexts ?? [];
    if (!checksPassed(statuses, required)) continue;
    const flipped = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(gitPullRequests)
        .set({ draft: false, readyWhenChecksPass: false, updatedAt: new Date() })
        .where(
          and(
            eq(gitPullRequests.issueId, page.issueId),
            eq(gitPullRequests.headOid, sha),
            eq(gitPullRequests.draft, true),
            eq(gitPullRequests.readyWhenChecksPass, true),
          ),
        )
        .returning({ issueId: gitPullRequests.issueId });
      if (!row) return false;
      await tx.insert(gitTimelineEvents).values({
        id: crypto.randomUUID(),
        issueId: page.issueId,
        repositoryId,
        actorUserId: null,
        type: "ready_for_review",
        payload: { whenChecksPassed: true },
      });
      return true;
    });
    if (!flipped) continue;
    marked.push(page.issueId);
    // The chats that watch the page hear it left draft (`chat-events.ts`).
    await queueChatEventQuietly({ pullRequestId: page.issueId, kind: "ready_for_review" });
  }
  return marked;
};

/**
 * {@link markReadyWhereChecksPass} for a writer that must not fail because
 * of it (a status is written either way): logs and moves on, answering none.
 */
export const markReadyWhereChecksPassQuietly = async (
  repositoryId: string,
  sha: string,
): Promise<string[]> => {
  try {
    return await markReadyWhereChecksPass(repositoryId, sha);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(`[git] could not mark drafts ready on ${repositoryId}@${sha}: ${reason}`);
    return [];
  }
};
