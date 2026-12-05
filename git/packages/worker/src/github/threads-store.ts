/**
 * The rows a linked repository's thread sync reads and writes
 * (`threads.ts`): which thread here is which issue or pull request on
 * GitHub (`git_github_issue_links`), which comment is which
 * (`git_github_comment_links`), what changed here since the last run, and
 * the writes that bring a thread or a comment here into line with GitHub's.
 *
 * Writes made here on GitHub's behalf record no actor where GitHub's
 * author has no account here, and their timeline entries carry the state
 * and title changes so a reader here sees what moved.
 */
import { type AnyColumn, type SQL, and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type GitIssueState,
  type GitIssueStateReason,
  type GitStatusState,
  gitComments,
  gitCommitStatuses,
  gitGithubAccounts,
  gitGithubCommentLinks,
  gitGithubIssueLinks,
  gitGithubLinks,
  gitIssueLabels,
  gitIssues,
  gitLabels,
  gitNamespaces,
  gitPullRequests,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../db/client";
import { addTimelineEvent, setThreadState } from "../db/threads";

export type IssueLinkRow = typeof gitGithubIssueLinks.$inferSelect;
export type CommentLinkRow = typeof gitGithubCommentLinks.$inferSelect;

// ---------------------------------------------------------------------------
// Links between threads and comments
// ---------------------------------------------------------------------------

export const issueLinksByNumber = async (
  linkId: string,
  numbers: readonly number[],
): Promise<Map<number, IssueLinkRow>> => {
  const unique = [...new Set(numbers)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(gitGithubIssueLinks)
    .where(
      and(
        eq(gitGithubIssueLinks.linkId, linkId),
        inArray(gitGithubIssueLinks.githubNumber, unique),
      ),
    );
  return new Map(rows.map((row) => [row.githubNumber, row]));
};

export const issueLinksByIssue = async (
  linkId: string,
  issueIds: readonly string[],
): Promise<Map<string, IssueLinkRow>> => {
  const unique = [...new Set(issueIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(gitGithubIssueLinks)
    .where(
      and(eq(gitGithubIssueLinks.linkId, linkId), inArray(gitGithubIssueLinks.issueId, unique)),
    );
  return new Map(rows.flatMap((row) => (row.issueId === null ? [] : [[row.issueId, row]])));
};

/** Records that a thread here is GitHub's `number`, as both now have it. False when either is linked already. */
export const linkIssue = async (row: {
  readonly linkId: string;
  readonly githubNumber: number;
  readonly issueId: string;
  readonly isPullRequest: boolean;
  readonly syncedDigest: string;
}): Promise<boolean> => {
  const inserted = await db
    .insert(gitGithubIssueLinks)
    .values(row)
    .onConflictDoNothing()
    .returning({ number: gitGithubIssueLinks.githubNumber });
  return inserted.length > 0;
};

export const setIssueDigest = async (
  linkId: string,
  githubNumber: number,
  digest: string,
): Promise<void> => {
  await db
    .update(gitGithubIssueLinks)
    .set({ syncedDigest: digest, updatedAt: sql`now()` })
    .where(
      and(
        eq(gitGithubIssueLinks.linkId, linkId),
        eq(gitGithubIssueLinks.githubNumber, githubNumber),
      ),
    );
};

export const commentLinksById = async (
  linkId: string,
  githubIds: readonly number[],
): Promise<Map<number, CommentLinkRow>> => {
  const unique = [...new Set(githubIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(gitGithubCommentLinks)
    .where(
      and(
        eq(gitGithubCommentLinks.linkId, linkId),
        inArray(gitGithubCommentLinks.githubCommentId, unique),
      ),
    );
  return new Map(rows.map((row) => [row.githubCommentId, row]));
};

export const commentLinksByComment = async (
  linkId: string,
  commentIds: readonly string[],
): Promise<Map<string, CommentLinkRow>> => {
  const unique = [...new Set(commentIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(gitGithubCommentLinks)
    .where(
      and(
        eq(gitGithubCommentLinks.linkId, linkId),
        inArray(gitGithubCommentLinks.commentId, unique),
      ),
    );
  return new Map(rows.flatMap((row) => (row.commentId === null ? [] : [[row.commentId, row]])));
};

export const linkComment = async (row: {
  readonly linkId: string;
  readonly githubCommentId: number;
  readonly commentId: string;
  readonly githubNumber: number;
  readonly syncedDigest: string;
}): Promise<boolean> => {
  const inserted = await db
    .insert(gitGithubCommentLinks)
    .values(row)
    .onConflictDoNothing()
    .returning({ id: gitGithubCommentLinks.githubCommentId });
  return inserted.length > 0;
};

export const setCommentDigest = async (
  linkId: string,
  githubCommentId: number,
  digest: string,
): Promise<void> => {
  await db
    .update(gitGithubCommentLinks)
    .set({ syncedDigest: digest, updatedAt: sql`now()` })
    .where(
      and(
        eq(gitGithubCommentLinks.linkId, linkId),
        eq(gitGithubCommentLinks.githubCommentId, githubCommentId),
      ),
    );
};

/** Comments deleted here whose GitHub copy is still to be deleted. */
export const deletedCommentLinks = (linkId: string, limit: number): Promise<CommentLinkRow[]> =>
  db
    .select()
    .from(gitGithubCommentLinks)
    .where(and(eq(gitGithubCommentLinks.linkId, linkId), isNull(gitGithubCommentLinks.commentId)))
    .limit(limit);

export const forgetCommentLink = async (linkId: string, githubCommentId: number): Promise<void> => {
  await db
    .delete(gitGithubCommentLinks)
    .where(
      and(
        eq(gitGithubCommentLinks.linkId, linkId),
        eq(gitGithubCommentLinks.githubCommentId, githubCommentId),
      ),
    );
};

/**
 * A comment deleted on GitHub (its webhook): the copy here goes too, and the
 * link with it. Answers whether there was one.
 */
export const deleteLinkedComment = async (
  linkId: string,
  githubCommentId: number,
): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [link] = await tx
      .delete(gitGithubCommentLinks)
      .where(
        and(
          eq(gitGithubCommentLinks.linkId, linkId),
          eq(gitGithubCommentLinks.githubCommentId, githubCommentId),
        ),
      )
      .returning({ commentId: gitGithubCommentLinks.commentId });
    if (!link?.commentId) return false;
    const [row] = await tx
      .delete(gitComments)
      .where(eq(gitComments.id, link.commentId))
      .returning({ issueId: gitComments.issueId });
    if (!row) return false;
    await tx
      .update(gitIssues)
      .set({ commentsCount: sql`greatest(${gitIssues.commentsCount} - 1, 0)` })
      .where(eq(gitIssues.id, row.issueId));
    return true;
  });

/** The GitHub issue or pull request a thread here is kept in step with, for its page. */
export const githubCounterpartOf = async (
  issueId: string,
): Promise<{ readonly number: number; readonly url: string } | null> => {
  const [row] = await db
    .select({
      number: gitGithubIssueLinks.githubNumber,
      owner: gitGithubLinks.githubOwner,
      name: gitGithubLinks.githubName,
      isPullRequest: gitGithubIssueLinks.isPullRequest,
    })
    .from(gitGithubIssueLinks)
    .innerJoin(gitGithubLinks, eq(gitGithubLinks.id, gitGithubIssueLinks.linkId))
    .where(eq(gitGithubIssueLinks.issueId, issueId))
    .limit(1);
  if (!row) return null;
  const kind = row.isPullRequest ? "pull" : "issues";
  return {
    number: row.number,
    url: `https://github.com/${encodeURIComponent(row.owner)}/${encodeURIComponent(row.name)}/${kind}/${row.number}`,
  };
};

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/** The accounts here of these GitHub user ids, connected through the app's authorization. */
export const accountsByGithubId = async (
  githubUserIds: readonly number[],
): Promise<Map<number, string>> => {
  const unique = [...new Set(githubUserIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ userId: gitGithubAccounts.userId, githubUserId: gitGithubAccounts.githubUserId })
    .from(gitGithubAccounts)
    .where(inArray(gitGithubAccounts.githubUserId, unique));
  return new Map(
    rows.flatMap((row) => (row.githubUserId === null ? [] : [[row.githubUserId, row.userId]])),
  );
};

/** Usernames here, by user id. */
export const usernamesOf = async (userIds: readonly string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ userId: gitNamespaces.userId, slug: gitNamespaces.slug })
    .from(gitNamespaces)
    .where(and(eq(gitNamespaces.kind, "user"), inArray(gitNamespaces.userId, unique)));
  return new Map(rows.flatMap((row) => (row.userId === null ? [] : [[row.userId, row.slug]])));
};

// ---------------------------------------------------------------------------
// What changed here
// ---------------------------------------------------------------------------

/**
 * Where a listing of this repository's changes starts: everything changed
 * at `at` or later, or, with `afterId`, everything after the row (`at`,
 * `afterId`), so a listing that stopped among rows changed at one instant
 * goes on past them. Instants are milliseconds, as the rows are read.
 */
export interface LocalCursor {
  readonly at: Date;
  readonly afterId: string | null;
}

const keyFrom = (key: SQL, id: AnyColumn, from: LocalCursor): SQL =>
  from.afterId === null
    ? sql`${key} >= ${from.at.toISOString()}::timestamp`
    : sql`(${key}, ${id}) > (${from.at.toISOString()}::timestamp, ${from.afterId})`;

const ms = (column: AnyColumn | SQL): SQL => sql`date_trunc('milliseconds', ${column})`;

export interface LocalThread {
  readonly id: string;
  readonly number: number;
  readonly isPullRequest: boolean;
  readonly title: string;
  readonly body: string;
  readonly state: GitIssueState;
  readonly stateReason: GitIssueStateReason | null;
  readonly authorUserId: string | null;
  readonly importSource: string | null;
  readonly labels: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** The later of the thread's and its pull request's last change: what the listing is ordered by. */
  readonly changedAt: Date;
  /** A pull request's branches and where its head is. */
  readonly pull: {
    readonly headRef: string;
    readonly baseRef: string;
    readonly headRepositoryId: string | null;
    readonly draft: boolean;
  } | null;
}

/** A branch page marked ready for review changes its pull request's row, not the thread's. */
const threadChanged = ms(
  sql`greatest(${gitIssues.updatedAt}, coalesce(${gitPullRequests.updatedAt}, ${gitIssues.updatedAt}))`,
);

const threadColumns = {
  id: gitIssues.id,
  number: gitIssues.number,
  isPullRequest: gitIssues.isPullRequest,
  title: gitIssues.title,
  body: gitIssues.body,
  state: gitIssues.state,
  stateReason: gitIssues.stateReason,
  authorUserId: gitIssues.authorUserId,
  importSource: gitIssues.importSource,
  createdAt: gitIssues.createdAt,
  updatedAt: gitIssues.updatedAt,
  changedAt: sql<Date>`${threadChanged}`.mapWith(gitIssues.updatedAt),
  headRef: gitPullRequests.headRef,
  baseRef: gitPullRequests.baseRef,
  headRepositoryId: gitPullRequests.headRepositoryId,
  draft: gitPullRequests.draft,
};

const withLabels = async (
  rows: ReadonlyArray<
    {
      readonly id: string;
      readonly headRef: string | null;
      readonly baseRef: string | null;
      readonly headRepositoryId: string | null;
      readonly draft: boolean | null;
    } & Omit<LocalThread, "labels" | "pull">
  >,
): Promise<LocalThread[]> => {
  const labels = new Map<string, string[]>();
  if (rows.length > 0) {
    const found = await db
      .select({ issueId: gitIssueLabels.issueId, name: gitLabels.name })
      .from(gitIssueLabels)
      .innerJoin(gitLabels, eq(gitLabels.id, gitIssueLabels.labelId))
      .where(
        inArray(
          gitIssueLabels.issueId,
          rows.map((row) => row.id),
        ),
      );
    for (const row of found)
      labels.set(row.issueId, [...(labels.get(row.issueId) ?? []), row.name]);
  }
  return rows.map(({ headRef, baseRef, headRepositoryId, draft, ...row }) => ({
    ...row,
    labels: labels.get(row.id) ?? [],
    pull:
      row.isPullRequest && headRef !== null && baseRef !== null
        ? { headRef, baseRef, headRepositoryId, draft: draft ?? false }
        : null,
  }));
};

/** Threads of the repository changed from `from` on, oldest change first. */
export const threadsChangedSince = async (
  repositoryId: string,
  from: LocalCursor,
  limit: number,
): Promise<LocalThread[]> =>
  withLabels(
    await db
      .select(threadColumns)
      .from(gitIssues)
      .leftJoin(gitPullRequests, eq(gitPullRequests.issueId, gitIssues.id))
      .where(
        and(eq(gitIssues.repositoryId, repositoryId), keyFrom(threadChanged, gitIssues.id, from)),
      )
      .orderBy(threadChanged, gitIssues.id)
      .limit(limit),
  );

export const threadById = async (issueId: string): Promise<LocalThread | null> => {
  const rows = await withLabels(
    await db
      .select(threadColumns)
      .from(gitIssues)
      .leftJoin(gitPullRequests, eq(gitPullRequests.issueId, gitIssues.id))
      .where(eq(gitIssues.id, issueId))
      .limit(1),
  );
  return rows[0] ?? null;
};

/** The open branch page of the repository whose head is `branch` of the repository itself. */
export const openPageForBranch = async (
  repositoryId: string,
  branch: string,
): Promise<string | null> => {
  const [row] = await db
    .select({ id: gitPullRequests.issueId })
    .from(gitPullRequests)
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .where(
      and(
        eq(gitPullRequests.repositoryId, repositoryId),
        eq(gitPullRequests.headRepositoryId, repositoryId),
        eq(gitPullRequests.headRef, branch),
        eq(gitIssues.state, "open"),
      ),
    )
    .limit(1);
  return row?.id ?? null;
};

export interface LocalComment {
  readonly id: string;
  readonly issueId: string;
  readonly body: string;
  readonly authorUserId: string | null;
  readonly importSource: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Comments of the repository changed from `from` on, oldest change first. */
export const commentsChangedSince = (
  repositoryId: string,
  from: LocalCursor,
  limit: number,
): Promise<LocalComment[]> =>
  db
    .select({
      id: gitComments.id,
      issueId: gitComments.issueId,
      body: gitComments.body,
      authorUserId: gitComments.authorUserId,
      importSource: gitComments.importSource,
      createdAt: gitComments.createdAt,
      updatedAt: gitComments.updatedAt,
    })
    .from(gitComments)
    .where(
      and(
        eq(gitComments.repositoryId, repositoryId),
        keyFrom(ms(gitComments.updatedAt), gitComments.id, from),
      ),
    )
    .orderBy(ms(gitComments.updatedAt), gitComments.id)
    .limit(limit);

export interface LocalStatus {
  readonly id: string;
  readonly sha: string;
  readonly context: string;
  readonly state: GitStatusState;
  readonly description: string | null;
  readonly targetUrl: string | null;
  readonly updatedAt: Date;
}

/** Statuses reported here (not copied from GitHub) from `from` on, oldest first. */
export const statusesChangedSince = (
  repositoryId: string,
  from: LocalCursor,
  limit: number,
): Promise<LocalStatus[]> =>
  db
    .select({
      id: gitCommitStatuses.id,
      sha: gitCommitStatuses.sha,
      context: gitCommitStatuses.context,
      state: gitCommitStatuses.state,
      description: gitCommitStatuses.description,
      targetUrl: gitCommitStatuses.targetUrl,
      updatedAt: gitCommitStatuses.updatedAt,
    })
    .from(gitCommitStatuses)
    .where(
      and(
        eq(gitCommitStatuses.repositoryId, repositoryId),
        isNull(gitCommitStatuses.source),
        keyFrom(ms(gitCommitStatuses.updatedAt), gitCommitStatuses.id, from),
      ),
    )
    .orderBy(ms(gitCommitStatuses.updatedAt), gitCommitStatuses.id)
    .limit(limit);

/**
 * A status or check run GitHub reported, copied here so the commit and
 * branch pages show it. Marked `github`, so it is never sent back. A status
 * reported here under the same context is left alone: this repository's
 * own word on a commit wins.
 */
export const upsertGithubStatus = async (status: {
  readonly repositoryId: string;
  readonly sha: string;
  readonly context: string;
  readonly state: GitStatusState;
  readonly description: string | null;
  readonly targetUrl: string | null;
}): Promise<void> => {
  const now = new Date();
  await db
    .insert(gitCommitStatuses)
    .values({
      id: newId(),
      repositoryId: status.repositoryId,
      sha: status.sha,
      context: status.context,
      state: status.state,
      description: status.description,
      targetUrl: status.targetUrl,
      source: "github",
    })
    .onConflictDoUpdate({
      target: [gitCommitStatuses.repositoryId, gitCommitStatuses.sha, gitCommitStatuses.context],
      set: {
        state: status.state,
        description: status.description,
        targetUrl: status.targetUrl,
        updatedAt: now,
      },
      setWhere: sql`${gitCommitStatuses.source} = 'github'`,
    });
};

// ---------------------------------------------------------------------------
// Writes that follow GitHub
// ---------------------------------------------------------------------------

export interface RemoteThreadFields {
  readonly title: string;
  readonly body: string;
  readonly state: GitIssueState;
  readonly stateReason: GitIssueStateReason | null;
  readonly labels: ReadonlyArray<{ readonly name: string; readonly color: string | null }>;
  /** The person here who made the change on GitHub, when GitHub's account is theirs. */
  readonly actorUserId: string | null;
}

const DEFAULT_LABEL_COLOR = "ededed";

/** Ids of these labels by name, creating the ones the repository lacks with GitHub's colour. */
export const labelIdsFor = async (
  repositoryId: string,
  labels: RemoteThreadFields["labels"],
): Promise<string[]> => {
  if (labels.length === 0) return [];
  const wanted = new Map(labels.map((label) => [label.name.toLowerCase(), label]));
  const read = () =>
    db
      .select({ id: gitLabels.id, nameLower: gitLabels.nameLower })
      .from(gitLabels)
      .where(
        and(
          eq(gitLabels.repositoryId, repositoryId),
          inArray(gitLabels.nameLower, [...wanted.keys()]),
        ),
      );
  let rows = await read();
  const have = new Set(rows.map((row) => row.nameLower));
  const missing = [...wanted].filter(([lower]) => !have.has(lower));
  if (missing.length > 0) {
    await db
      .insert(gitLabels)
      .values(
        missing.map(([nameLower, label]) => ({
          id: newId(),
          repositoryId,
          name: label.name,
          nameLower,
          color: /^[0-9a-f]{6}$/i.test(label.color ?? "")
            ? label.color!.toLowerCase()
            : DEFAULT_LABEL_COLOR,
        })),
      )
      .onConflictDoNothing();
    rows = await read();
  }
  return rows.map((row) => row.id);
};

/**
 * Brings a thread here into line with GitHub's: its title, body, state and
 * labels. A state change moves the counters and is on the timeline, as a
 * person's would be; so is a new title.
 */
export const applyRemoteThread = async (
  repositoryId: string,
  current: LocalThread,
  fields: RemoteThreadFields,
): Promise<void> => {
  const labelIds = await labelIdsFor(repositoryId, fields.labels);
  await db.transaction(async (tx) => {
    const now = new Date();
    if (current.title !== fields.title || current.body !== fields.body) {
      await tx
        .update(gitIssues)
        .set({
          title: fields.title,
          body: fields.body,
          ...(current.body !== fields.body ? { bodyEditedAt: now } : {}),
          updatedAt: now,
        })
        .where(eq(gitIssues.id, current.id));
      if (current.title !== fields.title) {
        await addTimelineEvent(tx, {
          issueId: current.id,
          repositoryId,
          actorUserId: fields.actorUserId,
          type: "renamed",
          payload: { from: current.title, to: fields.title },
        });
      }
    }
    if (current.state !== fields.state) {
      const changed = await setThreadState(tx, current.id, fields.state, {
        userId: fields.actorUserId,
        reason: fields.stateReason,
      });
      if (changed) {
        await addTimelineEvent(tx, {
          issueId: current.id,
          repositoryId,
          actorUserId: fields.actorUserId,
          type: fields.state === "closed" ? "closed" : "reopened",
          payload: fields.state === "closed" ? { stateReason: fields.stateReason } : {},
        });
      }
    } else if (fields.state === "closed" && current.stateReason !== fields.stateReason) {
      await tx
        .update(gitIssues)
        .set({ stateReason: fields.stateReason })
        .where(eq(gitIssues.id, current.id));
    }
    const existing = (
      await tx
        .select({ labelId: gitIssueLabels.labelId })
        .from(gitIssueLabels)
        .where(eq(gitIssueLabels.issueId, current.id))
    ).map((row) => row.labelId);
    const removed = existing.filter((id) => !labelIds.includes(id));
    const added = labelIds.filter((id) => !existing.includes(id));
    if (removed.length > 0) {
      await tx
        .delete(gitIssueLabels)
        .where(
          and(eq(gitIssueLabels.issueId, current.id), inArray(gitIssueLabels.labelId, removed)),
        );
    }
    if (added.length > 0) {
      await tx
        .insert(gitIssueLabels)
        .values(added.map((labelId) => ({ issueId: current.id, labelId })))
        .onConflictDoNothing();
    }
    if (removed.length > 0 || added.length > 0) {
      await tx.update(gitIssues).set({ updatedAt: now }).where(eq(gitIssues.id, current.id));
    }
  });
};

export const commentById = async (commentId: string): Promise<LocalComment | null> => {
  const [row] = await db
    .select({
      id: gitComments.id,
      issueId: gitComments.issueId,
      body: gitComments.body,
      authorUserId: gitComments.authorUserId,
      importSource: gitComments.importSource,
      createdAt: gitComments.createdAt,
      updatedAt: gitComments.updatedAt,
    })
    .from(gitComments)
    .where(eq(gitComments.id, commentId))
    .limit(1);
  return row ?? null;
};

/**
 * A comment GitHub has that is not here yet, written with GitHub's dates and
 * the GitHub login it came from (shown when no account here is theirs).
 * Keyed by GitHub's id like an imported one, so a run that writes it twice
 * writes one. Answers its id.
 */
export const insertRemoteComment = async (comment: {
  readonly repositoryId: string;
  readonly issueId: string;
  readonly githubCommentId: number;
  readonly body: string;
  readonly author: string;
  readonly authorUserId: string | null;
  readonly url: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}): Promise<string> => {
  const id = newId();
  const importId = String(comment.githubCommentId);
  await db
    .insert(gitComments)
    .values({
      id,
      issueId: comment.issueId,
      repositoryId: comment.repositoryId,
      authorUserId: comment.authorUserId,
      body: comment.body,
      editedAt:
        comment.updatedAt.getTime() > comment.createdAt.getTime() ? comment.updatedAt : null,
      importSource: "github",
      importId,
      importAuthor: comment.author,
      importUrl: comment.url,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: gitComments.id })
    .from(gitComments)
    .where(
      and(
        eq(gitComments.repositoryId, comment.repositoryId),
        eq(gitComments.importSource, "github"),
        eq(gitComments.importId, importId),
      ),
    )
    .limit(1);
  return row?.id ?? id;
};

/** A comment here takes GitHub's text. */
export const applyRemoteComment = async (commentId: string, body: string): Promise<void> => {
  const now = new Date();
  await db
    .update(gitComments)
    .set({ body, editedAt: now, updatedAt: now })
    .where(eq(gitComments.id, commentId));
};

/**
 * Sets the counters the sync's writes are counted in from the rows: the
 * comments of these threads and the repository's open issues and pull
 * requests. Run at the end of a run that wrote any.
 */
export const recountThreads = async (
  repositoryId: string,
  issueIds: readonly string[],
): Promise<void> => {
  await db.transaction(async (tx) => {
    await tx
      .select({ id: gitRepositories.id })
      .from(gitRepositories)
      .where(eq(gitRepositories.id, repositoryId))
      .for("update");
    if (issueIds.length > 0) {
      await tx
        .update(gitIssues)
        .set({
          commentsCount: sql`(select count(*)::int from ${gitComments} where ${gitComments.issueId} = ${gitIssues.id})`,
        })
        .where(inArray(gitIssues.id, [...new Set(issueIds)]));
    }
    await tx.execute(sql`
      update ${gitRepositories} set
        open_issues_count = (
          select count(*)::int from ${gitIssues}
          where ${gitIssues.repositoryId} = ${repositoryId}
            and ${gitIssues.isPullRequest} = false and ${gitIssues.state} = 'open'
        ),
        open_pull_requests_count = (
          select count(*)::int from ${gitIssues}
          where ${gitIssues.repositoryId} = ${repositoryId}
            and ${gitIssues.isPullRequest} = true and ${gitIssues.state} = 'open'
        )
      where ${gitRepositories.id} = ${repositoryId}
    `);
  });
};
