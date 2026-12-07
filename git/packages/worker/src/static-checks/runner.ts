/**
 * One run of the static checks over one version of a branch page: claim the
 * row, run each check the repository has on, write what it finds, mark what
 * it no longer finds as fixed, and end the run.
 *
 * - **No model, no spend, no dependence on review agents.** A run needs the
 *   repository's storage and Postgres and nothing else, so it runs for a
 *   person's own namespace, past a spend cap and with agents off.
 * - **A fork's branch page too.** The check reads the version's own commits
 *   from the repository that holds them, which is the fork's while the base
 *   may still show it and the base's copy otherwise, as a review reads them.
 * - **Findings are findings.** They are written through server-core's
 *   `git-review/findings.ts` under `static:<kind>`: masked, fingerprinted,
 *   carried from version to version, and a must-fix sent to the branch's
 *   agent, like any other.
 * - **Fixed means not seen.** A run is complete for the files it read, so a
 *   finding of the check's that it does not report again is fixed in this
 *   version, unless it is on a path the run could not read
 *   (`markUnreportedFixed`). A run that could not see every change fixes
 *   nothing.
 * - **Safe to repeat.** Every write is an upsert by fingerprint, and an older
 *   version's run never overwrites what a newer one saw.
 */
import { staticReviewerName } from "@infrawrench/git-contract";
import { markUnreportedFixed, recordFindings } from "@infrawrench/server-core/git-review/findings";
import { wakeWatchers } from "../chat/events";
import { locatorOf } from "../api/context";
import { mayProposeTo } from "../api/repos";
import { getPullRequestByIssueId } from "../db/pulls";
import { getRepositoryById } from "../db/repositories";
import { getReviewSettings, versionsForPull } from "../db/review";
import type { Env } from "../env";
import { RepoReaderError } from "../repo/reader";
import type { RepoReaderFactory } from "../repo/select";
import { type BlobResultStore, databaseBlobResults, scanBlobsThrough } from "./crypto-cache";
import { STATIC_CHECKS, enabledStaticChecks, staticCheckOptionsOf } from "./index";
import {
  type StaticRunRow,
  claimStaticRun,
  finishStaticRun,
  getStaticRun,
  releaseStaticRun,
} from "./store";

export const STATIC_LIMITS = {
  /** How long a run holds its row. Past it another delivery takes the run over. */
  leaseMs: 5 * 60_000,
  /** Deliveries that may take a run before it is given up on. */
  maxAttempts: 4,
} as const;

export interface StaticDeps {
  readonly env: Env;
  readonly readers: RepoReaderFactory;
  readonly blobResults?: BlobResultStore | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * - `done`, `failed`: the run was worked on and ended that way.
 * - `ignored`: nothing to do (finished already, or gone).
 * - `busy`: somebody holds it inside the lease; ask again later.
 */
export type StaticOutcome = "done" | "failed" | "ignored" | "busy";

type Ended = {
  readonly status: "done" | "failed";
  readonly error: string | null;
  readonly results?: Record<string, unknown>;
};

const check = async (run: StaticRunRow, deps: StaticDeps): Promise<Ended> => {
  const found = await getPullRequestByIssueId(run.pullRequestId);
  const base = found ? await getRepositoryById(found.pull.repositoryId) : null;
  if (!found || !base) return { status: "failed", error: "Skipped: the branch page is gone" };
  const { pull } = found;
  const versions = await versionsForPull(pull);
  const version = versions.find((candidate) => candidate.id === run.versionId);
  if (!version) return { status: "failed", error: "Skipped: the version is no longer kept" };
  const latest = versions.at(-1)!;
  if (latest.id !== version.id) {
    return {
      status: "failed",
      error: `Skipped: version ${latest.number} was pushed before this check started`,
    };
  }
  const settings = await getReviewSettings(base.repository.id);
  const kinds = enabledStaticChecks(settings.staticChecks);
  if (kinds.length === 0) {
    return { status: "failed", error: "Skipped: static checks are off for this repository" };
  }

  const fork = pull.headRepositoryId !== pull.repositoryId;
  const head =
    pull.headRepositoryId === null
      ? null
      : fork
        ? await getRepositoryById(pull.headRepositoryId)
        : base;
  // The head repository keeps every version's commit; a fork that is gone, or that the
  // base's readers may no longer be shown, leaves the head the base was given.
  const objects = head && mayProposeTo(base, head) ? head : base;
  const reader = deps.readers(deps.env, locatorOf(objects));
  const blobResults = deps.blobResults ?? databaseBlobResults;

  const results: Record<string, unknown> = {};
  const notes: string[] = [];
  let ran = 0;
  let failed = 0;
  for (const kind of kinds) {
    const each = STATIC_CHECKS[kind];
    const about = {
      version: { number: version.number, tipOid: version.tipOid, baseOid: version.baseOid },
      fork,
    };
    if (!(await each.applies(about))) continue;
    ran++;
    try {
      const result = await each.run({
        ...about,
        reader,
        options: staticCheckOptionsOf(kind, settings.staticCheckOptions),
        scanBlobs: (files) => scanBlobsThrough(reader, blobResults, objects.repository.id, files),
      });
      const reviewer = staticReviewerName(kind);
      const written = await recordFindings(
        {
          repositoryId: base.repository.id,
          pullRequestId: pull.issueId,
          version: { id: version.id, number: version.number, tipOid: version.tipOid },
          // A finding's run is a review run's; a static run is its own table.
          runId: null,
        },
        reviewer,
        result.findings,
      );
      if (result.complete) {
        await markUnreportedFixed({
          pullRequestId: pull.issueId,
          reviewerKind: reviewer,
          versionNumber: version.number,
          seenIds: written.map(({ row }) => row.id),
          unreadPaths: result.unreadPaths,
        });
      }
      results[kind] = result.summary;
    } catch (error) {
      // The storage not answering is ours to retry; a refusal about this version is the check's answer.
      if (error instanceof RepoReaderError && error.code !== "unavailable") {
        failed++;
        notes.push(`The ${each.name} check could not read this version: ${error.code}.`);
        continue;
      }
      throw error;
    }
  }
  return {
    status: ran > 0 && failed === ran ? "failed" : "done",
    error: notes.length > 0 ? notes.join(" ") : null,
    results,
  };
};

export const runStaticRun = async (runId: string, deps: StaticDeps): Promise<StaticOutcome> => {
  const now = deps.now ?? Date.now;
  const existing = await getStaticRun(runId);
  if (!existing || existing.status === "done" || existing.status === "failed") return "ignored";
  const run = await claimStaticRun(runId, new Date(now()), STATIC_LIMITS.leaseMs);
  if (!run) return "busy";
  // Taken more often than a run that works ever is: something about it kills its consumer.
  if (run.attempts > STATIC_LIMITS.maxAttempts) {
    await finishStaticRun(
      runId,
      { status: "failed", error: "The checks did not finish after several tries" },
      new Date(now()),
    );
    return "failed";
  }
  let ended: Ended;
  try {
    ended = await check(run, deps);
  } catch (error) {
    // Ours (the database, the storage away): give the run back and let the delivery retry.
    await releaseStaticRun(runId).catch(() => {});
    throw error;
  }
  await finishStaticRun(runId, ended, new Date(now()));
  // A must-fix a check wrote was queued for the chats that watch the page (`recordFindings`).
  if (run.pullRequestId !== null) await wakeWatchers(deps.env, [run.pullRequestId]);
  return ended.status;
};
