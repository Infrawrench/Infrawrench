/**
 * The deploy pass: claim releases that are due and advance each through
 * its steps (`./steps`).
 *
 * The claim is the `claimDueAccounts` protocol: one UPDATE takes due rows
 * (`next_step_at` past, no live claim) with `FOR UPDATE SKIP LOCKED`, sets
 * `claimed_until`, and returns Postgres' own text of that instant as the
 * token. Every write the machine makes is guarded by `claimed_until =
 * token`, so a cancelled release, or one a second worker claimed after this
 * one stalled past its lease, is left alone.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { hostingReleases } from "../db/hosting-schema.js";
import { buildStep } from "./step-build.js";
import { describeError } from "./http.js";
import { expandStep } from "./migrations.js";
import { flipStep } from "./flip.js";
import { planStep } from "./step-plan.js";
import { provisionStep } from "./step-provision.js";
import { retainStep } from "./retain.js";
import {
  advanceRelease,
  type AdvanceResult,
  type ReleasePatch,
  type ReleaseStore,
  type StepHandlers,
} from "./steps.js";
import { uploadStep } from "./upload.js";

/** How long a claim holds a release; a step longer than this is taken over. */
export const DEPLOY_LEASE_MS = 15 * 60_000;

export const STEP_HANDLERS: StepHandlers = {
  build: buildStep,
  plan: planStep,
  provision: provisionStep,
  expand: expandStep,
  upload: uploadStep,
  flip: (ctx) => flipStep(ctx),
  retain: retainStep,
};

export interface ClaimedRelease {
  id: string;
  claim: string;
}

/** Claim up to `limit` due releases. */
export async function claimDueReleases(limit: number): Promise<ClaimedRelease[]> {
  const rows = await db.execute(sql`
    UPDATE hosting_releases
    SET claimed_until = now() + ${DEPLOY_LEASE_MS}::float8 * interval '1 millisecond'
    WHERE id IN (
      SELECT id FROM hosting_releases
      WHERE status IN ('building', 'deploying', 'live')
        AND next_step_at IS NOT NULL
        AND next_step_at <= now()
        AND (claimed_until IS NULL OR claimed_until < now())
      ORDER BY next_step_at ASC, id ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, claimed_until::text AS claim
  `);
  return Array.from(rows as Iterable<Record<string, unknown>>, (r) => ({
    id: String(r["id"]),
    claim: String(r["claim"]),
  }));
}

/** Releases in Postgres, every write guarded by the claim. */
export const dbReleaseStore: ReleaseStore = {
  async load(id) {
    const [row] = await db
      .select()
      .from(hostingReleases)
      .where(eq(hostingReleases.id, id))
      .limit(1);
    return row ?? null;
  },
  async save(id, claim, patch: ReleasePatch) {
    const rows = await db
      .update(hostingReleases)
      .set(patch)
      .where(
        and(eq(hostingReleases.id, id), sql`${hostingReleases.claimedUntil} = ${claim}::timestamp`),
      )
      .returning({ id: hostingReleases.id });
    return rows.length > 0;
  },
};

/** One tick: claim due releases and advance each. */
export async function runDeployPass(limit = 10): Promise<Record<AdvanceResult, number>> {
  const counts: Record<AdvanceResult, number> = {
    "lost-claim": 0,
    settled: 0,
    waiting: 0,
    retrying: 0,
    failed: 0,
    planned: 0,
    finished: 0,
    yielded: 0,
  };
  const claimed = await claimDueReleases(limit);
  await Promise.all(
    claimed.map(async ({ id, claim }) => {
      try {
        counts[await advanceRelease(id, claim, dbReleaseStore, STEP_HANDLERS)]++;
      } catch (err) {
        // The machine records step failures itself; this is the store failing.
        console.error(`[hosting] advancing release ${id}: ${describeError(err)}`);
      }
    }),
  );
  return counts;
}
