/**
 * Settling a merged page's T3 Code thread, as the jobs queue runs it
 * (`jobs/consumer.ts`).
 *
 * A page whose agent is a T3 Code thread is done when it is merged, by the
 * merge button or by a push that lands it (`events/landed.ts`). The thread
 * is then settled in T3 Code (`work.ts` `settleThread`), T3 Code's word for
 * resolved, so the person's list of active threads does not keep work that
 * has shipped.
 *
 * **The row is the state**, as for a launch (`launch-job.ts`): the merge
 * writes `settlePending` on the link (`db/review.ts` `SETTLE_REFS`) and
 * sends a message naming the pull request. The job takes it with a lease,
 * settles, and takes the refs away. An environment that does not answer (a
 * laptop asleep) keeps it owed, and the sweep sends it again once the lease
 * runs out, up to {@link MAX_ATTEMPTS} runs; a refusal ({@link FINAL})
 * gives up at once. Settling is
 * best effort: the merge never waits on it and never fails for it.
 */
import {
  SETTLE_REFS,
  agentSettlesDue,
  claimAgentSettle,
  finishAgentSettle,
  oweAgentSettle,
} from "../db/review";
import type { Env } from "../env";
import { describeError } from "../http/log";
import { type JobOutcome, enqueueJob } from "../jobs/consumer";
import { t3Deps } from "./environments";
import { T3Error } from "./http";
import { T3_REFS, environmentOfLink, settleThread } from "./work";

/** A run holds a settle this long: one call and its sign-in, with room to spare. */
export const SETTLE_LEASE_MS = 2 * 60 * 1000;
/** An owed settle nobody took this long after it was owed lost its message. */
const LOST_AFTER_MS = 60 * 1000;
/** Runs before a settle the environment never answered is given up. */
const MAX_ATTEMPTS = 5;

/**
 * Refusals that another try would get again: the thread gone, a permission
 * level that does not allow it, a sign-in that ended or an environment that
 * was removed.
 */
const FINAL: ReadonlySet<T3Error["code"]> = new Set([
  "forbidden",
  "tool_failed",
  "unsupported",
  "not_signed_in",
]);

/** The pull requests whose settle the sweep sends again. */
export const t3SettlesDue = (now = new Date()): Promise<string[]> =>
  agentSettlesDue(now, { lostMs: LOST_AFTER_MS, leaseMs: SETTLE_LEASE_MS, limit: 50 });

/**
 * The page was merged: owe its T3 Code thread a settle and send the job.
 * Nothing when its agent is not a T3 Code thread. Where no queue is bound
 * (tests, local runs) the job runs here.
 */
export const settleMergedThread = async (env: Env, pullRequestId: string): Promise<void> => {
  if (!(await oweAgentSettle(pullRequestId, new Date()))) return;
  if (await enqueueJob(env, { type: "t3-settle", pullRequestId })) return;
  await runT3SettleJob(env, pullRequestId);
};

/** Settle the thread a merged page's agent link is owed a settle for. */
export const runT3SettleJob = async (
  env: Env,
  pullRequestId: string,
  options: { readonly now?: () => Date } = {},
): Promise<JobOutcome> => {
  const now = options.now ?? (() => new Date());
  const link = await claimAgentSettle(pullRequestId, now(), SETTLE_LEASE_MS);
  if (link === null) return {};
  const threadId = link.externalRefs[T3_REFS.thread];
  if (link.kind !== "t3" || !threadId) {
    await finishAgentSettle(pullRequestId);
    return {};
  }
  const attempts = Number(link.externalRefs[SETTLE_REFS.attempts] ?? "1");
  try {
    await settleThread(t3Deps(env), await environmentOfLink(link), threadId);
    await finishAgentSettle(pullRequestId);
  } catch (error) {
    if (!(error instanceof T3Error)) throw error;
    const final = FINAL.has(error.code) || attempts >= MAX_ATTEMPTS;
    console.warn(
      `[git] settling the T3 Code thread of ${pullRequestId} failed${final ? ", given up" : ""}: ${describeError(error)}`,
    );
    // Not final: the claim stays, and the sweep sends it again once the lease runs out.
    if (final) await finishAgentSettle(pullRequestId);
  }
  return {};
};
