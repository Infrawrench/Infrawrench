/**
 * Email notifications against a real Postgres: who a change to a thread
 * tells, through the handlers that make the change, and what the app's pass
 * (server-core's `runGitNotificationPass`, called here as the poller calls
 * it) mails them. The rows are the test's evidence for who is told; the
 * outbox is what actually leaves.
 */
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { signGitUnsubscribeToken } from "@infrawrench/client-core";
import { gitNotifications } from "@infrawrench/server-core/db/schema";
import type { EmailMessage } from "@infrawrench/server-core/email";
import {
  GIT_NOTIFICATION_ATTEMPTS,
  GIT_NOTIFICATION_SEND_WINDOW_MS,
  runGitNotificationPass,
} from "@infrawrench/server-core/git/notifications";
import { db } from "../../db/client";
import { handleUnsubscribe } from "../../notifications/unsubscribe";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

describe.skipIf(!configured)("email notifications", () => {
  let world: World;
  /** Owns both repositories. */
  let ada: Person;
  /** A collaborator on both. */
  let ben: Person;
  /** Has nothing to do with either. */
  let cy: Person;
  let open: { id: string; path: string };
  let closed: { id: string; path: string };

  beforeAll(async () => {
    world = makeWorld();
    [ada, ben, cy] = (await Promise.all(
      ["ada", "ben", "cy"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    open = await world.repository(ada, ada.username, "open", "public");
    closed = await world.repository(ada, ada.username, "closed", "private");
    for (const repo of [open, closed]) {
      const added = await world.call("PUT", `${repo.path}/collaborators/${ben.username}`, {
        as: ada,
        body: { role: "write" },
      });
      expect(added.status).toBe(200);
    }
  });
  afterAll(() => world?.cleanup());

  /** What is queued for a repository, as `who kind action`, oldest first. */
  const queued = async (repo: { id: string }): Promise<string[]> => {
    const rows = await db
      .select()
      .from(gitNotifications)
      .where(eq(gitNotifications.repositoryId, repo.id))
      .orderBy(gitNotifications.createdAt, gitNotifications.userId);
    const name = (userId: string) =>
      [ada, ben, cy].find((person) => person.id === userId)?.username.split("-")[0] ?? userId;
    return rows.map((row) => `${name(row.userId)} ${row.kind} ${row.action}`);
  };
  const forget = (repo: { id: string }) =>
    db.delete(gitNotifications).where(eq(gitNotifications.repositoryId, repo.id));

  const outbox: EmailMessage[] = [];
  const pass = (now?: Date) =>
    runGitNotificationPass({
      ...(now ? { now } : {}),
      limit: 1000,
      unsubscribeUrl: async (userId) => `https://git.example.test/unsubscribe/${userId}`,
      // This run's rows only: the database may hold another suite's.
      send: async (message) => {
        if (!message.to.includes(world.suffix)) return false;
        outbox.push(message);
        return true;
      },
    });

  const issue = async (repo: { path: string }, as: Person, body: Record<string, unknown>) => {
    const made = await world.call("POST", `${repo.path}/issues`, { as, body });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    return made.body as { number: number; id: string };
  };
  const comment = async (repo: { path: string }, number: number, as: Person, body: string) => {
    const made = await world.call("POST", `${repo.path}/issues/${number}/comments`, {
      as,
      body: { body },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
  };
  const settings = (as: Person, body?: unknown) =>
    body === undefined
      ? world.call("GET", "/api/user/notifications", { as })
      : world.call("PUT", "/api/user/notifications", { as, body });

  it("tells the people of a thread about a comment, and never who wrote it", async () => {
    const made = await issue(closed, ada, { title: "Retries never back off" });
    expect(await queued(closed)).toEqual([]);
    await comment(closed, made.number, ben, "It loops.");
    expect(await queued(closed)).toEqual(["ada comment commented"]);
    // Ben has now written in it, so Ada's answer reaches him; her own does not reach her.
    await forget(closed);
    await comment(closed, made.number, ada, "Agreed.");
    expect(await queued(closed)).toEqual(["ben comment commented"]);
    await forget(closed);
  });

  it("sends one message for a change that gives someone several reasons, under the first", async () => {
    const made = await issue(closed, ada, { title: "Slow start" });
    await comment(closed, made.number, ben, `@${ada.username} is this yours?`);
    // The author, and named: a mention, once.
    expect(await queued(closed)).toEqual(["ada mention commented"]);
    await forget(closed);
  });

  it("tells who a new thread names or is assigned to", async () => {
    await issue(closed, ada, {
      title: "Rotate the key",
      body: `@${ben.username} knows where it is`,
      assignees: [ben.username],
    });
    // Named and assigned: one message, as the mention.
    expect(await queued(closed)).toEqual(["ben mention opened"]);
    await forget(closed);
    const made = await issue(closed, ada, { title: "Second key" });
    const assigned = await world.call("PATCH", `${closed.path}/issues/${made.number}`, {
      as: ada,
      body: { assignees: [ben.username] },
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect(await queued(closed)).toEqual(["ben assigned assigned"]);
    await forget(closed);
  });

  it("tells the author and the assignees that it was closed and reopened", async () => {
    const made = await issue(closed, ben, { title: "Flaky test" });
    for (const state of ["closed", "open"]) {
      const changed = await world.call("PATCH", `${closed.path}/issues/${made.number}`, {
        as: ada,
        body: { state },
      });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    }
    expect(await queued(closed)).toEqual(["ben state closed", "ben state reopened"]);
    await forget(closed);
    // Closing your own tells nobody.
    await world.call("PATCH", `${closed.path}/issues/${made.number}`, {
      as: ben,
      body: { state: "closed" },
    });
    expect(await queued(closed)).toEqual([]);
  });

  it("tells a branch's author of its reviews and its merge", async () => {
    const storage = world.storage.repository(closed.id);
    storage.branches.set("feature", world.storage.nextOid());
    const proposed = await world.call("POST", `${closed.path}/branch-pages`, {
      as: ben,
      body: { title: "Add the thing", base: "main", head: "feature", assignees: [ada.username] },
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
    expect(await queued(closed)).toEqual(["ada assigned assigned"]);
    await forget(closed);

    const page = pagePath(closed.path, proposed.body.key);
    const review = async (event: string, body: string) => {
      const made = await world.call("POST", `${page}/reviews`, { as: ada, body: { event, body } });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
    };
    await review("request_changes", "Needs a test.");
    await review("comment", "Closer.");
    await review("approve", "");
    expect(await queued(closed)).toEqual([
      "ben review changes_requested",
      "ben review reviewed",
      "ben review approved",
    ]);
    await forget(closed);

    const merged = await world.call("POST", `${page}/merge`, {
      as: ada,
      body: { method: "merge" },
    });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    // Ada merged it and is its assignee: only Ben is told.
    expect(await queued(closed)).toEqual(["ben state merged"]);
    await forget(closed);

    // The message says it is a branch, and links its page.
    await review("comment", "Nice work.");
    outbox.length = 0;
    await pass();
    const [message] = outbox.filter((sent) => sent.to === ben.email);
    expect(message?.text).toContain(`ada reviewed ${ada.username}/closed#${proposed.body.number}`);
    expect(message?.text).toContain(`/${ada.username}/closed/pulls/${proposed.body.number}`);
    await forget(closed);
  });

  it("tells a branch's author that someone else closed or reopened it", async () => {
    const storage = world.storage.repository(closed.id);
    storage.branches.set("abandoned", world.storage.nextOid());
    const proposed = await world.call("POST", `${closed.path}/branch-pages`, {
      as: ben,
      body: { title: "Never mind", base: "main", head: "abandoned" },
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
    const page = pagePath(closed.path, proposed.body.key);
    for (const step of ["close", "reopen"]) {
      const done = await world.call("POST", `${page}/${step}`, { as: ada, body: {} });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    }
    expect(await queued(closed)).toEqual(["ben state closed", "ben state reopened"]);
    await forget(closed);
  });

  it("never tells someone who cannot read a private repository", async () => {
    const made = await issue(closed, ada, {
      title: "A secret plan",
      body: `@${cy.username} must not hear of this`,
    });
    await comment(closed, made.number, ben, `nor now, @${cy.username}`);
    expect((await queued(closed)).filter((row) => row.startsWith("cy"))).toEqual([]);
    await forget(closed);
  });

  it("does not let a public repository mail someone it has nothing to do with", async () => {
    // Anyone can make a public repository and name anyone in it.
    const made = await issue(open, ada, {
      title: "Hello",
      body: `@${cy.username} look at this`,
    });
    await comment(open, made.number, ada, `@${cy.username} are you there? @${ben.username} too`);
    // Ben works on it; Cy does not.
    expect(await queued(open)).toEqual(["ben mention commented"]);
    await forget(open);
  });

  it("lets a stranger hear back about what they wrote in a public repository", async () => {
    const made = await issue(open, cy, { title: "It crashes on start" });
    await comment(open, made.number, ada, "Which version?");
    expect(await queued(open)).toEqual(["cy comment commented"]);
    await forget(open);
    const done = await world.call("PATCH", `${open.path}/issues/${made.number}`, {
      as: ada,
      body: { state: "closed" },
    });
    expect(done.status).toBe(200);
    expect(await queued(open)).toEqual(["cy state closed"]);
    await forget(open);
  });

  it("serves a person's settings, everything on until they say otherwise", async () => {
    const first = await settings(cy);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      email: true,
      address: cy.email,
      kinds: { mention: true, assigned: true, review: true, state: true, comment: true },
    });
    const changed = await settings(cy, { kinds: { comment: false } });
    expect(changed.body.kinds).toMatchObject({ comment: false, mention: true });
    // One thing at a time: the kinds stay as they were.
    const off = await settings(cy, { email: false });
    expect(off.body).toMatchObject({ email: false, kinds: { comment: false, state: true } });
    expect((await settings(cy)).body).toEqual(off.body);
    expect((await settings(cy, { email: true, kinds: { comment: true } })).body.kinds.comment).toBe(
      true,
    );
    // Nobody signed out has settings.
    expect((await world.call("GET", "/api/user/notifications")).status).toBe(401);
    expect((await world.call("PUT", "/api/user/notifications", { body: {} })).status).toBe(401);
  });

  it("queues nothing for a kind someone turned off, and falls back to one they left on", async () => {
    await settings(ada, { kinds: { comment: false } });
    const made = await issue(closed, ada, { title: "Quiet please" });
    await comment(closed, made.number, ben, "A plain comment.");
    expect(await queued(closed)).toEqual([]);
    await comment(closed, made.number, ben, `@${ada.username} but this names you`);
    expect(await queued(closed)).toEqual(["ada mention commented"]);
    await forget(closed);
    await settings(ada, { kinds: { comment: true, mention: false } });
    await comment(closed, made.number, ben, `@${ada.username} and again`);
    expect(await queued(closed)).toEqual(["ada comment commented"]);
    await forget(closed);
    await settings(ada, { email: false });
    await comment(closed, made.number, ben, `@${ada.username} anyone?`);
    expect(await queued(closed)).toEqual([]);
    await settings(ada, { email: true, kinds: { mention: true } });
  });

  it("mails what is queued, once, to the address on the account", async () => {
    const made = await issue(closed, ada, { title: "Ship it" });
    await comment(closed, made.number, ben, "Ready when you are.");
    outbox.length = 0;
    await pass();
    const mine = outbox.filter((message) => message.to === ada.email);
    expect(mine).toHaveLength(1);
    const [message] = mine as [EmailMessage];
    expect(message.subject).toBe(`[${ada.username}/closed] Ship it (#${made.number})`);
    expect(message.text).toContain(`ben commented on ${ada.username}/closed#${made.number}`);
    expect(message.text).toContain("> Ready when you are.");
    expect(message.text).toContain(`/${ada.username}/closed/issues/${made.number}`);
    expect(message.headers?.["List-Unsubscribe"]).toBe(
      `<https://git.example.test/unsubscribe/${ada.id}>`,
    );
    // Taken: a second pass sends nothing more.
    outbox.length = 0;
    await pass();
    expect(outbox.filter((sent) => sent.to === ada.email)).toEqual([]);
    await forget(closed);
  });

  it("does not mail what was queued before its person turned mail off", async () => {
    const made = await issue(closed, ada, { title: "Too late" });
    await comment(closed, made.number, ben, "Queued while mail was on.");
    expect(await queued(closed)).toEqual(["ada comment commented"]);
    await settings(ada, { email: false });
    outbox.length = 0;
    await pass();
    expect(outbox.filter((message) => message.to === ada.email)).toEqual([]);
    // And it is not kept to be sent when they turn it back on.
    await settings(ada, { email: true });
    await pass();
    expect(outbox.filter((message) => message.to === ada.email)).toEqual([]);
    await forget(closed);
  });

  it("gives a row back when the send fails, a few times, and drops it after an hour", async () => {
    const made = await issue(closed, ada, { title: "Bounces" });
    await comment(closed, made.number, ben, "Will this arrive?");
    const row = async () =>
      (
        await db
          .select()
          .from(gitNotifications)
          .where(
            and(
              eq(gitNotifications.repositoryId, closed.id),
              inArray(gitNotifications.userId, [ada.id]),
            ),
          )
      )[0];
    const failing = () =>
      runGitNotificationPass({
        limit: 1000,
        send: async () => {
          throw new Error("the mail provider is down");
        },
      });
    for (let attempt = 1; attempt <= GIT_NOTIFICATION_ATTEMPTS; attempt++) {
      await failing();
      expect(await row()).toMatchObject({ sentAt: null, attempts: attempt });
    }
    // Out of tries: left alone, by a pass that would have sent it.
    outbox.length = 0;
    await pass();
    expect(outbox.filter((message) => message.to === ada.email)).toEqual([]);
    expect(await row()).toMatchObject({ sentAt: null, attempts: GIT_NOTIFICATION_ATTEMPTS });
    // And gone once it is an hour old: access is not asked again, so it is never sent late.
    await pass(new Date(Date.now() + GIT_NOTIFICATION_SEND_WINDOW_MS + 60_000));
    expect(await row()).toBeUndefined();
  });

  it("turns a person's mail off from the link in a message, and nothing else", async () => {
    const key = "k".repeat(40);
    const token = await signGitUnsubscribeToken(key, ben.id);
    const before = (await settings(ben)).body;
    expect(before.email).toBe(true);
    const response = await handleUnsubscribe(
      new Request(
        `https://git.example.test/-/notifications/unsubscribe?token=${encodeURIComponent(token)}`,
        { method: "POST" },
      ),
      { GIT_JOB_TOKEN_KEY: key },
    );
    expect(response.status).toBe(200);
    expect((await settings(ben)).body).toEqual({ ...before, email: false });
    // Ada's are untouched, and Ben turns his back on in his settings.
    expect((await settings(ada)).body.email).toBe(true);
    expect((await settings(ben, { email: true })).body.email).toBe(true);
  });
});
