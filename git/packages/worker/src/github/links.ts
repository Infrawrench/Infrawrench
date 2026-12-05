/**
 * Links to GitHub repositories in Postgres (`git_github_links`): the rows,
 * and the numbers that order runs, as a push mirror's (`mirror/store.ts`).
 *
 * - **`pendingGeneration`** goes up with every push here, every webhook
 *   from GitHub about the repository, **Sync now** and the hourly check.
 *   **`syncedGeneration`** is the pending one a finished run started from,
 *   so a change on either side while a run is under way is seen when it
 *   ends.
 * - **The lease** is taken in one `UPDATE` that only succeeds when nobody
 *   holds it, renewed before every step that writes, and given back when
 *   the run ends.
 * - **`nextAttemptAt`**: a failed run is tried again a minute later, then
 *   twice as long each time up to an hour; a rate limit sets it to when
 *   GitHub's window resets.
 */
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
  type GitGithubCursors,
  type GitGithubSyncProgress,
  type GitGithubSyncResult,
  type GitGithubSyncStatus,
  gitGithubLinks,
} from "@infrawrench/server-core/db/schema";
import { db, isUniqueViolation, newId } from "../db/client";

export type LinkRow = typeof gitGithubLinks.$inferSelect;

/** How long a run holds its link without renewing. Longer than a queue consumer may run. */
export const LEASE_MS = 20 * 60 * 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const SWEEP_LIMIT = 200;

export const getLink = async (repositoryId: string): Promise<LinkRow | null> => {
  const [row] = await db
    .select()
    .from(gitGithubLinks)
    .where(eq(gitGithubLinks.repositoryId, repositoryId));
  return row ?? null;
};

export const getLinkById = async (id: string): Promise<LinkRow | null> => {
  const [row] = await db.select().from(gitGithubLinks).where(eq(gitGithubLinks.id, id));
  return row ?? null;
};

export const linkForGithubRepository = async (githubRepoId: number): Promise<LinkRow | null> => {
  const [row] = await db
    .select()
    .from(gitGithubLinks)
    .where(eq(gitGithubLinks.githubRepoId, githubRepoId));
  return row ?? null;
};

export interface LinkOptions {
  readonly syncCode: boolean;
  readonly syncIssues: boolean;
  readonly syncPullRequests: boolean;
  readonly syncStatuses: boolean;
  readonly githubMayUpdateProtected: boolean;
  readonly exclude: readonly string[];
}

export interface NewLink extends LinkOptions {
  readonly installationId: number;
  readonly githubRepoId: number;
  readonly githubOwner: string;
  readonly githubName: string;
  readonly createdByUserId: string | null;
}

/**
 * Links the repository, owed its first run. `"exists"` when the repository
 * is linked already or the GitHub repository is linked to another one here.
 */
export const createLink = async (
  repositoryId: string,
  link: NewLink,
): Promise<LinkRow | "exists"> => {
  try {
    const [row] = await db
      .insert(gitGithubLinks)
      .values({
        id: newId(),
        repositoryId,
        installationId: link.installationId,
        githubRepoId: link.githubRepoId,
        githubOwner: link.githubOwner,
        githubName: link.githubName,
        syncCode: link.syncCode,
        syncIssues: link.syncIssues,
        syncPullRequests: link.syncPullRequests,
        syncStatuses: link.syncStatuses,
        githubMayUpdateProtected: link.githubMayUpdateProtected,
        exclude: [...link.exclude],
        createdByUserId: link.createdByUserId,
      })
      .returning();
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) return "exists";
    throw error;
  }
};

/** Changes what the link keeps in step and asks for a run, which is tried at once. */
export const updateLink = async (
  repositoryId: string,
  changes: Partial<LinkOptions> & { readonly enabled?: boolean },
): Promise<LinkRow | null> => {
  const [row] = await db
    .update(gitGithubLinks)
    .set({
      ...(changes.syncCode !== undefined ? { syncCode: changes.syncCode } : {}),
      ...(changes.syncIssues !== undefined ? { syncIssues: changes.syncIssues } : {}),
      ...(changes.syncPullRequests !== undefined
        ? { syncPullRequests: changes.syncPullRequests }
        : {}),
      ...(changes.syncStatuses !== undefined ? { syncStatuses: changes.syncStatuses } : {}),
      ...(changes.githubMayUpdateProtected !== undefined
        ? { githubMayUpdateProtected: changes.githubMayUpdateProtected }
        : {}),
      ...(changes.exclude !== undefined ? { exclude: [...changes.exclude] } : {}),
      ...(changes.enabled !== undefined ? { enabled: changes.enabled } : {}),
      // Turned back on: what was left in a failed state is tried again from a clean slate.
      ...(changes.enabled === true ? { lastError: null } : {}),
      pendingGeneration: sql`${gitGithubLinks.pendingGeneration} + 1`,
      attempts: 0,
      nextAttemptAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(gitGithubLinks.repositoryId, repositoryId))
    .returning();
  return row ?? null;
};

export const deleteLink = async (repositoryId: string): Promise<boolean> => {
  const rows = await db
    .delete(gitGithubLinks)
    .where(eq(gitGithubLinks.repositoryId, repositoryId))
    .returning({ id: gitGithubLinks.id });
  return rows.length > 0;
};

/** A push here landed: the repository's link, if it is on, is owed a run. Its id. */
export const markLinkPending = async (repositoryId: string): Promise<string | null> => {
  const [row] = await db
    .update(gitGithubLinks)
    .set({ pendingGeneration: sql`${gitGithubLinks.pendingGeneration} + 1` })
    .where(and(eq(gitGithubLinks.repositoryId, repositoryId), eq(gitGithubLinks.enabled, true)))
    .returning({ id: gitGithubLinks.id });
  return row?.id ?? null;
};

/** GitHub said something changed there: that repository's link is owed a run. Its id. */
export const markGithubRepositoryPending = async (githubRepoId: number): Promise<string | null> => {
  const [row] = await db
    .update(gitGithubLinks)
    .set({ pendingGeneration: sql`${gitGithubLinks.pendingGeneration} + 1` })
    .where(and(eq(gitGithubLinks.githubRepoId, githubRepoId), eq(gitGithubLinks.enabled, true)))
    .returning({ id: gitGithubLinks.id });
  return row?.id ?? null;
};

/** **Sync now**: owed a run, and due at once whatever its failures. */
export const requestLinkSync = async (repositoryId: string): Promise<LinkRow | null> => {
  const [row] = await db
    .update(gitGithubLinks)
    .set({
      pendingGeneration: sql`${gitGithubLinks.pendingGeneration} + 1`,
      attempts: 0,
      nextAttemptAt: sql`now()`,
    })
    .where(eq(gitGithubLinks.repositoryId, repositoryId))
    .returning();
  return row ?? null;
};

/** The hourly check: every link that is on compares both sides again. */
export const markEveryLinkPending = async (): Promise<void> => {
  await db
    .update(gitGithubLinks)
    .set({ pendingGeneration: sql`${gitGithubLinks.pendingGeneration} + 1` })
    .where(eq(gitGithubLinks.enabled, true));
};

/** GitHub's name for the repository changed (a rename or a transfer). */
export const renameGithubRepository = async (
  githubRepoId: number,
  owner: string,
  name: string,
): Promise<void> => {
  await db
    .update(gitGithubLinks)
    .set({ githubOwner: owner, githubName: name, updatedAt: sql`now()` })
    .where(eq(gitGithubLinks.githubRepoId, githubRepoId));
};

/**
 * The app lost access (uninstalled, or the repository taken out of the
 * installation, or deleted on GitHub): the link is turned off and says why.
 */
export const disableLinks = async (
  where: { readonly installationId: number } | { readonly githubRepoId: number },
  reason: string,
): Promise<void> => {
  await db
    .update(gitGithubLinks)
    .set({ enabled: false, lastStatus: "error", lastError: reason, updatedAt: sql`now()` })
    .where(
      "installationId" in where
        ? eq(gitGithubLinks.installationId, where.installationId)
        : eq(gitGithubLinks.githubRepoId, where.githubRepoId),
    );
};

/** Links owed a run that nobody holds and whose next try is due. */
export const linksDue = async (): Promise<string[]> => {
  const rows = await db
    .select({ id: gitGithubLinks.id })
    .from(gitGithubLinks)
    .where(
      and(
        eq(gitGithubLinks.enabled, true),
        gt(gitGithubLinks.pendingGeneration, gitGithubLinks.syncedGeneration),
        lte(gitGithubLinks.nextAttemptAt, sql`now()`),
        or(isNull(gitGithubLinks.leaseUntil), lt(gitGithubLinks.leaseUntil, sql`now()`)),
      ),
    )
    .orderBy(asc(gitGithubLinks.nextAttemptAt))
    .limit(SWEEP_LIMIT);
  return rows.map((row) => row.id);
};

const leaseEnd = sql`now() + make_interval(secs => ${LEASE_MS / 1000})`;

/** Takes the link for a run; null when it is off, not owed a run, not due or held. */
export const claimLink = async (id: string, token: string): Promise<LinkRow | null> => {
  const [row] = await db
    .update(gitGithubLinks)
    .set({ leaseToken: token, leaseUntil: leaseEnd, lastAttemptAt: sql`now()`, progress: null })
    .where(
      and(
        eq(gitGithubLinks.id, id),
        eq(gitGithubLinks.enabled, true),
        gt(gitGithubLinks.pendingGeneration, gitGithubLinks.syncedGeneration),
        lte(gitGithubLinks.nextAttemptAt, sql`now()`),
        or(isNull(gitGithubLinks.leaseUntil), lt(gitGithubLinks.leaseUntil, sql`now()`)),
      ),
    )
    .returning();
  return row ?? null;
};

/** Renews the lease. False once the link is somebody else's, off, relinked or gone: the run stops. */
export const renewLinkLease = async (claimed: LinkRow, token: string): Promise<boolean> => {
  const rows = await db
    .update(gitGithubLinks)
    .set({ leaseUntil: leaseEnd })
    .where(
      and(
        eq(gitGithubLinks.id, claimed.id),
        eq(gitGithubLinks.leaseToken, token),
        eq(gitGithubLinks.enabled, true),
        eq(gitGithubLinks.githubRepoId, claimed.githubRepoId),
      ),
    )
    .returning({ id: gitGithubLinks.id });
  return rows.length > 0;
};

/** Records where the run under way is, while it still holds the lease. */
export const recordLinkProgress = async (
  id: string,
  token: string,
  progress: GitGithubSyncProgress,
): Promise<void> => {
  await db
    .update(gitGithubLinks)
    .set({ progress })
    .where(and(eq(gitGithubLinks.id, id), eq(gitGithubLinks.leaseToken, token)));
};

/** Gives the link back without recording a run. True when it was still this run's. */
export const releaseLinkLease = async (id: string, token: string): Promise<boolean> => {
  const rows = await db
    .update(gitGithubLinks)
    .set({ leaseToken: null, leaseUntil: null, progress: null })
    .where(and(eq(gitGithubLinks.id, id), eq(gitGithubLinks.leaseToken, token)))
    .returning({ id: gitGithubLinks.id });
  return rows.length > 0;
};

export interface LinkRunRecord {
  /**
   * `ok`: both sides were brought into step. `partial`: a budget or the
   * deadline came first, run again at once. `wait`: GitHub's rate limit,
   * run again at `waitUntil`. `error`: `error` says what.
   */
  readonly status: GitGithubSyncStatus | "partial" | "wait";
  readonly error: string | null;
  readonly result: GitGithubSyncResult | null;
  /** The refs both sides agree on now, when the run got that far. */
  readonly syncedRefs?: Record<string, string>;
  readonly cursors?: GitGithubCursors;
  readonly waitUntil?: Date;
}

/**
 * Records a run and gives the link back. Answers whether another run is
 * owed already, or null when the lease was no longer this run's.
 */
export const finishLinkRun = async (
  claimed: LinkRow,
  token: string,
  record: LinkRunRecord,
): Promise<{ readonly owed: boolean } | null> => {
  const attempts = record.status === "error" ? claimed.attempts + 1 : 0;
  const backoffMs =
    record.status === "error"
      ? Math.min(60_000 * 2 ** Math.min(attempts - 1, 10), MAX_BACKOFF_MS)
      : 0;
  const nextAttemptAt =
    record.status === "wait" && record.waitUntil
      ? record.waitUntil
      : sql`now() + make_interval(secs => ${backoffMs / 1000})`;
  const [row] = await db
    .update(gitGithubLinks)
    .set({
      leaseToken: null,
      leaseUntil: null,
      progress: null,
      attempts,
      nextAttemptAt,
      ...(record.syncedRefs !== undefined ? { syncedRefs: record.syncedRefs } : {}),
      ...(record.cursors !== undefined ? { cursors: record.cursors } : {}),
      ...(record.status === "ok"
        ? {
            syncedGeneration: claimed.pendingGeneration,
            lastSyncedAt: sql`now()`,
            lastStatus: "ok" as const,
            lastError: null,
          }
        : record.status === "error"
          ? { lastStatus: "error" as const, lastError: record.error }
          : record.status === "partial"
            ? // It got as far as its budget with nothing failing: an earlier
              // failure no longer stands, and the next run carries on at once.
              { lastStatus: null, lastError: null }
            : {}),
      ...(record.result !== null ? { lastResult: record.result } : {}),
    })
    .where(and(eq(gitGithubLinks.id, claimed.id), eq(gitGithubLinks.leaseToken, token)))
    .returning({
      pending: gitGithubLinks.pendingGeneration,
      synced: gitGithubLinks.syncedGeneration,
    });
  if (!row) return null;
  return {
    owed: record.status === "partial" || (record.status === "ok" && row.pending > row.synced),
  };
};
