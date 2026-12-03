/**
 * What a model said about a repository's cryptography inventory, in
 * Postgres: the assessments (`git_crypto_assessments`, one an asset, by the
 * asset's key) and the runs that made them (`git_crypto_assessment_runs`).
 *
 * - **Apart from the assets.** Nothing here writes `git_crypto_assets` or
 *   `git_crypto_dismissals`. An assessment sits beside an asset and is
 *   joined to it by key when the page is read.
 * - **Masked when written.** Every text a model wrote goes through
 *   `maskSecrets` on its way in, so nothing unmasked is ever stored.
 * - **Carried to the next scan.** An assessment hangs off the scan it was
 *   made on, and a newer scan replaces that scan's row. So when a scan
 *   finishes, the assessments of assets it still has are copied to it
 *   ({@link carryCryptoAssessments}), in the transaction that removes the
 *   old scan: a push that changes nothing about an asset keeps what was said
 *   of it, and only what is new is assessed again.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  gitCryptoAssessmentRuns,
  gitCryptoAssessments,
  gitCryptoAssets,
  gitCryptoDismissals,
  gitCryptoScans,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../db/client";
import { maskSecrets } from "./masking";

export type CryptoAssessmentRow = typeof gitCryptoAssessments.$inferSelect;
export type CryptoAssessmentRunRow = typeof gitCryptoAssessmentRuns.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const ACTIVE = ["queued", "running"] as const;
const CHUNK = 500;

// ---------------------------------------------------------------------------
// Assessments
// ---------------------------------------------------------------------------

/** A scan's assessments, by asset key. */
export const assessmentsOfScan = async (
  scanId: string,
  assetKeys?: readonly string[],
): Promise<Map<string, CryptoAssessmentRow>> => {
  const out = new Map<string, CryptoAssessmentRow>();
  if (assetKeys !== undefined && assetKeys.length === 0) return out;
  const keys = assetKeys === undefined ? [undefined] : chunks([...new Set(assetKeys)], CHUNK);
  for (const some of keys) {
    const rows = await db
      .select()
      .from(gitCryptoAssessments)
      .where(
        and(
          eq(gitCryptoAssessments.scanId, scanId),
          isNotNull(gitCryptoAssessments.assetKey),
          some === undefined ? undefined : inArray(gitCryptoAssessments.assetKey, some),
        ),
      );
    for (const row of rows) if (row.assetKey !== null) out.set(row.assetKey, row);
  }
  return out;
};

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
};

/** How many of a scan's assets have an assessment. */
export const assessedCountOfScan = async (scanId: string): Promise<number> => {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(gitCryptoAssessments)
    .where(and(eq(gitCryptoAssessments.scanId, scanId), isNotNull(gitCryptoAssessments.assetKey)));
  return row?.count ?? 0;
};

/**
 * Whether a scan has an asset a model would be asked about that it has not
 * been: quantum-vulnerable or unread, not dismissed, with no assessment.
 * What decides whether a finished scan is followed by a run at all.
 */
export const scanHasUnassessed = async (scanId: string): Promise<boolean> => {
  const [row] = await db
    .select({ id: gitCryptoAssets.id })
    .from(gitCryptoAssets)
    .leftJoin(
      gitCryptoDismissals,
      and(
        eq(gitCryptoDismissals.repositoryId, gitCryptoAssets.repositoryId),
        eq(gitCryptoDismissals.assetKey, gitCryptoAssets.assetKey),
      ),
    )
    .leftJoin(
      gitCryptoAssessments,
      and(
        eq(gitCryptoAssessments.scanId, gitCryptoAssets.scanId),
        eq(gitCryptoAssessments.assetKey, gitCryptoAssets.assetKey),
      ),
    )
    .where(
      and(
        eq(gitCryptoAssets.scanId, scanId),
        inArray(gitCryptoAssets.status, ["vulnerable", "unknown"]),
        isNull(gitCryptoDismissals.assetKey),
        isNull(gitCryptoAssessments.id),
      ),
    )
    .limit(1);
  return row !== undefined;
};

export interface AssessmentToWrite {
  readonly verdict: string;
  readonly summary: string;
  readonly migrationStep: string | null;
}

/**
 * Keep a model's assessment of a group of assets: one row an asset, each
 * replacing what was said of that asset before. Masked here. False when the
 * scan is gone (a newer one replaced it while the model read): nothing is
 * written, since an assessment belongs to the scan it was made on.
 */
export const writeCryptoAssessments = (input: {
  readonly repositoryId: string;
  readonly scanId: string;
  readonly group: string;
  readonly assetKeys: readonly string[];
  readonly assessment: AssessmentToWrite;
  readonly model: string;
  readonly now?: Date | undefined;
}): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [scan] = await tx
      .select({ id: gitCryptoScans.id })
      .from(gitCryptoScans)
      .where(
        and(
          eq(gitCryptoScans.id, input.scanId),
          eq(gitCryptoScans.repositoryId, input.repositoryId),
        ),
      )
      .for("share")
      .limit(1);
    if (!scan) return false;
    const keys = [...new Set(input.assetKeys)];
    const values = {
      assetGroup: maskSecrets(input.group).slice(0, 1_024),
      verdict: input.assessment.verdict.slice(0, 64),
      summary: maskSecrets(input.assessment.summary).slice(0, 4_000),
      migrationStep:
        input.assessment.migrationStep === null
          ? null
          : maskSecrets(input.assessment.migrationStep).slice(0, 4_000),
      model: input.model,
      createdAt: input.now ?? new Date(),
    };
    for (const some of chunks(keys, CHUNK)) {
      await tx
        .delete(gitCryptoAssessments)
        .where(
          and(
            eq(gitCryptoAssessments.scanId, input.scanId),
            inArray(gitCryptoAssessments.assetKey, some),
          ),
        );
      await tx.insert(gitCryptoAssessments).values(
        some.map((assetKey) => ({
          id: newId(),
          repositoryId: input.repositoryId,
          scanId: input.scanId,
          assetKey,
          ...values,
        })),
      );
    }
    return true;
  });

/**
 * Copy to a scan that has just finished the assessments of the assets it
 * still has, from the repository's older scans, newest first. Called inside
 * the transaction that then removes those scans (`completeCryptoScan`), so
 * what was said of an asset outlives the scan it was said on. Copies rows
 * as they are: they were masked when they were written.
 */
export const carryCryptoAssessments = async (
  tx: Tx,
  scan: { readonly id: string; readonly repositoryId: string },
): Promise<number> => {
  const older = await tx
    .select({ assessment: gitCryptoAssessments })
    .from(gitCryptoAssessments)
    .innerJoin(
      gitCryptoAssets,
      and(
        eq(gitCryptoAssets.scanId, scan.id),
        eq(gitCryptoAssets.assetKey, gitCryptoAssessments.assetKey),
      ),
    )
    .where(
      and(
        eq(gitCryptoAssessments.repositoryId, scan.repositoryId),
        ne(gitCryptoAssessments.scanId, scan.id),
        isNotNull(gitCryptoAssessments.assetKey),
      ),
    )
    .orderBy(desc(gitCryptoAssessments.createdAt));
  const carried = new Map<string, CryptoAssessmentRow>();
  // An asset key can be several rows of a scan (the same call twice in a file): one assessment each key.
  for (const { assessment } of older) {
    if (assessment.assetKey !== null && !carried.has(assessment.assetKey)) {
      carried.set(assessment.assetKey, assessment);
    }
  }
  const have = await tx
    .select({ assetKey: gitCryptoAssessments.assetKey })
    .from(gitCryptoAssessments)
    .where(eq(gitCryptoAssessments.scanId, scan.id));
  for (const { assetKey } of have) if (assetKey !== null) carried.delete(assetKey);
  const rows = [...carried.values()];
  for (const some of chunks(rows, CHUNK)) {
    await tx.insert(gitCryptoAssessments).values(
      some.map((row) => ({
        id: newId(),
        repositoryId: scan.repositoryId,
        scanId: scan.id,
        assetKey: row.assetKey,
        assetGroup: row.assetGroup,
        verdict: row.verdict,
        summary: row.summary,
        migrationStep: row.migrationStep,
        model: row.model,
        createdAt: row.createdAt,
      })),
    );
  }
  return rows.length;
};

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/** One repository's runs are queued one at a time: the lock a scan's end and a button meet at. */
const lockRepository = (tx: Pick<typeof db, "execute">, repositoryId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`git_crypto_assess:${repositoryId}`}))`);

/**
 * Queue a run. One a repository at a time: the run already queued or
 * running is answered (`queued: false`) instead of a second.
 */
export const queueCryptoAssessmentRun = (run: {
  readonly repositoryId: string;
  readonly trigger: "scan" | "manual";
  readonly requestedByUserId: string | null;
}): Promise<{ readonly row: CryptoAssessmentRunRow; readonly queued: boolean }> =>
  db.transaction(async (tx) => {
    await lockRepository(tx, run.repositoryId);
    const [active] = await tx
      .select()
      .from(gitCryptoAssessmentRuns)
      .where(
        and(
          eq(gitCryptoAssessmentRuns.repositoryId, run.repositoryId),
          inArray(gitCryptoAssessmentRuns.status, [...ACTIVE]),
        ),
      )
      .orderBy(desc(gitCryptoAssessmentRuns.createdAt))
      .limit(1);
    if (active) return { row: active, queued: false };
    const [row] = await tx
      .insert(gitCryptoAssessmentRuns)
      .values({
        id: newId(),
        repositoryId: run.repositoryId,
        trigger: run.trigger,
        requestedByUserId: run.requestedByUserId,
      })
      .returning();
    return { row: row!, queued: true };
  });

export const getCryptoAssessmentRun = async (
  runId: string,
): Promise<CryptoAssessmentRunRow | null> => {
  const [row] = await db
    .select()
    .from(gitCryptoAssessmentRuns)
    .where(eq(gitCryptoAssessmentRuns.id, runId))
    .limit(1);
  return row ?? null;
};

/** The repository's newest run, in any state: what the page says is happening. */
export const latestCryptoAssessmentRun = async (
  repositoryId: string,
): Promise<CryptoAssessmentRunRow | null> => {
  const [row] = await db
    .select()
    .from(gitCryptoAssessmentRuns)
    .where(eq(gitCryptoAssessmentRuns.repositoryId, repositoryId))
    .orderBy(desc(gitCryptoAssessmentRuns.createdAt))
    .limit(1);
  return row ?? null;
};

/** Take a run: queued, or running with a lease that has passed. Null when finished, gone or held. */
export const claimCryptoAssessmentRun = async (
  runId: string,
  now: Date,
  leaseMs: number,
): Promise<CryptoAssessmentRunRow | null> => {
  const [row] = await db
    .update(gitCryptoAssessmentRuns)
    .set({
      status: "running",
      startedAt: now,
      finishedAt: null,
      error: null,
      leaseExpiresAt: new Date(now.getTime() + leaseMs),
      attempts: sql`${gitCryptoAssessmentRuns.attempts} + 1`,
    })
    .where(
      and(
        eq(gitCryptoAssessmentRuns.id, runId),
        or(
          eq(gitCryptoAssessmentRuns.status, "queued"),
          and(
            eq(gitCryptoAssessmentRuns.status, "running"),
            lt(gitCryptoAssessmentRuns.leaseExpiresAt, now),
          ),
        ),
      ),
    )
    .returning();
  return row ?? null;
};

export const releaseCryptoAssessmentRun = async (runId: string): Promise<void> => {
  await db
    .update(gitCryptoAssessmentRuns)
    .set({ status: "queued", startedAt: null, leaseExpiresAt: null })
    .where(
      and(eq(gitCryptoAssessmentRuns.id, runId), eq(gitCryptoAssessmentRuns.status, "running")),
    );
};

/** What a run used, added as it is billed: what is on the row was charged. */
export const addCryptoAssessmentUsage = async (
  runId: string,
  usage: {
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costMicros: number;
  },
): Promise<void> => {
  await db
    .update(gitCryptoAssessmentRuns)
    .set({
      model: usage.model,
      inputTokens: sql`${gitCryptoAssessmentRuns.inputTokens} + ${usage.inputTokens}`,
      outputTokens: sql`${gitCryptoAssessmentRuns.outputTokens} + ${usage.outputTokens}`,
      costMicros: sql`${gitCryptoAssessmentRuns.costMicros} + ${usage.costMicros}`,
    })
    .where(eq(gitCryptoAssessmentRuns.id, runId));
};

/** End a run that is still queued or running. False when something else ended it first. */
export const finishCryptoAssessmentRun = async (
  runId: string,
  ended: {
    readonly status: "done" | "failed";
    readonly error: string | null;
    readonly scanId?: string | null | undefined;
    readonly groupsCount?: number | undefined;
    readonly assessedCount?: number | undefined;
    readonly groupsLeft?: number | undefined;
  },
  now: Date = new Date(),
): Promise<boolean> => {
  const rows = await db
    .update(gitCryptoAssessmentRuns)
    .set({
      status: ended.status,
      error: ended.error,
      finishedAt: now,
      leaseExpiresAt: null,
      ...(ended.scanId !== undefined ? { scanId: ended.scanId } : {}),
      ...(ended.groupsCount !== undefined ? { groupsCount: ended.groupsCount } : {}),
      ...(ended.assessedCount !== undefined ? { assessedCount: ended.assessedCount } : {}),
      ...(ended.groupsLeft !== undefined ? { groupsLeft: ended.groupsLeft } : {}),
    })
    .where(
      and(
        eq(gitCryptoAssessmentRuns.id, runId),
        inArray(gitCryptoAssessmentRuns.status, [...ACTIVE]),
      ),
    )
    .returning({ id: gitCryptoAssessmentRuns.id });
  return rows.length > 0;
};

/** Runs still queued or running that were made before `before`, oldest first: what the sweep looks at. */
export const activeCryptoAssessmentRunsBefore = (
  before: Date,
  limit: number,
): Promise<CryptoAssessmentRunRow[]> =>
  db
    .select()
    .from(gitCryptoAssessmentRuns)
    .where(
      and(
        inArray(gitCryptoAssessmentRuns.status, [...ACTIVE]),
        lt(gitCryptoAssessmentRuns.createdAt, before),
      ),
    )
    .orderBy(asc(gitCryptoAssessmentRuns.createdAt))
    .limit(limit);
