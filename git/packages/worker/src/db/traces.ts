/**
 * Trace entries' rows (`git_trace_entries`): what an agent recorded while it
 * worked. An entry is written to a branch with no version; the next push to
 * the branch claims it (`db/review.ts` `claimTraceEntries`). What goes into
 * a row has already been masked (`review/trace.ts`). Writing a row is
 * server-core's (`git-review/trace-rows.ts`), shared with the app's CI, which
 * writes a job's notes straight onto a version.
 */
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  type GitTraceKind,
  gitBranchVersions,
  gitTraceEntries,
} from "@infrawrench/server-core/db/schema";
import { db } from "./client";
import { type PageOf, type TimeCursor, afterCursor, cursorTime, toPage } from "./cursor";

export type TraceEntryRow = typeof gitTraceEntries.$inferSelect;

/** How many entries are waiting for a push: on one branch, and on all of the repository's. */
export const pendingTraceCounts = async (
  repositoryId: string,
  branch: string,
): Promise<{ readonly branch: number; readonly repository: number }> => {
  const [row] = await db
    .select({
      branch: sql<number>`count(*) filter (where ${gitTraceEntries.branch} = ${branch})::int`,
      repository: sql<number>`count(*)::int`,
    })
    .from(gitTraceEntries)
    .where(and(eq(gitTraceEntries.repositoryId, repositoryId), isNull(gitTraceEntries.versionId)));
  return { branch: row?.branch ?? 0, repository: row?.repository ?? 0 };
};

/**
 * How many images, videos and documents a branch's `preview` entries show:
 * those of its versions and those still waiting for a push.
 */
export const previewMediaCount = async (
  repositoryId: string,
  branch: string,
  versionIds: readonly string[],
): Promise<number> => {
  const waiting = and(eq(gitTraceEntries.branch, branch), isNull(gitTraceEntries.versionId));
  const [row] = await db
    .select({
      media: sql<number>`coalesce(sum(jsonb_array_length(${gitTraceEntries.media})), 0)::int`,
    })
    .from(gitTraceEntries)
    .where(
      and(
        eq(gitTraceEntries.repositoryId, repositoryId),
        eq(gitTraceEntries.kind, "preview"),
        versionIds.length > 0
          ? or(inArray(gitTraceEntries.versionId, [...versionIds]), waiting)
          : waiting,
      ),
    );
  return row?.media ?? 0;
};

export { insertTraceEntries } from "@infrawrench/server-core/git-review/trace-rows";

export interface TraceScope {
  /** Entries a push has claimed: those of these versions. */
  readonly versionIds: readonly string[];
  /** Entries still waiting: those written to this branch of this repository. Null for none. */
  readonly pending: { readonly repositoryId: string; readonly branch: string } | null;
}

/** A page of a branch's trace, oldest first. */
export const listTraceEntries = async (
  scope: TraceScope,
  options: {
    readonly cursor: TimeCursor | null;
    readonly limit: number;
    /** Only entries of this kind. */
    readonly kind?: GitTraceKind | undefined;
  },
): Promise<PageOf<TraceEntryRow>> => {
  const claimed =
    scope.versionIds.length > 0
      ? inArray(gitTraceEntries.versionId, [...scope.versionIds])
      : undefined;
  const waiting = scope.pending
    ? and(
        eq(gitTraceEntries.repositoryId, scope.pending.repositoryId),
        eq(gitTraceEntries.branch, scope.pending.branch),
        isNull(gitTraceEntries.versionId),
      )
    : undefined;
  if (claimed === undefined && waiting === undefined) return { items: [], nextCursor: null };
  const rows = await db
    .select()
    .from(gitTraceEntries)
    .where(
      and(
        or(claimed, waiting),
        options.kind === undefined ? undefined : eq(gitTraceEntries.kind, options.kind),
        afterCursor(gitTraceEntries.createdAt, gitTraceEntries.id, options.cursor, "asc"),
      ),
    )
    .orderBy(asc(cursorTime(gitTraceEntries.createdAt)), asc(gitTraceEntries.id))
    .limit(options.limit + 1);
  return toPage(rows, options.limit, (row) => ({ at: row.createdAt.getTime(), id: row.id }));
};

/** The number of each version in `ids`, by its id. */
export const versionNumbersById = async (ids: readonly string[]): Promise<Map<string, number>> => {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: gitBranchVersions.id, number: gitBranchVersions.number })
    .from(gitBranchVersions)
    .where(inArray(gitBranchVersions.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.number] as const));
};

/** A branch's versions in this repository, of its newest lineage, oldest first. */
export const versionsOfBranch = async (
  repositoryId: string,
  branch: string,
): Promise<Array<typeof gitBranchVersions.$inferSelect>> => {
  const rows = await db
    .select()
    .from(gitBranchVersions)
    .where(
      and(eq(gitBranchVersions.repositoryId, repositoryId), eq(gitBranchVersions.branch, branch)),
    )
    .orderBy(asc(gitBranchVersions.lineage), asc(gitBranchVersions.number));
  const lineage = rows.at(-1)?.lineage;
  return rows.filter((row) => row.lineage === lineage);
};

/**
 * Drop entries that waited too long for a push: written to a branch that was
 * never pushed, or never pushed again. Answers how many went.
 */
export const deleteStalePendingTraces = async (before: Date, limit = 5000): Promise<number> => {
  const stale = db
    .select({ id: gitTraceEntries.id })
    .from(gitTraceEntries)
    .where(and(isNull(gitTraceEntries.versionId), lt(gitTraceEntries.createdAt, before)))
    .limit(limit);
  const deleted = await db
    .delete(gitTraceEntries)
    .where(inArray(gitTraceEntries.id, stale))
    .returning({ id: gitTraceEntries.id });
  return deleted.length;
};
