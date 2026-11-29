/**
 * Handing a branch page's failing checks to the agent behind it, from the
 * forge's side. The rule is server-core's (`git/ci-failures-to-agent.ts`),
 * shared with the app's CI, which writes most statuses: it queues one
 * `ci_failure` instruction per failing head, once its checks have settled.
 * The forge then delivers it at once, like every other instruction
 * ({@link deliverInstructions}): a T3 Code thread is told now, and any other
 * agent reads it when it asks. What the app queues reaches a T3 Code thread
 * through the sweep instead.
 *
 * Never fails a status write or a push.
 */
import { sendFailedChecksToAgentsQuietly } from "@infrawrench/server-core/git/ci-failures-to-agent";
import type { Env } from "../env";
import { describeError } from "../http/log";
import { type InstructionSenders, deliverInstructions } from "./instructions";

/**
 * The checks on `sha` in the repository changed (a status was written, or a
 * page's head moved onto it): queue and deliver the failures of every open
 * page with an agent whose head it is. Returns the pages that got one.
 */
export const watchFailedChecks = async (
  env: Env,
  repositoryId: string,
  sha: string,
  options: { readonly senders?: InstructionSenders } = {},
): Promise<string[]> => {
  const sent = await sendFailedChecksToAgentsQuietly(repositoryId, sha);
  for (const pullRequestId of sent) {
    try {
      await deliverInstructions(env, pullRequestId, options);
    } catch (error) {
      // Left queued: the sweep, or the agent asking, picks it up.
      console.error(`[git] delivering failing checks failed: ${describeError(error)}`);
    }
  }
  return sent;
};
