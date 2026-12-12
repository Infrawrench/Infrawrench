/**
 * GitHub sync's settings: the viewer's GitHub connection (Settings >
 * GitHub) and a repository's link (repository Settings > GitHub). The
 * syncing itself is the jobs queue's (`github/job.ts`); a handler writes
 * the row and sends a message.
 *
 * **Who may link.** An administrator here whose connected GitHub account
 * administers the GitHub repository, reached through the installation of
 * the forge's GitHub App they name. Both are checked with the person's own
 * GitHub token when the link is made, so administering a repository here is
 * never enough to make the app write to a GitHub repository the person
 * could not change themselves.
 */
import { HttpApiBuilder } from "effect/http-api";
import { inArray } from "drizzle-orm";
import {
  GitApi,
  type GithubLink,
  type GithubRepositoryChoice,
  conflict,
  notFound,
  ok,
  unprocessable,
} from "@infrawrench/git-contract";
import { gitGithubLinks } from "@infrawrench/server-core/db/schema";
import { repoAccess } from "../../auth/repo-access";
import { db } from "../../db/client";
import { getRepository, toRepoForAccess } from "../../db/repositories";
import { enqueueJob } from "../../jobs/consumer";
import { patternProblem } from "../../mirror/refs";
import {
  type GithubAppConfig,
  githubAppConfig,
  githubAppDeps,
  installAppUrl,
  reachableRepositories,
} from "../../github/app";
import {
  beginGithubSignIn,
  disconnectGithubAccount,
  getGithubAccount,
  isConnected,
  safeReturnTo,
  userToken,
} from "../../github/accounts";
import { GITHUB_SETTINGS_PATH, githubRedirectUri } from "../../github/callback";
import {
  type LinkRow,
  createLink,
  deleteLink,
  getLink,
  requestLinkSync,
  updateLink,
} from "../../github/links";
import type { Cx, RepoCx } from "../context";
import { op, repoOp } from "../context";
import { iso, isoOrNull, peopleById } from "../views/repositories";

const NOT_SET_UP = "GitHub sync is not set up on this site";
const NOT_CONNECTED = "Connect your GitHub account first (Settings > GitHub)";

const configOf = (cx: Cx): GithubAppConfig => {
  const config = githubAppConfig(cx.env);
  if (config === null) throw unprocessable(NOT_SET_UP);
  return config;
};

const linkView = async (row: LinkRow): Promise<GithubLink> => {
  const person = await peopleById([row.createdByUserId]);
  const now = Date.now();
  const pending = row.enabled && row.pendingGeneration > row.syncedGeneration;
  const running = row.leaseUntil !== null && row.leaseUntil.getTime() > now;
  return {
    githubRepositoryId: row.githubRepoId,
    owner: row.githubOwner,
    name: row.githubName,
    url: `https://github.com/${encodeURIComponent(row.githubOwner)}/${encodeURIComponent(row.githubName)}`,
    syncCode: row.syncCode,
    syncIssues: row.syncIssues,
    syncPullRequests: row.syncPullRequests,
    syncStatuses: row.syncStatuses,
    githubMayUpdateProtected: row.githubMayUpdateProtected,
    exclude: row.exclude,
    enabled: row.enabled,
    pending,
    running,
    progress: running ? row.progress : null,
    lastStatus: row.lastStatus,
    lastError: row.lastStatus === "error" ? row.lastError : null,
    lastResult: row.lastResult,
    lastAttemptAt: isoOrNull(row.lastAttemptAt),
    lastSyncedAt: isoOrNull(row.lastSyncedAt),
    nextAttemptAt: pending && row.nextAttemptAt.getTime() > now ? iso(row.nextAttemptAt) : null,
    linkedBy: person(row.createdByUserId),
    createdAt: iso(row.createdAt),
  };
};

const patternsOf = (patterns: readonly string[]): string[] => {
  const tidy = [...new Set(patterns.map((pattern) => pattern.trim()).filter(Boolean))];
  for (const pattern of tidy) {
    const problem = patternProblem(pattern);
    if (problem !== null) throw unprocessable(`${problem}: ${pattern}`);
  }
  return tidy;
};

/** The person's GitHub token, or a 422 that says to connect. */
const tokenOf = async (cx: Cx, config: GithubAppConfig): Promise<string> => {
  const token = await userToken(config, githubAppDeps(), cx.userId!);
  if (token === null) throw unprocessable(NOT_CONNECTED);
  return token;
};

/** The repositories the person can link, or a 422 when GitHub refuses their token. */
const choicesOf = async (cx: Cx, config: GithubAppConfig): Promise<GithubRepositoryChoice[]> => {
  const token = await tokenOf(cx, config);
  let reachable;
  try {
    reachable = await reachableRepositories(githubAppDeps(), token);
  } catch {
    throw unprocessable("GitHub refused your connected account: connect it again");
  }
  const ids = reachable.flatMap((installation) =>
    installation.repositories.map((repository) => repository.id),
  );
  const linked = new Set(
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: gitGithubLinks.githubRepoId })
            .from(gitGithubLinks)
            .where(inArray(gitGithubLinks.githubRepoId, ids))
        ).map((row) => row.id),
  );
  return reachable.flatMap((installation) =>
    installation.repositories.map((repository) => ({
      installationId: installation.installationId,
      id: repository.id,
      owner: repository.owner.login,
      name: repository.name,
      private: repository.private === true,
      defaultBranch: repository.default_branch ?? null,
      admin: repository.permissions?.admin === true,
      linked: linked.has(repository.id),
    })),
  );
};

/** Sends the link's run. Without a queue the sweep takes it within two minutes. */
const send = (cx: RepoCx, linkId: string): void => {
  cx.background(enqueueJob(cx.env, { type: "github-sync", linkId }));
};

export const GithubAccountHandlers = HttpApiBuilder.group(GitApi, "githubAccount", (handlers) =>
  handlers
    .handle(
      "get",
      op(async (cx) => {
        const config = githubAppConfig(cx.env);
        const row = await getGithubAccount(cx.userId!);
        return {
          configured: config !== null,
          installUrl: config === null ? null : installAppUrl(config),
          account:
            row !== null && isConnected(row)
              ? { login: row.login ?? "", connectedAt: iso(row.connectedAt!) }
              : null,
        };
      }),
    )
    .handle(
      "connect",
      op(async (cx, { payload }) => {
        const config = configOf(cx);
        const authorizeUrl = await beginGithubSignIn(
          config,
          cx.userId!,
          githubRedirectUri(cx.env),
          safeReturnTo(payload.returnTo, GITHUB_SETTINGS_PATH),
        );
        return { authorizeUrl };
      }),
    )
    .handle(
      "disconnect",
      op(async (cx) => {
        await disconnectGithubAccount(cx.userId!);
        return ok;
      }),
    )
    .handle(
      "repositories",
      op(async (cx) => ({ repositories: await choicesOf(cx, configOf(cx)) })),
    )
    .handle(
      "bulkLink",
      op(async (cx, { payload }) => {
        const config = configOf(cx);
        const choices = await choicesOf(cx, config);
        const choiceByKey = new Map(
          choices.map((choice) => [`${choice.installationId}:${choice.id}`, choice]),
        );

        const linked: string[] = [];
        const alreadyLinked: string[] = [];
        const skipped: Array<{ repo: string; reason: string }> = [];

        for (const item of payload.links) {
          const choice = choiceByKey.get(`${item.installationId}:${item.githubRepositoryId}`);
          if (!choice) {
            skipped.push({
              repo: item.repo,
              reason: "GitHub repository not reachable through the GitHub App",
            });
            continue;
          }
          if (!choice.admin) {
            skipped.push({
              repo: item.repo,
              reason: "Admin access on the GitHub repository is required",
            });
            continue;
          }
          const found = await getRepository(payload.namespace, item.repo);
          if (!found) {
            skipped.push({ repo: item.repo, reason: "Repository not found on Ombud" });
            continue;
          }
          const access = await repoAccess(cx.principal, toRepoForAccess(found));
          if (access !== "admin") {
            skipped.push({
              repo: item.repo,
              reason: "Admin access on the Ombud repository is required",
            });
            continue;
          }
          const row = await createLink(found.repository.id, {
            installationId: choice.installationId,
            githubRepoId: choice.id,
            githubOwner: choice.owner,
            githubName: choice.name,
            syncCode: payload.syncCode ?? true,
            syncIssues: payload.syncIssues ?? true,
            syncPullRequests: payload.syncPullRequests ?? true,
            syncStatuses: payload.syncStatuses ?? true,
            githubMayUpdateProtected: false,
            exclude: [],
            createdByUserId: cx.userId,
          });
          if (row === "exists") {
            alreadyLinked.push(found.repository.name);
            continue;
          }
          cx.background(enqueueJob(cx.env, { type: "github-sync", linkId: row.id }));
          linked.push(found.repository.name);
        }

        return { linked, alreadyLinked, skipped };
      }),
    ),
);

export const GithubLinkHandlers = HttpApiBuilder.group(GitApi, "githubLink", (handlers) =>
  handlers
    .handle(
      "get",
      repoOp(async (cx) => {
        const row = await getLink(cx.repo.repository.id);
        return {
          configured: githubAppConfig(cx.env) !== null,
          link: row === null ? null : await linkView(row),
        };
      }),
    )
    .handle(
      "create",
      repoOp(async (cx, { payload }) => {
        const config = configOf(cx);
        const choice = (await choicesOf(cx, config)).find(
          (candidate) =>
            candidate.installationId === payload.installationId &&
            candidate.id === payload.githubRepositoryId,
        );
        if (!choice) {
          throw unprocessable(
            "Your GitHub account cannot reach that repository through the forge's GitHub App",
          );
        }
        if (!choice.admin) {
          throw unprocessable("Linking needs you to administer the repository on GitHub");
        }
        const row = await createLink(cx.repo.repository.id, {
          installationId: choice.installationId,
          githubRepoId: choice.id,
          githubOwner: choice.owner,
          githubName: choice.name,
          syncCode: payload.syncCode ?? true,
          syncIssues: payload.syncIssues ?? true,
          syncPullRequests: payload.syncPullRequests ?? true,
          syncStatuses: payload.syncStatuses ?? true,
          githubMayUpdateProtected: payload.githubMayUpdateProtected ?? false,
          exclude: patternsOf(payload.exclude ?? []),
          createdByUserId: cx.userId,
        });
        if (row === "exists") {
          throw conflict(
            "This repository, or that GitHub repository, is linked already: unlink it first",
          );
        }
        send(cx, row.id);
        return linkView(row);
      }),
    )
    .handle(
      "update",
      repoOp(async (cx, { payload }) => {
        const row = await updateLink(cx.repo.repository.id, {
          ...(payload.syncCode !== undefined ? { syncCode: payload.syncCode } : {}),
          ...(payload.syncIssues !== undefined ? { syncIssues: payload.syncIssues } : {}),
          ...(payload.syncPullRequests !== undefined
            ? { syncPullRequests: payload.syncPullRequests }
            : {}),
          ...(payload.syncStatuses !== undefined ? { syncStatuses: payload.syncStatuses } : {}),
          ...(payload.githubMayUpdateProtected !== undefined
            ? { githubMayUpdateProtected: payload.githubMayUpdateProtected }
            : {}),
          ...(payload.exclude !== undefined ? { exclude: patternsOf(payload.exclude) } : {}),
          ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {}),
        });
        if (!row) throw notFound("This repository is not linked to GitHub");
        send(cx, row.id);
        return linkView(row);
      }),
    )
    .handle(
      "delete",
      repoOp(async (cx) => {
        if (!(await deleteLink(cx.repo.repository.id))) {
          throw notFound("This repository is not linked to GitHub");
        }
        return ok;
      }),
    )
    .handle(
      "sync",
      repoOp(async (cx) => {
        const row = await requestLinkSync(cx.repo.repository.id);
        if (!row) throw notFound("This repository is not linked to GitHub");
        send(cx, row.id);
        return linkView(row);
      }),
    ),
);
