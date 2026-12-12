/**
 * GitHub sync: a person's GitHub account, connected through the forge's
 * GitHub App, and a repository's link to a repository on GitHub, kept in
 * step both ways.
 */
import { Schema } from "effect";
import { IsoDateTime } from "./common";
import { UserRef } from "./people";

export const GITHUB_LINK_LIMITS = {
  maxExcludePatterns: 50,
  maxPatternLength: 200,
} as const;

const ExcludePatterns = Schema.Array(
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(GITHUB_LINK_LIMITS.maxPatternLength),
  ),
)
  .check(Schema.isMaxLength(GITHUB_LINK_LIMITS.maxExcludePatterns))
  .annotate({
    description:
      "Branches and tags left alone on both sides. `*` matches within a path segment and `**` across segments; a pattern that starts with `refs/` is matched against the whole ref name, any other against the short name of a branch or a tag.",
  });

/** The issue or pull request a thread here is on a linked GitHub repository. */
export const GithubCounterpart = Schema.Struct({
  number: Schema.Finite,
  url: Schema.String,
}).annotate({ identifier: "GithubCounterpart" });
export type GithubCounterpart = typeof GithubCounterpart.Type;

export const GithubAccount = Schema.Struct({
  login: Schema.String,
  connectedAt: IsoDateTime,
}).annotate({ identifier: "GithubAccount" });
export type GithubAccount = typeof GithubAccount.Type;

export const GithubConnection = Schema.Struct({
  configured: Schema.Boolean.annotate({
    description:
      "Whether this site has a GitHub App to connect through. False: nothing else here works.",
  }),
  installUrl: Schema.NullOr(Schema.String).annotate({
    description: "Where to install the app on a GitHub account, or give it more repositories.",
  }),
  account: Schema.NullOr(GithubAccount),
}).annotate({ identifier: "GithubConnection" });
export type GithubConnection = typeof GithubConnection.Type;

export const GithubRepositoryChoice = Schema.Struct({
  installationId: Schema.Finite,
  id: Schema.Finite,
  owner: Schema.String,
  name: Schema.String,
  private: Schema.Boolean,
  defaultBranch: Schema.NullOr(Schema.String),
  admin: Schema.Boolean.annotate({
    description: "Whether the person administers it on GitHub, which linking it needs.",
  }),
  linked: Schema.Boolean.annotate({
    description:
      "Whether a repository here is linked to it already: it can be linked to one at a time.",
  }),
}).annotate({ identifier: "GithubRepositoryChoice" });
export type GithubRepositoryChoice = typeof GithubRepositoryChoice.Type;

export const GithubSyncStatus = Schema.Literals(["ok", "error"]).annotate({
  identifier: "GithubSyncStatus",
});

export const GithubSyncResult = Schema.Struct({
  pulled: Schema.Finite.annotate({ description: "Branches and tags moved here from GitHub." }),
  pushed: Schema.Finite.annotate({ description: "Branches and tags moved on GitHub from here." }),
  conflicts: Schema.Array(Schema.Struct({ ref: Schema.String, reason: Schema.String })).annotate({
    description:
      "Branches and tags left alone on both sides: changed on both since they last agreed, protected here, or refused. At most fifty.",
  }),
  issues: Schema.Finite.annotate({
    description: "Issues and pull requests written on either side.",
  }),
  comments: Schema.Finite.annotate({ description: "Comments written or deleted on either side." }),
  statuses: Schema.Finite.annotate({ description: "Commit statuses sent to GitHub." }),
  skipped: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "Issues, comments and statuses GitHub refused one by one (gone there, too long, not allowed), left as they are.",
    }),
  ),
}).annotate({ identifier: "GithubSyncResult" });
export type GithubSyncResult = typeof GithubSyncResult.Type;

export const GithubSyncStep = Schema.Literals([
  "code",
  "githubThreads",
  "githubComments",
  "localThreads",
  "localComments",
  "localStatuses",
]).annotate({
  identifier: "GithubSyncStep",
  description:
    "What a run is doing: `code` is branches and tags; then GitHub's issues and pull requests, GitHub's comments, and this repository's threads, comments and statuses.",
});
export type GithubSyncStep = typeof GithubSyncStep.Type;

export const GithubSyncProgress = Schema.Struct({
  step: GithubSyncStep,
  startedAt: IsoDateTime,
  result: GithubSyncResult.annotate({ description: "What the run has done so far." }),
}).annotate({ identifier: "GithubSyncProgress" });
export type GithubSyncProgress = typeof GithubSyncProgress.Type;

const LinkOptions = {
  syncCode: Schema.Boolean.annotate({ description: "Branches and tags, both ways." }),
  syncIssues: Schema.Boolean.annotate({ description: "Issues and their comments, both ways." }),
  syncPullRequests: Schema.Boolean.annotate({
    description:
      "GitHub's pull requests as branch pages here, and branch pages ready for review as pull requests there, with their comments.",
  }),
  syncStatuses: Schema.Boolean.annotate({
    description:
      "Commit statuses reported here sent to GitHub, and GitHub's statuses and check runs shown here.",
  }),
  githubMayUpdateProtected: Schema.Boolean.annotate({
    description:
      "Whether a change made on GitHub may move a branch protected here. Off: it is listed as a conflict and the branch is left alone.",
  }),
  exclude: ExcludePatterns,
} as const;

export const GithubLink = Schema.Struct({
  githubRepositoryId: Schema.Finite,
  owner: Schema.String.annotate({ description: "The GitHub repository's owner." }),
  name: Schema.String,
  url: Schema.String.annotate({ description: "The GitHub repository's page." }),
  ...LinkOptions,
  enabled: Schema.Boolean,
  pending: Schema.Boolean.annotate({
    description: "A run is owed: something changed on either side since the last one finished.",
  }),
  running: Schema.Boolean,
  progress: Schema.NullOr(GithubSyncProgress).annotate({
    description: "The run under way and what it has done so far. Null when none is running.",
  }),
  lastStatus: Schema.NullOr(GithubSyncStatus),
  lastError: Schema.NullOr(Schema.String),
  lastResult: Schema.NullOr(GithubSyncResult),
  lastAttemptAt: Schema.NullOr(IsoDateTime),
  lastSyncedAt: Schema.NullOr(IsoDateTime),
  nextAttemptAt: Schema.NullOr(IsoDateTime).annotate({
    description:
      "When a failing or rate-limited link is tried again. Null when nothing is waiting.",
  }),
  linkedBy: Schema.NullOr(UserRef),
  createdAt: IsoDateTime,
}).annotate({ identifier: "GithubLink" });
export type GithubLink = typeof GithubLink.Type;

export const GithubLinkState = Schema.Struct({
  configured: Schema.Boolean,
  link: Schema.NullOr(GithubLink),
}).annotate({ identifier: "GithubLinkState" });
export type GithubLinkState = typeof GithubLinkState.Type;

export const GithubLinkCreate = Schema.Struct({
  installationId: Schema.Finite,
  githubRepositoryId: Schema.Finite,
  syncCode: Schema.optionalKey(LinkOptions.syncCode),
  syncIssues: Schema.optionalKey(LinkOptions.syncIssues),
  syncPullRequests: Schema.optionalKey(LinkOptions.syncPullRequests),
  syncStatuses: Schema.optionalKey(LinkOptions.syncStatuses),
  githubMayUpdateProtected: Schema.optionalKey(LinkOptions.githubMayUpdateProtected),
  exclude: Schema.optionalKey(LinkOptions.exclude),
}).annotate({ identifier: "GithubLinkCreate" });
export type GithubLinkCreate = typeof GithubLinkCreate.Type;

export const GithubLinkUpdate = Schema.Struct({
  syncCode: Schema.optionalKey(LinkOptions.syncCode),
  syncIssues: Schema.optionalKey(LinkOptions.syncIssues),
  syncPullRequests: Schema.optionalKey(LinkOptions.syncPullRequests),
  syncStatuses: Schema.optionalKey(LinkOptions.syncStatuses),
  githubMayUpdateProtected: Schema.optionalKey(LinkOptions.githubMayUpdateProtected),
  exclude: Schema.optionalKey(LinkOptions.exclude),
  enabled: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "GithubLinkUpdate" });
export type GithubLinkUpdate = typeof GithubLinkUpdate.Type;

export const GithubBulkLinkItem = Schema.Struct({
  repo: Schema.String.annotate({ description: "Repository name inside `namespace` on Ombud." }),
  installationId: Schema.Finite,
  githubRepositoryId: Schema.Finite,
}).annotate({ identifier: "GithubBulkLinkItem" });
export type GithubBulkLinkItem = typeof GithubBulkLinkItem.Type;

export const GithubBulkLinkRequest = Schema.Struct({
  namespace: Schema.String.annotate({
    description: "The Ombud namespace owning the repositories to link.",
  }),
  links: Schema.Array(GithubBulkLinkItem).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  syncCode: Schema.optionalKey(LinkOptions.syncCode),
  syncIssues: Schema.optionalKey(LinkOptions.syncIssues),
  syncPullRequests: Schema.optionalKey(LinkOptions.syncPullRequests),
  syncStatuses: Schema.optionalKey(LinkOptions.syncStatuses),
}).annotate({ identifier: "GithubBulkLinkRequest" });
export type GithubBulkLinkRequest = typeof GithubBulkLinkRequest.Type;

export const GithubBulkLinkResult = Schema.Struct({
  linked: Schema.Array(Schema.String).annotate({
    description: "Ombud repository names newly linked to GitHub (initial sync queued).",
  }),
  alreadyLinked: Schema.Array(Schema.String).annotate({
    description: "Ombud repository names that were already linked.",
  }),
  skipped: Schema.Array(
    Schema.Struct({
      repo: Schema.String,
      reason: Schema.String,
    }),
  ).annotate({
    description: "Repositories skipped (missing admin access on Ombud or GitHub, or not found).",
  }),
}).annotate({ identifier: "GithubBulkLinkResult" });
export type GithubBulkLinkResult = typeof GithubBulkLinkResult.Type;
