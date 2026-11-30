/**
 * A T3 Code thread's launch, as the jobs queue runs it (`jobs/consumer.ts`).
 *
 * Starting a thread can take minutes: T3 Code makes a worktree, and a launch
 * refused for want of a model is sent again with one (`work.ts`
 * `launchThread`). Inside the request that started the work, that left the
 * person waiting on a spinner, and a request cut off part way made the
 * thread with nothing on the branch's page to say so. So the request names
 * the agent with the launch owed (`db/review.ts` `LAUNCH_REFS`) and sends a
 * message; the page says the thread is starting, and this job starts it.
 *
 * **The row is the state.** A message names the pull request. The job takes
 * the launch with a lease, so a message delivered twice launches once, and
 * the sweep sends what a lost message or a dead run left owed. Every try of
 * one page's launch carries the same `clientRequestId`, so a run that dies
 * after T3 Code made the thread finds that thread the next time.
 *
 * **What it writes.** The thread, its link and its model, or T3 Code's
 * sentence as `launchError`, which the page shows with Try again. A run that
 * finds the agent set again or disconnected while it worked writes nothing.
 */
import type { AgentSecretFile } from "@infrawrench/client-core";
import type { T3ModelChoice } from "@infrawrench/git-contract";
import { pageKey } from "../db/branch-pages";
import { getPullRequestByIssueId } from "../db/pulls";
import { getRepositoryById } from "../db/repositories";
import {
  type AgentLinkRow,
  LAUNCH_INPUT_REFS,
  LAUNCH_REFS,
  agentLaunchesDue,
  claimAgentLaunch,
  finishAgentLaunch,
} from "../db/review";
import type { Env } from "../env";
import { describeError } from "../http/log";
import type { JobOutcome } from "../jobs/consumer";
import { repoReaderFor } from "../repo/select";
import { errorSentence, getEnvironment, t3Deps } from "./environments";
import { T3Error } from "./http";
import { T3_REFS, startThread } from "./work";

/** A run holds a launch this long: two launches and their lookups, with room to spare. */
export const LAUNCH_LEASE_MS = 5 * 60 * 1000;
/** An owed launch nobody took this long after it was owed lost its message. */
const LOST_AFTER_MS = 60 * 1000;
/** Runs that may die holding one launch before it is given up. */
const MAX_ATTEMPTS = 3;

const parse = <A>(text: string | undefined): A | undefined => {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as A;
  } catch {
    return undefined;
  }
};

/**
 * The refs a link carries while its thread is owed a launch. `secretReads`
 * is whether the person starting it reads the repository's secret files,
 * decided in their request; the files themselves are listed by the job.
 */
export const owedLaunchRefs = (
  now: Date,
  model: T3ModelChoice | undefined,
  secretReads: boolean,
): Record<string, string> => ({
  [LAUNCH_REFS.pending]: now.toISOString(),
  ...(model === undefined ? {} : { [LAUNCH_INPUT_REFS.model]: JSON.stringify(model) }),
  ...(secretReads ? { [LAUNCH_INPUT_REFS.secretReads]: "true" } : {}),
});

/**
 * The secret files at the branch's head, as the thread is told of them. A
 * listing walks every directory of the commit, which can take a while on a
 * repository's first read after its Durable Object woke: the job waits for
 * it so the request that started the work does not. One that fails leaves
 * the thread untold, as a branch with none would be.
 */
const secretFilesFor = async (
  env: Env,
  repo: NonNullable<Awaited<ReturnType<typeof getRepositoryById>>>,
  ref: string,
  refs: Readonly<Record<string, string>>,
): Promise<AgentSecretFile[]> => {
  const left = parse<AgentSecretFile[]>(refs[LAUNCH_INPUT_REFS.secretFiles]);
  if (left !== undefined) return left;
  const reads = refs[LAUNCH_INPUT_REFS.secretReads] === "true";
  const reader = repoReaderFor(env, {
    id: repo.repository.id,
    owner: repo.owner.slug,
    name: repo.repository.name,
  });
  const { files } = await reader.secretFiles({ ref }).catch(() => ({ files: [] }));
  return files.map((file) => ({
    path: file.path,
    mode: file.mode,
    readable: reads && !file.purged,
  }));
};

/** The pull requests whose launch the sweep sends again. */
export const t3LaunchesDue = (now = new Date()): Promise<string[]> =>
  agentLaunchesDue(now, { lostMs: LOST_AFTER_MS, leaseMs: LAUNCH_LEASE_MS, limit: 50 });

/** Start the thread a branch page's agent link is owed. */
export const runT3LaunchJob = async (
  env: Env,
  pullRequestId: string,
  options: { readonly now?: () => Date } = {},
): Promise<JobOutcome> => {
  const now = options.now ?? (() => new Date());
  const claim = crypto.randomUUID();
  const link = await claimAgentLaunch(pullRequestId, claim, now(), LAUNCH_LEASE_MS);
  if (link === null) return {};
  const fail = (sentence: string) =>
    finishAgentLaunch(pullRequestId, claim, { [T3_REFS.launchError]: sentence }, []);

  if (Number(link.externalRefs[LAUNCH_REFS.attempts] ?? "1") > MAX_ATTEMPTS) {
    await fail("The thread did not start: T3 Code did not answer in time. Try again.");
    return {};
  }
  try {
    const set = await launch(env, link);
    if (await finishAgentLaunch(pullRequestId, claim, set, [T3_REFS.launchError])) {
      // What reviewers sent while the thread was starting can reach it now.
      const { deliverInstructions } = await import("../review/instructions");
      await deliverInstructions(env, pullRequestId);
    }
  } catch (error) {
    console.warn(`[git] a T3 Code launch for ${pullRequestId} failed: ${describeError(error)}`);
    await fail(errorSentence(error));
  }
  return {};
};

/** Launch the link's thread; the refs that say what it got. Rejects with what to show. */
const launch = async (env: Env, link: AgentLinkRow): Promise<Record<string, string>> => {
  const refs = link.externalRefs;
  const projectId = refs[T3_REFS.project];
  const environment =
    link.t3EnvironmentId && link.connectedByUserId
      ? await getEnvironment(link.connectedByUserId, link.t3EnvironmentId)
      : null;
  if (!environment)
    throw new T3Error("not_signed_in", "The branch's T3 Code environment was removed");
  if (!projectId)
    throw new T3Error("bad_answer", "No T3 Code project was found for the repository");
  const pull = await getPullRequestByIssueId(link.pullRequestId);
  const repo = pull ? await getRepositoryById(pull.pull.repositoryId) : null;
  if (!pull || !repo) throw new T3Error("bad_answer", "The branch's page is gone");

  const started = await startThread(t3Deps(env), environment, projectId, {
    repository: { owner: repo.owner.slug, name: repo.repository.name },
    pullRequestId: pull.pull.issueId,
    key: await pageKey(pull.pull),
    title: pull.thread.title,
    ask: pull.thread.body ?? "",
    branch: pull.pull.headRef,
    baseRef: pull.pull.baseRef,
    model: parse<T3ModelChoice>(refs[LAUNCH_INPUT_REFS.model]),
    secretFiles: await secretFilesFor(env, repo, pull.pull.headOid, refs),
  });
  const set: Record<string, string> = {
    [T3_REFS.thread]: started.threadId,
    [T3_REFS.project]: started.projectId,
  };
  if (started.link !== null) set[T3_REFS.link] = started.link;
  if (started.model !== null) {
    set[T3_REFS.modelProvider] = started.model.providerId;
    set[T3_REFS.model] = started.model.modelId;
    set[T3_REFS.modelName] = started.model.name;
    if (started.model.reasoningLevel !== null) {
      set[T3_REFS.reasoning] = started.model.reasoningLevel;
    }
    if (started.model.picked) set[T3_REFS.modelPickedBy] = "forge";
  }
  return set;
};
