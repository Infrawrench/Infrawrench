/**
 * Handing a branch page's merge conflicts to the agent behind it.
 *
 * When a push moves a page's head or its base, the page's trial merge is
 * asked again (`RepoReader.mergeability`, cached by the two heads). A page
 * that has stopped merging cleanly gets a `conflict` instruction: which
 * files conflict against which commit of the base, and what to do about it.
 * It goes out through {@link deliverInstructions} like every other
 * instruction, so a T3 Code thread is told at once and any other agent reads
 * it when it asks.
 *
 * - **An option, on by default**: `git_review_settings.conflicts_to_agent`.
 *   A page with no agent named is left alone: there is nobody to hand it to.
 * - **Once per pair of heads.** The pair is claimed on the pull request row
 *   (`claimConflictReport`), so a redelivered push or two pushes racing send
 *   one instruction. While a conflict instruction (the forge's or a
 *   person's) is still with the agent, no second is sent: the agent resolves
 *   against the newest base anyway.
 * - **Settled by itself.** When the page merges cleanly again, the forge's
 *   open conflict instructions are answered by the version at the head (the
 *   agent's resolution) when it was pushed after them, or withdrawn when
 *   it was not (the base moved back, or someone resolved it in the base). One a person sent is left for them.
 *
 * Never fails a push: the storage not answering means "not known now", and
 * the next push looks again.
 */
import {
  answerInstruction,
  dismissInstruction,
  insertInstruction,
  openConflictInstructions,
} from "../db/instructions";
import {
  type PullRequestWithThread,
  claimConflictReport,
  getPullRequestByIssueId,
  setMergeable,
} from "../db/pulls";
import {
  getAgentLink,
  getReviewSettings,
  pullRequestsWithAgents,
  versionsForPull,
} from "../db/review";
import type { Env } from "../env";
import { describeError } from "../http/log";
import { type ReaderMergeability, type RepoReader, RepoReaderError } from "../repo/reader";
import { type InstructionSenders, deliverInstructions } from "./instructions";

/** The most conflicting paths an instruction lists by name. */
export const MAX_LISTED_CONFLICTS = 50;

const short = (oid: string): string => oid.slice(0, 12);

/** What the agent is told about the conflicts, and the reviewer's words after it when a person sent it. */
export const conflictBody = (
  input: {
    readonly baseRef: string;
    readonly baseOid: string;
    readonly headRef: string;
    readonly conflictFiles: readonly string[];
  },
  extra = "",
): string => {
  const files = input.conflictFiles;
  const listed = files.slice(0, MAX_LISTED_CONFLICTS).map((path) => `- \`${path}\``);
  if (files.length > MAX_LISTED_CONFLICTS) {
    listed.push(`- and ${files.length - MAX_LISTED_CONFLICTS} more`);
  }
  return [
    `Merge conflicts: \`${input.headRef}\` no longer merges cleanly into \`${input.baseRef}\` (at ${short(input.baseOid)}).`,
    listed.length > 0 ? `Conflicting files:\n\n${listed.join("\n")}` : "",
    `Fetch the latest \`${input.baseRef}\`, rebase the branch onto it (or merge it in), resolve every conflict keeping the intent of both sides, check that it still builds and its tests pass, and push the branch.`,
    extra,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};

/** What looking at a page came to. For tests and logs; callers need not read it. */
export type ConflictOutcome =
  "not_open" | "off" | "no_agent" | "unknown" | "clean" | "already_open" | "already_sent" | "sent";

const isOpen = ({ thread, pull }: PullRequestWithThread): boolean =>
  thread.state === "open" &&
  pull.mergedAt === null &&
  pull.headRepositoryId !== null &&
  pull.headRefExists;

/** The page merges cleanly: the forge's conflict instructions still out are settled. */
const settleResolved = async (found: PullRequestWithThread, headOid: string): Promise<void> => {
  // A person's is theirs to withdraw: it may say more than the conflicts.
  const open = (await openConflictInstructions(found.pull.issueId)).filter(
    (row) => row.createdByUserId === null,
  );
  if (open.length === 0) return;
  const version = (await versionsForPull(found.pull)).find((row) => row.tipOid === headOid) ?? null;
  for (const row of open) {
    // Only a version pushed after the conflicts were sent can be the answer to them.
    if (version !== null && version.createdAt >= row.createdAt) {
      await answerInstruction(row, version);
    } else await dismissInstruction(row.id, null);
  }
};

/**
 * Look at one open page after a push moved its head or its base, and send
 * its conflicts to its agent when it has stopped merging cleanly. `reader`
 * is the base repository's. The page is read again here, so a caller may
 * pass the id of a page the push has just merged or moved.
 */
export const watchConflicts = async (
  env: Env,
  reader: RepoReader,
  pullRequestId: string,
  options: { readonly senders?: InstructionSenders } = {},
): Promise<ConflictOutcome> => {
  const found = await getPullRequestByIssueId(pullRequestId);
  if (!found || !isOpen(found)) return "not_open";
  const { pull } = found;
  if (!(await getReviewSettings(pull.repositoryId)).conflictsToAgent) return "off";
  if (!(await getAgentLink(pull.issueId))) return "no_agent";

  let trial: ReaderMergeability;
  try {
    trial = await reader.mergeability({
      baseRef: pull.baseRef,
      headRepositoryId: pull.headRepositoryId!,
      headOid: pull.headOid,
    });
  } catch (error) {
    if (!(error instanceof RepoReaderError)) throw error;
    console.error(`[git] conflicts not measured: ${describeError(error)}`);
    return "unknown";
  }
  // The page shows what was just measured, without waiting for a visit.
  await setMergeable(pull.issueId, trial);

  if (trial.state !== "conflicting") {
    await settleResolved(found, trial.headOid);
    return "clean";
  }
  if ((await openConflictInstructions(pull.issueId)).length > 0) return "already_open";
  if (!(await claimConflictReport(pull.issueId, trial))) return "already_sent";

  await insertInstruction({
    repositoryId: pull.repositoryId,
    pullRequestId: pull.issueId,
    source: "conflict",
    reviewCommentId: null,
    findingId: null,
    body: conflictBody({
      baseRef: pull.baseRef,
      baseOid: trial.baseOid,
      headRef: pull.headRef,
      conflictFiles: trial.conflictFiles,
    }),
    // The forge's own: no person sent it.
    createdByUserId: null,
  });
  await deliverInstructions(env, pull.issueId, options);
  return "sent";
};

/** The most pages one push to a base looks at for conflicts, the most recently active first. */
export const MAX_CONFLICT_CHECKS = 20;

/**
 * A push moved `branch`: the open pages based on it, in this repository,
 * that have an agent are looked at, at most {@link MAX_CONFLICT_CHECKS} of
 * them. `pulls` are the open pages whose head or base is the branch, as the
 * push found them.
 */
export const watchBaseConflicts = async (
  env: Env,
  reader: RepoReader,
  input: {
    readonly repositoryId: string;
    readonly branch: string;
    readonly pulls: readonly PullRequestWithThread[];
  },
  options: { readonly senders?: InstructionSenders } = {},
): Promise<void> => {
  const based = input.pulls.filter(
    ({ pull }) =>
      pull.repositoryId === input.repositoryId &&
      pull.baseRef === input.branch &&
      !(pull.headRepositoryId === input.repositoryId && pull.headRef === input.branch),
  );
  if (based.length === 0) return;
  if (!(await getReviewSettings(input.repositoryId)).conflictsToAgent) return;
  const withAgents = await pullRequestsWithAgents(based.map(({ pull }) => pull.issueId));
  const candidates = based
    .filter(({ pull }) => withAgents.has(pull.issueId))
    .sort((a, b) => b.pull.updatedAt.getTime() - a.pull.updatedAt.getTime())
    .slice(0, MAX_CONFLICT_CHECKS);
  for (const { pull } of candidates) await watchConflicts(env, reader, pull.issueId, options);
};
