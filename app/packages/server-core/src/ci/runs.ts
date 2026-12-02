/**
 * CI runs: recorded from GitHub App webhooks and from git.infrawrench.com's
 * events (`git-events.ts`), dispatched to the CI proxy, followed until they
 * finish, and reported back to the commit: a check run on GitHub, a commit
 * status on git.infrawrench.com (`status.ts`). Where a run's repository
 * lives is asked of `source.ts`, and of nothing else here.
 *
 * Who gets what:
 * - A push, or a pull request from a branch of the repository itself, runs
 *   at once, trusted: the proxy gives it the organization's and repository's
 *   secrets.
 * - A pull request from a fork waits for a maintainer (`awaiting_approval`,
 *   an "Action required" check on GitHub) and, once approved, runs untrusted:
 *   the request never carries `trusted`, so the proxy gives it no secrets.
 *   Approval is for one commit: a new push to the fork waits again, and the
 *   older commit's wait is closed.
 * - Pull request runs use `pull/<n>` as their branch, which is what the
 *   runner keys caches on, so a fork can never write a cache that the
 *   repository's own branches, or another pull request, would restore.
 * - A pipeline's `on.schedule` cron starts a run from the poller pass
 *   (`schedules.ts`): trusted like a push to the default branch, whose
 *   caches it shares, and carrying that one pipeline's text.
 * - A person with `ci:approve` starts an `on.manual` pipeline on a branch
 *   of the repository itself (`startManualRun`): trusted like a push to that
 *   branch, whose caches and lending opt-ins it has, running that one file
 *   as the branch's head has it, with the inputs they gave.
 *
 * Dispatch claims the row first (one UPDATE that only one caller can win),
 * because both the webhook and the poller pass dispatch. Finishing claims
 * it too: the poller and the runner's notice (`notify.ts`) both follow a
 * running run, and only the one that records its end posts its checks.
 */
import { and, desc, eq, inArray, isNull, lte, ne, notInArray, sql } from "drizzle-orm";
import {
  CI_CANCELLABLE_STATUSES,
  CI_HIDDEN_RUN_STATUSES,
  CI_RETRYABLE_STATUSES,
  checkCiInputs,
  ciInputText,
  type CiInputProblem,
  type CiStartRun,
  type CiCloudJob,
  type CiDownload,
  type CiDownloadLink,
  type CiJobOutput,
  type CiJobSummary,
  type CiRun,
  type CiRunDetail,
  type CiRunStatus,
  ciNotesIgnoredSummary,
  parseCiNotes,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import {
  accounts,
  ciAccounts,
  ciCloudJobs,
  ciRuns,
  ciSchedules,
  githubInstallations,
} from "../db/schema.js";
import { planAccess } from "../entitlements.js";
import { getBranchHeadSha } from "../github/app.js";
import { type CheckUpdate, upsertCheck } from "./checks.js";
import {
  admitRun,
  resendCancels,
  resolveConcurrency,
  runCores,
  runPlatforms,
  sendCancel,
} from "./concurrency.js";
import {
  abandonJobChecks,
  groupsFromJobs,
  groupsFromProgress,
  syncJobChecks,
} from "./job-checks.js";
import type { CiEvent } from "./events.js";
import { ownerKey, repoKey } from "./events.js";
import { DownloadLinkError, downloadLink, toDownload } from "./downloads.js";
import { CiProxyError, proxyFetch, proxyJson, runUsage, type ProxyRun } from "./proxy.js";
import { requireCiPlan } from "./plan.js";
import { pluginCodeAvailable } from "../runtime/plugin-code.js";
import type { CiConcurrencyEntry, CiJobAccess } from "../db/schema.js";
import { noteRepository, runningCi, stillRunsCi } from "./schedules.js";
import { landRunNotes } from "./git-notes.js";
import { isMirrorOfForgeCi } from "./git-repositories.js";
import { lendGithubTokens } from "./github-token.js";
import { noticeTokenValid, withNotify } from "./notify.js";
import {
  cloneToken,
  cloneUrl,
  commitUrl,
  gitBranchPageUrl,
  gitRunPageKey,
  isGitSource,
  pullUrl,
  sourceKind,
  sourceOwnerKey,
  tokenRefusal,
} from "./source.js";
import { gitCiHome } from "../git/workspace.js";
import {
  HOSTING_RUN_RETRY_REFUSAL,
  hostingRunPlanRefusal,
  hostingSecretsCode,
  isHostingMigrationRun,
  isHostingRun,
} from "./hosting-runs.js";

export type CiRunRow = typeof ciRuns.$inferSelect;

/** How long a claim on a queued run lasts before another dispatcher may retry it. */
const CLAIM_MS = 2 * 60_000;
/** Dispatch attempts (busy or unreachable runners) before a run is given up on. */
const MAX_ATTEMPTS = 40;
/**
 * A run the runners have not reported on for this long is given up on,
 * counted from its last good read: a job may run for six hours, so a run
 * may outlast this many times over while it reports.
 */
const LOST_AFTER_MS = 2 * 60 * 60_000;
/** How often a good read of a running run is recorded (`updated_at`), which `LOST_AFTER_MS` counts from. */
const SEEN_EVERY_MS = 5 * 60_000;
/**
 * A run its runner answers 404 for, this long after it started, is gone:
 * the read names the owner, so a finished run is found in the store, and a
 * running one is in the runner's memory. A runner that restarts (a crash,
 * a deploy) loses what it was running. The wait covers a read racing the
 * dispatch, never a live run.
 */
const GONE_AFTER_MS = 2 * 60_000;
const GONE_REASON =
  "The runner restarted while this run was going, and the run went with it. Retry it from the CI tab, or push again.";
/** Finished runs whose report the runners keep, with each job's output. */
const FINISHED_WITH_REPORT: readonly CiRunStatus[] = ["passed", "failed", "cancelled"];
const CANCELLED_BY_PERSON = "Cancelled from Infrawrench.";
/** Why a hosting migration run waits: its secrets are read where plugin code runs. */
const HOSTING_SECRETS_WAIT = "Waiting for the gateway to read the release's variables.";

/**
 * A queued run's `next_attempt_at` has come, by the database's clock. A new
 * run's is the insert's `now()`, so comparing it with this process's clock
 * refused the webhook's own dispatch whenever that clock was a few
 * milliseconds behind the database's, and the run waited for the poller.
 */
export function attemptDue() {
  // Built on call, not on import: a test that stubs the schema loads this module too.
  return sql`${ciRuns.nextAttemptAt} <= now()`;
}
/** "Now" for a `next_attempt_at` that `attemptDue` reads: the database's, as a new row's is. */
const dbNow = sql<Date>`now()`;

function cancelledCheck(reason: string) {
  return {
    status: "completed",
    conclusion: "cancelled",
    title: "Cancelled",
    summary: reason,
  } as const;
}

/** Why a finished run was cancelled: a person, or a newer run of one of its groups. */
function cancelledReason(row: CiRunRow): string {
  if (row.cancelRequestedAt) return CANCELLED_BY_PERSON;
  const group = (row.concurrency ?? []).find((e) => e.cancelled)?.group;
  return group ? `Cancelled by a newer run of its concurrency group \`${group}\`.` : "Cancelled.";
}

/** A fork's run nobody approved in this long is closed. */
export const APPROVAL_EXPIRES_MS = 14 * 24 * 60 * 60_000;

export class CiInputError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
    this.name = "CiInputError";
  }
}

/** The organization that connected `installationId` and runs CI for it, if any. */
export async function ciOrganization(installationId: number): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: ciAccounts.organizationId })
    .from(ciAccounts)
    .innerJoin(
      githubInstallations,
      and(
        eq(githubInstallations.installationId, ciAccounts.installationId),
        eq(githubInstallations.organizationId, ciAccounts.organizationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .where(eq(ciAccounts.installationId, installationId))
    .limit(1);
  return row?.organizationId ?? null;
}

/**
 * Records the run a webhook delivery asks for. Returns it, or `null` when
 * the delivery starts nothing (account not chosen, a redelivery).
 */
export async function acceptCiEvent(
  ev: CiEvent,
): Promise<{ id: string; status: CiRunStatus } | null> {
  const organizationId = await ciOrganization(ev.installationId);
  if (!organizationId) return null;
  // A mirror of a forge repository whose CI is on: CI runs there.
  if (await isMirrorOfForgeCi(organizationId, ev.repoFullName)) return null;
  const isPull = ev.kind === "pull_request";
  // Where its `on.schedule` pipelines are fired from: a push to the default
  // branch is the only way they change, so it re-reads them.
  await noteRepository({
    organizationId,
    installationId: ev.installationId,
    repoFullName: ev.repoFullName,
    defaultBranch: ev.defaultBranch,
    refreshNow: !isPull && ev.branch === ev.defaultBranch,
  }).catch((err) => console.warn(`[ci] noting ${ev.repoFullName} for schedules failed:`, err));
  const sha = isPull ? ev.headSha : ev.sha;
  return recordEventRun({
    organizationId,
    installationId: ev.installationId,
    gitRepositoryId: null,
    repoFullName: ev.repoFullName,
    ownerKey: ownerKey(ev.repoFullName),
    repoKey: repoKey(ev.repoFullName),
    defaultBranch: ev.defaultBranch,
    sha,
    baseSha: ev.baseSha,
    actorLogin: ev.actorLogin,
    ...(isPull
      ? {
          pull: {
            number: ev.number,
            headRef: ev.headRef,
            headRepoFullName: ev.headRepoFullName,
            fromFork: ev.fromFork,
          },
          dedupeKey: `pr:${ev.installationId}:${ev.repoFullName.toLowerCase()}:${ev.number}:${sha}`,
        }
      : {
          branch: ev.branch,
          dedupeKey: `push:${ev.installationId}:${ev.repoFullName.toLowerCase()}:${ev.branch}:${sha}`,
        }),
  });
}

/** A push or a pull request to record as a run, from either forge. */
export type EventRun = {
  organizationId: string;
  /** `GIT_SOURCE_INSTALLATION_ID` for a repository on git.infrawrench.com. */
  installationId: number;
  gitRepositoryId: string | null;
  repoFullName: string;
  ownerKey: string;
  repoKey: string;
  defaultBranch: string;
  sha: string;
  /** What `paths:` and `changed()` diff against; null when there is nothing to compare with. */
  baseSha: string | null;
  actorLogin: string | null;
  /** Unique per delivery target, so a redelivered event makes no second run. */
  dedupeKey: string;
} & (
  | { branch: string; pull?: undefined }
  | {
      branch?: undefined;
      pull: {
        number: number;
        headRef: string;
        headRepoFullName: string | null;
        /** From another repository: waits for approval, and is never trusted. */
        fromFork: boolean;
      };
    }
);

/**
 * Records the run of a push or a pull request, whichever forge it came
 * from: the one place the rules for both live. A pull request from a fork
 * waits for a maintainer; anything else is queued. Returns `null` for a
 * redelivery.
 */
export async function recordEventRun(
  run: EventRun,
): Promise<{ id: string; status: CiRunStatus } | null> {
  const { organizationId, pull } = run;
  const isPull = pull !== undefined;
  const status: CiRunStatus = pull?.fromFork ? "awaiting_approval" : "queued";
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(ciRuns)
    .values({
      id,
      organizationId,
      installationId: run.installationId,
      gitRepositoryId: run.gitRepositoryId,
      repoFullName: run.repoFullName,
      ownerKey: run.ownerKey,
      repoKey: run.repoKey,
      event: isPull ? "pull-request" : "push",
      branch: pull ? `pull/${pull.number}` : run.branch,
      headRef: pull ? pull.headRef : run.branch,
      defaultBranch: run.defaultBranch,
      sha: run.sha,
      baseSha: run.baseSha,
      pullNumber: pull ? pull.number : null,
      headRepoFullName: pull ? pull.headRepoFullName : null,
      fromFork: pull?.fromFork === true,
      actorLogin: run.actorLogin,
      status,
      dedupeKey: run.dedupeKey,
    })
    .onConflictDoNothing()
    .returning({ id: ciRuns.id });
  if (!row) return null;

  if (pull) {
    // An older commit of the same pull request no longer needs approving.
    await db
      .update(ciRuns)
      .set({
        status: "rejected",
        statusReason: "A newer commit was pushed to the pull request.",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ciRuns.organizationId, organizationId),
          eq(ciRuns.installationId, run.installationId),
          eq(ciRuns.repoFullName, run.repoFullName),
          eq(ciRuns.pullNumber, pull.number),
          eq(ciRuns.status, "awaiting_approval"),
          ne(ciRuns.id, row.id),
        ),
      );
  }
  return { id: row.id, status };
}

async function load(id: string): Promise<CiRunRow | null> {
  const [row] = await db.select().from(ciRuns).where(eq(ciRuns.id, id)).limit(1);
  return row ?? null;
}

/**
 * Records how a run ended. With `from`, only a run still in that status:
 * `false` when another caller ended it first, which then posts nothing.
 */
async function finish(
  row: CiRunRow,
  status: "passed" | "failed" | "error" | "rejected" | "cancelled" | "skipped",
  reason: string | null,
  extra: Partial<typeof ciRuns.$inferInsert> = {},
  from?: CiRunStatus,
): Promise<boolean> {
  const now = new Date();
  const ended = await db
    .update(ciRuns)
    .set({ status, statusReason: reason, finishedAt: now, updatedAt: now, ...extra })
    .where(
      from === undefined
        ? eq(ciRuns.id, row.id)
        : and(eq(ciRuns.id, row.id), eq(ciRuns.status, from)),
    )
    .returning({ id: ciRuns.id });
  if (ended.length === 0) return false;
  // Its cloud jobs' machines go with it: the executor's pass tears them down.
  await db
    .update(ciCloudJobs)
    .set({
      state: "tearing_down",
      outcome: sql`coalesce(${ciCloudJobs.outcome}, 'cancelled')`,
      reason: sql`coalesce(${ciCloudJobs.reason}, 'The run ended.')`,
      encryptedClaim: null,
      claimIv: null,
      finishedAt: now,
      nextAttemptAt: now,
      updatedAt: now,
    })
    .where(and(eq(ciCloudJobs.runId, row.id), inArray(ciCloudJobs.state, ["starting", "running"])));
  return true;
}

/** Shows a fork's run on its commit as waiting for a maintainer. */
export async function announceAwaitingApproval(id: string): Promise<void> {
  const row = await load(id);
  if (!row || row.status !== "awaiting_approval") return;
  await upsertCheck(row, {
    status: "completed",
    conclusion: "action_required",
    title: "Waiting for a maintainer",
    summary:
      `This pull request comes from a fork (${row.headRepoFullName ?? "a deleted repository"}), ` +
      "so CI runs only after a maintainer approves this commit in Infrawrench. It will run without secrets.",
  });
}

/**
 * Sends a queued run to the proxy. Claims it first, so the webhook and the
 * poller never both dispatch it; a busy or unreachable runner pool leaves it
 * queued for the next attempt.
 */
/**
 * The CI proxy's `POST /v1/runs` body for a run. A push and a pull request
 * from the repository itself run with secrets; a fork's pull request is never
 * sent `trusted`, so the proxy gives it none. The token only clones: the
 * runner never hands it to a job.
 */
export function dispatchBody(
  row: Pick<
    CiRunRow,
    | "repoFullName"
    | "sha"
    | "branch"
    | "event"
    | "ownerKey"
    | "repoKey"
    | "defaultBranch"
    | "pullNumber"
    | "baseSha"
    | "fromFork"
    | "noTaskCache"
    | "pipelineText"
    | "pipelineFile"
    | "inputs"
  > &
    // Set for a repository on git.infrawrench.com: what it is cloned from.
    Partial<Pick<CiRunRow, "gitRepositoryId">>,
  token: string,
): Record<string, unknown> {
  const isPull = row.event === "pull-request";
  const body: Record<string, unknown> = {
    repo: cloneUrl(row),
    sha: row.sha,
    branch: row.branch,
    event: row.event,
    owner: row.ownerKey,
    "repo-id": row.repoKey,
    "default-branch": row.defaultBranch,
    token,
  };
  // What `paths:` filters and `changed()` diff the commit against: a pull
  // request's base, or the commit a push moved the branch from. Without one
  // (a new branch, a force push, a schedule) the filters let everything
  // through.
  if (row.baseSha) body["base"] = row.baseSha;
  if (isPull) {
    body["ref"] = `refs/pull/${row.pullNumber}/head`;
    // Only a pull request from the repository itself is trusted with
    // secrets. A fork's request carries no `trusted`, and no secrets of its
    // own, so the proxy gives it none.
    if (!row.fromFork) body["trusted"] = true;
  }
  // A scheduled run runs the one pipeline whose cron fired, as read from
  // `sha`, not every pipeline of the commit with `on.schedule`.
  if (row.pipelineText !== null) body["pipeline"] = row.pipelineText;
  // A manual run runs the one file it was started for, as `sha` has it,
  // with its inputs. Only a manual run sends either: a runner refuses them
  // on any other event, and runners before manual runs refuse both.
  if (row.event === "manual") {
    if (row.pipelineFile !== null && row.pipelineText === null) {
      body["pipeline-file"] = row.pipelineFile;
    }
    if (row.inputs !== null && Object.keys(row.inputs).length > 0) body["inputs"] = row.inputs;
  }
  // Only when asked: a runner before 0.3.8 refuses fields it does not know.
  if (row.noTaskCache) body["no-task-cache"] = true;
  return body;
}

/**
 * Adds to a run's `POST /v1/runs` body the platforms other than `wasm` its
 * pipelines run jobs on, and about how many cores they keep busy at once
 * (`cores`), which the proxy places it by and takes out before a runner
 * sees them. Each is left out when not known, so a proxy from before it is
 * sent nothing new. Never on the `/v1/concurrency` body, which is read
 * before the pipelines are known and goes on to a runner.
 */
export function withPlatforms(
  body: Record<string, unknown>,
  concurrency: readonly CiConcurrencyEntry[],
): Record<string, unknown> {
  const platforms = runPlatforms(concurrency);
  if (platforms.length > 0) body["platforms"] = platforms;
  const cores = runCores(concurrency);
  if (cores !== null) body["cores"] = cores;
  return body;
}

/**
 * The code that lends (`lend.ts`, `env-file.ts`), which reaches the plugin
 * loader and the socket drivers, or null in a Worker built without plugin
 * code. The ternary is load-bearing, as in `plugin-loader.ts`: esbuild drops
 * the branch the constant rules out, *including its import()*, which a check
 * of `pluginCodeAvailable()` and an early return do not do. That keeps both
 * modules, and everything behind them, out of the forge's Worker.
 */
/** Why a run of a forge repository that no longer runs in its organization is not sent. */
export const GIT_HOME_MOVED = "This repository no longer runs CI in this organization.";

function lendingCode() {
  return globalThis.__INFRAWRENCH_EDGE_PLUGINS__
    ? Promise.resolve(null)
    : Promise.all([import("./lend.js"), import("./env-file.js"), import("./secret-files.js")]);
}

export async function dispatchRun(id: string): Promise<void> {
  const now = new Date();
  const [row] = await db
    .update(ciRuns)
    .set({
      attempts: sql`${ciRuns.attempts} + 1`,
      nextAttemptAt: new Date(now.getTime() + CLAIM_MS),
      updatedAt: now,
    })
    .where(and(eq(ciRuns.id, id), eq(ciRuns.status, "queued"), attemptDue()))
    .returning();
  if (!row) return;

  // A hosting build or migration is gated by hosting's plan, not CI's
  // (`hosting-runs.ts`), and says nothing on the commit either way.
  if (isHostingRun(row)) {
    const refusal = await hostingRunPlanRefusal(row.organizationId);
    if (refusal) {
      await finish(row, "error", refusal);
      return;
    }
  } else if (!(await planAccess(row.organizationId)).paid) {
    await finish(row, "error", "CI needs a paid plan.");
    await upsertCheck(row, {
      status: "completed",
      conclusion: "neutral",
      title: "Not run",
      summary: "CI needs a paid Infrawrench plan.",
    });
    return;
  }

  // A repository of the forge runs where its namespace does now. A person's
  // own repository runs in the organization they connected it to, for as
  // long as they are a member: once they leave, disconnect or connect
  // another, nothing of theirs is sent as this organization's again, whatever
  // queued it (a push, a schedule, a retry, a run started by hand).
  let personal = false;
  if (isGitSource(row)) {
    const home = await gitCiHome(row.gitRepositoryId);
    if (!home || home.organizationId !== row.organizationId) {
      await finish(row, "error", GIT_HOME_MOVED);
      await upsertCheck(row, {
        status: "completed",
        conclusion: "neutral",
        title: "Not run",
        summary: GIT_HOME_MOVED,
      });
      return;
    }
    personal = home.personal;
  }

  // A run whose jobs are lent something is sent where plugin code runs; on
  // the edge it waits for the gateway's pass, before spending a token on it.
  if (!row.fromFork && namesSomethingLent(row.access) && !pluginCodeAvailable()) {
    await deferToGateway(row);
    return;
  }
  // A hosting migration's secrets are read through plugin code (a database's
  // connection string), so it is sent from the gateway too.
  if (isHostingMigrationRun(row) && !pluginCodeAvailable()) {
    await deferToGateway(row, HOSTING_SECRETS_WAIT);
    return;
  }

  let token: string;
  try {
    token = await cloneToken(row, row.id);
  } catch (err) {
    await retryLater(row, tokenRefusal(row, err));
    return;
  }
  const body = dispatchBody(row, token);

  // Its pipelines' concurrency groups, and what its jobs name to be lent,
  // read once, before it first goes.
  let access = row.access;
  let concurrency = row.concurrency;
  if (concurrency === null) {
    const resolved = await resolveConcurrency(body);
    if ("retry" in resolved) {
      await retryLater(row, resolved.retry);
      return;
    }
    const { entries } = resolved;
    if (resolved.nothing && skipsWhenEmpty(row)) {
      // No pipeline runs on this push or pull request: nothing is sent to
      // the runners, and the run leaves the list (see `skipRun`).
      await skipRun(row);
      return;
    }
    access = resolved.access;
    concurrency = entries;
    await db.update(ciRuns).set({ access }).where(eq(ciRuns.id, row.id));
    if (entries.some((e) => e.group !== null)) {
      if (!(await admitRun(row, entries))) return;
    } else {
      await db.update(ciRuns).set({ concurrency: entries }).where(eq(ciRuns.id, row.id));
    }
  }
  // The platforms its pipelines need, for the proxy to place it by, and
  // where the runner tells the app the run changed, so it is read then
  // rather than on the poller's next pass (`notify.ts`). Both counted
  // before anything is lent, so the body's size includes them.
  withPlatforms(body, concurrency);
  const notified = withNotify(body, row.id);

  // A Terraform workspace's run (`terraform.ts`): its job token goes in as a
  // run secret, minted now and never stored, and its workspace's linked
  // accounts are lent without the per-connection opt-in. Added after the
  // pipelines were read, so the token is only ever in the request that runs.
  let linkedAccounts: Map<string, string | null> | undefined;
  if (row.terraformRunId) {
    const { terraformDispatch } = await import("./terraform.js");
    let terraform: Awaited<ReturnType<typeof terraformDispatch>>;
    try {
      terraform = await terraformDispatch(row);
    } catch (err) {
      await retryLater(row, tokenRefusal(row, err));
      return;
    }
    if ("refuse" in terraform) {
      await finish(row, "error", terraform.refuse);
      await upsertCheck(row, {
        status: "completed",
        conclusion: "failure",
        title: "Not run",
        summary: terraform.refuse,
      });
      return;
    }
    body["secrets"] = terraform.secrets;
    linkedAccounts = terraform.linkedAccounts;
  }

  // A hosting migration's service variables, as run secrets (masked by the
  // runner, never stored): read now, so only the request that runs has them.
  // No other run is ever sent the engine's secrets.
  if (isHostingMigrationRun(row)) {
    const hostingDispatchSecrets = await hostingSecretsCode();
    if (!hostingDispatchSecrets) {
      await deferToGateway(row, HOSTING_SECRETS_WAIT);
      return;
    }
    let secrets: Record<string, string> | null;
    try {
      secrets = await hostingDispatchSecrets(row);
    } catch (err) {
      await retryLater(
        row,
        `Could not read the release's variables: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    if (secrets && Object.keys(secrets).length > 0) {
      body["secrets"] = { ...((body["secrets"] as Record<string, string>) ?? {}), ...secrets };
    }
  }

  // Connections, SSH keys, resources and environment files its jobs name,
  // checked and read now (never for a fork's run). Reading them calls
  // plugins, which the edge cannot: there the run waits for the gateway's
  // pass to send it.
  if (!row.fromFork && namesSomethingLent(access)) {
    if (!pluginCodeAvailable()) {
      await deferToGateway(row);
      return;
    }
    // Loaded here: lending reaches plugin code, which only this branch needs.
    const lending = await lendingCode();
    if (!lending) {
      await deferToGateway(row);
      return;
    }
    const [{ auditLends, buildLent, fitLent }, { lendEnvFiles }, { lendSecretFiles }] = lending;
    // `personal`: a person's own repository is lent only what names it.
    const lendingRun = { ...row, personal, ...(linkedAccounts ? { linkedAccounts } : {}) };
    const built = await buildLent(lendingRun, access);
    if (built) {
      // `env-file:`: the file read at the run's commit, each reference
      // checked against the grants like the rest.
      const files = await lendEnvFiles(lendingRun, access);
      if (files) {
        built.lent["env-files"] = files.entries;
        built.records.push(...files.records);
      }
      // `secret-files:`: read from the forge at the run's commit, only where
      // an administrator lends them to CI on this branch (`secret-files.ts`).
      const secretFiles = await lendSecretFiles(lendingRun, access);
      if (secretFiles) {
        built.lent["secret-files"] = secretFiles.entries;
        built.records.push(...secretFiles.records);
      }
      // Audited as soon as it is minted or read, whatever happens to the
      // request next (a proxy that times out, a cancel while it is sent).
      await auditLends(row, built.records);
      const tokens = await lendGithubTokens(row, access);
      if (tokens) built.lent["github-token"] = tokens;
      body["lent"] = fitLent(built.lent, Buffer.byteLength(JSON.stringify(body), "utf8"));
    }
  } else if (!row.fromFork) {
    // GitHub tokens only (`github-token:`): minted from GitHub, which the
    // edge reaches too. A few small entries never near the 1 MiB body.
    const tokens = await lendGithubTokens(row, access);
    if (tokens) body["lent"] = { "github-token": tokens };
  }

  let res: Response;
  try {
    res = await proxyFetch("/v1/runs", { method: "POST", body: JSON.stringify(body) });
    if (notified && (await refusesNotify(res))) {
      // A proxy from before notices passes `notify` on, and a runner from
      // before them refuses the request for it, before it starts anything:
      // sent again without it, the run is followed by polling as before.
      delete body["notify"];
      res = await proxyFetch("/v1/runs", { method: "POST", body: JSON.stringify(body) });
    }
  } catch (err) {
    await retryLater(row, `The CI proxy did not answer: ${String(err)}`);
    return;
  }
  if (res.status === 429 || res.status >= 500) {
    await res.body?.cancel();
    await retryLater(row, `Every runner was busy (${res.status}).`);
    return;
  }
  const answer = (await res.json().catch(() => ({}))) as { id?: unknown; error?: unknown };
  if (!res.ok || typeof answer.id !== "string") {
    const reason =
      typeof answer.error === "string" ? answer.error : `The CI proxy answered ${res.status}.`;
    await finish(row, "error", reason);
    await upsertCheck(row, {
      status: "completed",
      conclusion: "failure",
      title: "Could not start",
      summary: reason,
    });
    return;
  }
  const [started] = await db
    .update(ciRuns)
    .set({
      status: "running",
      // Why it waited (busy or unreachable runners, the gateway) is over.
      statusReason: null,
      proxyRunId: answer.id,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(ciRuns.id, row.id), eq(ciRuns.status, "queued")))
    .returning();
  if (!started) {
    // Cancelled while it was being sent: the runner has it, so stop it there.
    await sendCancel(answer.id);
    await db.update(ciRuns).set({ proxyRunId: answer.id }).where(eq(ciRuns.id, row.id));
    return;
  }
  // Pipelines a newer run cancelled before this one started.
  await resendCancels(started);
  // A run the runners listed no pipeline for (one from before they could
  // say a file is broken) most likely runs nothing: its check waits for the
  // result, so a push that runs nothing shows nothing on GitHub.
  if (!(skipsWhenEmpty(started) && (started.concurrency ?? []).length === 0)) {
    await upsertCheck(row, {
      status: "in_progress",
      title: "Running",
      summary: runningSummary(row),
    });
  }
  // Its start is on GitHub: from now on its end may be (`startAnnounced`).
  await db.update(ciRuns).set({ nextAttemptAt: dbNow }).where(eq(ciRuns.id, row.id));
}

/**
 * Whether the proxy's answer to `POST /v1/runs` is a runner refusing the
 * request for its `notify` field (a runner from before notices, behind a
 * proxy from before them). Reads the body only for a 400.
 */
export async function refusesNotify(res: Response): Promise<boolean> {
  if (res.status !== 400) return false;
  const text = await res
    .clone()
    .text()
    .catch(() => "");
  const refused = /unknown field `notify`/.test(text);
  if (refused) await res.body?.cancel();
  return refused;
}

/**
 * How long past its start a running run's `next_attempt_at` still stands
 * for the dispatcher's claim (`CLAIM_MS` from the claim), which it moves
 * to now once the run's check says "in progress".
 */
const ANNOUNCING_MS = 30_000;

/**
 * Whether the run's start has been announced on GitHub. Until the process
 * that dispatched it has posted its "in progress" check, a finished run is
 * not ended: that post would land after the result and leave the check
 * running for good. A run whose dispatcher died is announced once its
 * claim lapses.
 */
export function startAnnounced(
  row: Pick<CiRunRow, "nextAttemptAt">,
  now: number = Date.now(),
): boolean {
  const at = row.nextAttemptAt?.getTime();
  return at === undefined || at <= now + ANNOUNCING_MS;
}

/**
 * What a running run's check says. A retry says that every job runs again:
 * a check re-run from GitHub (one job's, or "Re-run failed checks") re-runs
 * its whole run, since a runner runs a commit's pipelines, never a job alone.
 */
export function runningSummary(
  row: Pick<CiRunRow, "fromFork" | "retryOfRunId" | "noTaskCache">,
): string {
  const running = row.fromFork ? "Running a fork's pull request, without secrets." : "Running.";
  if (row.retryOfRunId === null) return running;
  const cached = row.noTaskCache
    ? ""
    : " A `task-cache:` job whose inputs have not changed since it passed is replayed from the cache.";
  return `${running}\n\nA retry of an earlier run: every job runs again, whichever check was re-run.${cached}`;
}

/**
 * Whether a run that runs no pipeline is `skipped` (and left out of the run
 * list) rather than `passed`: a push or a pull request, which every commit
 * of a branch makes whatever its pipelines' `on:` says. A scheduled or
 * manual run was asked for by name, so it stays in the list.
 */
export function skipsWhenEmpty(row: Pick<CiRunRow, "event">): boolean {
  return row.event === "push" || row.event === "pull-request";
}

/** Why a run is `skipped`, in its event's words. */
export function skippedReason(row: Pick<CiRunRow, "event">): string {
  return `No pipeline runs on this ${row.event === "pull-request" ? "pull request" : "push"}.`;
}

/**
 * Ends a run with nothing to run as `skipped`. A push shows nothing on
 * GitHub, as a workflow that does not run shows nothing. A pull request gets
 * a `skipped` check, which a branch protection rule requiring it accepts, so
 * a pull request whose `paths:` leave out every pipeline can still merge. A
 * check the run already has (a runner that could not say beforehand, a
 * fork's approval) is closed as skipped either way.
 */
async function skipRun(
  row: CiRunRow,
  extra: Partial<typeof ciRuns.$inferInsert> = {},
  from?: CiRunStatus,
): Promise<boolean> {
  const reason = skippedReason(row);
  const skipped = await finish(
    row,
    "skipped",
    reason,
    { concurrency: [], access: [], jobs: [], ...extra },
    from,
  );
  if (!skipped) return false;
  if (row.terraformRunId) {
    // A workspace's run that runs nothing did not plan: its run says so.
    await upsertCheck(row, {
      status: "completed",
      conclusion: "failure",
      title: "Nothing ran",
      summary: "The runners found nothing to run for this workspace on this commit.",
    });
    return true;
  }
  if (row.event !== "pull-request" && row.checkRunId === null) return true;
  await upsertCheck(row, {
    status: "completed",
    conclusion: "skipped",
    title: reason.replace(/\.$/, ""),
    summary: reason.replace(/^No pipeline/, "No pipeline in `.infrawrench/ci`"),
  });
  return true;
}

/** Leaves a run for the gateway's `ci-cloud` pass, without counting an attempt. */
async function deferToGateway(
  row: CiRunRow,
  reason = "Waiting for the gateway to read what its jobs are lent.",
): Promise<void> {
  await db
    .update(ciRuns)
    .set({
      attempts: sql`greatest(${ciRuns.attempts} - 1, 0)`,
      nextAttemptAt: dbNow,
      statusReason: reason,
      updatedAt: new Date(),
    })
    .where(and(eq(ciRuns.id, row.id), eq(ciRuns.status, "queued")));
}

/** A job of the run names a connection, SSH key, resource, environment file or secret file to be lent. */
export function namesSomethingLent(access: readonly CiJobAccess[] | null): boolean {
  return (access ?? []).some(
    (j) =>
      (j.connections?.length ?? 0) > 0 ||
      (j.sshKeys?.length ?? 0) > 0 ||
      Object.keys(j.resources ?? {}).length > 0 ||
      (j.envFrom?.length ?? 0) > 0 ||
      j.envFile !== undefined ||
      (j.secretFiles?.length ?? 0) > 0,
  );
}

async function retryLater(row: CiRunRow, reason: string): Promise<void> {
  if (row.attempts >= MAX_ATTEMPTS) {
    await finish(row, "error", `Gave up after ${row.attempts} attempts. ${reason}`);
    await upsertCheck(row, {
      status: "completed",
      conclusion: "failure",
      title: "Could not start",
      summary: reason,
    });
    return;
  }
  // 15s, 30s, 60s ... capped at 5 minutes.
  const delay = Math.min(15_000 * 2 ** Math.max(0, row.attempts - 1), 5 * 60_000);
  await db
    .update(ciRuns)
    .set({
      statusReason: reason,
      nextAttemptAt: new Date(Date.now() + delay),
      updatedAt: new Date(),
    })
    .where(and(eq(ciRuns.id, row.id), eq(ciRuns.status, "queued")));
}

/**
 * What a job the runner's task cache stood in for says, in place of a
 * reason: it passed without running, because nothing it reads changed since
 * a run that passed. Carried in `reason` so every client that shows one
 * (the CI tab, the GitHub check) shows it, with no change to the job's shape.
 */
export const CACHED_REASON = "Cached: nothing it reads changed since a run that passed";

/**
 * A job's reason, with a sentence for the note commands in its output that
 * were not taken (malformed, too long, past the limit): the one place a
 * pipeline's author is told. Carried in `reason`, like {@link CACHED_REASON},
 * so every client that shows one shows it. A job without output (one the
 * task cache stood in for) is left exactly as it was.
 */
function withIgnoredNotes(
  reason: string | null,
  execution: { stdout?: string; stderr?: string } | null | undefined,
): string | null {
  const stdout = execution?.stdout ?? "";
  const stderr = execution?.stderr ?? "";
  if (!stdout.includes("::") && !stderr.includes("::")) return reason;
  const ignored = ciNotesIgnoredSummary(parseCiNotes({ stdout, stderr }).ignored);
  if (ignored === null) return reason;
  if (reason === null || reason === "") return `${ignored}.`;
  return `${reason}${/[.!?]$/.test(reason) ? "" : "."} ${ignored}.`;
}

/** The jobs of a finished run, with or without their output. */
export function jobsOf(run: ProxyRun, withOutput: true): CiJobOutput[];
export function jobsOf(run: ProxyRun, withOutput: false): CiJobSummary[];
export function jobsOf(run: ProxyRun, withOutput: boolean): Array<CiJobSummary | CiJobOutput> {
  const out: Array<CiJobSummary | CiJobOutput> = [];
  for (const pipeline of run.result?.pipelines ?? []) {
    if (pipeline.outcome === "invalid") {
      const summary: CiJobSummary = {
        pipeline: pipeline.file ?? "pipeline",
        id: pipeline.file ?? "pipeline",
        name: "Pipeline file",
        status: "error",
        reason: (pipeline.errors ?? []).join("; ") || "The pipeline file is not valid.",
        durationMs: null,
      };
      out.push(withOutput ? { ...summary, stdout: "", stderr: summary.reason ?? "" } : summary);
      continue;
    }
    if (pipeline.outcome === "cancelled") {
      const summary: CiJobSummary = {
        pipeline: pipeline.name ?? pipeline.file ?? "pipeline",
        id: pipeline.file ?? "pipeline",
        name: "Pipeline",
        status: "cancelled",
        reason: "Cancelled before it started.",
        durationMs: null,
      };
      out.push(withOutput ? { ...summary, stdout: "", stderr: "" } : summary);
      continue;
    }
    for (const job of pipeline.report?.jobs ?? []) {
      const status =
        job.status === "passed" ||
        job.status === "failed" ||
        job.status === "skipped" ||
        job.status === "cancelled"
          ? job.status
          : "error";
      const summary: CiJobSummary = {
        pipeline: pipeline.report?.pipeline ?? pipeline.name ?? "",
        id: job.id ?? "",
        name: job.name ?? job.id ?? "",
        status,
        reason: withIgnoredNotes(
          job.reason ?? job.message ?? (job.cached === true ? CACHED_REASON : null),
          job.execution,
        ),
        durationMs: typeof job.duration_ms === "number" ? job.duration_ms : null,
        ...(Array.isArray(job.needs) && job.needs.every((n) => typeof n === "string")
          ? { needs: job.needs }
          : {}),
        ...accessOf(job.access),
        ...cloudOf(job.cloud),
      };
      if (!withOutput) {
        out.push(summary);
        continue;
      }
      const downloads = (Array.isArray(job.downloads) ? job.downloads : [])
        .map(toDownload)
        .filter((d): d is CiDownload => d !== null);
      out.push({
        ...summary,
        stdout: job.execution?.stdout ?? "",
        stderr: job.execution?.stderr ?? "",
        ...(downloads.length > 0 ? { downloads } : {}),
      });
    }
  }
  return out;
}

function names(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  // `resources` may come as a map of name to outputs.
  if (typeof value === "object" && value !== null) return Object.keys(value);
  return [];
}

/** A job report's `access`, as the run page lists it (names only). */
export function accessOf(
  access: Record<string, unknown> | undefined,
): Pick<CiJobSummary, "access"> {
  if (!access) return {};
  const out: NonNullable<CiJobSummary["access"]> = {};
  const connections = names(access["connections"]);
  const sshKeys = names(access["ssh-keys"]);
  const resources = names(access["resources"]);
  const envFrom = names(access["env-from"]);
  if (connections.length > 0) out.connections = connections;
  if (sshKeys.length > 0) out.sshKeys = sshKeys;
  if (resources.length > 0) out.resources = resources;
  if (envFrom.length > 0) out.envFrom = envFrom;
  return Object.keys(out).length > 0 ? { access: out } : {};
}

/** A job report's `cloud`. */
export function cloudOf(cloud: Record<string, unknown> | undefined): Pick<CiJobSummary, "cloud"> {
  if (!cloud || typeof cloud["provider"] !== "string" || typeof cloud["kind"] !== "string")
    return {};
  const str = (k: string) => (typeof cloud[k] === "string" ? { [k]: cloud[k] as string } : {});
  return {
    cloud: {
      provider: cloud["provider"],
      kind: cloud["kind"],
      ...str("machine"),
      ...str("region"),
      ...str("executor"),
    },
  };
}

/** Failures first, then skips, so a summary cut to fit still shows them. */
const SUMMARY_ORDER: Record<CiJobSummary["status"], number> = {
  error: 0,
  failed: 0,
  cancelled: 1,
  skipped: 1,
  passed: 2,
};

export function checkSummary(jobs: CiJobSummary[]): string {
  if (jobs.length === 0) return "No pipeline ran for this event.";
  const mark = (s: string) =>
    s === "passed" ? "✅" : s === "skipped" ? "⏭️" : s === "cancelled" ? "⏹️" : "❌";
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");
  const rows = jobs
    .map((j, i) => ({ j, i }))
    .sort((a, b) => SUMMARY_ORDER[a.j.status] - SUMMARY_ORDER[b.j.status] || a.i - b.i)
    .map(({ j }) => {
      const reason = j.reason === CACHED_REASON ? "cached" : cell(j.reason ?? "").slice(0, 200);
      return `| ${mark(j.status)} | ${cell(j.pipeline)} | ${cell(j.name)} | ${reason} |`;
    });
  return ["| | Pipeline | Job | |", "|---|---|---|---|", ...rows].join("\n");
}

/**
 * What following a run came to:
 * - `running`: it is still going.
 * - `ended`: this call recorded its end and posted its checks.
 * - `settled`: nothing to do; it is not running here, or another caller
 *   recorded its end first.
 * - `announcing`: it has ended, but its start is not on GitHub yet
 *   (`startAnnounced`); try again in a moment.
 * - `unread`: the proxy could not be read; try again.
 */
export type SyncOutcome = "running" | "ended" | "settled" | "announcing" | "unread";

/**
 * Brings a running run up to date from the proxy. `jobChecks: false` skips
 * the job checks of a run that is still going (the pass follows a run more
 * often than it writes its jobs to GitHub); a finished run's are always
 * written. Ending it is a claim, so the poller and a runner's notice never
 * both post its checks.
 */
export async function syncRun(
  row: CiRunRow,
  opts: { jobChecks?: boolean } = {},
): Promise<SyncOutcome> {
  if (row.status !== "running" || !row.proxyRunId) return "settled";
  await resendCancels(row);
  let run: ProxyRun;
  try {
    run = await proxyJson<ProxyRun>(
      `/v1/runs/${encodeURIComponent(row.proxyRunId)}?owner=${encodeURIComponent(row.ownerKey)}`,
    );
  } catch (err) {
    const started = (row.startedAt ?? row.createdAt).getTime();
    // The last good read (recorded every few minutes), or the start.
    const seen = Math.max(started, row.updatedAt.getTime());
    const gone = err instanceof CiProxyError && err.status === 404;
    if (gone && row.cancelRequestedAt && Date.now() - started > GONE_AFTER_MS) {
      // Asked to stop, and gone: nothing is left to cancel.
      if (!(await finish(row, "cancelled", CANCELLED_BY_PERSON, {}, "running"))) return "settled";
      await abandonJobChecks(row, CANCELLED_BY_PERSON);
      await upsertCheck(row, cancelledCheck(CANCELLED_BY_PERSON));
      return "ended";
    }
    if (gone ? Date.now() - started > GONE_AFTER_MS : Date.now() - seen > LOST_AFTER_MS) {
      const reason = gone ? GONE_REASON : "The runner stopped reporting on this run.";
      if (!(await finish(row, "error", reason, {}, "running"))) return "settled";
      // Its jobs' checks would otherwise say "in progress" for good.
      await abandonJobChecks(row, reason);
      await upsertCheck(row, {
        status: "completed",
        conclusion: "failure",
        title: "Lost",
        summary: reason,
      });
      return "ended";
    }
    if (!gone) console.warn(`[ci] could not read run ${row.id}:`, err);
    return "unread";
  }
  if (run.state === "running") {
    if (Date.now() - row.updatedAt.getTime() > SEEN_EVERY_MS) {
      await db.update(ciRuns).set({ updatedAt: new Date() }).where(eq(ciRuns.id, row.id));
    }
    // Each job's own check, as it starts and finishes.
    if (run.progress && opts.jobChecks !== false) {
      await syncJobChecks(row, groupsFromProgress(run.progress));
    }
    return "running";
  }
  if (!startAnnounced(row)) return "announcing";
  if (run.state !== "finished") {
    // The runner reports this as `error`. It used to be read as a finished
    // run with no jobs, so a refused clone showed "No pipeline ran".
    const reason = run.error ?? "The runner could not run this commit.";
    if (!(await finish(row, "error", reason, {}, "running"))) return "settled";
    await upsertCheck(row, {
      status: "completed",
      conclusion: "failure",
      title: "Could not run",
      summary: reason,
    });
    return "ended";
  }
  const jobs = jobsOf(run, false);
  const passed = run.result?.passed === true;
  const failedCount = jobs.filter((j) => j.status === "failed" || j.status === "error").length;
  // A failure says more than the cancel that followed it.
  const cancelled =
    !passed &&
    failedCount === 0 &&
    (run.result?.cancelled === true || jobs.some((j) => j.status === "cancelled"));
  const cancelReason = cancelled ? cancelledReason(row) : null;
  if (passed && jobs.length === 0 && skipsWhenEmpty(row)) {
    // Ran, and nothing in it did: a runner that could not say beforehand.
    return (await skipRun(row, runUsage(run), "running")) ? "ended" : "settled";
  }
  const ended = await finish(
    row,
    passed ? "passed" : cancelled ? "cancelled" : "failed",
    cancelReason,
    { jobs, ...runUsage(run) },
    "running",
  );
  if (!ended) return "settled";
  // Before the commit says it passed: a must-fix a job printed holds the
  // merge its green status would otherwise let through.
  await landRunNotes(row, run);
  // The run's own check first: it is the one a branch protection rule
  // waits for, and each job check after it is a GitHub call of its own.
  await upsertCheck(row, finishedCheck(row, jobs, passed, failedCount, cancelReason));
  // Every job's check finished, including any no poll saw running, and
  // written whatever this row says was sent: another caller following the
  // run may have written older progress over a job's end since it was read.
  await syncJobChecks(row, groupsFromJobs(jobs, CACHED_REASON), { force: true });
  return "ended";
}

/** Why a runner's notice was not taken; the status is the answer it gets. */
export class CiNoticeError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 404 | 409 | 503,
  ) {
    super(message);
    this.name = "CiNoticeError";
  }
}

/**
 * A runner's notice that run `id` changed (`notify.ts`): follows the run now,
 * as the poller's pass would, job checks included. The token is checked
 * before anything is read. A `409` or `503` is what the runner tries again
 * on, for the notice of a run's end: the run is not recorded as started yet
 * (the dispatcher's answer from the proxy is still on its way), its start
 * is not on GitHub yet, or the proxy could not be read. Notices of one run
 * come one at a time, each after the last was answered.
 */
export async function acceptRunNotice(id: string, token: string): Promise<SyncOutcome> {
  if (!noticeTokenValid(id, token)) {
    throw new CiNoticeError("That is not this run's notice token.", 401);
  }
  const row = await load(id);
  if (!row) throw new CiNoticeError("No such run.", 404);
  if (row.status === "queued" || row.status === "pending") {
    throw new CiNoticeError("The run is not recorded as started yet; try again.", 409);
  }
  const outcome = await syncRun(row, { jobChecks: true });
  if (outcome === "announcing") {
    throw new CiNoticeError("The run's start is not on GitHub yet; try again.", 409);
  }
  if (outcome === "unread") throw new CiNoticeError("The CI proxy could not be read.", 503);
  return outcome;
}

/** What a finished run's own check says. */
function finishedCheck(
  row: CiRunRow,
  jobs: CiJobSummary[],
  passed: boolean,
  failedCount: number,
  cancelReason: string | null,
): CheckUpdate {
  if (cancelReason !== null) {
    return {
      ...cancelledCheck(cancelReason),
      summary: `${cancelReason}\n\n${checkSummary(jobs)}`,
    };
  }
  // No pipeline matched this event (a push to a branch when `on.push` only
  // names main): skipped, not a green pass for code nothing checked.
  if (passed && jobs.length === 0) {
    const what =
      row.event === "pull-request"
        ? "pull request"
        : row.event === "manual"
          ? "manual run"
          : "push";
    return {
      status: "completed",
      conclusion: "skipped",
      title: `No pipeline runs on this ${what}`,
      summary: `No pipeline in \`.infrawrench/ci\` runs on this ${what}.`,
    };
  }
  const cachedCount = jobs.filter((j) => j.reason === CACHED_REASON).length;
  return {
    status: "completed",
    conclusion: passed ? "success" : "failure",
    title: passed
      ? cachedCount > 0
        ? `${jobs.length} job(s) passed, ${cachedCount} from the task cache`
        : `${jobs.length} job(s) passed`
      : `${failedCount} of ${jobs.length} job(s) failed`,
    summary: checkSummary(jobs),
  };
}

/** Approves a fork's commit: it runs, without secrets. */
export async function approveRun(
  organizationId: string,
  id: string,
  userId: string,
): Promise<void> {
  await requireCiPlan(organizationId);
  const [row] = await db
    .update(ciRuns)
    .set({
      status: "queued",
      decidedByUserId: userId,
      decidedAt: new Date(),
      nextAttemptAt: dbNow,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(ciRuns.id, id),
        eq(ciRuns.organizationId, organizationId),
        eq(ciRuns.status, "awaiting_approval"),
      ),
    )
    .returning({ id: ciRuns.id });
  if (!row) throw new CiInputError("This run is not waiting for approval.", 409);
}

/** Rejects a fork's commit: it never runs. */
export async function rejectRun(organizationId: string, id: string, userId: string): Promise<void> {
  const [row] = await db
    .update(ciRuns)
    .set({
      status: "rejected",
      statusReason: "Rejected by a maintainer.",
      decidedByUserId: userId,
      decidedAt: new Date(),
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(ciRuns.id, id),
        eq(ciRuns.organizationId, organizationId),
        eq(ciRuns.status, "awaiting_approval"),
      ),
    )
    .returning();
  if (!row) throw new CiInputError("This run is not waiting for approval.", 409);
  await upsertCheck(row, {
    status: "completed",
    conclusion: "cancelled",
    title: "Not approved",
    summary: "A maintainer chose not to run CI for this commit from a fork.",
  });
}

/**
 * Cancels a run: one that has not started (queued, or waiting for its
 * concurrency group) ends at once; a running one is stopped by its runner,
 * and ends as cancelled when the next poll reads its report. Takes the
 * approval permission, as a retry does. A runner from before cancelling
 * answers 404, and the run is left to finish.
 */
export async function cancelRun(organizationId: string, id: string): Promise<CiRun> {
  const row = await loadOwned(organizationId, id);
  if (!CI_CANCELLABLE_STATUSES.includes(row.status)) {
    throw new CiInputError(
      row.status === "awaiting_approval"
        ? "This run is waiting for approval; reject it instead."
        : "Only a queued, waiting or running run can be cancelled.",
      409,
    );
  }
  const now = new Date();
  if (row.status !== "running") {
    const [cancelled] = await db
      .update(ciRuns)
      .set({
        status: "cancelled",
        statusReason: CANCELLED_BY_PERSON,
        cancelRequestedAt: now,
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(eq(ciRuns.id, row.id), inArray(ciRuns.status, ["queued", "pending"])))
      .returning();
    // It started in between: cancel it as a running one.
    if (!cancelled) return cancelRun(organizationId, id);
    await upsertCheck(cancelled, cancelledCheck(CANCELLED_BY_PERSON));
    return toWire(cancelled);
  }
  const [marked] = await db
    .update(ciRuns)
    .set({ cancelRequestedAt: now, updatedAt: now })
    .where(and(eq(ciRuns.id, row.id), eq(ciRuns.status, "running")))
    .returning();
  if (!marked) throw new CiInputError("The run has just finished.", 409);
  if (!marked.proxyRunId) return toWire(marked);
  let res: Response;
  try {
    res = await proxyFetch(`/v1/runs/${encodeURIComponent(marked.proxyRunId)}/cancel`, {
      method: "POST",
      body: "{}",
    });
  } catch {
    // The next poll sends it again.
    return toWire(marked);
  }
  await res.body?.cancel();
  if (res.status === 404) {
    await db
      .update(ciRuns)
      .set({ cancelRequestedAt: null, updatedAt: new Date() })
      .where(eq(ciRuns.id, row.id));
    throw new CiInputError(
      "The runner with this run cannot cancel it (it predates cancelling, or lost the run); it will finish on its own.",
      409,
    );
  }
  if (res.status < 500) {
    const [sent] = await db
      .update(ciRuns)
      .set({ cancelSentAt: new Date() })
      .where(eq(ciRuns.id, row.id))
      .returning();
    return toWire(sent ?? marked);
  }
  return toWire(marked);
}

/**
 * Why a run cannot be retried, or `null` when it can. Only a finished run
 * is: one waiting for approval is approved instead (a retry is never a way
 * around it), and a rejected one stays rejected.
 */
export function retryRefusal(
  row: Pick<CiRunRow, "status"> & Partial<Pick<CiRunRow, "dedupeKey">>,
): string | null {
  // The engine follows its own run by id: a retry would build what no
  // release reads (`hosting-runs.ts`).
  if (isHostingRun(row)) return HOSTING_RUN_RETRY_REFUSAL;
  if (CI_RETRYABLE_STATUSES.includes(row.status)) return null;
  switch (row.status) {
    case "awaiting_approval":
      return "This run is waiting for approval; approve it instead.";
    case "rejected":
      return "A rejected run cannot be retried.";
    default:
      return "This run has not finished yet.";
  }
}

/**
 * Starts a run again: a new run of the same repository, commit, branch and
 * event, linked to the one it retries, queued and dispatched like any other.
 * With `noTaskCache` every `task-cache:` job runs. A fork's run stays a
 * fork's (no secrets); its retry counts as approved by whoever asks, which
 * takes the same permission as approving it. Two retries of a run at once
 * are one: the second answers 409.
 */
export async function retryRun(
  organizationId: string,
  id: string,
  userId: string,
  opts: { noTaskCache: boolean },
): Promise<CiRun> {
  await requireCiPlan(organizationId);
  const original = await loadOwned(organizationId, id);
  const refusal = retryRefusal(original);
  if (refusal) throw new CiInputError(refusal, 409);
  const row = await insertRetry(original, {
    approvedByUserId: userId,
    noTaskCache: opts.noTaskCache,
    firstOnly: false,
  });
  if (!row) throw new CiInputError("This run is already being retried.", 409);
  return toWire(row);
}

/**
 * Inserts a retry of `original` (see `retryRun`), or returns `null` when
 * another got there first. `approvedByUserId` is the person who asked, who
 * holds `ci:approve`: a fork's retry counts as approved by them. With
 * `null` (a re-run asked for from GitHub, by someone Infrawrench cannot
 * vouch for) a fork's retry waits for approval like a new commit of it.
 * `firstOnly` makes it the run's first retry or nothing, so a request that
 * raced any other retry of the same run never starts a second.
 */
export async function insertRetry(
  original: CiRunRow,
  opts: { approvedByUserId: string | null; noTaskCache: boolean; firstOnly: boolean },
): Promise<CiRunRow | null> {
  const userId = opts.approvedByUserId;
  let count = 0;
  if (!opts.firstOnly) {
    const [counted] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(ciRuns)
      .where(eq(ciRuns.retryOfRunId, original.id));
    count = counted?.count ?? 0;
  }
  const waits = original.fromFork && userId === null;
  const now = new Date();
  const [row] = await db
    .insert(ciRuns)
    .values({
      id: crypto.randomUUID(),
      organizationId: original.organizationId,
      installationId: original.installationId,
      gitRepositoryId: original.gitRepositoryId,
      repoFullName: original.repoFullName,
      ownerKey: original.ownerKey,
      repoKey: original.repoKey,
      event: original.event,
      pipelineFile: original.pipelineFile,
      pipelineText: original.pipelineText,
      terraformRunId: original.terraformRunId,
      inputs: original.inputs,
      startedByUserId: original.event === "manual" ? userId || null : null,
      branch: original.branch,
      headRef: original.headRef,
      defaultBranch: original.defaultBranch,
      sha: original.sha,
      baseSha: original.baseSha,
      pullNumber: original.pullNumber,
      headRepoFullName: original.headRepoFullName,
      fromFork: original.fromFork,
      actorLogin: original.actorLogin,
      retryOfRunId: original.id,
      noTaskCache: opts.noTaskCache,
      status: waits ? "awaiting_approval" : "queued",
      // One retry per count: a second click racing the first conflicts.
      dedupeKey: `retry:${original.id}:${count + 1}`,
      ...(original.fromFork && !waits ? { decidedByUserId: userId || null, decidedAt: now } : {}),
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/** A Git branch name a manual run may be started on, or why it is not one. */
export function manualBranchRefusal(branch: string): string | null {
  const bad =
    branch.length === 0 ||
    branch.length > 255 ||
    /[\u0000-\u0020\u007f~^:?*[\\]/.test(branch) ||
    branch.includes("..") ||
    branch.includes("@{") ||
    branch.includes("//") ||
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.startsWith("refs/") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock") ||
    branch === "@";
  return bad ? `"${branch}" is not a branch name.` : null;
}

/** An input's problem in the API's words. */
export function inputProblemText(name: string, problem: CiInputProblem): string {
  switch (problem.kind) {
    case "required":
      return `${name} is required.`;
    case "unknown":
      return `The pipeline declares no input ${name}.`;
    case "boolean":
      return `${name} is true or false.`;
    case "number":
      return `${name} is a number.`;
    case "choice":
      return `${name} is one of ${problem.options.join(", ")}.`;
    case "too-long":
      return `${name} is over ${problem.maxBytes / 1024} KiB.`;
    case "nul":
      return `${name} contains a NUL character.`;
  }
}

/**
 * Starts an `on.manual` pipeline by hand: the file as the branch's head has
 * it, with the given inputs, queued and dispatched like any other run. The
 * pipeline must be one the default branch's last read lists with
 * `on.manual`, and the inputs are checked against that declaration here (the
 * runner checks them again against the branch's own file). The branch must
 * be one of the repository itself, never a fork's, which is why the run is
 * trusted like a push to it: the repository's secrets, and only what is lent
 * to that branch. Whoever may do this holds `ci:approve`, as for a retry.
 */
export async function startManualRun(
  organizationId: string,
  userId: string,
  actor: string | null,
  request: CiStartRun,
): Promise<CiRun> {
  await requireCiPlan(organizationId);
  const [found] = await runningCi(db.select({ schedule: ciSchedules }).from(ciSchedules).$dynamic())
    .where(
      and(
        stillRunsCi(),
        eq(ciSchedules.organizationId, organizationId),
        eq(ciSchedules.installationId, request.installationId),
        eq(ciSchedules.repoFullName, request.repoFullName),
      ),
    )
    .limit(1);
  if (!found) {
    throw new CiInputError(`No repository ${request.repoFullName} runs CI here.`, 404);
  }
  const repo = found.schedule;
  const pipeline = (repo.manual ?? []).find((p) => p.file === request.pipelineFile);
  if (!pipeline) {
    throw new CiInputError(
      `${repo.repoFullName} has no pipeline ${request.pipelineFile} with on.manual on ${repo.defaultBranch}.`,
      404,
    );
  }
  const branch = request.branch?.trim() || repo.defaultBranch;
  const refusal = manualBranchRefusal(branch);
  if (refusal) throw new CiInputError(refusal, 400);
  const given = request.inputs ?? {};
  const { problems } = checkCiInputs(pipeline.inputs, given);
  const names = Object.keys(problems);
  if (names.length > 0) {
    throw new CiInputError(
      names.map((name) => inputProblemText(name, problems[name]!)).join(" "),
      400,
    );
  }
  const [owner, name] = repo.repoFullName.split("/");
  let sha: string | null;
  if (isGitSource(repo)) {
    const { gitBranchHead } = await import("./git-forge.js");
    sha = await gitBranchHead(repo, branch).catch((err: unknown) => {
      console.warn(`[ci] could not read ${repo.repoFullName}'s branches:`, err);
      throw new CiInputError(`${repo.repoFullName} could not be read; try again.`, 409);
    });
  } else {
    sha = await getBranchHeadSha(repo.installationId, owner ?? "", name ?? "", branch);
  }
  if (!sha) throw new CiInputError(`${repo.repoFullName} has no branch ${branch}.`, 404);

  const id = crypto.randomUUID();
  const [row] = await db
    .insert(ciRuns)
    .values({
      id,
      organizationId,
      installationId: repo.installationId,
      gitRepositoryId: repo.gitRepositoryId,
      repoFullName: repo.repoFullName,
      ownerKey: sourceOwnerKey(repo),
      repoKey: repoKey(repo.repoFullName),
      event: "manual",
      pipelineFile: pipeline.file,
      // What was given, as text: the branch's own file fills in its defaults.
      inputs: Object.fromEntries(
        Object.entries(given).map(([key, value]) => [key, ciInputText(value)]),
      ),
      // Its own cache scope and lending opt-ins, as a push to it.
      branch,
      headRef: branch,
      defaultBranch: repo.defaultBranch,
      sha,
      actorLogin: actor,
      startedByUserId: userId || null,
      status: "queued",
      // Every start is a run of its own.
      dedupeKey: `manual:${id}`,
    })
    .returning();
  if (!row) throw new CiInputError("The run could not be recorded.", 409);
  return toWire(row);
}

async function loadOwned(organizationId: string, id: string): Promise<CiRunRow> {
  const [row] = await db
    .select()
    .from(ciRuns)
    .where(and(eq(ciRuns.id, id), eq(ciRuns.organizationId, organizationId)))
    .limit(1);
  if (!row) throw new CiInputError("No such run.", 404);
  return row;
}

/** Each run's newest retry, by the id of the run it retries. */
async function newestRetries(organizationId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: ciRuns.id, retryOfRunId: ciRuns.retryOfRunId })
    .from(ciRuns)
    .where(and(eq(ciRuns.organizationId, organizationId), inArray(ciRuns.retryOfRunId, ids)))
    .orderBy(ciRuns.createdAt);
  const out = new Map<string, string>();
  // Oldest first, so the newest wins.
  for (const r of rows) if (r.retryOfRunId) out.set(r.retryOfRunId, r.id);
  return out;
}

export function toWire(row: CiRunRow, retriedAsRunId: string | null = null): CiRun {
  // The pull request (GitHub) or the branch page (git.infrawrench.com), or
  // the commit, on the forge the repository is on.
  const sourceUrl =
    row.pullNumber === null
      ? commitUrl(row, row.sha)
      : isGitSource(row)
        ? gitBranchPageUrl(row.repoFullName, gitRunPageKey(row))
        : pullUrl(row, row.pullNumber);
  return {
    id: row.id,
    repoFullName: row.repoFullName,
    event: row.event,
    headRef: row.headRef,
    sha: row.sha,
    pullNumber: row.pullNumber,
    headRepoFullName: row.headRepoFullName,
    fromFork: row.fromFork,
    actorLogin: row.actorLogin,
    status: row.status,
    statusReason: row.statusReason,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    jobs: (row.jobs as CiJobSummary[] | null) ?? null,
    vcpuSeconds: row.vcpuSeconds,
    memoryGibSeconds: row.memoryGibSeconds,
    // Clients from before `sourceUrl` open this one, whatever the forge.
    githubUrl: sourceUrl,
    source: sourceKind(row),
    sourceUrl,
    retryOfRunId: row.retryOfRunId,
    retriedAsRunId,
    noTaskCache: row.noTaskCache,
    ...(row.pipelineFile !== null ? { pipelineFile: row.pipelineFile } : {}),
    ...(row.inputs !== null ? { inputs: row.inputs } : {}),
    ...(row.concurrency !== null
      ? {
          concurrencyGroups: [
            ...new Set(row.concurrency.flatMap((e) => (e.group === null ? [] : [e.group]))),
          ],
        }
      : {}),
    ...(row.cancelRequestedAt !== null && row.status === "running"
      ? { cancelRequested: true }
      : {}),
  };
}

/** Which runs {@link listRuns} answers, newest first. */
export interface CiRunFilter {
  limit: number;
  /** Only runs with this status; a hidden status (`skipped`) is listed only when asked for so. */
  status?: CiRunStatus;
  /** List the hidden statuses too, when no `status` is given (the tab's "Show" filter). */
  includeHidden?: boolean;
  /** `owner/name`, in any case. */
  repo?: string;
  /** The branch a run is for: a pull request's head branch, a push's branch. */
  branch?: string;
  event?: CiRun["event"];
  pullNumber?: number;
  /** Runs older than this run of the organization's (the last of the previous page). */
  beforeRunId?: string;
}

export async function listRuns(organizationId: string, opts: CiRunFilter): Promise<CiRun[]> {
  const rows = await db
    .select()
    .from(ciRuns)
    .where(
      and(
        eq(ciRuns.organizationId, organizationId),
        opts.status
          ? eq(ciRuns.status, opts.status)
          : opts.includeHidden
            ? undefined
            : notInArray(ciRuns.status, [...CI_HIDDEN_RUN_STATUSES]),
        opts.repo ? sql`lower(${ciRuns.repoFullName}) = ${opts.repo.toLowerCase()}` : undefined,
        opts.branch ? eq(ciRuns.headRef, opts.branch) : undefined,
        opts.event ? eq(ciRuns.event, opts.event) : undefined,
        opts.pullNumber !== undefined ? eq(ciRuns.pullNumber, opts.pullNumber) : undefined,
        // Compared in the database: its timestamps are finer than a `Date`.
        opts.beforeRunId
          ? sql`(${ciRuns.createdAt}, ${ciRuns.id}) < (select c.created_at, c.id from ci_runs c where c.id = ${opts.beforeRunId} and c.organization_id = ${organizationId})`
          : undefined,
      ),
    )
    .orderBy(desc(ciRuns.createdAt), desc(ciRuns.id))
    .limit(opts.limit);
  const retries = await newestRetries(
    organizationId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toWire(r, retries.get(r.id) ?? null));
}

/** A run and, once it has finished, each job's output from the runners. */
export async function getRun(organizationId: string, id: string): Promise<CiRunDetail> {
  const row = await loadOwned(organizationId, id);
  const retries = await newestRetries(organizationId, [row.id]);
  let jobs: CiJobOutput[] | null = null;
  if (row.proxyRunId && FINISHED_WITH_REPORT.includes(row.status)) {
    try {
      const run = await proxyJson<ProxyRun>(
        `/v1/runs/${encodeURIComponent(row.proxyRunId)}?owner=${encodeURIComponent(row.ownerKey)}`,
      );
      jobs = jobsOf(run, true);
    } catch (err) {
      console.warn(`[ci] could not read the output of run ${row.id}:`, err);
    }
  }
  const cloudJobs = await cloudJobsOfRun(organizationId, row.id);
  return {
    run: toWire(row, retries.get(row.id) ?? null),
    jobs,
    ...(cloudJobs.length > 0 ? { cloudJobs } : {}),
  };
}

/** A run's cloud jobs, for the run page (no secrets: the sealed claim is never read here). */
async function cloudJobsOfRun(organizationId: string, runId: string): Promise<CiCloudJob[]> {
  const rows = await db
    .select({ job: ciCloudJobs, accountName: accounts.displayName })
    .from(ciCloudJobs)
    .leftJoin(accounts, eq(accounts.id, ciCloudJobs.accountId))
    .where(and(eq(ciCloudJobs.organizationId, organizationId), eq(ciCloudJobs.runId, runId)))
    .orderBy(ciCloudJobs.claimedAt);
  return rows.map(({ job, accountName }) => ({
    jobId: job.jobId,
    jobName: job.jobName,
    pipeline: job.pipeline,
    accountId: job.accountId,
    accountName,
    pluginId: job.pluginId,
    kind: job.kind,
    machine: job.machine,
    region: job.region,
    state: job.state,
    outcome: job.outcome,
    reason: job.reason,
    label: job.handle?.label ?? null,
    claimedAt: job.claimedAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  }));
}

/**
 * A link to one file a job of a finished run kept with `downloads:`, signed
 * for the CI proxy to serve. The run must be the organization's; the file
 * must be in the run's report, as the runner wrote it.
 */
export async function getDownloadLink(
  organizationId: string,
  id: string,
  jobId: string,
  path: string,
): Promise<CiDownloadLink> {
  const [row] = await db
    .select()
    .from(ciRuns)
    .where(and(eq(ciRuns.id, id), eq(ciRuns.organizationId, organizationId)))
    .limit(1);
  if (!row) throw new CiInputError("No such run.", 404);
  if (!row.proxyRunId || !FINISHED_WITH_REPORT.includes(row.status)) {
    throw new CiInputError("The run has not finished.", 409);
  }
  const run = await proxyJson<ProxyRun>(
    `/v1/runs/${encodeURIComponent(row.proxyRunId)}?owner=${encodeURIComponent(row.ownerKey)}`,
  ).catch((err: unknown) => {
    throw err instanceof CiProxyError && err.status === 404
      ? new CiInputError("The runners no longer have this run's report.", 404)
      : err;
  });
  const download = (run.result?.pipelines ?? [])
    .flatMap((p) => p.report?.jobs ?? [])
    .filter((j) => j.id === jobId)
    .flatMap((j) => j.downloads ?? [])
    .find((d) => d.path === path);
  if (!download) throw new CiInputError("No such download in this run.", 404);
  // The proxy's id is `<runner>.<run>`; the files are under the runner's.
  const runnerRunId = run.result?.run_id ?? row.proxyRunId.slice(row.proxyRunId.indexOf(".") + 1);
  try {
    return downloadLink(row.ownerKey, row.repoKey, runnerRunId, download);
  } catch (err) {
    if (err instanceof DownloadLinkError) throw new CiInputError(err.message, err.status);
    throw err;
  }
}

/**
 * A running run's live log from the proxy (`/v1/runs/{id}/logs`): the
 * runner's events as Server-Sent Events, everything so far and then live,
 * passed through unread. `signal` is the client's: the stream lasts as long
 * as the run or the reader, not the proxy calls' usual 20 seconds.
 */
export async function openRunLogs(
  organizationId: string,
  id: string,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const [row] = await db
    .select()
    .from(ciRuns)
    .where(and(eq(ciRuns.id, id), eq(ciRuns.organizationId, organizationId)))
    .limit(1);
  if (!row) throw new CiInputError("No such run.", 404);
  if (row.status !== "running" || !row.proxyRunId) {
    throw new CiInputError("The run is not running; its jobs' output is in the run.", 409);
  }
  const res = await proxyFetch(
    `/v1/runs/${encodeURIComponent(row.proxyRunId)}/logs?owner=${encodeURIComponent(row.ownerKey)}`,
    { signal },
  );
  if (!res.ok || res.body === null) {
    // The runner can lose a run's log (a restart), or the run can end in
    // between: the finished run's report has the output.
    await res.body?.cancel().catch(() => {});
    throw new CiInputError(
      `The run's log is not available (the CI proxy answered ${res.status}).`,
      409,
    );
  }
  return res.body;
}

/** Rows the poller pass works on. */
export async function dueQueuedRunIds(limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: ciRuns.id })
    .from(ciRuns)
    .where(and(eq(ciRuns.status, "queued"), attemptDue()))
    .orderBy(ciRuns.nextAttemptAt)
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Whether any run is waiting or going: the one read an idle status pass
 * makes, so it can come round every second.
 */
export async function anyLiveRun(): Promise<boolean> {
  const [row] = await db
    .select({ id: ciRuns.id })
    .from(ciRuns)
    .where(inArray(ciRuns.status, ["pending", "queued", "running"]))
    .limit(1);
  return row !== undefined;
}

export async function runningRuns(limit: number): Promise<CiRunRow[]> {
  return db
    .select()
    .from(ciRuns)
    .where(eq(ciRuns.status, "running"))
    .orderBy(ciRuns.startedAt)
    .limit(limit);
}

/** Closes forks' runs nobody approved in time. */
export async function expireApprovals(): Promise<number> {
  const before = new Date(Date.now() - APPROVAL_EXPIRES_MS);
  const rows = await db
    .update(ciRuns)
    .set({
      status: "rejected",
      statusReason: "Nobody approved it within 14 days.",
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(ciRuns.status, "awaiting_approval"), lte(ciRuns.createdAt, before)))
    .returning({ id: ciRuns.id });
  return rows.length;
}
