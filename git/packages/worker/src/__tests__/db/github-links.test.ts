/**
 * The rows around a linked GitHub repository, against a real Postgres: the
 * link's lease, generations and backoff (`github/links.ts`), a person's
 * GitHub sign-in and their sealed tokens (`github/accounts.ts`), and the
 * webhook's few writes (`github/webhook.ts`): a status or check run copied
 * here, a comment deleted on GitHub, a rename, and the app's lost access.
 *
 * GitHub is a `fetch` played here; nobody and nothing in it is real.
 */
import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  gitComments,
  gitCommitStatuses,
  gitGithubAccounts,
  gitGithubCommentLinks,
  gitGithubLinks,
  gitIssues,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../../db/client";
import type { Env } from "../../env";
import {
  beginGithubSignIn,
  completeGithubSignIn,
  getGithubAccount,
  userToken,
} from "../../github/accounts";
import type { GithubAppConfig, GithubAppDeps } from "../../github/app";
import {
  type LinkRow,
  claimLink,
  createLink,
  disableLinks,
  finishLinkRun,
  recordLinkProgress,
  getLinkById,
  linksDue,
  markLinkPending,
  renewLinkLease,
  requestLinkSync,
  updateLink,
} from "../../github/links";
import { linkComment } from "../../github/threads-store";
import { handleGithubWebhook } from "../../github/webhook";
import { type Person, type World, configured, makeWorld } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

const CONFIG: GithubAppConfig = {
  appId: "424242",
  slug: "iw-forge-fixture",
  clientId: "fixture-client-id-0b1c",
  clientSecret: "fixture-client-secret-9e8d",
  privateKey: "not used here",
  webhookSecret: "fixture-webhook-secret-4a5b",
};
const REDIRECT = "https://git.example.test/-/github/callback";

let idSeed = 2_000_000 + Math.floor(Math.random() * 900_000_000);
const githubId = (): number => ++idSeed;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const near = (date: Date | null, at: number, slackMs = 5_000) => {
  expect(date).not.toBeNull();
  expect(Math.abs(date!.getTime() - at)).toBeLessThan(slackMs);
};

describe.skipIf(!configured)("GitHub links, sign-ins and webhooks, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let repoCount = 0;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
  });
  afterAll(() => world?.cleanup());

  /** A repository of alice's, linked to a GitHub repository of its own. */
  const linked = async (
    options: { readonly installationId?: number; readonly syncStatuses?: boolean } = {},
  ): Promise<{ readonly repositoryId: string; readonly repo: string; readonly link: LinkRow }> => {
    const name = `linked-${++repoCount}`;
    const made = await world.repository(alice, alice.username, name);
    const link = await createLink(made.id, {
      installationId: options.installationId ?? githubId(),
      githubRepoId: githubId(),
      githubOwner: "acme-example",
      githubName: name,
      syncCode: false,
      syncIssues: true,
      syncPullRequests: true,
      syncStatuses: options.syncStatuses ?? true,
      githubMayUpdateProtected: false,
      exclude: [],
      createdByUserId: alice.id,
    });
    if (link === "exists") throw new Error("linked already");
    return { repositoryId: made.id, repo: made.path, link };
  };

  // -------------------------------------------------------------------------
  // links.ts
  // -------------------------------------------------------------------------

  describe("a link's runs", () => {
    it("is linked once on either side", async () => {
      const { repositoryId, link } = await linked();
      const again = {
        installationId: link.installationId,
        githubRepoId: githubId(),
        githubOwner: "acme-example",
        githubName: "other",
        syncCode: true,
        syncIssues: true,
        syncPullRequests: true,
        syncStatuses: true,
        githubMayUpdateProtected: false,
        exclude: [],
        createdByUserId: null,
      };
      expect(await createLink(repositoryId, again)).toBe("exists");
      const other = await world.repository(alice, alice.username, `linked-${++repoCount}`);
      expect(await createLink(other.id, { ...again, githubRepoId: link.githubRepoId })).toBe(
        "exists",
      );
    });

    it("is taken by one run at a time, and records what each kind of run leaves", async () => {
      const { repositoryId, link } = await linked();
      expect(link).toMatchObject({ pendingGeneration: 1, syncedGeneration: 0, attempts: 0 });
      expect(await linksDue()).toContain(link.id);

      // Only once while leased.
      const claimed = (await claimLink(link.id, "run-a"))!;
      expect(claimed).not.toBeNull();
      expect(await claimLink(link.id, "run-b")).toBeNull();
      expect(await linksDue()).not.toContain(link.id);
      expect(await renewLinkLease(claimed, "run-a")).toBe(true);
      expect(await renewLinkLease(claimed, "run-b")).toBe(false);
      // Progress is the lease holder's to write, and the run's end clears it.
      const progress = {
        step: "githubComments" as const,
        startedAt: "2026-01-03T00:00:00.000Z",
        result: { pulled: 1, pushed: 0, conflicts: [], issues: 4, comments: 2, statuses: 0 },
      };
      await recordLinkProgress(link.id, "run-b", progress);
      expect((await getLinkById(link.id))!.progress).toBeNull();
      await recordLinkProgress(link.id, "run-a", progress);
      expect((await getLinkById(link.id))!.progress).toEqual(progress);
      // A finish by a run that does not hold it records nothing.
      expect(
        await finishLinkRun(claimed, "run-b", { status: "ok", error: null, result: null }),
      ).toBeNull();

      // A push here while it runs: the run ends owing another.
      expect(await markLinkPending(repositoryId)).toBe(link.id);
      expect(
        await finishLinkRun(claimed, "run-a", {
          status: "ok",
          error: null,
          result: { pulled: 0, pushed: 0, conflicts: [], issues: 1, comments: 0, statuses: 0 },
          cursors: {
            githubThreads: "2026-01-01T00:00:00.000Z",
            localThreads: "2026-01-02T00:00:00.000Z",
          },
        }),
      ).toEqual({ owed: true });
      let row = (await getLinkById(link.id))!;
      expect(row).toMatchObject({
        pendingGeneration: 2,
        syncedGeneration: 1,
        lastStatus: "ok",
        lastError: null,
        attempts: 0,
        leaseToken: null,
        leaseUntil: null,
        progress: null,
        lastResult: { issues: 1 },
        cursors: {
          githubThreads: "2026-01-01T00:00:00.000Z",
          localThreads: "2026-01-02T00:00:00.000Z",
        },
      });
      expect(row.lastSyncedAt).not.toBeNull();

      // Nothing new: owed nothing more.
      let run = (await claimLink(link.id, "run-c"))!;
      expect(
        await finishLinkRun(run, "run-c", { status: "ok", error: null, result: null }),
      ).toEqual({ owed: false });
      row = (await getLinkById(link.id))!;
      expect(row.syncedGeneration).toBe(2);
      expect(await claimLink(link.id, "run-d")).toBeNull();

      // Partial: owed at once, nothing marked synced, an earlier failure cleared.
      await db
        .update(gitGithubLinks)
        .set({ lastStatus: "error", lastError: "The target refused one ref" })
        .where(eq(gitGithubLinks.id, link.id));
      await requestLinkSync(repositoryId);
      run = (await claimLink(link.id, "run-e"))!;
      expect(
        await finishLinkRun(run, "run-e", { status: "partial", error: null, result: null }),
      ).toEqual({ owed: true });
      row = (await getLinkById(link.id))!;
      expect(row).toMatchObject({
        pendingGeneration: 3,
        syncedGeneration: 2,
        attempts: 0,
        lastStatus: null,
        lastError: null,
      });
      near(row.nextAttemptAt, Date.now());

      // Errors back off: a minute, then two.
      run = (await claimLink(link.id, "run-f"))!;
      expect(
        await finishLinkRun(run, "run-f", { status: "error", error: "It broke", result: null }),
      ).toEqual({ owed: false });
      row = (await getLinkById(link.id))!;
      expect(row).toMatchObject({ attempts: 1, lastStatus: "error", lastError: "It broke" });
      expect(row.syncedGeneration).toBe(2);
      near(row.nextAttemptAt, Date.now() + 60_000);
      expect(await claimLink(link.id, "run-g")).toBeNull();
      await db
        .update(gitGithubLinks)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(gitGithubLinks.id, link.id));
      run = (await claimLink(link.id, "run-g"))!;
      await finishLinkRun(run, "run-g", { status: "error", error: "Still broken", result: null });
      row = (await getLinkById(link.id))!;
      expect(row.attempts).toBe(2);
      near(row.nextAttemptAt, Date.now() + 120_000);

      // A rate limit: back when GitHub says, the failures forgiven, the last status kept.
      await db
        .update(gitGithubLinks)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(gitGithubLinks.id, link.id));
      run = (await claimLink(link.id, "run-h"))!;
      const until = new Date(Date.now() + 45 * 60 * 1000);
      expect(
        await finishLinkRun(run, "run-h", {
          status: "wait",
          error: null,
          result: null,
          waitUntil: until,
        }),
      ).toEqual({ owed: false });
      row = (await getLinkById(link.id))!;
      expect(row).toMatchObject({ attempts: 0, lastStatus: "error", syncedGeneration: 2 });
      expect(row.nextAttemptAt).toEqual(until);
      expect(await linksDue()).not.toContain(link.id);

      // Sync now: due at once whatever came before.
      await requestLinkSync(repositoryId);
      expect(await linksDue()).toContain(link.id);
    });

    it("is turned off when the app loses access, and back on by hand", async () => {
      const installationId = githubId();
      const first = await linked({ installationId });
      const second = await linked({ installationId });
      const elsewhere = await linked();
      await disableLinks({ installationId }, "The app was removed");
      for (const { link } of [first, second]) {
        const row = (await getLinkById(link.id))!;
        expect(row).toMatchObject({
          enabled: false,
          lastStatus: "error",
          lastError: "The app was removed",
        });
        expect(await claimLink(link.id, "run")).toBeNull();
        expect(await linksDue()).not.toContain(link.id);
      }
      expect((await getLinkById(elsewhere.link.id))!.enabled).toBe(true);

      // A push to a link that is off owes nothing.
      expect(await markLinkPending(first.repositoryId)).toBeNull();
      expect((await getLinkById(first.link.id))!.pendingGeneration).toBe(1);

      // By the repository too.
      await disableLinks({ githubRepoId: elsewhere.link.githubRepoId }, "Taken out");
      expect((await getLinkById(elsewhere.link.id))!).toMatchObject({
        enabled: false,
        lastError: "Taken out",
      });

      // Turned back on: a clean slate, due at once.
      const row = (await updateLink(first.repositoryId, { enabled: true }))!;
      expect(row).toMatchObject({
        enabled: true,
        lastError: null,
        attempts: 0,
        pendingGeneration: 2,
      });
      expect(await claimLink(first.link.id, "run")).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // accounts.ts
  // -------------------------------------------------------------------------

  describe("a person's GitHub account", () => {
    /** GitHub's token endpoint and `/user`, for codes and refresh tokens handed out here. */
    const oauth = () => {
      const codes = new Map<
        string,
        { id: number; login: string; access: string; refresh: string }
      >();
      const refreshes = new Map<string, { access: string; refresh: string }>();
      const users = new Map<string, { id: number; login: string }>();
      const calls: Array<{ url: string; form: Record<string, string> | null }> = [];
      const deps: GithubAppDeps = {
        now: Date.now,
        fetch: async (url, init) => {
          const form =
            typeof init.body === "string"
              ? Object.fromEntries(new URLSearchParams(init.body))
              : null;
          calls.push({ url, form });
          if (url === "https://github.com/login/oauth/access_token") {
            if (form?.["client_id"] !== CONFIG.clientId) return json({ error: "bad_client" });
            if (form["grant_type"] === "refresh_token") {
              const next = refreshes.get(form["refresh_token"] ?? "");
              if (!next) return json({ error: "bad_refresh_token" });
              refreshes.delete(form["refresh_token"]!);
              return json({
                access_token: next.access,
                refresh_token: next.refresh,
                expires_in: 28_800,
              });
            }
            const grant = codes.get(form["code"] ?? "");
            if (!grant || !form["code_verifier"]) return json({ error: "bad_verification_code" });
            codes.delete(form["code"]!);
            users.set(grant.access, { id: grant.id, login: grant.login });
            return json({
              access_token: grant.access,
              refresh_token: grant.refresh,
              expires_in: 28_800,
            });
          }
          if (url === "https://api.github.com/user") {
            const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "");
            const user = users.get(token ?? "");
            return user ? json(user) : json({ message: "Bad credentials" }, 401);
          }
          return json({ message: "Not Found" }, 404);
        },
      };
      return { codes, refreshes, users, calls, deps };
    };

    const stateOf = (url: string): string => new URL(url).searchParams.get("state")!;

    it("connects once per sign-in, only for the person who began it, and one account each", async () => {
      const github = oauth();
      const ghId = githubId();
      github.codes.set("code-1", {
        id: ghId,
        login: "gh-alice",
        access: "fixture-access-1",
        refresh: "fixture-refresh-1",
      });
      const url = await beginGithubSignIn(CONFIG, alice.id, REDIRECT, "/settings/github");
      expect(new URL(url).searchParams.get("code_challenge_method")).toBe("S256");
      const state = stateOf(url);

      // Somebody else with alice's state: nothing, and her state is still good.
      expect(
        await completeGithubSignIn(CONFIG, github.deps, bob.id, state, "code-1", REDIRECT, "/"),
      ).toBeNull();
      expect(
        await completeGithubSignIn(CONFIG, github.deps, alice.id, state, "code-1", REDIRECT, "/"),
      ).toEqual({ kind: "connected", returnTo: "/settings/github" });
      // Spent.
      expect(
        await completeGithubSignIn(CONFIG, github.deps, alice.id, state, "code-1", REDIRECT, "/"),
      ).toBeNull();
      const row = (await getGithubAccount(alice.id))!;
      expect(row).toMatchObject({ githubUserId: ghId, login: "gh-alice", oauthState: null });
      expect(row.connectedAt).not.toBeNull();
      near(row.tokenExpiresAt, Date.now() + 28_800_000);
      // Sealed, not stored as they came.
      expect(row.credentialsCiphertext).not.toContain("fixture-access-1");
      expect(await userToken(CONFIG, github.deps, alice.id)).toBe("fixture-access-1");

      // The same GitHub account for bob: refused, alice keeps it.
      github.codes.set("code-2", {
        id: ghId,
        login: "gh-alice",
        access: "fixture-access-2",
        refresh: "fixture-refresh-2",
      });
      const bobState = stateOf(await beginGithubSignIn(CONFIG, bob.id, REDIRECT, "//evil.example"));
      expect(
        await completeGithubSignIn(
          CONFIG,
          github.deps,
          bob.id,
          bobState,
          "code-2",
          REDIRECT,
          "/back",
        ),
      ).toEqual({ kind: "taken", returnTo: "/back" });
      expect((await getGithubAccount(bob.id))!.githubUserId).toBeNull();
      expect(await userToken(CONFIG, github.deps, bob.id)).toBeNull();
      expect((await getGithubAccount(alice.id))!.githubUserId).toBe(ghId);

      // A code GitHub refuses: failed, and spent all the same.
      const carolState = stateOf(await beginGithubSignIn(CONFIG, carol.id, REDIRECT, "/x"));
      expect(
        await completeGithubSignIn(
          CONFIG,
          github.deps,
          carol.id,
          carolState,
          "nope",
          REDIRECT,
          "/",
        ),
      ).toEqual({ kind: "failed", returnTo: "/x" });
      expect(
        await completeGithubSignIn(
          CONFIG,
          github.deps,
          carol.id,
          carolState,
          "nope",
          REDIRECT,
          "/",
        ),
      ).toBeNull();
    });

    it("renews an access token about to expire with the refresh token, and seals the new pair", async () => {
      const github = oauth();
      const person = await world.person(`renew`);
      github.codes.set("code-r", {
        id: githubId(),
        login: "gh-renew",
        access: "fixture-access-old",
        refresh: "fixture-refresh-old",
      });
      const state = stateOf(await beginGithubSignIn(CONFIG, person.id, REDIRECT, "/"));
      expect(
        (await completeGithubSignIn(CONFIG, github.deps, person.id, state, "code-r", REDIRECT, "/"))
          ?.kind,
      ).toBe("connected");
      const before = (await getGithubAccount(person.id))!;

      // Four minutes left: renewed.
      await db
        .update(gitGithubAccounts)
        .set({ tokenExpiresAt: new Date(Date.now() + 4 * 60 * 1000) })
        .where(eq(gitGithubAccounts.userId, person.id));
      github.refreshes.set("fixture-refresh-old", {
        access: "fixture-access-new",
        refresh: "fixture-refresh-new",
      });
      github.calls.length = 0;
      expect(await userToken(CONFIG, github.deps, person.id)).toBe("fixture-access-new");
      expect(github.calls).toHaveLength(1);
      expect(github.calls[0]!.form).toMatchObject({
        grant_type: "refresh_token",
        refresh_token: "fixture-refresh-old",
      });
      const after = (await getGithubAccount(person.id))!;
      expect(after.credentialsCiphertext).not.toBe(before.credentialsCiphertext);
      near(after.tokenExpiresAt, Date.now() + 28_800_000);

      // The new one is used as it is until it nears its end.
      github.calls.length = 0;
      expect(await userToken(CONFIG, github.deps, person.id)).toBe("fixture-access-new");
      expect(github.calls).toEqual([]);

      // Expired, and the refresh token refused (it was spent): none.
      await db
        .update(gitGithubAccounts)
        .set({ tokenExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(gitGithubAccounts.userId, person.id));
      expect(await userToken(CONFIG, github.deps, person.id)).toBeNull();
      // But the pair sealed last is the one it asked with.
      expect(github.calls.at(-1)!.form).toMatchObject({ refresh_token: "fixture-refresh-new" });
    });
  });

  // -------------------------------------------------------------------------
  // webhook.ts
  // -------------------------------------------------------------------------

  describe("the webhook", () => {
    const env = (): Env =>
      ({
        ...world.env,
        GITHUB_SYNC_APP_ID: CONFIG.appId,
        GITHUB_SYNC_APP_SLUG: CONFIG.slug,
        GITHUB_SYNC_CLIENT_ID: CONFIG.clientId,
        GITHUB_SYNC_CLIENT_SECRET: CONFIG.clientSecret,
        GITHUB_SYNC_PRIVATE_KEY: CONFIG.privateKey,
        GITHUB_SYNC_WEBHOOK_SECRET: CONFIG.webhookSecret,
      }) as Env;

    const enqueued: string[] = [];
    const deliver = async (event: string, payload: unknown, secret = CONFIG.webhookSecret) => {
      const body = JSON.stringify(payload);
      const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
      const response = await handleGithubWebhook(
        new Request("https://git.example.test/-/github/webhook", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-github-event": event,
            "x-hub-signature-256": signature,
          },
          body,
        }),
        env(),
        { enqueue: async (linkId) => void enqueued.push(linkId) },
      );
      return response.status;
    };
    const repositoryOf = (link: LinkRow) => ({
      id: link.githubRepoId,
      name: link.githubName,
      owner: { login: link.githubOwner },
    });
    const statusesOf = (repositoryId: string) =>
      db.select().from(gitCommitStatuses).where(eq(gitCommitStatuses.repositoryId, repositoryId));

    it("refuses a delivery it cannot verify", async () => {
      const { link } = await linked();
      expect(
        await deliver("issues", { action: "opened", repository: repositoryOf(link) }, "wrong"),
      ).toBe(401);
      expect((await getLinkById(link.id))!.pendingGeneration).toBe(1);
    });

    it("copies GitHub's statuses and check runs, never over one reported here, never the app's own", async () => {
      const { repositoryId, link } = await linked();
      const sha = "d".repeat(40);
      await db.insert(gitCommitStatuses).values({
        id: newId(),
        repositoryId,
        sha,
        context: "shared",
        state: "success",
        description: "Ours",
      });
      const status = (context: string, state: string, sender = "a-person") =>
        deliver("status", {
          sha,
          context,
          state,
          description: "From GitHub",
          target_url: "https://ci.example.test/1",
          repository: repositoryOf(link),
          sender: { login: sender },
        });

      expect(await status("external / build", "pending")).toBe(202);
      expect(await status("external / build", "failure")).toBe(202);
      expect(await status("shared", "failure")).toBe(202);
      expect(await status("from-the-app", "success", `${CONFIG.slug}[bot]`)).toBe(202);
      expect(
        await deliver("check_run", {
          action: "completed",
          repository: repositoryOf(link),
          sender: { login: "a-person" },
          check_run: {
            name: "lint",
            head_sha: sha,
            status: "completed",
            conclusion: "cancelled",
            html_url: "https://ci.example.test/2",
            output: { title: "Stopped" },
            app: { id: 7 },
          },
        }),
      ).toBe(202);
      expect(
        await deliver("check_run", {
          action: "completed",
          repository: repositoryOf(link),
          check_run: {
            name: "our-own-check",
            head_sha: sha,
            status: "completed",
            conclusion: "success",
            app: { id: Number(CONFIG.appId) },
          },
        }),
      ).toBe(202);

      const rows = new Map((await statusesOf(repositoryId)).map((row) => [row.context, row]));
      expect([...rows.keys()].sort()).toEqual(["external / build", "lint", "shared"]);
      expect(rows.get("external / build")).toMatchObject({
        state: "failure",
        source: "github",
        description: "From GitHub",
        targetUrl: "https://ci.example.test/1",
      });
      expect(rows.get("shared")).toMatchObject({
        state: "success",
        source: null,
        description: "Ours",
      });
      expect(rows.get("lint")).toMatchObject({
        state: "error",
        source: "github",
        description: "Stopped",
      });
      // None of it asks for a run.
      expect((await getLinkById(link.id))!.pendingGeneration).toBe(1);

      // A link that keeps no statuses copies none.
      const quiet = await linked({ syncStatuses: false });
      expect(
        await deliver("status", {
          sha,
          context: "external / build",
          state: "success",
          repository: repositoryOf(quiet.link),
          sender: { login: "a-person" },
        }),
      ).toBe(202);
      expect(await statusesOf(quiet.repositoryId)).toEqual([]);
    });

    it("owes a run for a change on GitHub, but not for the app's own", async () => {
      const { link } = await linked();
      enqueued.length = 0;
      expect(
        await deliver("issues", {
          action: "opened",
          repository: repositoryOf(link),
          sender: { login: "a-person" },
        }),
      ).toBe(202);
      expect(enqueued).toEqual([link.id]);
      expect((await getLinkById(link.id))!.pendingGeneration).toBe(2);
      expect(
        await deliver("issue_comment", {
          action: "created",
          repository: repositoryOf(link),
          sender: { login: `${CONFIG.slug}[bot]` },
          comment: { id: 5 },
        }),
      ).toBe(202);
      expect(enqueued).toEqual([link.id]);
      expect((await getLinkById(link.id))!.pendingGeneration).toBe(2);
    });

    it("deletes the copy here of a comment deleted on GitHub", async () => {
      const { repositoryId, repo, link } = await linked();
      const issue = (
        await world.call("POST", `${repo}/issues`, { as: alice, body: { title: "Linked" } })
      ).body;
      const comment = (
        await world.call("POST", `${repo}/issues/${issue.number}/comments`, {
          as: alice,
          body: { body: "Also on GitHub" },
        })
      ).body;
      const githubCommentId = githubId();
      await linkComment({
        linkId: link.id,
        githubCommentId,
        commentId: comment.id,
        githubNumber: 9,
        syncedDigest: "x",
      });
      expect(
        await deliver("issue_comment", {
          action: "deleted",
          repository: repositoryOf(link),
          sender: { login: "a-person" },
          comment: { id: githubCommentId },
        }),
      ).toBe(202);
      expect(await db.select().from(gitComments).where(eq(gitComments.id, comment.id))).toEqual([]);
      expect(
        await db
          .select()
          .from(gitGithubCommentLinks)
          .where(eq(gitGithubCommentLinks.linkId, link.id)),
      ).toEqual([]);
      const [row] = await db
        .select({ count: gitIssues.commentsCount })
        .from(gitIssues)
        .where(and(eq(gitIssues.repositoryId, repositoryId), eq(gitIssues.number, issue.number)));
      expect(row!.count).toBe(0);
    });

    it("follows a rename and turns links off when the app is removed", async () => {
      const installationId = githubId();
      const first = await linked({ installationId });
      const second = await linked({ installationId });
      const other = await linked();

      expect(
        await deliver("repository", {
          action: "renamed",
          repository: {
            id: first.link.githubRepoId,
            name: "new-name",
            owner: { login: "new-owner" },
          },
        }),
      ).toBe(202);
      expect((await getLinkById(first.link.id))!).toMatchObject({
        githubOwner: "new-owner",
        githubName: "new-name",
      });

      expect(
        await deliver("installation", { action: "deleted", installation: { id: installationId } }),
      ).toBe(202);
      expect((await getLinkById(first.link.id))!.enabled).toBe(false);
      expect((await getLinkById(second.link.id))!).toMatchObject({
        enabled: false,
        lastStatus: "error",
      });
      expect((await getLinkById(other.link.id))!.enabled).toBe(true);

      expect(
        await deliver("installation_repositories", {
          action: "removed",
          installation: { id: other.link.installationId },
          repositories_removed: [{ id: other.link.githubRepoId }],
        }),
      ).toBe(202);
      expect((await getLinkById(other.link.id))!.enabled).toBe(false);
    });
  });
});
