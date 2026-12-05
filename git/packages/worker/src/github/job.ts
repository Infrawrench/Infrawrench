/**
 * A linked GitHub repository's run, as the jobs queue starts it
 * (`jobs/consumer.ts`): take the link, get a token of the forge's GitHub
 * App for that one repository, and bring each half into step in turn:
 * code (`code.ts`), then commit statuses, issues, comments and pull
 * requests (`threads.ts`).
 *
 * **Ordering** is a push mirror's (`mirror/job.ts`): only the holder of the
 * lease writes, it reads both sides after taking it and renews it before
 * every step that writes, and a message that finds the link held does
 * nothing, since the holder sees the raised generation when it ends.
 *
 * **What is logged**: the link's id and the kind of outcome. Never a token,
 * a ref, or anything GitHub said.
 */
import type {
  GitGithubConflict,
  GitGithubSyncResult,
  GitGithubSyncStep,
} from "@infrawrench/server-core/db/schema";
import type { Env } from "../env";
import { siteOrigin } from "../env";
import { getRepositoryById } from "../db/repositories";
import { gitPushRefusal } from "@infrawrench/server-core/git/quota";
import type { JobOutcome } from "../jobs/consumer";
import { listProtectedBranches, protectionFor } from "../db/policy";
import { GitHubError } from "../import/github";
import { basicAuthorization } from "../mirror/address";
import { repoClient } from "../repo/do/client";
import {
  type GithubAppConfig,
  type GithubAppDeps,
  forgetInstallationTokens,
  githubAppConfig,
  githubAppDeps,
  installationToken,
} from "./app";
import { userToken } from "./accounts";
import { type CodeSource, syncCode } from "./code";
import {
  type LinkRow,
  type LinkRunRecord,
  claimLink,
  finishLinkRun,
  recordLinkProgress,
  releaseLinkLease,
  renewLinkLease,
} from "./links";
import { type ThreadsDeps, syncThreads } from "./threads";

/** Progress is written at most this often within one step; a new step is written at once. */
const PROGRESS_EVERY_MS = 2_000;

/** A run stops starting steps after this long, inside a queue consumer's fifteen minutes. */
export const GITHUB_RUN_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 13 * 60 * 1000;
export const GITHUB_GIT_ORIGIN = "https://github.com";

export interface GithubSyncDeps {
  readonly config: GithubAppConfig | null;
  readonly app: GithubAppDeps;
  readonly source: (repositoryId: string) => CodeSource;
  /** Where Git reaches the GitHub repository. Tests point it at a host on this machine. */
  readonly gitUrl: (link: LinkRow) => string;
  /** The token the run acts with. Tests give a fixed one. */
  readonly token?: (link: LinkRow) => Promise<string>;
  readonly threads?: Partial<ThreadsDeps>;
  readonly runMs?: number;
}

const defaultDeps = (env: Env): GithubSyncDeps => ({
  config: githubAppConfig(env),
  app: githubAppDeps(),
  source: (repositoryId) => repoClient(env, repositoryId),
  gitUrl: (link) =>
    `${GITHUB_GIT_ORIGIN}/${encodeURIComponent(link.githubOwner)}/${encodeURIComponent(link.githubName)}.git`,
});

/** Why the app's token could not be had, as a sentence for the settings page. */
const tokenSentence = (error: unknown): string => {
  if (error instanceof GitHubError) {
    if (error.kind === "not_found" || error.kind === "forbidden" || error.kind === "unauthorized") {
      return "The forge's GitHub App cannot reach the repository: install it on the account again, or link again";
    }
    if (error.kind === "unavailable") return "GitHub could not be reached";
  }
  return "No token could be had from GitHub for the repository";
};

export const runGithubSyncJob = async (
  env: Env,
  linkId: string,
  overrides: Partial<GithubSyncDeps> = {},
): Promise<JobOutcome> => {
  const deps = { ...defaultDeps(env), ...overrides };
  const config = deps.config;
  if (config === null && !deps.token) return {};
  const leaseToken = crypto.randomUUID();
  const claimed = await claimLink(linkId, leaseToken);
  if (claimed === null) return {};
  const startedAt = deps.app.now();
  const deadline = startedAt + (deps.runMs ?? GITHUB_RUN_MS);
  const stillMine = () => renewLinkLease(claimed, leaseToken);

  // What the run has done so far, for Settings > GitHub while it runs.
  const startedIso = new Date(startedAt).toISOString();
  let lastStep: GitGithubSyncStep | null = null;
  let lastWritten = 0;
  const progress = async (
    step: GitGithubSyncStep,
    result: GitGithubSyncResult,
    force = false,
  ): Promise<void> => {
    const now = deps.app.now();
    if (!force && step === lastStep && now - lastWritten < PROGRESS_EVERY_MS) return;
    lastStep = step;
    lastWritten = now;
    // Progress is only shown: a failed write leaves the last one and the run carries on.
    await recordLinkProgress(linkId, leaseToken, { step, startedAt: startedIso, result }).catch(
      () => undefined,
    );
  };
  const empty = { pulled: 0, pushed: 0, conflicts: [], issues: 0, comments: 0, statuses: 0 };

  const finish = async (record: LinkRunRecord, kind: string): Promise<JobOutcome> => {
    const finished = await finishLinkRun(claimed, leaseToken, record);
    if (record.status === "error") console.warn(`[git] GitHub link ${linkId} failed: ${kind}`);
    return finished?.owed ? { again: 0 } : {};
  };

  let token: string;
  try {
    token = deps.token
      ? await deps.token(claimed)
      : await installationToken(config!, deps.app, claimed.installationId, claimed.githubRepoId);
  } catch (error) {
    return finish({ status: "error", error: tokenSentence(error), result: null }, "token");
  }

  let pulled = 0;
  let pushed = 0;
  let conflicts: readonly GitGithubConflict[] = [];
  let syncedRefs: Record<string, string> | undefined;
  let partial = false;

  const repository = await getRepositoryById(claimed.repositoryId);
  if (!repository) return (await releaseLinkLease(linkId, leaseToken)) ? {} : {};
  // Archived is read-only for everyone, GitHub included: nothing is written here or sent from here.
  if (repository.repository.archived) {
    return finish(
      {
        status: "error",
        error: "The repository is archived: unarchive it to keep it in step with GitHub",
        result: null,
      },
      "archived",
    );
  }

  if (claimed.syncCode) {
    await progress("code", empty, true);
    const rules = await listProtectedBranches(claimed.repositoryId);
    const quotaRefusal = await gitPushRefusal(repository.owner, repository.repository.visibility);
    const code = await syncCode(deps.source(claimed.repositoryId), {
      remote: {
        url: deps.gitUrl(claimed),
        authorization: basicAuthorization("x-access-token", token),
        fetch: (url, init) => deps.app.fetch(url, init),
        agent: "infrawrench-github-sync",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
      synced: claimed.syncedRefs,
      exclude: claimed.exclude,
      mayPull: (branch) =>
        claimed.githubMayUpdateProtected || protectionFor(rules, branch) === null,
      deadline,
      now: deps.app.now,
      stillMine,
      quotaRefusal,
    });
    pulled = code.pulled;
    pushed = code.pushed;
    conflicts = code.conflicts;
    if (code.synced !== null) syncedRefs = code.synced;
    if (code.status === "superseded") {
      return (await releaseLinkLease(linkId, leaseToken)) ? { again: 0 } : {};
    }
    if (code.status === "error") {
      // A refused token is dropped, so the next run asks for a new one.
      forgetInstallationTokens(claimed.installationId);
      return finish(
        {
          status: "error",
          error: code.error,
          result: { pulled, pushed, conflicts, issues: 0, comments: 0, statuses: 0 },
          ...(syncedRefs ? { syncedRefs } : {}),
        },
        "code",
      );
    }
    if (code.status === "partial") partial = true;
  }
  const codeResult = { pulled, pushed, conflicts };

  const threads = await syncThreads(claimed, {
    token,
    fetch: deps.app.fetch,
    now: deps.app.now,
    startedAt,
    deadline,
    stillMine,
    siteOrigin: siteOrigin(env),
    botLogin: config ? `${config.slug}[bot]` : null,
    userToken: (userId) => (config ? userToken(config, deps.app, userId) : Promise.resolve(null)),
    repositoryPath: `${repository.owner.slug}/${repository.repository.name}`,
    progress: (step, counts) => progress(step, { ...codeResult, ...counts }),
    ...deps.threads,
  });
  if (threads.status === "superseded") {
    return (await releaseLinkLease(linkId, leaseToken)) ? { again: 0 } : {};
  }
  const result = {
    pulled,
    pushed,
    conflicts,
    issues: threads.issues,
    comments: threads.comments,
    statuses: threads.statuses,
    skipped: threads.skipped,
  };
  const cursors = {
    ...(syncedRefs ? { syncedRefs } : {}),
    cursors: threads.cursors,
  };
  if (threads.status === "wait") {
    return finish(
      { status: "wait", error: null, result, waitUntil: threads.waitUntil!, ...cursors },
      "rate limit",
    );
  }
  if (threads.status === "error") {
    return finish({ status: "error", error: threads.error, result, ...cursors }, "threads");
  }
  return finish(
    {
      status: partial || threads.status === "partial" ? "partial" : "ok",
      error: null,
      result,
      ...cursors,
    },
    "sync",
  );
};
