/**
 * git.infrawrench.com's GitHub sync (worker `github/`): a repository here
 * linked to one on GitHub through the forge's own GitHub App, kept in step
 * both ways. Branches and tags, issues and their comments, commit statuses,
 * and GitHub's pull requests as branch pages.
 *
 * Everything here is state, not events: a run reads both sides, compares
 * them with what they last agreed on (`syncedRefs`, `syncedDigest`) and
 * moves whichever side changed. A webhook only says a run is owed, so a
 * lost delivery costs a delay, never a difference.
 *
 * Lives in its own module and is re-exported from `schema.ts`, the
 * satellite-schema convention.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "./core-schema.js";
import { gitComments, gitIssues, gitRepositories } from "./git-schema.js";

export type GitGithubSyncStatus = "ok" | "error";

/** A ref both sides moved differently since they last agreed, left alone on both. */
export interface GitGithubConflict {
  readonly ref: string;
  /** Why it was left alone, in words. */
  readonly reason: string;
}

/**
 * Where each listing a link's runs read got to (ISO 8601): changes at or
 * after it were not read yet. One a listing, so one that never reaches its
 * end (a first sync of a large repository) still moves on while the others
 * wait their turn. Absent: GitHub's from the start, ours from `linkedAt`.
 */
export interface GitGithubCursors {
  readonly githubThreads?: string;
  readonly githubComments?: string;
  readonly localThreads?: string;
  readonly localComments?: string;
  readonly localStatuses?: string;
}

/** What the last run of a link did, as Settings > GitHub shows it. */
export interface GitGithubSyncResult {
  /** Refs moved here from GitHub. */
  readonly pulled: number;
  /** Refs moved on GitHub from here. */
  readonly pushed: number;
  /** Refs left alone because both sides moved them, or a rule here stopped it. At most fifty. */
  readonly conflicts: readonly GitGithubConflict[];
  /** Issues and pull requests written on either side. */
  readonly issues: number;
  /** Comments written on either side. */
  readonly comments: number;
  /** Commit statuses sent to GitHub. */
  readonly statuses: number;
  /** Issues, comments and statuses GitHub refused one by one (gone there, too long, not allowed), left as they are. */
  readonly skipped?: number;
}

/**
 * Where a run is: `code` is the branches and tags; the others are the
 * listings of `GitGithubCursors`, GitHub's issues and pull requests, then
 * GitHub's comments, then this repository's threads, comments and statuses.
 */
export type GitGithubSyncStep = "code" | keyof GitGithubCursors;

/** What a run under way has done so far, as Settings > GitHub shows it while it runs. */
export interface GitGithubSyncProgress {
  readonly step: GitGithubSyncStep;
  /** When the run started (ISO 8601). */
  readonly startedAt: string;
  /** What it has done so far, counted as `lastResult` counts. */
  readonly result: GitGithubSyncResult;
}

/**
 * A person's GitHub account, connected through the forge's GitHub App
 * (its user authorization, OAuth). It is what lists the repositories a link
 * may be made to, what writes their issues and comments on GitHub as them,
 * and what makes GitHub's activity by them theirs here.
 *
 * The access and refresh tokens are one JSON object sealed with server-core's
 * `encrypt` under `ENCRYPTION_MASTER_KEY`, bound to the row
 * (`gitGithubAccount:<userId>:credentials`). A sign-in in progress has a
 * `state` and nothing else.
 */
export const gitGithubAccounts = pgTable(
  "git_github_accounts",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** GitHub's numeric id for the account: what stays the same through a rename. Null until connected. */
    githubUserId: bigint("github_user_id", { mode: "number" }),
    login: text("login"),
    credentialsCiphertext: text("credentials_ciphertext"),
    credentialsIv: text("credentials_iv"),
    /** When the access token stops working; the refresh token renews it. Null for a token that does not expire. */
    tokenExpiresAt: timestamp("token_expires_at"),
    /** The `state` of a sign-in in progress, when it stops being accepted, and where it returns to. */
    oauthState: text("oauth_state"),
    oauthStateExpiresAt: timestamp("oauth_state_expires_at"),
    returnTo: text("return_to"),
    connectedAt: timestamp("connected_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    githubUserIdx: uniqueIndex("git_github_accounts_github_user_idx")
      .on(t.githubUserId)
      .where(sql`${t.githubUserId} is not null`),
    stateIdx: uniqueIndex("git_github_accounts_state_idx")
      .on(t.oauthState)
      .where(sql`${t.oauthState} is not null`),
  }),
);

/**
 * A repository here linked to a repository on GitHub. One link a
 * repository, and one a GitHub repository.
 *
 * Runs are ordered the way a push mirror's are (`git_push_mirrors`): a
 * push here, a webhook from GitHub, **Sync now** and the hourly check each
 * raise `pendingGeneration`; one run at a time holds the lease; a run that
 * finishes moves `syncedGeneration` to the value it started from.
 */
export const gitGithubLinks = pgTable(
  "git_github_links",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /** The installation of the forge's GitHub App that reaches the repository. */
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    /** GitHub's numeric id for the repository: webhooks name it, and it survives a rename. */
    githubRepoId: bigint("github_repo_id", { mode: "number" }).notNull(),
    /** `owner` and `name` as GitHub has them now, kept current from webhooks and each run. */
    githubOwner: text("github_owner").notNull(),
    githubName: text("github_name").notNull(),
    /** What is kept in step. */
    syncCode: boolean("sync_code").notNull().default(true),
    syncIssues: boolean("sync_issues").notNull().default(true),
    syncPullRequests: boolean("sync_pull_requests").notNull().default(true),
    syncStatuses: boolean("sync_statuses").notNull().default(true),
    /** Whether a change made on GitHub may move a branch that is protected here. */
    githubMayUpdateProtected: boolean("github_may_update_protected").notNull().default(false),
    /** Ref patterns left alone on both sides, as a push mirror's (`*` within a segment, `**` across). */
    exclude: jsonb("exclude").$type<string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    /** Branches and tags as both sides last had them: the base each side's changes are measured from. */
    syncedRefs: jsonb("synced_refs").$type<Record<string, string>>().notNull().default({}),
    /** Where each of GitHub's and this repository's listings got to. */
    cursors: jsonb("cursors").$type<GitGithubCursors>().notNull().default({}),
    /** Issues and branch pages opened here after this are opened on GitHub too; older ones stay here. */
    linkedAt: timestamp("linked_at").notNull().defaultNow(),
    pendingGeneration: bigint("pending_generation", { mode: "number" }).notNull().default(1),
    syncedGeneration: bigint("synced_generation", { mode: "number" }).notNull().default(0),
    leaseToken: text("lease_token"),
    leaseUntil: timestamp("lease_until"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
    lastStatus: text("last_status").$type<GitGithubSyncStatus>(),
    /** Why the last run failed, in words with no token in them. */
    lastError: text("last_error"),
    lastResult: jsonb("last_result").$type<GitGithubSyncResult>(),
    lastAttemptAt: timestamp("last_attempt_at"),
    lastSyncedAt: timestamp("last_synced_at"),
    /** The run under way, written as it goes and cleared when it ends. Null when none is. */
    progress: jsonb("progress").$type<GitGithubSyncProgress>(),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    repositoryIdx: uniqueIndex("git_github_links_repository_idx").on(t.repositoryId),
    githubRepoIdx: uniqueIndex("git_github_links_github_repo_idx").on(t.githubRepoId),
    installationIdx: index("git_github_links_installation_idx").on(t.installationId),
    dueIdx: index("git_github_links_due_idx").on(t.enabled, t.nextAttemptAt),
  }),
);

/**
 * An issue or a branch page here and the issue or pull request it is on
 * GitHub. Keyed by GitHub's number, which issues and pull requests share
 * there. `syncedDigest` is the thread as both sides last agreed on it
 * (title, body, state, labels), so a run can tell which side changed.
 *
 * `issueId` is set null when the thread here is deleted: GitHub's keeps
 * existing, and the row stays so the next run does not bring it back.
 */
export const gitGithubIssueLinks = pgTable(
  "git_github_issue_links",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => gitGithubLinks.id, { onDelete: "cascade" }),
    githubNumber: integer("github_number").notNull(),
    issueId: text("issue_id").references(() => gitIssues.id, { onDelete: "set null" }),
    isPullRequest: boolean("is_pull_request").notNull().default(false),
    syncedDigest: text("synced_digest").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.linkId, t.githubNumber] }),
    issueIdx: uniqueIndex("git_github_issue_links_issue_idx")
      .on(t.issueId)
      .where(sql`${t.issueId} is not null`),
  }),
);

/**
 * A comment here and the comment it is on GitHub. `commentId` is set null
 * when the comment here is deleted, and the next run deletes GitHub's.
 */
export const gitGithubCommentLinks = pgTable(
  "git_github_comment_links",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => gitGithubLinks.id, { onDelete: "cascade" }),
    githubCommentId: bigint("github_comment_id", { mode: "number" }).notNull(),
    commentId: text("comment_id").references(() => gitComments.id, { onDelete: "set null" }),
    githubNumber: integer("github_number").notNull(),
    syncedDigest: text("synced_digest").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.linkId, t.githubCommentId] }),
    commentIdx: uniqueIndex("git_github_comment_links_comment_idx")
      .on(t.commentId)
      .where(sql`${t.commentId} is not null`),
    deletedIdx: index("git_github_comment_links_deleted_idx")
      .on(t.linkId)
      .where(sql`${t.commentId} is null`),
  }),
);
