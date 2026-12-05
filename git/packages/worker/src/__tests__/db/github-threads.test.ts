/**
 * The conversation half of a linked GitHub repository's run
 * (`github/threads.ts`) against a real Postgres, with GitHub played by an
 * in-memory `GithubRest` that numbers issues, comments and pull requests,
 * moves `updated_at` on every write, honours `since`, pages, records which
 * token wrote what, and answers a rate limit when asked to.
 *
 * Nobody in here is real: logins, ids and tokens are made up and match no
 * real format.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  gitComments,
  gitCommitStatuses,
  gitGithubAccounts,
  gitGithubCommentLinks,
  gitGithubIssueLinks,
  gitGithubLinks,
  gitIssues,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../../db/client";
import type { GitHubAnswer } from "../../import/github";
import { runGithubSyncJob } from "../../github/job";
import { type LinkRow, createLink, getLinkById, requestLinkSync } from "../../github/links";
import type { GhComment, GhIssue, GhPull, GhUser, GithubRest } from "../../github/rest";
import { type ThreadsDeps, type ThreadsOutcome, syncThreads } from "../../github/threads";
import { deleteLinkedComment } from "../../github/threads-store";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

/** Not in any real token's format. */
const APP_TOKEN = "fixture-app-credential-31d9";
const BOT = "iw-forge-fixture[bot]";
const OWNER = "acme-example";
const SITE = "https://git.example.test";

const BOT_USER: GhUser = { id: 1, login: BOT, type: "Bot" };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GitHub ids that no other run on the same database picks. */
let idSeed = 1_000_000 + Math.floor(Math.random() * 900_000_000);
const githubId = (): number => ++idSeed;

// ---------------------------------------------------------------------------
// GitHub, in memory
// ---------------------------------------------------------------------------

interface FakeIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: string;
  state_reason: string | null;
  user: GhUser | null;
  labels: Array<{ name: string; color: string | null }>;
  locked: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: Record<string, never>;
}

interface FakeComment {
  id: number;
  number: number;
  body: string;
  user: GhUser | null;
  html_url: string;
  issue_url: string;
  created_at: string;
  updated_at: string;
}

interface Write {
  readonly op: string;
  readonly token: string;
  readonly number?: number;
  readonly id?: number;
  readonly body?: string;
  readonly fields?: Record<string, unknown>;
}

interface FakeGithub {
  readonly repoId: number;
  readonly issues: Map<number, FakeIssue>;
  readonly comments: Map<number, FakeComment>;
  readonly pulls: Map<number, GhPull>;
  readonly statuses: Array<{ sha: string; context: string; state: string; token: string }>;
  readonly writes: Write[];
  /** Items a listing gives per page. */
  pageSize: number;
  /** The next call of `op` (on `page`, when given) answers a rate limit, once. */
  waitOn: { op: string; page?: number; until: number } | null;
  /** The user each token is on GitHub; the app's is the bot. */
  readonly users: Map<string, GhUser>;
  client(token: string): GithubRest;
  /** An issue opened on GitHub by `user`, at `at` (now when left out). */
  openIssue(
    user: GhUser,
    fields: { title: string; body?: string; labels?: string[]; number?: number; at?: Date },
  ): FakeIssue;
  /** A pull request opened on GitHub from `head` (of the repository itself, or of `forkId`). */
  openPull(
    user: GhUser,
    fields: {
      title: string;
      body?: string;
      head: string;
      base?: string;
      forkId?: number;
      at?: Date;
    },
  ): FakeIssue;
  /** A change made on GitHub's side. */
  edit(
    number: number,
    change: Partial<Pick<FakeIssue, "title" | "body" | "state">> & {
      state_reason?: string | null;
      labels?: string[];
    },
  ): void;
  addComment(user: GhUser, number: number, body: string): FakeComment;
  editComment(id: number, body: string): void;
  /** Writes made since the last call. */
  take(): Write[];
}

const fakeGithub = (repoId: number, name: string): FakeGithub => {
  let last = 0;
  const stamp = (): string => {
    last = Math.max(Date.now(), last + 1);
    return new Date(last).toISOString();
  };
  let nextNumber = 1;
  const api = `https://api.github.com/repos/${OWNER}/${name}`;
  const web = `https://github.com/${OWNER}/${name}`;
  const ok = <T>(value: T, more = false): GitHubAnswer<T> => ({
    kind: "ok",
    value,
    more,
    rate: { remaining: 4000, resetAt: null },
  });

  const github: FakeGithub = {
    repoId,
    issues: new Map(),
    comments: new Map(),
    pulls: new Map(),
    statuses: [],
    writes: [],
    pageSize: 100,
    waitOn: null,
    users: new Map([[APP_TOKEN, BOT_USER]]),

    client(token) {
      let requests = 0;
      const userOf = (): GhUser => github.users.get(token) ?? BOT_USER;
      /** A rate limit, when one was asked for this call. */
      const limited = (op: string, page?: number): GitHubAnswer<never> | null => {
        requests++;
        const wait = github.waitOn;
        if (wait && wait.op === op && (wait.page === undefined || wait.page === page)) {
          github.waitOn = null;
          return { kind: "wait", until: wait.until, limit: "primary" };
        }
        return null;
      };
      const page = <T extends { updated_at: string }>(
        items: Iterable<T>,
        since: string | null,
        number: number,
      ): GitHubAnswer<readonly T[]> => {
        const from = since === null ? -Infinity : Date.parse(since);
        const kept = [...items]
          .filter((item) => Date.parse(item.updated_at) >= from)
          .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
        const slice = kept.slice((number - 1) * github.pageSize, number * github.pageSize);
        return ok(structuredClone(slice), number * github.pageSize < kept.length);
      };
      const asIssue = (issue: FakeIssue): GhIssue => structuredClone(issue);
      const asComment = (comment: FakeComment): GhComment => {
        const { number: _number, ...rest } = structuredClone(comment);
        return rest;
      };
      return {
        requests: () => requests,
        issuesChanged: async (since, number) =>
          limited("issuesChanged", number) ??
          (page(github.issues.values(), since, number) as GitHubAnswer<readonly GhIssue[]>),
        commentsChanged: async (since, number) => {
          const wait = limited("commentsChanged", number);
          if (wait) return wait;
          const answer = page(github.comments.values(), since, number);
          return answer.kind === "ok" ? { ...answer, value: answer.value.map(asComment) } : answer;
        },
        issue: async (number) => {
          const wait = limited("issue");
          if (wait) return wait;
          const found = github.issues.get(number);
          return ok(found ? asIssue(found) : null);
        },
        createIssue: async (fields) => {
          const wait = limited("createIssue");
          if (wait) return wait;
          const issue = github.openIssue(userOf(), {
            title: fields.title,
            body: fields.body,
            labels: [...fields.labels],
          });
          github.writes.push({
            op: "createIssue",
            token,
            number: issue.number,
            body: fields.body,
            fields: { ...fields },
          });
          return ok(asIssue(issue));
        },
        updateIssue: async (number, fields) => {
          const wait = limited("updateIssue");
          if (wait) return wait;
          const issue = github.issues.get(number);
          if (!issue) throw new Error(`updateIssue: no issue ${number}`);
          github.writes.push({ op: "updateIssue", token, number, body: fields.body, fields });
          issue.title = fields.title;
          issue.body = fields.body;
          if (issue.state !== fields.state) {
            issue.closed_at = fields.state === "closed" ? stamp() : null;
          }
          issue.state = fields.state;
          issue.state_reason =
            fields.state === "closed" ? (fields.stateReason ?? "completed") : "reopened";
          issue.labels = fields.labels.map((label) => ({ name: label, color: null }));
          issue.updated_at = stamp();
          return ok(asIssue(issue));
        },
        comment: async (id) => {
          const wait = limited("comment");
          if (wait) return wait;
          const found = github.comments.get(id);
          return ok(found ? asComment(found) : null);
        },
        createComment: async (number, body) => {
          const wait = limited("createComment");
          if (wait) return wait;
          const comment = github.addComment(userOf(), number, body);
          github.writes.push({ op: "createComment", token, number, id: comment.id, body });
          return ok(asComment(comment));
        },
        updateComment: async (id, body) => {
          const wait = limited("updateComment");
          if (wait) return wait;
          github.writes.push({ op: "updateComment", token, id, body });
          github.editComment(id, body);
          return ok(asComment(github.comments.get(id)!));
        },
        deleteComment: async (id) => {
          const wait = limited("deleteComment");
          if (wait) return wait;
          github.writes.push({ op: "deleteComment", token, id });
          return ok(github.comments.delete(id));
        },
        pull: async (number) => {
          const wait = limited("pull");
          if (wait) return wait;
          return ok(structuredClone(github.pulls.get(number) ?? null));
        },
        createPull: async (fields) => {
          const wait = limited("createPull");
          if (wait) return wait;
          github.writes.push({ op: "createPull", token, body: fields.body, fields: { ...fields } });
          const open = [...github.pulls.values()].find(
            (pull) =>
              pull.state === "open" &&
              pull.head.ref === fields.head &&
              pull.head.repo?.id === repoId,
          );
          if (open) return ok(null);
          const issue = github.openPull(userOf(), {
            title: fields.title,
            body: fields.body,
            head: fields.head,
            base: fields.base,
          });
          return ok(structuredClone(github.pulls.get(issue.number)!));
        },
        openPullForBranch: async (_owner, branch) => {
          const wait = limited("openPullForBranch");
          if (wait) return wait;
          const open = [...github.pulls.values()].find(
            (pull) =>
              pull.state === "open" && pull.head.ref === branch && pull.head.repo?.id === repoId,
          );
          return ok(open ? structuredClone(open) : null);
        },
        createStatus: async (sha, status) => {
          const wait = limited("createStatus");
          if (wait) return wait;
          github.statuses.push({ sha, context: status.context, state: status.state, token });
          github.writes.push({ op: "createStatus", token, fields: { sha, ...status } });
          return ok(true);
        },
      };
    },

    openIssue(user, fields) {
      const number = fields.number ?? nextNumber;
      nextNumber = Math.max(nextNumber, number + 1);
      const at = fields.at ? fields.at.toISOString() : stamp();
      const issue: FakeIssue = {
        id: githubId(),
        number,
        title: fields.title,
        body: fields.body ?? null,
        state: "open",
        state_reason: null,
        user,
        labels: (fields.labels ?? []).map((label) => ({ name: label, color: "0e8a16" })),
        locked: false,
        html_url: `${web}/issues/${number}`,
        created_at: at,
        updated_at: at,
        closed_at: null,
      };
      github.issues.set(number, issue);
      return issue;
    },

    openPull(user, fields) {
      const issue = github.openIssue(user, {
        title: fields.title,
        body: fields.body ?? "",
        ...(fields.at ? { at: fields.at } : {}),
      });
      issue.pull_request = {};
      issue.html_url = `${web}/pull/${issue.number}`;
      github.pulls.set(issue.number, {
        number: issue.number,
        state: "open",
        draft: false,
        merged: false,
        head: { ref: fields.head, sha: "a".repeat(40), repo: { id: fields.forkId ?? repoId } },
        base: { ref: fields.base ?? "main", sha: "b".repeat(40), repo: { id: repoId } },
      });
      return issue;
    },

    edit(number, change) {
      const issue = github.issues.get(number)!;
      if (change.title !== undefined) issue.title = change.title;
      if (change.body !== undefined) issue.body = change.body;
      if (change.state !== undefined) {
        issue.closed_at = change.state === "closed" ? stamp() : null;
        issue.state = change.state;
      }
      if (change.state_reason !== undefined) issue.state_reason = change.state_reason;
      if (change.labels !== undefined) {
        issue.labels = change.labels.map((label) => ({ name: label, color: "1d76db" }));
      }
      issue.updated_at = stamp();
    },

    addComment(user, number, body) {
      const at = stamp();
      const id = githubId();
      const comment: FakeComment = {
        id,
        number,
        body,
        user,
        html_url: `${web}/issues/${number}#issuecomment-${id}`,
        issue_url: `${api}/issues/${number}`,
        created_at: at,
        updated_at: at,
      };
      github.comments.set(id, comment);
      return comment;
    },

    editComment(id, body) {
      const comment = github.comments.get(id)!;
      comment.body = body;
      comment.updated_at = stamp();
    },

    take() {
      return github.writes.splice(0);
    },
  };
  return github;
};

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

describe.skipIf(!configured)("GitHub thread sync, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
  });
  afterAll(() => world?.cleanup());

  interface Scene {
    readonly id: string;
    readonly repo: string;
    readonly name: string;
    readonly link: LinkRow;
    readonly github: FakeGithub;
    /** People's own GitHub tokens, by user id. */
    readonly tokens: Map<string, string>;
    /** One run of the thread half, its cursors kept on the link as a finished run keeps them. */
    sync(extra?: Partial<ThreadsDeps>): Promise<ThreadsOutcome>;
    issue(number: number): Promise<typeof gitIssues.$inferSelect>;
    issueLinks(): Promise<Array<typeof gitGithubIssueLinks.$inferSelect>>;
    commentLinks(): Promise<Array<typeof gitGithubCommentLinks.$inferSelect>>;
    threadsHere(): Promise<Array<typeof gitIssues.$inferSelect>>;
  }

  const scene = async (
    label: string,
    options: { readonly before?: (repo: string, id: string) => Promise<void> } = {},
  ): Promise<Scene> => {
    const name = `${label}-${world.suffix}`;
    const made = await world.repository(alice, alice.username, name);
    await world.call("PUT", `${made.path}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    await options.before?.(made.path, made.id);
    await sleep(20);
    const repoId = githubId();
    const created = await createLink(made.id, {
      installationId: githubId(),
      githubRepoId: repoId,
      githubOwner: OWNER,
      githubName: name,
      syncCode: false,
      syncIssues: true,
      syncPullRequests: true,
      syncStatuses: true,
      githubMayUpdateProtected: false,
      exclude: [],
      createdByUserId: alice.id,
    });
    if (created === "exists") throw new Error("linked already");
    await sleep(20);
    const github = fakeGithub(repoId, name);
    const tokens = new Map<string, string>();
    const self: Scene = {
      id: made.id,
      repo: made.path,
      name,
      link: created,
      github,
      tokens,
      async sync(extra = {}) {
        const link = (await getLinkById(created.id))!;
        const startedAt = Date.now();
        const outcome = await syncThreads(link, {
          token: APP_TOKEN,
          fetch: () => {
            throw new Error("no network in this suite");
          },
          now: Date.now,
          startedAt,
          deadline: startedAt + 10 * 60 * 1000,
          stillMine: async () => true,
          siteOrigin: SITE,
          botLogin: BOT,
          userToken: async (userId) => tokens.get(userId) ?? null,
          repositoryPath: `${alice.username}/${name}`,
          rest: (token) => github.client(token),
          ...extra,
        });
        await db
          .update(gitGithubLinks)
          .set({ cursors: outcome.cursors })
          .where(eq(gitGithubLinks.id, created.id));
        return outcome;
      },
      async issue(number) {
        const [row] = await db
          .select()
          .from(gitIssues)
          .where(and(eq(gitIssues.repositoryId, made.id), eq(gitIssues.number, number)));
        return row!;
      },
      issueLinks: () =>
        db.select().from(gitGithubIssueLinks).where(eq(gitGithubIssueLinks.linkId, created.id)),
      commentLinks: () =>
        db.select().from(gitGithubCommentLinks).where(eq(gitGithubCommentLinks.linkId, created.id)),
      threadsHere: () => db.select().from(gitIssues).where(eq(gitIssues.repositoryId, made.id)),
    };
    return self;
  };

  /** A GitHub user, connected here to `person` when given. */
  const githubUser = async (login: string, person?: Person): Promise<GhUser> => {
    const user: GhUser = { id: githubId(), login: `${login}-${world.suffix}`, type: "User" };
    if (person) {
      await db.insert(gitGithubAccounts).values({
        userId: person.id,
        githubUserId: user.id!,
        login: user.login,
        connectedAt: new Date(),
      });
    }
    return user;
  };

  const linkOf = async (s: Scene, issueId: string) =>
    (await s.issueLinks()).find((row) => row.issueId === issueId);

  it("writes a GitHub issue here once, under GitHub's number when free, by its author's account", async () => {
    const s = await scene("inbound", {
      // #1 is taken here before the link.
      before: async (repo) => {
        await world.call("POST", `${repo}/issues`, { as: alice, body: { title: "Ours" } });
      },
    });
    const connected = await githubUser("gh-bob", bob);
    const stranger: GhUser = { id: githubId(), login: "someone-else-entirely", type: "User" };
    const first = s.github.openIssue(stranger, { title: "Clashes with ours", number: 1 });
    const second = s.github.openIssue(connected, {
      title: "From a connected account",
      body: "Steps to reproduce",
      labels: ["bug"],
      number: 42,
    });

    expect((await s.sync()).status).toBe("ok");
    expect((await s.sync()).status).toBe("ok");

    const threads = await s.threadsHere();
    expect(threads).toHaveLength(3);
    const byTitle = new Map(threads.map((thread) => [thread.title, thread]));
    const clash = byTitle.get("Clashes with ours")!;
    expect(clash.number).not.toBe(1);
    expect(clash).toMatchObject({
      authorUserId: null,
      importAuthor: stranger.login,
      importSource: "github",
      importId: String(first.id),
    });
    expect(byTitle.get("From a connected account")).toMatchObject({
      number: 42,
      authorUserId: bob.id,
      body: "Steps to reproduce",
    });
    const links = await s.issueLinks();
    expect(links.map((row) => row.githubNumber).sort((a, b) => a - b)).toEqual([1, 42]);
    expect((await linkOf(s, byTitle.get("From a connected account")!.id))?.githubNumber).toBe(
      second.number,
    );
    // The labels came with it; nothing went the other way.
    const listed = await world.call("GET", `${s.repo}/issues/42`, { as: alice });
    expect(listed.body.labels.map((label: { name: string }) => label.name)).toEqual(["bug"]);
    expect(s.github.take()).toEqual([]);
    const [repository] = await db
      .select({ open: gitRepositories.openIssuesCount })
      .from(gitRepositories)
      .where(eq(gitRepositories.id, s.id));
    expect(repository!.open).toBe(3);
  });

  it("opens an issue written here after the link on GitHub, as its author or with a line naming them", async () => {
    const s = await scene("outbound", {
      before: async (repo) => {
        await world.call("POST", `${repo}/issues`, {
          as: alice,
          body: { title: "Before the link" },
        });
      },
    });
    // Everything here since the epoch is read: the issue from before the link still stays here.
    await db
      .update(gitGithubLinks)
      .set({ cursors: { localThreads: new Date(0).toISOString() } })
      .where(eq(gitGithubLinks.id, s.link.id));
    s.tokens.set(bob.id, "fixture-bob-credential-55aa");
    s.github.users.set("fixture-bob-credential-55aa", {
      id: githubId(),
      login: "gh-bob",
      type: "User",
    });

    const byAlice = (
      await world.call("POST", `${s.repo}/issues`, {
        as: alice,
        body: { title: "Alice's", body: "Written here" },
      })
    ).body;
    const byBob = (
      await world.call("POST", `${s.repo}/issues`, {
        as: bob,
        body: { title: "Bob's", body: "Also here" },
      })
    ).body;
    expect((await s.sync()).status).toBe("ok");

    const writes = s.github.take();
    expect(writes.map((write) => write.op)).toEqual(["createIssue", "createIssue"]);
    const aliceWrite = writes.find(
      (write) => (write.fields as { title: string }).title === "Alice's",
    )!;
    expect(aliceWrite.token).toBe(APP_TOKEN);
    expect(aliceWrite.body).toContain("Written here");
    expect(aliceWrite.body).toContain("<!-- infrawrench-sync -->");
    expect(aliceWrite.body).toContain(`Written by ${alice.username} on [git.example.test]`);
    expect(aliceWrite.body).toContain(
      `${SITE}/${alice.username}/${s.name}/issues/${byAlice.number}`,
    );
    const bobWrite = writes.find((write) => (write.fields as { title: string }).title === "Bob's")!;
    expect(bobWrite.token).toBe("fixture-bob-credential-55aa");
    expect(bobWrite.body).toBe("Also here");
    expect([...s.github.issues.values()].map((issue) => issue.title).sort()).toEqual([
      "Alice's",
      "Bob's",
    ]);

    // The next run reads both back (GitHub's cursor is set back) and changes nothing.
    expect((await s.sync()).status).toBe("ok");
    expect(s.github.take()).toEqual([]);
    expect(await s.threadsHere()).toHaveLength(3);
    expect((await s.issue(byBob.number)).body).toBe("Also here");
    expect((await s.issue(byAlice.number)).body).toBe("Written here");
  });

  it("follows the side that changed, and the later one when both did, without bouncing back", async () => {
    const s = await scene("both-ways");
    const reporter = await githubUser("reporter");
    const remote = s.github.openIssue(reporter, { title: "Original", body: "First words" });
    await s.sync();
    s.github.take();
    const here = (await s.threadsHere())[0]!;
    const path = `${s.repo}/issues/${here.number}`;
    await world.call("POST", `${s.repo}/labels`, {
      as: alice,
      body: { name: "triaged", color: "aabbcc" },
    });

    // Only GitHub changed: here follows (title, body, labels, closed as a duplicate).
    s.github.edit(remote.number, {
      title: "Renamed there",
      body: "New words",
      state: "closed",
      state_reason: "duplicate",
      labels: ["wontfix"],
    });
    await s.sync();
    expect(s.github.take()).toEqual([]);
    let row = await s.issue(here.number);
    expect(row).toMatchObject({
      title: "Renamed there",
      body: "New words",
      state: "closed",
      stateReason: "not_planned",
    });
    let labels = (await world.call("GET", path, { as: alice })).body.labels;
    expect(labels.map((label: { name: string }) => label.name)).toEqual(["wontfix"]);

    // Reopened there: here reopens.
    s.github.edit(remote.number, { state: "open", state_reason: "reopened" });
    await s.sync();
    expect(s.github.take()).toEqual([]);
    expect((await s.issue(here.number)).state).toBe("open");

    // Only here changed: GitHub follows, with the reason and the labels.
    await world.call("PATCH", path, {
      as: alice,
      body: {
        title: "Renamed here",
        state: "closed",
        stateReason: "not_planned",
        labels: ["triaged"],
      },
    });
    await s.sync();
    let writes = s.github.take();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      op: "updateIssue",
      token: APP_TOKEN,
      number: remote.number,
      fields: {
        title: "Renamed here",
        body: "New words",
        state: "closed",
        stateReason: "not_planned",
        labels: ["triaged"],
      },
    });
    expect(s.github.issues.get(remote.number)).toMatchObject({
      title: "Renamed here",
      state: "closed",
      state_reason: "not_planned",
    });
    // Our own write comes back on the next run and compares equal.
    await s.sync();
    expect(s.github.take()).toEqual([]);

    // Reopened here: GitHub reopens.
    await world.call("PATCH", path, { as: alice, body: { state: "open" } });
    await s.sync();
    writes = s.github.take();
    expect(writes.map((write) => write.op)).toEqual(["updateIssue"]);
    expect(s.github.issues.get(remote.number)!.state).toBe("open");

    // Both changed, GitHub last: GitHub's wins.
    await world.call("PATCH", path, { as: alice, body: { title: "Here first" } });
    await sleep(20);
    s.github.edit(remote.number, { title: "There second" });
    await s.sync();
    expect(s.github.take()).toEqual([]);
    expect((await s.issue(here.number)).title).toBe("There second");

    // Both changed, here last: ours wins.
    s.github.edit(remote.number, { title: "There first" });
    await sleep(20);
    await world.call("PATCH", path, { as: alice, body: { title: "Here second" } });
    await s.sync();
    writes = s.github.take();
    expect(writes.map((write) => write.op)).toEqual(["updateIssue"]);
    expect(s.github.issues.get(remote.number)!.title).toBe("Here second");
    expect((await s.issue(here.number)).title).toBe("Here second");

    // And settles.
    await s.sync();
    await s.sync();
    expect(s.github.take()).toEqual([]);
    row = await s.issue(here.number);
    labels = (await world.call("GET", path, { as: alice })).body.labels;
    expect(row.title).toBe("Here second");
    expect(labels.map((label: { name: string }) => label.name)).toEqual(["triaged"]);
  });

  it("keeps comments in step both ways, edits and deletions included", async () => {
    // #1 taken here, so GitHub's #1 has another number here.
    const s = await scene("comments", {
      before: async (repo) => {
        await world.call("POST", `${repo}/issues`, { as: alice, body: { title: "Ours" } });
      },
    });
    const reporter = await githubUser("commenter");
    const remote = s.github.openIssue(reporter, { title: "Talked about", number: 1 });
    await s.sync();
    const here = (await s.threadsHere()).find((thread) => thread.title === "Talked about")!;
    expect(here.number).not.toBe(remote.number);
    const path = `${s.repo}/issues/${here.number}`;

    // GitHub's comment comes here once.
    const theirs = s.github.addComment(reporter, remote.number, "From GitHub");
    await s.sync();
    await s.sync();
    let comments = (await world.call("GET", `${path}/comments`, { as: alice })).body.items;
    expect(comments.map((comment: { body: string }) => comment.body)).toEqual(["From GitHub"]);
    expect(s.github.take()).toEqual([]);

    // Ours goes there, by the app with a line naming alice.
    const ours = (
      await world.call("POST", `${path}/comments`, { as: alice, body: { body: "From here" } })
    ).body;
    await s.sync();
    let writes = s.github.take();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      op: "createComment",
      token: APP_TOKEN,
      number: remote.number,
    });
    expect(writes[0]!.body).toContain("From here");
    expect(writes[0]!.body).toContain(`Written by ${alice.username}`);
    // The line links to the thread here, by its number here.
    expect(writes[0]!.body).toContain(
      `(${SITE}/${alice.username}/${s.name}/issues/${here.number})`,
    );
    const postedId = writes[0]!.id!;
    // It does not come back as a new comment.
    await s.sync();
    expect(s.github.take()).toEqual([]);
    comments = (await world.call("GET", `${path}/comments`, { as: alice })).body.items;
    expect(comments).toHaveLength(2);

    // Edited here: edited there, the attribution kept.
    await world.call("PATCH", `${s.repo}/issues/comments/${ours.id}`, {
      as: alice,
      body: { body: "From here, edited" },
    });
    await s.sync();
    writes = s.github.take();
    expect(writes.map((write) => write.op)).toEqual(["updateComment"]);
    expect(s.github.comments.get(postedId)!.body).toMatch(
      /^From here, edited\n\n<!-- infrawrench-sync -->\n<sub>Written by /,
    );
    await s.sync();
    expect(s.github.take()).toEqual([]);

    // Edited there: edited here.
    s.github.editComment(theirs.id, "From GitHub, edited");
    await s.sync();
    expect(s.github.take()).toEqual([]);
    comments = (await world.call("GET", `${path}/comments`, { as: alice })).body.items;
    expect(comments.map((comment: { body: string }) => comment.body)).toEqual([
      "From GitHub, edited",
      "From here, edited",
    ]);

    // Deleted here: deleted there by the next run, and its link goes.
    await world.call("DELETE", `${s.repo}/issues/comments/${ours.id}`, { as: alice });
    await s.sync();
    writes = s.github.take();
    expect(writes).toEqual([{ op: "deleteComment", token: APP_TOKEN, id: postedId }]);
    expect(s.github.comments.has(postedId)).toBe(false);
    expect((await s.commentLinks()).map((row) => row.githubCommentId)).toEqual([theirs.id]);

    // Deleted on GitHub (the webhook's path): the copy here goes, and the count with it.
    expect((await s.issue(here.number)).commentsCount).toBe(1);
    expect(await deleteLinkedComment(s.link.id, theirs.id)).toBe(true);
    expect(await deleteLinkedComment(s.link.id, theirs.id)).toBe(false);
    s.github.comments.delete(theirs.id);
    expect(await s.commentLinks()).toEqual([]);
    expect(await db.select().from(gitComments).where(eq(gitComments.issueId, here.id))).toEqual([]);
    expect((await s.issue(here.number)).commentsCount).toBe(0);
    await s.sync();
    expect(s.github.take()).toEqual([]);
  });

  it("links GitHub's pull request from the repository's own branch to the branch page, not a fork's", async () => {
    const s = await scene("pulls");
    const storage = world.storage.repository(s.id);
    storage.branches.set("feature", world.storage.nextOid());
    const page = (
      await world.call("POST", `${s.repo}/branch-pages`, {
        as: alice,
        body: { title: "Named here", head: "feature", base: "main", draft: true },
      })
    ).body;
    const contributor = await githubUser("contributor");
    const own = s.github.openPull(contributor, {
      title: "Named on GitHub",
      body: "Why it changes",
      head: "feature",
    });
    const fork = s.github.openPull(contributor, {
      title: "From a fork",
      head: "feature",
      forkId: githubId(),
    });

    expect((await s.sync()).status).toBe("ok");
    const links = await s.issueLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ githubNumber: own.number, isPullRequest: true });
    const row = await s.issue(page.number);
    expect(links[0]!.issueId).toBe(row.id);
    // GitHub's title and description win the first time.
    expect(row).toMatchObject({ title: "Named on GitHub", body: "Why it changes" });
    // Nothing was written to GitHub, and the fork's pull request is left there.
    expect(s.github.take()).toEqual([]);
    expect((await s.threadsHere()).some((thread) => thread.title === "From a fork")).toBe(false);
    expect(fork.number).not.toBe(own.number);

    // Settles: the page changed here only by the run itself.
    await s.sync();
    expect(s.github.take()).toEqual([]);
  });

  it("looks again for a pull request whose branch page is not here yet", async () => {
    const s = await scene("deferred");
    const contributor = await githubUser("early");
    // An hour old: well before where GitHub's cursor would go otherwise.
    const pull = s.github.openPull(contributor, {
      title: "Ahead of the page",
      head: "early",
      at: new Date(Date.now() - 60 * 60 * 1000),
    });
    const outcome = await s.sync();
    expect(outcome.status).toBe("ok");
    expect(await s.issueLinks()).toEqual([]);
    // GitHub's cursor stays on the pull request, so the next run reads it again.
    expect(Date.parse(outcome.cursors.githubThreads!)).toBe(Date.parse(pull.updated_at));

    world.storage.repository(s.id).branches.set("early", world.storage.nextOid());
    const page = (
      await world.call("POST", `${s.repo}/branch-pages`, {
        as: alice,
        body: { title: "Opened by the push", head: "early", base: "main" },
      })
    ).body;
    await s.sync();
    const links = await s.issueLinks();
    expect(links).toHaveLength(1);
    expect(links[0]!.githubNumber).toBe(pull.number);
    expect((await s.issue(page.number)).title).toBe("Ahead of the page");
    // It was linked, not opened again on GitHub.
    expect(s.github.take()).toEqual([]);
  });

  it("opens a pull request on GitHub for a branch page ready for review, not for a draft", async () => {
    const s = await scene("outbound-pulls");
    const storage = world.storage.repository(s.id);
    storage.branches.set("ready", world.storage.nextOid());
    storage.branches.set("drafty", world.storage.nextOid());
    const ready = (
      await world.call("POST", `${s.repo}/branch-pages`, {
        as: alice,
        body: { title: "Ready one", head: "ready", base: "main", draft: false },
      })
    ).body;
    const draft = (
      await world.call("POST", `${s.repo}/branch-pages`, {
        as: alice,
        body: { title: "Draft one", head: "drafty", base: "main", draft: true },
      })
    ).body;
    await s.sync();
    let writes = s.github.take();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      op: "createPull",
      token: APP_TOKEN,
      fields: { title: "Ready one", head: "ready", base: "main", draft: false },
    });
    expect(writes[0]!.body).toContain(`Written by ${alice.username}`);
    const readyRow = await s.issue(ready.number);
    expect((await linkOf(s, readyRow.id))?.isPullRequest).toBe(true);
    const draftRow = await s.issue(draft.number);
    expect(await linkOf(s, draftRow.id)).toBeUndefined();

    // Settles: its own pull request comes back from GitHub and compares equal.
    await s.sync();
    expect(s.github.take()).toEqual([]);

    // Marked ready: the next run opens one for it.
    await world.call("PUT", `${pagePath(s.repo, "drafty")}/draft`, {
      as: alice,
      body: { draft: false },
    });
    await s.sync();
    writes = s.github.take();
    expect(writes.map((write) => write.op)).toEqual(["createPull"]);
    expect(writes[0]!.fields).toMatchObject({ head: "drafty" });
    expect((await linkOf(s, draftRow.id))?.isPullRequest).toBe(true);
    expect([...s.github.pulls.values()].map((pull) => pull.head.ref).sort()).toEqual([
      "drafty",
      "ready",
    ]);
  });

  it("sends statuses reported here and not those copied from GitHub", async () => {
    const s = await scene("statuses");
    const sha = "c".repeat(40);
    await db.insert(gitCommitStatuses).values([
      {
        id: newId(),
        repositoryId: s.id,
        sha,
        context: "Infrawrench CI / test",
        state: "success",
        description: "All passed",
        targetUrl: `${SITE}/runs/1`,
      },
      {
        id: newId(),
        repositoryId: s.id,
        sha,
        context: "external / lint",
        state: "failure",
        description: null,
        targetUrl: null,
        source: "github",
      },
    ]);
    const outcome = await s.sync();
    expect(outcome).toMatchObject({ status: "ok", statuses: 1 });
    expect(s.github.statuses).toEqual([
      { sha, context: "Infrawrench CI / test", state: "success", token: APP_TOKEN },
    ]);
  });

  it("passes over an issue GitHub cannot take and sends the rest", async () => {
    const s = await scene("too-long");
    const long = (
      await world.call("POST", `${s.repo}/issues`, {
        as: alice,
        body: { title: "Too long for GitHub", body: "x".repeat(70_000) },
      })
    ).body;
    await world.call("POST", `${s.repo}/issues`, {
      as: alice,
      body: { title: "Fits", body: "Short" },
    });
    const outcome = await s.sync();
    expect(outcome).toMatchObject({ status: "ok", skipped: 1, issues: 1 });
    const writes = s.github.take();
    expect(writes.map((write) => (write.fields as { title: string }).title)).toEqual(["Fits"]);
    expect(await linkOf(s, (await s.issue(long.number)).id)).toBeUndefined();
  });

  it("goes on past more rows changed at one instant than a run reads, sending each once", async () => {
    const s = await scene("one-instant");
    const at = new Date(Date.now() - 60 * 60 * 1000);
    await db
      .update(gitGithubLinks)
      .set({ cursors: { localStatuses: new Date(at.getTime() - 1000).toISOString() } })
      .where(eq(gitGithubLinks.id, s.link.id));
    const sha = "d".repeat(40);
    // More than a run's batch of a hundred, every one changed at the same millisecond.
    await db.insert(gitCommitStatuses).values(
      Array.from({ length: 150 }, (_, i) => ({
        id: newId(),
        repositoryId: s.id,
        sha,
        context: `check ${String(i).padStart(3, "0")}`,
        state: "success" as const,
        createdAt: at,
        updatedAt: at,
      })),
    );
    let runs = 0;
    while (runs < 10) {
      runs++;
      const outcome = await s.sync({ maxRequests: 60 });
      if (outcome.status === "ok") break;
      expect(outcome.status).toBe("partial");
    }
    const sent = s.github.statuses.map((status) => status.context);
    expect(new Set(sent).size).toBe(150);
    expect(sent).toHaveLength(150);
    expect(runs).toBeLessThan(10);
  });

  it("stops at its request budget and carries on in the next run, through the job", async () => {
    const s = await scene("budget");
    s.github.pageSize = 2;
    const reporter = await githubUser("many");
    // Spaced well apart, so a cursor set a second back never re-reads a whole page.
    const base = Date.now() - 60 * 60 * 1000;
    for (let i = 0; i < 5; i++) {
      s.github.openIssue(reporter, { title: `Issue ${i + 1}`, at: new Date(base + i * 10_000) });
    }
    const overrides = (maxRequests: number) => ({
      config: null,
      token: async () => APP_TOKEN,
      threads: {
        rest: (token: string) => s.github.client(token),
        userToken: async () => null,
        botLogin: BOT,
        maxRequests,
      },
    });

    // Two requests: two pages, then out of budget.
    expect(await runGithubSyncJob(world.env, s.link.id, overrides(2))).toEqual({ again: 0 });
    let link = (await getLinkById(s.link.id))!;
    expect(link).toMatchObject({ lastResult: { issues: 4 }, syncedGeneration: 0, attempts: 0 });
    expect(link.leaseToken).toBeNull();
    expect(await s.threadsHere()).toHaveLength(4);
    // The issues' cursor moves to where it stopped; the comments' listing was never reached.
    expect(link.cursors.githubComments).toBeUndefined();
    const stopped = Date.parse(link.cursors.githubThreads!);
    expect(stopped).toBeGreaterThan(base);
    expect(stopped).toBeLessThan(base + 4 * 10_000);

    // The rest, without duplicates.
    expect(await runGithubSyncJob(world.env, s.link.id, overrides(300))).toEqual({});
    link = (await getLinkById(s.link.id))!;
    expect(link).toMatchObject({ lastStatus: "ok", syncedGeneration: link.pendingGeneration });
    const titles = (await s.threadsHere()).map((thread) => thread.title).sort();
    expect(titles).toEqual(["Issue 1", "Issue 2", "Issue 3", "Issue 4", "Issue 5"]);
    expect(await s.issueLinks()).toHaveLength(5);
  });

  it("waits out a rate limit and loses nothing to it", async () => {
    const s = await scene("rate-limit");
    s.github.pageSize = 2;
    const reporter = await githubUser("limited");
    const base = Date.now() - 60 * 60 * 1000;
    const issues = [0, 1, 2].map((i) =>
      s.github.openIssue(reporter, { title: `Limited ${i + 1}`, at: new Date(base + i * 10_000) }),
    );
    s.github.addComment(reporter, issues[0]!.number, "Comment before the limit");
    const until = Date.now() + 30 * 60 * 1000;
    s.github.waitOn = { op: "issuesChanged", page: 2, until };

    const overrides = {
      config: null,
      token: async () => APP_TOKEN,
      threads: {
        rest: (token: string) => s.github.client(token),
        userToken: async () => null,
        botLogin: BOT,
      },
    };
    expect(await runGithubSyncJob(world.env, s.link.id, overrides)).toEqual({});
    let link = (await getLinkById(s.link.id))!;
    expect(link.nextAttemptAt.getTime()).toBe(until);
    expect(link.syncedGeneration).toBe(0);
    expect(link.attempts).toBe(0);
    // The issues' cursor moves to where the limit stopped it; the comments' listing was never reached.
    expect(link.cursors.githubComments).toBeUndefined();
    expect(Date.parse(link.cursors.githubThreads!)).toBeLessThan(base + 2 * 10_000);
    expect(await s.threadsHere()).toHaveLength(2);
    // Not due before the limit lifts.
    expect(await runGithubSyncJob(world.env, s.link.id, overrides)).toEqual({});
    expect((await getLinkById(s.link.id))!.lastAttemptAt).toEqual(link.lastAttemptAt);

    await requestLinkSync(s.id);
    expect(await runGithubSyncJob(world.env, s.link.id, overrides)).toEqual({});
    link = (await getLinkById(s.link.id))!;
    expect(link.lastStatus).toBe("ok");
    expect((await s.threadsHere()).map((thread) => thread.title).sort()).toEqual([
      "Limited 1",
      "Limited 2",
      "Limited 3",
    ]);
    expect(await s.commentLinks()).toHaveLength(1);
    expect(s.github.take()).toEqual([]);
  });
});
