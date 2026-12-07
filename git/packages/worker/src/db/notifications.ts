/**
 * What a notification reads of a thread: who is assigned to it, who wrote
 * in it, and who a text's `@names` are.
 */
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import {
  gitComments,
  gitIssueAssignees,
  gitNamespaces,
  gitReviewComments,
  gitReviews,
} from "@infrawrench/server-core/db/schema";
import { db } from "./client";

/** A thread's assignees, and the people who commented on it or reviewed it. */
export const threadPeople = async (
  issueId: string,
): Promise<{ readonly assigneeUserIds: string[]; readonly writerUserIds: string[] }> => {
  const [assignees, commenters, reviewers, lineCommenters] = await Promise.all([
    db
      .select({ userId: gitIssueAssignees.userId })
      .from(gitIssueAssignees)
      .where(eq(gitIssueAssignees.issueId, issueId)),
    db
      .selectDistinct({ userId: gitComments.authorUserId })
      .from(gitComments)
      .where(and(eq(gitComments.issueId, issueId), isNotNull(gitComments.authorUserId))),
    // A pending review is its author's draft: nobody else has seen it, and it makes nobody a part of the thread.
    db
      .selectDistinct({ userId: gitReviews.authorUserId })
      .from(gitReviews)
      .where(
        and(
          eq(gitReviews.pullRequestId, issueId),
          ne(gitReviews.state, "pending"),
          isNotNull(gitReviews.authorUserId),
        ),
      ),
    db
      .selectDistinct({ userId: gitReviewComments.authorUserId })
      .from(gitReviewComments)
      .innerJoin(gitReviews, eq(gitReviews.id, gitReviewComments.reviewId))
      .where(
        and(
          eq(gitReviewComments.pullRequestId, issueId),
          ne(gitReviews.state, "pending"),
          isNotNull(gitReviewComments.authorUserId),
        ),
      ),
  ]);
  const writers = new Set<string>();
  for (const row of [...commenters, ...reviewers, ...lineCommenters]) {
    if (row.userId !== null) writers.add(row.userId);
  }
  return {
    assigneeUserIds: assignees.map((row) => row.userId),
    writerUserIds: [...writers],
  };
};

/** The people behind these usernames (lowercased), in the order given. A name that is nobody's is left out. */
export const userIdsByUsername = async (usernames: readonly string[]): Promise<string[]> => {
  if (usernames.length === 0) return [];
  const rows = await db
    .select({ slug: gitNamespaces.slugLower, userId: gitNamespaces.userId })
    .from(gitNamespaces)
    .where(and(inArray(gitNamespaces.slugLower, [...usernames]), isNotNull(gitNamespaces.userId)));
  const byName = new Map(rows.map((row) => [row.slug, row.userId]));
  return usernames.flatMap((name) => byName.get(name) ?? []);
};
