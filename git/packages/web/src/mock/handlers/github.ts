/**
 * GitHub sync in the mock: a connected account (connecting goes nowhere but
 * back to the page), a few repositories to pick, and a link that is shown
 * syncing on the next read and in sync on the one after.
 */
import type {
  GithubConnection,
  GithubLink,
  GithubRepositoryChoice,
} from "@infrawrench/git-contract";
import { conflict, defineMockHandlers, notFound, unprocessable, type Mutable } from "../define";
import { findRepository, requireUser, type RepositoryRecord } from "../db";
import { daysAgo } from "../settings-data";

type LinkRecord = Mutable<GithubLink>;

const INSTALL_URL = "https://github.com/apps/infrawrench-git/installations/new";

let account: Mutable<GithubConnection>["account"] = {
  login: "mara-example",
  connectedAt: daysAgo(12),
};

const choices: GithubRepositoryChoice[] = [
  {
    installationId: 1,
    id: 101,
    owner: "acme-example",
    name: "infra",
    private: true,
    defaultBranch: "main",
    admin: true,
    linked: false,
  },
  {
    installationId: 1,
    id: 102,
    owner: "acme-example",
    name: "website",
    private: false,
    defaultBranch: "main",
    admin: true,
    linked: false,
  },
  {
    installationId: 1,
    id: 103,
    owner: "acme-example",
    name: "api-server",
    private: true,
    defaultBranch: "main",
    admin: true,
    linked: false,
  },
  {
    installationId: 1,
    id: 104,
    owner: "acme-example",
    name: "web-app",
    private: true,
    defaultBranch: "main",
    admin: true,
    linked: false,
  },
  {
    installationId: 1,
    id: 105,
    owner: "acme-example",
    name: "docs",
    private: false,
    defaultBranch: "main",
    admin: true,
    linked: false,
  },
  {
    installationId: 2,
    id: 201,
    owner: "mara-example",
    name: "dotfiles",
    private: false,
    defaultBranch: "main",
    admin: false,
    linked: false,
  },
];

const links = new Map<string, LinkRecord>();

const linkOf = (repo: RepositoryRecord): LinkRecord | null => links.get(repo.id) ?? null;

/** What the next read shows for a link that is owed a run. */
const advance = (link: LinkRecord): void => {
  if (!link.enabled) return;
  const now = new Date().toISOString();
  if (link.running) {
    link.running = false;
    link.progress = null;
    link.pending = false;
    link.lastStatus = "ok";
    link.lastError = null;
    link.lastSyncedAt = now;
    link.lastResult ??= {
      pulled: 2,
      pushed: 1,
      conflicts: [],
      issues: 14,
      comments: 31,
      statuses: 3,
    };
  } else if (link.pending) {
    link.running = true;
    link.lastAttemptAt = now;
    link.progress = {
      step: "githubThreads",
      startedAt: now,
      result: { pulled: 2, pushed: 1, conflicts: [], issues: 6, comments: 12, statuses: 0 },
    };
  }
};

export default defineMockHandlers({
  githubAccount: {
    get: () => ({ configured: true, installUrl: INSTALL_URL, account }),
    connect: ({ payload }) => {
      requireUser();
      account = { login: "mara-example", connectedAt: new Date().toISOString() };
      return { authorizeUrl: payload.returnTo ?? "/settings/github" };
    },
    disconnect: () => {
      account = null;
      return { ok: true as const };
    },
    repositories: () => {
      if (account === null) throw unprocessable("Connect your GitHub account first");
      const linked = new Set([...links.values()].map((link) => link.githubRepositoryId));
      return {
        repositories: choices.map((choice) => ({ ...choice, linked: linked.has(choice.id) })),
      };
    },
    bulkLink: ({ payload }) => {
      const by = requireUser();
      if (account === null) throw unprocessable("Connect your GitHub account first");
      const linked: string[] = [];
      const alreadyLinked: string[] = [];
      const skipped: Array<{ repo: string; reason: string }> = [];
      for (const item of payload.links) {
        const choice = choices.find(
          (c) => c.installationId === item.installationId && c.id === item.githubRepositoryId,
        );
        if (!choice || !choice.admin) {
          skipped.push({ repo: item.repo, reason: "Admin access on GitHub is required" });
          continue;
        }
        let repo: RepositoryRecord;
        try {
          repo = findRepository(payload.namespace, item.repo);
        } catch {
          skipped.push({ repo: item.repo, reason: "Repository not found on Ombud" });
          continue;
        }
        if (links.has(repo.id)) {
          alreadyLinked.push(repo.name);
          continue;
        }
        links.set(repo.id, {
          githubRepositoryId: choice.id,
          owner: choice.owner,
          name: choice.name,
          url: `https://github.com/${choice.owner}/${choice.name}`,
          syncCode: payload.syncCode ?? true,
          syncIssues: payload.syncIssues ?? true,
          syncPullRequests: payload.syncPullRequests ?? true,
          syncStatuses: payload.syncStatuses ?? true,
          githubMayUpdateProtected: false,
          exclude: [],
          enabled: true,
          pending: true,
          running: false,
          progress: null,
          lastStatus: null,
          lastError: null,
          lastResult: null,
          lastAttemptAt: null,
          lastSyncedAt: null,
          nextAttemptAt: null,
          linkedBy: by,
          createdAt: new Date().toISOString(),
        });
        linked.push(repo.name);
      }
      return { linked, alreadyLinked, skipped };
    },
  },
  githubLink: {
    get: ({ params }) => {
      const link = linkOf(findRepository(params.owner, params.repo));
      const answer = link === null ? null : structuredClone(link);
      if (link) advance(link);
      return { configured: true, link: answer };
    },
    create: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const by = requireUser();
      const choice = choices.find(
        (candidate) =>
          candidate.installationId === payload.installationId &&
          candidate.id === payload.githubRepositoryId,
      );
      if (!choice) throw unprocessable("Your GitHub account cannot reach that repository");
      if (!choice.admin)
        throw unprocessable("Linking needs you to administer the repository on GitHub");
      if (
        linkOf(repo) ||
        [...links.values()].some((link) => link.githubRepositoryId === choice.id)
      ) {
        throw conflict("This repository, or that GitHub repository, is linked already");
      }
      const created: LinkRecord = {
        githubRepositoryId: choice.id,
        owner: choice.owner,
        name: choice.name,
        url: `https://github.com/${choice.owner}/${choice.name}`,
        syncCode: payload.syncCode ?? true,
        syncIssues: payload.syncIssues ?? true,
        syncPullRequests: payload.syncPullRequests ?? true,
        syncStatuses: payload.syncStatuses ?? true,
        githubMayUpdateProtected: payload.githubMayUpdateProtected ?? false,
        exclude: [...(payload.exclude ?? [])],
        enabled: true,
        pending: true,
        running: false,
        progress: null,
        lastStatus: null,
        lastError: null,
        lastResult: null,
        lastAttemptAt: null,
        lastSyncedAt: null,
        nextAttemptAt: null,
        linkedBy: by,
        createdAt: new Date().toISOString(),
      };
      links.set(repo.id, created);
      return created;
    },
    update: ({ params, payload }) => {
      const link = linkOf(findRepository(params.owner, params.repo));
      if (!link) throw notFound("This repository is not linked to GitHub");
      Object.assign(link, {
        ...payload,
        ...(payload.exclude ? { exclude: [...payload.exclude] } : {}),
      });
      link.pending = link.enabled;
      return link;
    },
    delete: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      if (!links.delete(repo.id)) throw notFound("This repository is not linked to GitHub");
      return { ok: true as const };
    },
    sync: ({ params }) => {
      const link = linkOf(findRepository(params.owner, params.repo));
      if (!link) throw notFound("This repository is not linked to GitHub");
      link.pending = link.enabled;
      return link;
    },
  },
});
