/**
 * An issue as its page shows it, with the branch pages that close it. Apart
 * from `threads.ts` because it reads branch pages, whose views read threads.
 */
import { and, eq } from "drizzle-orm";
import { type BranchPageSummary, type Issue, closingNumbers } from "@infrawrench/git-contract";
import { gitTimelineEvents } from "@infrawrench/server-core/db/schema";
import { db } from "../../db/client";
import { type PullRequestWithThread, pullRequestsFor } from "../../db/pulls";
import { type IssueRow, threadsById } from "../../db/threads";
import type { RepoCx } from "../context";
import { pageSummaries } from "./branch-pages";
import { threadBlocksView } from "./thread-blocks";
import { importedFrom, threadBody, threadFieldsFor, threadViewer } from "./threads";
import { githubCounterpartOf } from "../../github/threads-store";

/** The most mentions read to find an issue's branches. */
const MENTIONS_READ = 200;

/**
 * The branch pages of this repository whose description closes the issue,
 * newest first. Every page that names the issue left a `cross_referenced`
 * entry on it (`noteMentions`), so only those pages are read, and each one's
 * description is read again: one edited since to drop the line is not linked.
 */
export const linkedBranches = async (
  cx: RepoCx,
  issue: Pick<IssueRow, "id" | "number" | "repositoryId">,
): Promise<BranchPageSummary[]> => {
  const mentions = await db
    .select({ payload: gitTimelineEvents.payload })
    .from(gitTimelineEvents)
    .where(
      and(eq(gitTimelineEvents.issueId, issue.id), eq(gitTimelineEvents.type, "cross_referenced")),
    )
    .limit(MENTIONS_READ);
  const sources = await threadsById(
    mentions.flatMap((row) => (row.payload.sourceIssueId ? [row.payload.sourceIssueId] : [])),
  );
  const closing = [...sources.values()].filter(
    (row) =>
      row.isPullRequest &&
      row.repositoryId === issue.repositoryId &&
      closingNumbers(row.body).includes(issue.number),
  );
  if (closing.length === 0) return [];
  const pulls = await pullRequestsFor(closing.map((row) => row.id));
  const found: PullRequestWithThread[] = closing
    .flatMap((thread) => {
      const pull = pulls.get(thread.id);
      return pull ? [{ thread, pull }] : [];
    })
    .sort((a, b) => b.thread.createdAt.getTime() - a.thread.createdAt.getTime());
  return pageSummaries(cx, found);
};

export const issueDetail = async (cx: RepoCx, row: IssueRow): Promise<Issue> => {
  const [{ fields, person }, branches, blocks, github] = await Promise.all([
    threadFieldsFor([row]),
    linkedBranches(cx, row),
    threadBlocksView(cx, row),
    githubCounterpartOf(row.id),
  ]);
  return {
    ...fields(row),
    state: row.state,
    stateReason: row.stateReason,
    imported: importedFrom(row),
    ...threadBody(row, person),
    linkedBranches: branches,
    blocks,
    viewer: threadViewer(cx, row),
    github,
  };
};
