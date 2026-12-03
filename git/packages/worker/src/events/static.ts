/**
 * Starting the static checks after a push (`static-checks/`).
 *
 * - **Every new version of every branch page** gets a run, a fork's page
 *   included: a check has no model and nothing to bill, and it reads only
 *   what the branch's author wrote. Whose settings decide is the repository
 *   the page is in. A page opened on a branch that already has versions
 *   (`branches.create`: a fork's proposal) gets its newest version's run then.
 * - **Every push to the default branch** queues a cryptography inventory
 *   scan of the new head.
 * - **On unless the repository turned the check off.** Review agents being
 *   off, unconfigured or over their spend changes nothing here.
 *
 * Safe to repeat: a version has one run and a commit one scan, whichever
 * delivery of the push asks.
 */
import type { PullRequestWithThread } from "../db/pulls";
import { getReviewSettings, versionsForPull } from "../db/review";
import { queueCryptoScan } from "../static-checks/crypto-store";
import { enabledStaticChecks } from "../static-checks/index";
import { enqueueStaticQuietly } from "../static-checks/queue";
import { queueStaticRun } from "../static-checks/store";
import type { PushContext } from "./consumer";

/**
 * Queue the static checks of a branch page's newest version. Answers the
 * run's id, or null when none was queued. `newOid` is the head a push just
 * made; left out (a page opened on a branch that was pushed before, as a
 * fork's is when it is proposed) the newest version is checked as it stands.
 */
export const queueStaticForVersion = async (
  cx: Pick<PushContext, "env">,
  { thread, pull }: PullRequestWithThread,
  newOid?: string,
): Promise<string | null> => {
  if (thread.state !== "open") return null;
  // The page's repository decides: for a fork's page that is the base, not the fork that was pushed to.
  const settings = await getReviewSettings(pull.repositoryId);
  const checkKinds = enabledStaticChecks(settings.staticChecks);
  if (checkKinds.length === 0) return null;
  const version = (await versionsForPull(pull)).at(-1);
  // Not copied (the storage was away), or the branch has moved on: that push's event does it.
  if (!version || (newOid !== undefined && version.tipOid !== newOid)) return null;
  const run = await queueStaticRun({
    repositoryId: pull.repositoryId,
    pullRequestId: pull.issueId,
    version,
    checkKinds,
  });
  if (!run) return null;
  await enqueueStaticQuietly(cx.env, { type: "static-run", runId: run.id });
  return run.id;
};

/** Queue the inventory scan of the default branch's new head. Answers the scan's id, or null when none was queued. */
export const queueInventoryForDefaultBranch = async (
  cx: Pick<PushContext, "env" | "repo" | "userId">,
  commitOid: string,
): Promise<string | null> => {
  const { repository } = cx.repo;
  const settings = await getReviewSettings(repository.id);
  if (!enabledStaticChecks(settings.staticChecks).includes("crypto")) return null;
  const queued = await queueCryptoScan({
    repositoryId: repository.id,
    commitOid,
    trigger: "push",
    requestedByUserId: cx.userId,
  });
  if (!queued || !queued.queued) return null;
  await enqueueStaticQuietly(cx.env, { type: "crypto-scan", scanId: queued.row.id });
  return queued.row.id;
};
