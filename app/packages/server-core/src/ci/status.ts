/**
 * Where a CI run's status is shown on its commit: GitHub check runs for a
 * GitHub repository (`checks.ts`, `job-checks.ts`), commit statuses for a
 * repository on git.infrawrench.com (this module).
 *
 * The rest of CI publishes through three calls, whatever the source:
 * `upsertCheck` (the run's own status), `syncJobChecks` (one per job) and
 * `abandonJobChecks` (a lost run's unfinished jobs). Each hands a
 * git.infrawrench.com run to the {@link gitStatusPublisher} here, which
 * turns what a check would say into a commit status and gives it to the
 * {@link GitStatusWriter}.
 *
 * The contexts are the check names, so a protected branch requires the same
 * thing on either forge: `Infrawrench CI / push`, `Infrawrench CI / pull
 * request`, and `<pipeline> / <job> (<event>)` for each job. A status links
 * to the run's page in the app and names the run (`ciRunId`), which the forge
 * links its own run page by.
 *
 * Best-effort, like a check: a status that cannot be written is logged and
 * the run goes on.
 */
import { eq, sql } from "drizzle-orm";
import type { CiEvent } from "@infrawrench/client-core";

import { orgAppUrl } from "../app-url.js";
import { db } from "../db/client.js";
import { ciRuns, gitCommitStatuses } from "../db/schema.js";
import { queueChecksFinishedQuietly } from "../git/chat-events.js";
import { sendFailedChecksToAgentsQuietly } from "../git/ci-failures-to-agent.js";
import { markReadyWhereChecksPassQuietly } from "../git/ready-when-checks-pass.js";
import { checkName, type CheckUpdate } from "./checks.js";
import {
  jobCheckFingerprint,
  jobCheckKey,
  jobCheckName,
  jobCheckState,
  MAX_JOB_CHECKS,
  type JobCheckState,
  type JobGroup,
} from "./job-checks.js";

/** `git_commit_statuses.state`. */
export type GitCommitStatusState = "pending" | "success" | "failure" | "error" | "skipped";

/** One row of `git_commit_statuses`: unique per repository, commit and context. */
export interface GitCommitStatus {
  /** `git_repositories.id`. */
  repositoryId: string;
  sha: string;
  context: string;
  state: GitCommitStatusState;
  description: string;
  /** The run's page in the app, or null on a server without `APP_URL`. */
  targetUrl: string | null;
  /**
   * The `ci_runs.id` that reports it, which the forge links its own run page
   * by. Absent for a status no CI run stands behind (a Terraform workspace's).
   */
  ciRunId?: string | null | undefined;
}

/**
 * Writes a commit status: an upsert on (repository, sha, context), so the
 * newest state of a context replaces the last.
 */
export type GitStatusWriter = (status: GitCommitStatus) => Promise<void>;

/**
 * The writer: an upsert on `git_commit_statuses`' unique index (repository,
 * commit, context). The row keeps its id and `createdAt`; `ciRunId` follows
 * the newest report, so a rerun's status names the rerun.
 * A run never takes its own finished status back to `pending`: the poller
 * and the runner's notices follow a run at once, and a slower one's older
 * progress landing after a job's end left that job "running" on a passed
 * commit for good. A rerun is another run, and a status no run reports
 * (`ciRunId` null, a Terraform workspace's) is replaced as it comes.
 * A success can be the last check a draft waited on, so it then marks ready
 * the drafts that asked to be (`git/ready-when-checks-pass.ts`).
 * A finished check can be the last one of a head that failed, so it then
 * queues the failures for the agent of the head's page
 * (`git/ci-failures-to-agent.ts`), and tells the chats that watch the page
 * how its checks went (`git/chat-events.ts`).
 */
export const writeGitCommitStatus: GitStatusWriter = async (status) => {
  const { repositoryId, sha, context, state, description, targetUrl } = status;
  const ciRunId = status.ciRunId ?? null;
  await db
    .insert(gitCommitStatuses)
    .values({
      id: crypto.randomUUID(),
      repositoryId,
      sha,
      context,
      state,
      description,
      targetUrl,
      ciRunId,
    })
    .onConflictDoUpdate({
      target: [gitCommitStatuses.repositoryId, gitCommitStatuses.sha, gitCommitStatuses.context],
      set: { state, description, targetUrl, ciRunId, updatedAt: new Date() },
      setWhere: sql`excluded.state <> 'pending'
        or excluded.ci_run_id is null
        or ${gitCommitStatuses.state} = 'pending'
        or ${gitCommitStatuses.ciRunId} is distinct from excluded.ci_run_id`,
    });
  // A draft that asked to be marked ready once its checks pass may be now.
  if (state === "success") await markReadyWhereChecksPassQuietly(repositoryId, sha);
  // The last check of a failing head to settle hands the failures to the
  // page's agent (`git/ci-failures-to-agent.ts`); the forge's sweep delivers it.
  if (state !== "pending") await sendFailedChecksToAgentsQuietly(repositoryId, sha);
  // And, once they have all settled, is what a chat watching the page waits to
  // hear (`git/chat-events.ts`); the forge's sweep starts the chat's turn.
  if (state !== "pending") await queueChecksFinishedQuietly(repositoryId, sha);
};

let writer: GitStatusWriter = writeGitCommitStatus;

/** Replaces the writer, for tests; `null` restores the default. */
export function setGitStatusWriter(next: GitStatusWriter | null): void {
  writer = next ?? writeGitCommitStatus;
}

/** Writes a commit status through the current writer: for a status CI's own three calls do not cover. */
export function publishGitCommitStatus(status: GitCommitStatus): Promise<void> {
  return writer(status);
}

/** The most a status description holds; a forge shows it on one line. */
export const STATUS_DESCRIPTION_LENGTH = 140;

function describe(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= STATUS_DESCRIPTION_LENGTH
    ? line
    : `${line.slice(0, STATUS_DESCRIPTION_LENGTH - 1)}…`;
}

/**
 * What a check's state is as a commit status: anything not finished is
 * `pending` (a fork waiting for a maintainer too: it has not run);
 * `skipped` stays `skipped`, which satisfies a required check like
 * `success`, so a pull request whose `paths:` leave out every pipeline can
 * merge; a cancelled or not-run check is `error`, which is "did not
 * finish", not "the code is wrong".
 */
export function commitStatusState(
  status: CheckUpdate["status"] | JobCheckState["status"],
  conclusion: string | undefined,
): GitCommitStatusState {
  if (status !== "completed") return "pending";
  switch (conclusion) {
    case "success":
      return "success";
    case "skipped":
      return "skipped";
    case "failure":
      return "failure";
    case "action_required":
      return "pending";
    default:
      return "error";
  }
}

/** What of a run its own status needs: a run's row has all of it. */
export interface RunStatusTarget {
  id: string;
  organizationId: string;
  event: CiEvent;
  repoFullName: string;
  sha: string;
  gitRepositoryId?: string | null | undefined;
  /**
   * Set for a Terraform workspace's run, whose status on the commit is the
   * workspace's (`Infrawrench Terraform / <workspace>`, `terraform.ts`) and
   * never `Infrawrench CI / <event>` or a job's.
   */
  terraformRunId?: string | null | undefined;
}

/** And what its jobs' statuses need. */
export interface StatusTarget extends RunStatusTarget {
  /** By `jobCheckKey`: the state last sent, so a poll only writes what changed. */
  jobChecks: Record<string, { id: number; sent: string; context?: string }>;
}

/** The three things CI says about a run on its commit, for one forge. */
export interface StatusPublisher {
  /** The run's own status: the one a protected branch requires. */
  run(target: RunStatusTarget, update: CheckUpdate): Promise<void>;
  /** Each job's status, written only when it changed, or every one with `force`. */
  jobs(
    target: StatusTarget,
    groups: readonly JobGroup[],
    opts?: { force?: boolean },
  ): Promise<void>;
  /** Closes the unfinished jobs of a run nothing will report on again. */
  abandonJobs(target: StatusTarget, reason: string): Promise<void>;
}

async function write(
  target: RunStatusTarget,
  status: Pick<GitCommitStatus, "context" | "state" | "description">,
): Promise<void> {
  if (!target.gitRepositoryId) return;
  await writer({
    repositoryId: target.gitRepositoryId,
    sha: target.sha,
    targetUrl: orgAppUrl(target.organizationId, `ci/${target.id}`),
    ciRunId: target.id,
    ...status,
  });
}

/** Commit statuses on git.infrawrench.com. */
export const gitStatusPublisher: StatusPublisher = {
  async run(target, update) {
    if (target.terraformRunId) {
      try {
        // Loaded here: `terraform.ts` reads this module's writer.
        const { reportTerraformCheck } = await import("./terraform.js");
        await reportTerraformCheck(target, update);
      } catch (err) {
        console.warn(`[ci] could not report Terraform run ${target.terraformRunId}:`, err);
      }
      return;
    }
    try {
      await write(target, {
        context: checkName(target.event),
        state: commitStatusState(update.status, update.conclusion),
        description: describe(update.title),
      });
    } catch (err) {
      console.warn(`[ci] could not write the commit status of run ${target.id}:`, err);
    }
  },

  async jobs(target, groups, opts = {}) {
    if (target.terraformRunId) return;
    const next = { ...target.jobChecks };
    let changed = false;
    for (const group of groups.slice(0, MAX_JOB_CHECKS)) {
      const key = jobCheckKey(group.pipeline, group.key);
      const state = jobCheckState(group);
      const sent = jobCheckFingerprint(state);
      if (!opts.force && next[key]?.sent === sent) continue;
      const context = jobCheckName(group, target.event);
      try {
        await write(target, {
          context,
          state: commitStatusState(state.status, state.conclusion),
          description: describe(state.title),
        });
        // A status has no id of its own: its context is its key, kept so a
        // lost run's unfinished ones can be closed.
        next[key] = { id: 0, sent, context };
        changed = true;
      } catch (err) {
        console.warn(
          `[ci] could not write the commit status of ${group.key} for run ${target.id}:`,
          err,
        );
      }
    }
    if (!changed) return;
    target.jobChecks = next;
    try {
      await db.update(ciRuns).set({ jobChecks: next }).where(eq(ciRuns.id, target.id));
    } catch (err) {
      console.warn(`[ci] could not keep the job statuses of run ${target.id}:`, err);
    }
  },

  async abandonJobs(target, reason) {
    if (target.terraformRunId) return;
    for (const [key, known] of Object.entries(target.jobChecks)) {
      if (known.sent.startsWith("completed") || !known.context) continue;
      try {
        await write(target, {
          context: known.context,
          state: "error",
          description: describe(reason),
        });
      } catch (err) {
        console.warn(`[ci] could not close the job status ${key} of run ${target.id}:`, err);
      }
    }
  },
};
