/**
 * `git_static_runs`: one run of the static checks over one version of a
 * branch page. The row is the truth and a queue message only names it: the
 * state, the lease and the count of deliveries that took it are here.
 */
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { gitStaticRuns } from "@infrawrench/server-core/db/schema";
import { db, newId } from "../db/client";

export type StaticRunRow = typeof gitStaticRuns.$inferSelect;

const ACTIVE = ["queued", "running"] as const;

/**
 * Queue the run a new version starts. Null when the version already has one
 * (a second delivery of the push): the unique index is what decides. Runs an
 * older version queued that nothing has picked up are removed, since the
 * newest version is the one a reader looks at.
 */
export const queueStaticRun = async (run: {
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly version: { readonly id: string; readonly number: number; readonly tipOid: string };
  readonly checkKinds: readonly string[];
}): Promise<StaticRunRow | null> => {
  const [row] = await db
    .insert(gitStaticRuns)
    .values({
      id: newId(),
      repositoryId: run.repositoryId,
      pullRequestId: run.pullRequestId,
      versionId: run.version.id,
      versionNumber: run.version.number,
      headOid: run.version.tipOid,
      checkKinds: [...run.checkKinds],
    })
    .onConflictDoNothing({ target: [gitStaticRuns.pullRequestId, gitStaticRuns.versionId] })
    .returning();
  if (!row) return null;
  await db
    .delete(gitStaticRuns)
    .where(
      and(
        eq(gitStaticRuns.pullRequestId, run.pullRequestId),
        eq(gitStaticRuns.status, "queued"),
        lt(gitStaticRuns.versionNumber, run.version.number),
      ),
    );
  return row;
};

export const getStaticRun = async (runId: string): Promise<StaticRunRow | null> => {
  const [row] = await db.select().from(gitStaticRuns).where(eq(gitStaticRuns.id, runId)).limit(1);
  return row ?? null;
};

/**
 * Take a run: one that is queued, or one whose holder's lease has passed
 * (its invocation died). Null when it is finished, gone, or held.
 */
export const claimStaticRun = async (
  runId: string,
  now: Date,
  leaseMs: number,
): Promise<StaticRunRow | null> => {
  const [row] = await db
    .update(gitStaticRuns)
    .set({
      status: "running",
      startedAt: now,
      finishedAt: null,
      error: null,
      leaseExpiresAt: new Date(now.getTime() + leaseMs),
      attempts: sql`${gitStaticRuns.attempts} + 1`,
    })
    .where(
      and(
        eq(gitStaticRuns.id, runId),
        or(
          eq(gitStaticRuns.status, "queued"),
          and(eq(gitStaticRuns.status, "running"), lt(gitStaticRuns.leaseExpiresAt, now)),
        ),
      ),
    )
    .returning();
  return row ?? null;
};

/** End a run that is queued or running. Null when it had ended already. */
export const finishStaticRun = async (
  runId: string,
  outcome: {
    readonly status: "done" | "failed";
    readonly error: string | null;
    readonly results?: Record<string, unknown> | undefined;
  },
  now: Date = new Date(),
): Promise<StaticRunRow | null> => {
  const [row] = await db
    .update(gitStaticRuns)
    .set({
      status: outcome.status,
      error: outcome.error,
      ...(outcome.results !== undefined ? { results: outcome.results } : {}),
      finishedAt: now,
      leaseExpiresAt: null,
    })
    .where(and(eq(gitStaticRuns.id, runId), inArray(gitStaticRuns.status, [...ACTIVE])))
    .returning();
  return row ?? null;
};

/** Give a claimed run back, so the next delivery takes it without waiting out the lease. */
export const releaseStaticRun = async (runId: string): Promise<void> => {
  await db
    .update(gitStaticRuns)
    .set({ status: "queued", startedAt: null, leaseExpiresAt: null })
    .where(and(eq(gitStaticRuns.id, runId), eq(gitStaticRuns.status, "running")));
};

/** Runs still queued or running that were made before `before`, oldest first: what the sweep looks at. */
export const activeStaticRunsBefore = (before: Date, limit: number): Promise<StaticRunRow[]> =>
  db
    .select()
    .from(gitStaticRuns)
    .where(and(inArray(gitStaticRuns.status, [...ACTIVE]), lt(gitStaticRuns.createdAt, before)))
    .orderBy(asc(gitStaticRuns.createdAt))
    .limit(limit);

/** The finished run of a version of a branch page, or null: nothing ran, or it has not finished. */
export const finishedStaticRun = async (
  pullRequestId: string,
  versionNumber: number,
): Promise<StaticRunRow | null> => {
  const [row] = await db
    .select()
    .from(gitStaticRuns)
    .where(
      and(
        eq(gitStaticRuns.pullRequestId, pullRequestId),
        eq(gitStaticRuns.versionNumber, versionNumber),
        eq(gitStaticRuns.status, "done"),
      ),
    )
    .orderBy(desc(gitStaticRuns.createdAt))
    .limit(1);
  return row ?? null;
};
