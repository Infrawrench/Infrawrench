/**
 * The conversation half of a linked GitHub repository's run: issues, pull
 * requests as branch pages, their comments, and commit statuses.
 *
 * **Which side changed.** Every linked thread and comment keeps a digest of
 * what both sides last agreed on (`digest.ts`). A side whose digest moved
 * away from it changed; when only one did, the other follows it; when both
 * did, the one changed last wins. A run reads GitHub's issues and comments
 * changed since its cursors and this repository's changed since its own
 * (`cursors` on the link, one a listing), so the work is what changed, not what
 * exists. Our own writes come back on the next run and compare equal.
 *
 * **What is created where.**
 * - A GitHub issue not linked yet is written here (once, keyed by GitHub's
 *   id), with GitHub's number when it is free here and GitHub's dates, and
 *   its author's account here when they connected their GitHub account
 *   (`accounts.ts`) or already reach the repository under that username.
 * - A GitHub pull request from a branch of the linked repository itself is
 *   linked to the open branch page of that branch here, which the code half
 *   brings, and GitHub's title and description win the first time. A pull
 *   request from a fork is left on GitHub.
 * - An issue opened here after the link was made is opened on GitHub; a
 *   branch page made after it, once it is ready for review, opens a pull
 *   request. A comment written here after the link on a linked thread is
 *   posted there. Each goes with the author's own GitHub token when they
 *   connected their account, else by the app with a line naming them.
 * - A comment deleted on either side is deleted on the other (GitHub's by
 *   its webhook, `webhook.ts`). A thread deleted here stays on GitHub.
 *
 * **Statuses.** Every status reported here is sent to GitHub on its commit,
 * which GitHub has once the code half pushed it. GitHub's statuses and
 * check runs come the other way by webhook, marked so they are never sent
 * back.
 *
 * **Budget.** A run makes at most `maxRequests` requests of GitHub and
 * stops at its deadline, leaving its cursors where it got to, so the next
 * run carries on; a rate limit ends the run with the time to come back.
 */
import { branchPagePath } from "@infrawrench/git-contract";
import { excluder } from "../mirror/refs";
import { type GitHubAnswer, GitHubError, issueNumberOf } from "../import/github";
import { upsertIssue } from "../import/store";
import type { GitGithubCursors } from "@infrawrench/server-core/db/schema";
import type { LinkRow } from "./links";
import {
  attributionOf,
  commentDigest,
  reasonFromGithub,
  threadDigest,
  withAttribution,
  withoutAttribution,
  type ThreadFields,
} from "./digest";
import {
  type GhComment,
  type GhIssue,
  type GhUser,
  type GithubRest,
  labelColor,
  labelName,
  makeGithubRest,
} from "./rest";
import {
  type IssueLinkRow,
  type LocalComment,
  type LocalCursor,
  type LocalThread,
  accountsByGithubId,
  applyRemoteComment,
  applyRemoteThread,
  commentById,
  commentLinksByComment,
  commentLinksById,
  commentsChangedSince,
  deletedCommentLinks,
  forgetCommentLink,
  insertRemoteComment,
  issueLinksByIssue,
  issueLinksByNumber,
  linkComment,
  linkIssue,
  openPageForBranch,
  recountThreads,
  setCommentDigest,
  setIssueDigest,
  statusesChangedSince,
  threadById,
  threadsChangedSince,
  usernamesOf,
} from "./threads-store";

export interface ThreadsDeps {
  /** The app's installation token for the repository. */
  readonly token: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
  readonly startedAt: number;
  readonly deadline: number;
  readonly stillMine: () => Promise<boolean>;
  /** This site's origin, for the links in an attribution line. */
  readonly siteOrigin: string;
  /** The app's own login on GitHub (`<slug>[bot]`): what it wrote is never copied back as new. */
  readonly botLogin: string | null;
  /** A person's own GitHub token, when they connected their account. */
  readonly userToken: (userId: string) => Promise<string | null>;
  /** The repository's path here (`owner/name`), for links to its threads. */
  readonly repositoryPath: string;
  readonly maxRequests?: number;
  readonly rest?: (token: string) => GithubRest;
  /**
   * Told which listing the run is on and what it has done so far: as each
   * listing starts and after each item. It may skip writes it finds too
   * frequent.
   */
  readonly progress?: (step: Listing, counts: ThreadCounts) => Promise<void>;
}

/** What a run of the threads half has written so far. */
export interface ThreadCounts {
  readonly issues: number;
  readonly comments: number;
  readonly statuses: number;
  readonly skipped: number;
}

export interface ThreadsOutcome {
  readonly status: "ok" | "partial" | "wait" | "error" | "superseded";
  readonly error: string | null;
  readonly issues: number;
  readonly comments: number;
  readonly statuses: number;
  /** Items GitHub refused one by one (gone there, too long, not allowed), left as they are. */
  readonly skipped: number;
  /** Where each listing got to, for the link's `cursors`. */
  readonly cursors: GitGithubCursors;
  readonly waitUntil?: Date;
}

const DEFAULT_MAX_REQUESTS = 300;
/** Rows of each kind read here per run. */
const LOCAL_BATCH = 100;
/** A cursor is set back this far, so a write that committed late is still seen. */
const LOCAL_SLACK_MS = 60_000;
const GITHUB_SLACK_MS = 120_000;
/**
 * A status here is one row written in one statement, so it is visible at
 * once; a short slack keeps the next run from sending most of them again
 * (GitHub keeps every status it is sent, up to a limit a commit).
 */
const STATUS_SLACK_MS = 5_000;

export type Listing = keyof GitGithubCursors;

const SLACK: Record<Listing, number> = {
  githubThreads: GITHUB_SLACK_MS,
  githubComments: GITHUB_SLACK_MS,
  localThreads: LOCAL_SLACK_MS,
  localComments: LOCAL_SLACK_MS,
  localStatuses: STATUS_SLACK_MS,
};
/** A pull request whose branch page is not here yet is looked at again while it is this recent. */
const DEFER_MS = 24 * 60 * 60 * 1000;

/** GitHub refuses an issue's or a comment's body longer than this. */
export const GITHUB_BODY_MAX = 65_536;
/** Items refused one after another before the run takes it as GitHub refusing the app, and stops. */
const MAX_REFUSED_IN_A_ROW = 10;

/** One item GitHub will not take as it is: the run records it and goes on. */
class ItemRefused extends Error {}

const isItemRefusal = (error: unknown): boolean =>
  error instanceof ItemRefused ||
  (error instanceof GitHubError &&
    (error.kind === "forbidden" ||
      error.kind === "not_found" ||
      error.kind === "gone" ||
      error.kind === "unexpected"));

/** A person's token that cannot reach the repository: the app writes instead. */
const isPersonRefusal = (error: unknown): boolean =>
  error instanceof GitHubError &&
  (error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "not_found");

const fitting = (body: string): string => {
  if (body.length > GITHUB_BODY_MAX) throw new ItemRefused("too long for GitHub");
  return body;
};

/** A local cursor as stored: `<ISO>` (from that instant on) or `<ISO>#<id>` (after that row). */
export const parseLocalCursor = (value: string | undefined, fallback: Date): LocalCursor => {
  if (value === undefined) return { at: fallback, afterId: null };
  const hash = value.indexOf("#");
  if (hash === -1) return { at: new Date(value), afterId: null };
  return { at: new Date(value.slice(0, hash)), afterId: value.slice(hash + 1) };
};

class Wait extends Error {
  constructor(readonly until: number) {
    super("wait");
  }
}
class OutOfBudget extends Error {}
class Superseded extends Error {}

const valueOf = <T>(answer: GitHubAnswer<T>): T => {
  if (answer.kind === "wait") throw new Wait(answer.until);
  return answer.value;
};

const sentence = (error: unknown): string =>
  error instanceof GitHubError ? error.message : "The issues could not be brought into step";

const remoteFields = (
  issue: GhIssue,
): ThreadFields & {
  readonly labelColors: ReadonlyArray<{ name: string; color: string | null }>;
} => {
  const state = issue.state === "closed" ? "closed" : "open";
  const labels = (issue.labels ?? []).map((label) => ({
    name: labelName(label),
    color: labelColor(label),
  }));
  return {
    title: issue.title,
    body: withoutAttribution(issue.body ?? ""),
    state,
    stateReason: reasonFromGithub(state, issue.state_reason),
    labels: labels.map((label) => label.name),
    labelColors: labels,
  };
};

const localFields = (thread: LocalThread): ThreadFields => ({
  title: thread.title,
  body: thread.body,
  state: thread.state,
  stateReason: thread.state === "closed" ? (thread.stateReason ?? "completed") : null,
  labels: thread.labels,
});

const isBot = (user: GhUser | null | undefined, botLogin: string | null): boolean =>
  user !== null && user !== undefined && botLogin !== null && user.login === botLogin;

export async function syncThreads(link: LinkRow, deps: ThreadsDeps): Promise<ThreadsOutcome> {
  const maxRequests = deps.maxRequests ?? DEFAULT_MAX_REQUESTS;
  const restFor =
    deps.rest ??
    ((token: string) =>
      makeGithubRest({
        owner: link.githubOwner,
        name: link.githubName,
        token,
        fetch: deps.fetch,
        now: deps.now,
      }));
  const app = restFor(deps.token);
  const people = new Map<string, GithubRest>();
  let spent = 0;
  const spend = (): void => {
    if (spent >= maxRequests || deps.now() > deps.deadline) throw new OutOfBudget();
    spent++;
  };
  /** The client a person's write goes with: their own token, or null for the app's. */
  const personFor = async (userId: string | null): Promise<GithubRest | null> => {
    if (userId === null) return null;
    if (people.has(userId)) return people.get(userId)!;
    const token = await deps.userToken(userId).catch(() => null);
    const client = token === null ? null : restFor(token);
    if (client) people.set(userId, client);
    return client;
  };

  const repositoryId = link.repositoryId;
  const threadsOn = (isPull: boolean): boolean =>
    isPull ? link.syncPullRequests : link.syncIssues;
  const host = new URL(deps.siteOrigin).host;
  const [owner = "", name = ""] = deps.repositoryPath.split("/");
  /** Where a thread is here: an issue's page, or a branch page by its branch. */
  const threadUrl = (thread: LocalThread): string =>
    thread.pull !== null
      ? `${deps.siteOrigin}${branchPagePath(owner, name, thread.pull.headRef)}`
      : `${deps.siteOrigin}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${thread.number}`;
  const threadCache = new Map<string, LocalThread | null>();
  const cachedThread = async (issueId: string): Promise<LocalThread | null> => {
    if (!threadCache.has(issueId)) threadCache.set(issueId, await threadById(issueId));
    return threadCache.get(issueId)!;
  };
  const excluded = excluder(link.exclude);

  let issues = 0;
  let comments = 0;
  let statuses = 0;
  let skipped = 0;
  let refusedInARow = 0;
  const touched = new Set<string>();
  let step: Listing = "githubThreads";
  const report = (): Promise<void> =>
    deps.progress
      ? deps.progress(step, { issues, comments, statuses, skipped })
      : Promise.resolve();
  /** One item's work: a refusal of that item alone is counted and passed over. */
  const each = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
      refusedInARow = 0;
    } catch (error) {
      if (!isItemRefusal(error)) throw error;
      skipped++;
      if (++refusedInARow > MAX_REFUSED_IN_A_ROW) {
        throw error instanceof GitHubError ? error : new GitHubError("forbidden", 0);
      }
    }
    await report();
  };
  /**
   * Where each listing got to: `done` once it reached its end, else the
   * change time of the last item it finished (null for none), which the
   * next run reads from again.
   */
  const listings = new Map<Listing, { done: boolean; at: number | null; id: string | null }>();
  const listing = (name: Listing) => {
    const found = listings.get(name);
    if (found) return found;
    const entry = { done: false, at: null as number | null, id: null as string | null };
    listings.set(name, entry);
    return entry;
  };
  /** A listing the run starts on now, said to `progress`. */
  const enter = async (name: Listing) => {
    step = name;
    await report();
    return listing(name);
  };
  /** Where a listing of GitHub's starts: ISO, or null for the start. */
  const githubFrom = (name: Listing): string | null => link.cursors[name] ?? null;
  /** Where a listing of ours starts: the link's creation the first time. */
  const localFrom = (name: Listing): LocalCursor =>
    parseLocalCursor(link.cursors[name], link.linkedAt);
  /** Pull requests whose branch page is not here yet: GitHub's cursor stays before them. */
  const deferred: number[] = [];

  /**
   * The person here GitHub's author is: only one who connected that GitHub
   * account. A login is not matched to a username here, since anyone may
   * register any login on GitHub and comment on a public repository.
   */
  const authorOf = async (
    user: GhUser | null | undefined,
    byGithubId: ReadonlyMap<number, string>,
  ): Promise<string | null> =>
    user && typeof user.id === "number" ? (byGithubId.get(user.id) ?? null) : null;

  /**
   * A write as the person when they connected their account, else (and when
   * their token cannot reach the repository) as the app, each with its own
   * body. Answers what GitHub answered.
   */
  const writeAs = async <T>(
    userId: string | null,
    asPerson: (client: GithubRest) => Promise<GitHubAnswer<T>>,
    asApp: (client: GithubRest) => Promise<GitHubAnswer<T>>,
  ): Promise<T> => {
    const person = await personFor(userId);
    if (person !== null) {
      spend();
      try {
        return valueOf(await asPerson(person));
      } catch (error) {
        if (!isPersonRefusal(error)) throw error;
        if (userId !== null) people.delete(userId);
      }
    }
    spend();
    return valueOf(await asApp(app));
  };

  /** Writes ours to GitHub's thread. */
  const pushThread = async (
    local: LocalThread,
    remote: GhIssue,
    row: IssueLinkRow,
  ): Promise<void> => {
    spend();
    const fields = localFields(local);
    valueOf(
      await app.updateIssue(row.githubNumber, {
        title: fields.title,
        body: fitting(`${fields.body}${attributionOf(remote.body ?? "")}`),
        state: fields.state,
        stateReason: fields.stateReason,
        labels: fields.labels,
      }),
    );
    await setIssueDigest(link.id, row.githubNumber, await threadDigest(fields));
    issues++;
  };

  /** Writes GitHub's to ours. */
  const pullThread = async (
    local: LocalThread,
    remote: GhIssue,
    row: IssueLinkRow | null,
    actorUserId: string | null,
  ): Promise<string> => {
    const fields = remoteFields(remote);
    await applyRemoteThread(repositoryId, local, {
      title: fields.title,
      body: fields.body,
      state: fields.state,
      stateReason: fields.stateReason,
      labels: fields.labelColors,
      actorUserId,
    });
    const digest = await threadDigest(fields);
    if (row) await setIssueDigest(link.id, row.githubNumber, digest);
    touched.add(local.id);
    issues++;
    return digest;
  };

  /** Both sides of a linked thread, brought into step. */
  const reconcileThread = async (
    local: LocalThread,
    remote: GhIssue,
    row: IssueLinkRow,
    actorUserId: string | null,
  ): Promise<void> => {
    const ours = await threadDigest(localFields(local));
    const theirs = await threadDigest(remoteFields(remote));
    if (ours === theirs) {
      if (row.syncedDigest !== ours) await setIssueDigest(link.id, row.githubNumber, ours);
      return;
    }
    const remoteChangedLast = Date.parse(remote.updated_at) > local.updatedAt.getTime();
    if (ours === row.syncedDigest || (theirs !== row.syncedDigest && remoteChangedLast)) {
      await pullThread(local, remote, row, actorUserId);
    } else {
      await pushThread(local, remote, row);
    }
  };

  const run = async (): Promise<void> => {
    const threadsWanted = link.syncIssues || link.syncPullRequests;

    // GitHub's issues and pull requests.
    if (threadsWanted) {
      const position = await enter("githubThreads");
      const since = githubFrom("githubThreads");
      for (let page = 1; ; page++) {
        spend();
        const answer = await app.issuesChanged(since, page);
        const batch = valueOf(answer);
        const rows = await issueLinksByNumber(
          link.id,
          batch.map((issue) => issue.number),
        );
        const byGithubId = await accountsByGithubId(
          batch.flatMap((issue) => (typeof issue.user?.id === "number" ? [issue.user.id] : [])),
        );
        for (const remote of batch) {
          await each(() => inboundThread(remote, rows.get(remote.number) ?? null, byGithubId));
          position.at = Date.parse(remote.updated_at);
        }
        if (answer.kind === "ok" && !answer.more) break;
      }
      position.done = true;
    }

    // GitHub's comments.
    if (threadsWanted) {
      const position = await enter("githubComments");
      const since = githubFrom("githubComments");
      for (let page = 1; ; page++) {
        spend();
        const answer = await app.commentsChanged(since, page);
        const batch = valueOf(answer);
        const numbers = batch.flatMap((comment) => {
          const number = issueNumberOf(comment.issue_url);
          return number === null ? [] : [number];
        });
        const threads = await issueLinksByNumber(link.id, numbers);
        const rows = await commentLinksById(
          link.id,
          batch.map((comment) => comment.id),
        );
        const byGithubId = await accountsByGithubId(
          batch.flatMap((comment) =>
            typeof comment.user?.id === "number" ? [comment.user.id] : [],
          ),
        );
        for (const remote of batch) {
          await each(() => inboundComment(remote, threads, rows, byGithubId));
          position.at = Date.parse(remote.updated_at);
        }
        if (answer.kind === "ok" && !answer.more) break;
      }
      position.done = true;
    }

    if (!(await deps.stillMine())) throw new Superseded();

    if (threadsWanted) {
      // This repository's threads.
      const threadsHere = await enter("localThreads");
      const changed = await threadsChangedSince(
        repositoryId,
        localFrom("localThreads"),
        LOCAL_BATCH,
      );
      const rows = await issueLinksByIssue(
        link.id,
        changed.map((thread) => thread.id),
      );
      for (const local of changed) {
        await each(() => outboundThread(local, rows.get(local.id) ?? null));
        threadsHere.at = local.changedAt.getTime();
        threadsHere.id = local.id;
      }
      threadsHere.done = changed.length < LOCAL_BATCH;

      // This repository's comments.
      const commentsHere = await enter("localComments");
      const written = await commentsChangedSince(
        repositoryId,
        localFrom("localComments"),
        LOCAL_BATCH,
      );
      const threadRows = await issueLinksByIssue(
        link.id,
        written.map((comment) => comment.issueId),
      );
      const commentRows = await commentLinksByComment(
        link.id,
        written.map((comment) => comment.id),
      );
      const authors = await usernamesOf(
        written.flatMap((comment) => (comment.authorUserId ? [comment.authorUserId] : [])),
      );
      for (const local of written) {
        await each(() => outboundComment(local, threadRows, commentRows, authors));
        commentsHere.at = local.updatedAt.getTime();
        commentsHere.id = local.id;
      }
      commentsHere.done = written.length < LOCAL_BATCH;

      // Comments deleted here. Not a cursor: the rows wait until they are done.
      for (const row of await deletedCommentLinks(link.id, LOCAL_BATCH)) {
        await each(async () => {
          spend();
          try {
            valueOf(await app.deleteComment(row.githubCommentId));
          } finally {
            // Deleted, gone already, or not ours to delete: either way not asked again.
            await forgetCommentLink(link.id, row.githubCommentId);
          }
          comments++;
        });
      }
    }

    // Statuses reported here.
    if (link.syncStatuses) {
      const statusesHere = await enter("localStatuses");
      const reported = await statusesChangedSince(
        repositoryId,
        localFrom("localStatuses"),
        LOCAL_BATCH,
      );
      for (const status of reported) {
        await each(async () => {
          spend();
          const sent = valueOf(
            await app.createStatus(status.sha, {
              // GitHub's statuses have no `skipped`; a skipped check passes a required one there too.
              state: status.state === "skipped" ? "success" : status.state,
              context: status.context,
              description: status.description,
              targetUrl: status.targetUrl,
            }),
          );
          if (sent) statuses++;
        });
        statusesHere.at = status.updatedAt.getTime();
        statusesHere.id = status.id;
      }
      statusesHere.done = reported.length < LOCAL_BATCH;
    }
  };

  const inboundThread = async (
    remote: GhIssue,
    row: IssueLinkRow | null,
    byGithubId: ReadonlyMap<number, string>,
  ): Promise<void> => {
    const isPull = remote.pull_request !== undefined;
    if (!threadsOn(isPull)) return;
    if (row) {
      if (row.issueId === null) return;
      const local = await threadById(row.issueId);
      if (!local) return;
      await reconcileThread(local, remote, row, await authorOf(null, byGithubId));
      return;
    }
    if (isBot(remote.user, deps.botLogin)) return;
    const fields = remoteFields(remote);
    if (!isPull) {
      const authorUserId = await authorOf(remote.user, byGithubId);
      const written = await upsertIssue(repositoryId, {
        importId: String(remote.id),
        number: remote.number,
        title: fields.title.slice(0, 256),
        body: fields.body.slice(0, 262_144),
        state: fields.state,
        stateReason: fields.stateReason,
        author: remote.user?.login ?? "ghost",
        authorUserId,
        url: remote.html_url ?? null,
        locked: remote.locked === true,
        lockReason: null,
        milestoneId: null,
        labelIds: await labelIds(fields.labelColors),
        assigneeUserIds: [],
        createdAt: new Date(remote.created_at),
        updatedAt: new Date(remote.updated_at),
        closedAt: remote.closed_at ? new Date(remote.closed_at) : null,
      });
      await linkIssue({
        linkId: link.id,
        githubNumber: remote.number,
        issueId: written.id,
        isPullRequest: false,
        syncedDigest: await threadDigest(fields),
      });
      touched.add(written.id);
      issues++;
      return;
    }
    // A pull request: the branch page of its branch, when the branch is the linked repository's own.
    // A closed one has no open page to be: not asked about.
    if (remote.state !== "open") return;
    spend();
    const pull = valueOf(await app.pull(remote.number));
    if (!pull || pull.head.repo?.id !== link.githubRepoId) return;
    if (excluded(`refs/heads/${pull.head.ref}`)) return;
    const pageId = await openPageForBranch(repositoryId, pull.head.ref);
    if (!pageId) {
      // The code half brought the branch; its page is opened by the push's event. Look again soon.
      const at = Date.parse(remote.updated_at);
      if (remote.state === "open" && deps.now() - at < DEFER_MS) deferred.push(at);
      return;
    }
    const local = await threadById(pageId);
    if (!local) return;
    if (
      !(await linkIssue({
        linkId: link.id,
        githubNumber: remote.number,
        issueId: pageId,
        isPullRequest: true,
        syncedDigest: "",
      }))
    ) {
      return;
    }
    // GitHub's title and description win the first time: the page here was only just opened for the branch.
    const digest = await pullThread(local, remote, null, null);
    await setIssueDigest(link.id, remote.number, digest);
  };

  const labelIds = async (
    labels: ReadonlyArray<{ name: string; color: string | null }>,
  ): Promise<string[]> => (await import("./threads-store")).labelIdsFor(repositoryId, labels);

  const inboundComment = async (
    remote: GhComment,
    threads: ReadonlyMap<number, IssueLinkRow>,
    rows: ReadonlyMap<
      number,
      { commentId: string | null; syncedDigest: string; githubNumber: number }
    >,
    byGithubId: ReadonlyMap<number, string>,
  ): Promise<void> => {
    const number = issueNumberOf(remote.issue_url);
    const thread = number === null ? undefined : threads.get(number);
    if (!thread || thread.issueId === null || !threadsOn(thread.isPullRequest)) return;
    const theirsText = withoutAttribution(remote.body ?? "");
    const row = rows.get(remote.id);
    if (row) {
      if (row.commentId === null) return;
      const local = await commentById(row.commentId);
      if (!local) return;
      const ours = await commentDigest(local.body);
      const theirs = await commentDigest(theirsText);
      if (ours === theirs) {
        if (row.syncedDigest !== ours) await setCommentDigest(link.id, remote.id, ours);
        return;
      }
      const remoteChangedLast = Date.parse(remote.updated_at) > local.updatedAt.getTime();
      if (ours === row.syncedDigest || (theirs !== row.syncedDigest && remoteChangedLast)) {
        await applyRemoteComment(local.id, theirsText);
        await setCommentDigest(link.id, remote.id, theirs);
      } else {
        spend();
        valueOf(
          await app.updateComment(
            remote.id,
            fitting(`${local.body}${attributionOf(remote.body ?? "")}`),
          ),
        );
        await setCommentDigest(link.id, remote.id, ours);
      }
      comments++;
      return;
    }
    if (isBot(remote.user, deps.botLogin)) return;
    const commentId = await insertRemoteComment({
      repositoryId,
      issueId: thread.issueId,
      githubCommentId: remote.id,
      body: theirsText,
      author: remote.user?.login ?? "ghost",
      authorUserId: await authorOf(remote.user, byGithubId),
      url: remote.html_url ?? null,
      createdAt: new Date(remote.created_at),
      updatedAt: new Date(remote.updated_at),
    });
    await linkComment({
      linkId: link.id,
      githubCommentId: remote.id,
      commentId,
      githubNumber: thread.githubNumber,
      syncedDigest: await commentDigest(theirsText),
    });
    touched.add(thread.issueId);
    comments++;
  };

  const outboundThread = async (local: LocalThread, row: IssueLinkRow | null): Promise<void> => {
    if (!threadsOn(local.isPullRequest)) return;
    const fields = localFields(local);
    if (row) {
      if ((await threadDigest(fields)) === row.syncedDigest) return;
      spend();
      const remote = valueOf(await app.issue(row.githubNumber));
      if (!remote) return;
      await reconcileThread(local, remote, row, null);
      return;
    }
    if (local.createdAt.getTime() < link.linkedAt.getTime() || local.importSource !== null) return;
    const authorName =
      local.authorUserId === null
        ? null
        : ((await usernamesOf([local.authorUserId])).get(local.authorUserId) ?? null);
    const ownBody = fitting(fields.body);
    const appBody = fitting(withAttribution(fields.body, authorName, threadUrl(local), host));
    if (!local.isPullRequest) {
      const created = await writeAs(
        local.authorUserId,
        (client) =>
          client.createIssue({ title: fields.title, body: ownBody, labels: fields.labels }),
        (client) =>
          client.createIssue({ title: fields.title, body: appBody, labels: fields.labels }),
      );
      const body = created.body ?? appBody;
      let digest = await threadDigest({ ...fields, state: "open", stateReason: null });
      if (fields.state === "closed") {
        spend();
        valueOf(
          await app.updateIssue(created.number, {
            title: fields.title,
            body,
            state: "closed",
            stateReason: fields.stateReason,
            labels: fields.labels,
          }),
        );
        digest = await threadDigest(fields);
      }
      await linkIssue({
        linkId: link.id,
        githubNumber: created.number,
        issueId: local.id,
        isPullRequest: false,
        syncedDigest: digest,
      });
      issues++;
      return;
    }
    const pull = local.pull;
    if (
      !pull ||
      pull.headRepositoryId !== repositoryId ||
      pull.draft ||
      local.state !== "open" ||
      excluded(`refs/heads/${pull.headRef}`)
    ) {
      return;
    }
    const pullFields = {
      title: fields.title,
      head: pull.headRef,
      base: pull.baseRef,
      draft: false,
    };
    let created = await writeAs(
      local.authorUserId,
      (client) => client.createPull({ ...pullFields, body: ownBody }),
      (client) => client.createPull({ ...pullFields, body: appBody }),
    );
    if (created === null) {
      // One is open on GitHub for the branch already, or GitHub does not have the branch yet.
      spend();
      created = valueOf(await app.openPullForBranch(link.githubOwner, pull.headRef));
      if (created === null) return;
      await linkIssue({
        linkId: link.id,
        githubNumber: created.number,
        issueId: local.id,
        isPullRequest: true,
        syncedDigest: "",
      });
      issues++;
      return;
    }
    // A new pull request has no labels: recorded as such, so the next run sends the page's.
    await linkIssue({
      linkId: link.id,
      githubNumber: created.number,
      issueId: local.id,
      isPullRequest: true,
      syncedDigest: await threadDigest({ ...fields, labels: [] }),
    });
    issues++;
  };

  const outboundComment = async (
    local: LocalComment,
    threads: ReadonlyMap<string, IssueLinkRow>,
    rows: ReadonlyMap<string, { githubCommentId: number; syncedDigest: string }>,
    authors: ReadonlyMap<string, string>,
  ): Promise<void> => {
    const thread = threads.get(local.issueId);
    if (!thread || !threadsOn(thread.isPullRequest)) return;
    const row = rows.get(local.id);
    const ours = await commentDigest(local.body);
    if (row) {
      if (ours === row.syncedDigest) return;
      spend();
      const remote = valueOf(await app.comment(row.githubCommentId));
      if (!remote) return;
      const theirs = await commentDigest(withoutAttribution(remote.body ?? ""));
      if (theirs === ours) {
        await setCommentDigest(link.id, row.githubCommentId, ours);
        return;
      }
      const remoteChangedLast = Date.parse(remote.updated_at) > local.updatedAt.getTime();
      if (theirs !== row.syncedDigest && remoteChangedLast) {
        await applyRemoteComment(local.id, withoutAttribution(remote.body ?? ""));
        await setCommentDigest(link.id, row.githubCommentId, theirs);
      } else {
        spend();
        valueOf(
          await app.updateComment(
            row.githubCommentId,
            fitting(`${local.body}${attributionOf(remote.body ?? "")}`),
          ),
        );
        await setCommentDigest(link.id, row.githubCommentId, ours);
      }
      comments++;
      return;
    }
    if (local.createdAt.getTime() < link.linkedAt.getTime() || local.importSource !== null) return;
    const here = await cachedThread(local.issueId);
    const ownBody = fitting(local.body);
    const appBody = fitting(
      withAttribution(
        local.body,
        local.authorUserId === null ? null : (authors.get(local.authorUserId) ?? null),
        here === null ? deps.siteOrigin : threadUrl(here),
        host,
      ),
    );
    const created = await writeAs(
      local.authorUserId,
      (client) => client.createComment(thread.githubNumber, ownBody),
      (client) => client.createComment(thread.githubNumber, appBody),
    );
    await linkComment({
      linkId: link.id,
      githubCommentId: created.id,
      commentId: local.id,
      githubNumber: thread.githubNumber,
      syncedDigest: ours,
    });
    comments++;
  };

  let status: ThreadsOutcome["status"] = "ok";
  let error: string | null = null;
  let waitUntil: Date | undefined;
  try {
    await run();
  } catch (caught) {
    if (caught instanceof OutOfBudget) status = "partial";
    else if (caught instanceof Wait) {
      status = "wait";
      waitUntil = new Date(caught.until);
    } else if (caught instanceof Superseded) {
      return {
        status: "superseded",
        error: null,
        issues,
        comments,
        statuses,
        skipped,
        cursors: link.cursors,
      };
    } else if (caught instanceof GitHubError) {
      status = "error";
      error = sentence(caught);
    } else {
      throw caught;
    }
  }
  if (touched.size > 0) await recountThreads(repositoryId, [...touched]);

  /**
   * A listing's next cursor: from the start of this run, less its slack,
   * when it reached its end; else from where it stopped (GitHub's a second
   * back, since its `since` may leave out that very instant); else where it
   * was, when the run never got to it or made no progress in it. GitHub's
   * pull requests whose page is not here yet hold its cursor before them.
   */
  const cursors: Record<string, string> = {};
  for (const name of Object.keys(SLACK) as Listing[]) {
    const entry = listings.get(name);
    let at: number | null;
    if (entry === undefined) at = null;
    else if (entry.done) at = deps.startedAt - SLACK[name];
    else if (entry.at !== null) at = name.startsWith("github") ? entry.at - 1000 : entry.at;
    else at = null;
    if (name === "githubThreads" && at !== null)
      for (const held of deferred) at = Math.min(at, held);
    const previous = link.cursors[name];
    // Ours stopped mid-listing carries the row it stopped after, so rows changed at the same instant are not read again forever.
    const after =
      entry !== undefined && !entry.done && entry.at !== null && !name.startsWith("github")
        ? entry.id
        : null;
    if (at !== null)
      cursors[name] = `${new Date(at).toISOString()}${after !== null ? `#${after}` : ""}`;
    else if (previous !== undefined) cursors[name] = previous;
  }
  return {
    status,
    error,
    issues,
    comments,
    statuses,
    skipped,
    cursors,
    ...(waitUntil ? { waitUntil } : {}),
  };
}
