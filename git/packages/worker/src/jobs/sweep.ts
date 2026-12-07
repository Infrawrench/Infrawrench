/**
 * The sweep behind the jobs queue: every two minutes it sends the push
 * mirrors, GitHub links, issue imports, T3 Code launches and settles that are owed a run and that no message is
 * carrying (a failed run whose next try is due, a message that was lost, a
 * consumer that died holding the lease), and the chats owed a turn for what
 * happened to the pages they watch (`chat/events.ts`): the app's CI queues
 * those events too, and has no queue to send a chat on. Hourly (`reconcile`) every mirror
 * is marked as owed a run, so a push whose event never reached the queue is
 * mirrored within the hour (and every GitHub link compared with GitHub,
 * which is how a webhook GitHub never delivered is made up for): a run that finds the target equal costs one
 * request.
 *
 * Where the queue is not bound the sweep runs a few jobs itself, so the
 * features work, slowly, on a Worker that has no queue yet. Not a chat's
 * turn, which talks to the model for minutes and would hold the cron: there
 * a chat hears what is queued with its person's next message.
 */
import type { Env, GitJobMessage } from "../env";
import { describeError } from "../http/log";
import { type JobContext, enqueueJob, runJob } from "./consumer";

/** Most jobs the sweep runs itself when there is no queue to send them to. */
const INLINE_JOBS = 2;

export const sweepJobs = async (
  env: Env,
  options: { readonly reconcile: boolean },
  ctx: JobContext,
): Promise<{ readonly sent: number }> => {
  const [
    { mirrorsDue, markEveryMirrorPending },
    { linksDue, markEveryLinkPending },
    { issueImportsDue },
    { t3LaunchesDue },
    { t3SettlesDue },
    { chatWakesDue, pruneToldEvents },
    { CHAT_LIMITS },
  ] = await Promise.all([
    import("../mirror/store"),
    import("../github/links"),
    import("../import/store"),
    import("../t3/launch-job"),
    import("../t3/settle-job"),
    import("../chat/events"),
    import("../chat/policy"),
  ]);
  if (options.reconcile) {
    await markEveryMirrorPending();
    await markEveryLinkPending();
    await pruneToldEvents();
  }
  const messages: GitJobMessage[] = [
    ...(await mirrorsDue()).map((mirrorId) => ({ type: "mirror" as const, mirrorId })),
    ...(await linksDue()).map((linkId) => ({ type: "github-sync" as const, linkId })),
    ...(await issueImportsDue()).map((importId) => ({ type: "issue-import" as const, importId })),
    ...(await t3LaunchesDue()).map((pullRequestId) => ({
      type: "t3-launch" as const,
      pullRequestId,
    })),
    ...(await t3SettlesDue()).map((pullRequestId) => ({
      type: "t3-settle" as const,
      pullRequestId,
    })),
    ...(await chatWakesDue(CHAT_LIMITS.leaseMs)).map((chatId) => ({
      type: "chat-wake" as const,
      chatId,
    })),
  ];
  let ran = 0;
  for (const message of messages) {
    try {
      if (await enqueueJob(env, message)) continue;
      if (message.type === "chat-wake") continue;
      if (ran++ < INLINE_JOBS) await runJob(env, message, ctx);
    } catch (error) {
      console.error(`[git] a swept job failed: ${describeError(error)}`);
    }
  }
  return { sent: messages.length };
};
