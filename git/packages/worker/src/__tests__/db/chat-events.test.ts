/**
 * A chat woken by what happens to the branch pages it watches, against a
 * real Postgres: a page the chat opens or hands to an agent is linked to it;
 * a push, a check result, a review and a merge on a linked page each queue
 * an event and send the chat to the jobs queue once; a burst is one turn; a
 * chat that waits on its person keeps its events for their answer; a page
 * nobody watches wakes nothing; and a job delivered twice runs one turn.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeGitCommitStatus } from "@infrawrench/server-core/ci/status";
import {
  gitChatEvents,
  gitChatPages,
  gitChats,
  gitReviewRuns,
} from "@infrawrench/server-core/db/schema";
import { queueChatEvent } from "@infrawrench/server-core/git/chat-events";
import type { ChatTurnEvent } from "@infrawrench/git-contract";
import type { Principal } from "../../auth/principal";
import type { ChatModel } from "../../chat/agent";
import { FORGE_EVENTS_MARK, chatWakesDue, watchPage } from "../../chat/events";
import { CHAT_LIMITS } from "../../chat/policy";
import { chatTurnFetch } from "../../chat/route";
import { claimTurn } from "../../chat/store";
import { runChatWakeJob } from "../../chat/wake";
import { db } from "../../db/client";
import type { GitJobMessage, GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { sweepJobs } from "../../jobs/sweep";
import type { ReviewModel } from "../../review/model";
import { runReview } from "../../review/runner";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);
const usage = {
  input_tokens: 100,
  output_tokens: 50,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};
const message = (content: unknown[], stop = "end_turn"): Anthropic.Message =>
  ({
    id: "m",
    type: "message",
    role: "assistant",
    model: "x",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  }) as unknown as Anthropic.Message;

/** A reviewer that looks and finds nothing. */
const quietReviewer: ReviewModel = {
  create: async (params) =>
    ({
      id: "msg",
      type: "message",
      role: "assistant",
      model: params.model,
      content: [{ type: "text", text: "Nothing to report.", citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: 10,
        output_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    }) as unknown as Anthropic.Message,
};

describe.skipIf(!configured)("a chat woken by its pages, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let id: string;
  let count = 0;
  let script: Anthropic.Message[] = [];
  /** What the model was sent, each time it was asked. */
  let requests: Anthropic.MessageParam[][] = [];
  const sent: Array<{ readonly message: GitJobMessage; readonly delaySeconds: number }> = [];
  const ctx = { waitUntil: () => undefined };

  const model = (): ChatModel => ({
    async stream(params, { onText }) {
      requests.push(structuredClone(params.messages));
      const next = script.shift();
      if (!next) throw new Error("the script ran out");
      for (const block of next.content) if (block.type === "text") onText(block.text);
      return next;
    },
  });

  const session = (person: Person): Principal => ({
    kind: "user",
    userId: person.id,
    via: "session",
    scopes: null,
    credentialId: null,
  });

  /** One turn the person sends, read to its end. */
  const turn = async (person: Person, chatId: string, body: unknown) => {
    const [owner, name] = repo.replace("/api/repos/", "").split("/") as [string, string];
    const response = await chatTurnFetch(
      new Request(`https://git.example.test${repo}/chats/${chatId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      world.env,
      ctx,
      { owner, repo: name, chatId },
      {
        model,
        configured: true,
        readers: world.storage.readers,
        authenticate: async () => ({
          principal: session(person),
          refused: false,
          setCookies: [],
          email: null,
        }),
        scope: (_env, _ctx, fn) => fn(),
      },
    );
    const text = await response.text();
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ChatTurnEvent);
  };

  /** Once a burst's wait is over. */
  const later = () => new Date(Date.now() + 31_000);

  /** The `chat-wake` job, as the queue's consumer runs it once the wait is over. */
  const wake = (chatId: string, options: Parameters<typeof runChatWakeJob>[3] = {}) =>
    runChatWakeJob(world.env, ctx, chatId, {
      model,
      configured: true,
      readers: world.storage.readers,
      now: later,
      ...options,
    });

  /** Move a branch as a push does and deliver its event, twice: a queue delivers at least once. */
  const push = async (branch: string, options: { in?: string; by?: Person } = {}) => {
    const repositoryId = options.in ?? id;
    const at = Date.now();
    const newOid = world.storage.nextOid();
    world.storage.commits.set(newOid, { message: "A change", email: bob.email });
    const oldOid =
      world.storage.moveBranch(repositoryId, branch, newOid, { forced: false, at }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: repositoryId,
      actor: { kind: "user", userId: (options.by ?? bob).id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: false }],
      at,
    };
    await handlePush(event, world.env, world.storage.readers);
    await handlePush(event, world.env, world.storage.readers);
    return newOid;
  };

  const pageOf = async (branch: string, path = repo, as: Person = alice) => {
    const [page] = (
      await world.call("GET", `${path}/branch-pages?state=all&head=${branch}`, { as })
    ).body.items as Array<Record<string, any>>;
    return {
      id: page!["id"] as string,
      key: page!["key"] as string,
      number: page!["number"] as number,
      title: page!["title"] as string,
      path: pagePath(path, page!["key"]),
    };
  };
  const newChat = async () =>
    (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body.id as string;
  const readChat = async (chatId: string) =>
    (await world.call("GET", `${repo}/chats/${chatId}`, { as: alice })).body as Record<string, any>;

  /** A branch with a page, and a chat of alice's that watches it. */
  const watching = async (branch: string) => {
    const head = await push(branch);
    const page = await pageOf(branch);
    const chat = await newChat();
    await watchPage(chat, page.id);
    sent.length = 0;
    return { chat, page, head };
  };

  const eventsOf = (chatId: string) =>
    db
      .select()
      .from(gitChatEvents)
      .where(eq(gitChatEvents.chatId, chatId))
      .orderBy(asc(gitChatEvents.createdAt), asc(gitChatEvents.id));
  const kindsOf = async (chatId: string) => (await eventsOf(chatId)).map((event) => event.kind);
  const wakesFor = (chatId: string) =>
    sent.filter(({ message }) => message.type === "chat-wake" && message.chatId === chatId);
  const status = (sha: string, context: string, state: string) =>
    world.call("POST", `${repo}/statuses/${sha}`, { as: bob, body: { context, state } });

  /** The text of the forge's block in what the model was last sent. */
  const blockSent = (): string => {
    const last = requests.at(-1)?.at(-1);
    const blocks = Array.isArray(last?.content) ? last.content : [];
    const texts = blocks.flatMap((block) => (block.type === "text" ? [block.text] : []));
    return texts.find((text) => text.startsWith(FORGE_EVENTS_MARK)) ?? "";
  };

  beforeAll(async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "test-account");
    vi.stubEnv("AI_GATEWAY_ID", "test-gateway");
    vi.stubEnv("AI_GATEWAY_TOKEN", "test-gateway-token");
    world = makeWorld();
    (world.env as { JOBS?: unknown }).JOBS = {
      send: async (job: GitJobMessage, options?: { delaySeconds?: number }) =>
        void sent.push({ message: job, delaySeconds: options?.delaySeconds ?? 0 }),
    };
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
    organization = await world.organization("woken", { paid: true, members: [[alice, "owner"]] });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await world?.cleanup();
  });
  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `woken-${++count}`);
    repo = made.path;
    id = made.id;
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    script = [];
    requests = [];
    sent.length = 0;
  });

  it("links a chat to the page it opens and to one it hands to an agent", async () => {
    const chat = await newChat();
    const name = repo.replace("/api/repos/", "");
    const linked = () => db.select().from(gitChatPages).where(eq(gitChatPages.chatId, chat));

    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-start",
            name: "start_work",
            input: { repository: name, ask: "Add a changelog", branch: "chat/changelog" },
          },
        ],
        "tool_use",
      ),
    ];
    await turn(alice, chat, { message: "Open a page for a changelog" });
    // Asked for, not yet run: nothing is linked.
    expect(await linked()).toHaveLength(0);
    script = [message([{ type: "text", text: "The page is open." }])];
    await turn(alice, chat, { approve: "t-start" });
    const opened = await pageOf("chat/changelog");
    expect((await linked()).map((row) => row.pullRequestId)).toEqual([opened.id]);

    // A page somebody else's push opened, handed to an agent by the chat.
    await push("work/handed");
    const handed = await pageOf("work/handed");
    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-agent",
            name: "set_branch_agent",
            input: { repository: name, branch: "work/handed", agent_name: "A helper" },
          },
        ],
        "tool_use",
      ),
    ];
    await turn(alice, chat, { message: "Hand that branch to a helper" });
    script = [message([{ type: "text", text: "Handed over." }])];
    const approved = await turn(alice, chat, { approve: "t-agent" });
    expect(approved.find((event) => event.type === "tool_result")).toMatchObject({ state: "ok" });
    expect((await linked()).map((row) => row.pullRequestId).sort()).toEqual(
      [opened.id, handed.id].sort(),
    );
    expect((await readChat(chat))["watching"]).toBe(2);
  });

  it("tells a chat of a push to its page once, and runs one turn for it however often the job comes", async () => {
    const { chat, page } = await watching("work/a");
    await push("work/a");
    expect(await eventsOf(chat)).toMatchObject([
      { kind: "version_pushed", detail: { version: 2 }, deliveredAt: null },
    ]);
    expect(wakesFor(chat)).toEqual([
      { message: { type: "chat-wake", chatId: chat }, delaySeconds: 30 },
    ]);
    // Not before the burst has had its time: the message comes back by itself.
    expect(await runChatWakeJob(world.env, ctx, chat, { model, configured: true })).toMatchObject({
      again: expect.any(Number),
    });
    expect(requests).toHaveLength(0);

    script = [message([{ type: "text", text: "Version 2 is in. Reading it." }])];
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(1);
    const block = blockSent();
    expect(block).toContain(
      `page #${page.number} (branch ${JSON.stringify(page.key)}): version 2 was pushed`,
    );
    // The page's title is somebody's words: the model is not told it.
    expect(block).not.toContain(page.title);

    const after = await readChat(chat);
    expect(after).toMatchObject({ status: "idle", wakeAt: null, watching: 1 });
    expect(after["items"]).toMatchObject([
      {
        kind: "events",
        events: [
          {
            kind: "version_pushed",
            version: 2,
            page: { key: page.key, number: page.number, title: page.title },
          },
        ],
      },
      { kind: "assistant", text: "Version 2 is in. Reading it." },
    ]);
    // Never shown as the person speaking.
    expect(after["items"].some((item: { kind: string }) => item.kind === "user")).toBe(false);
    expect((await eventsOf(chat))[0]!.deliveredAt).not.toBeNull();

    // The same job again, and once more: nothing left to do, and the model is not asked.
    expect(await wake(chat)).toEqual({});
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(1);
    expect((await readChat(chat))["items"]).toHaveLength(2);
  });

  it("tells a chat how its page's checks went, once per head and outcome, whoever wrote the status", async () => {
    const { chat, head } = await watching("work/checks");
    await status(head, "ci", "pending");
    expect(await eventsOf(chat)).toHaveLength(0);
    expect(wakesFor(chat)).toHaveLength(0);

    await status(head, "ci", "failure");
    await status(head, "ci", "failure");
    expect(await eventsOf(chat)).toMatchObject([
      { kind: "checks_finished", detail: { passed: false, failed: 1, errored: 0 } },
    ]);
    expect(wakesFor(chat)).toHaveLength(1);

    // A rerun turns it green: told again, and the chat is already on its way.
    await status(head, "ci", "success");
    expect((await eventsOf(chat)).map((event) => event.detail.passed)).toEqual([false, true]);
    expect(wakesFor(chat)).toHaveLength(1);

    script = [message([{ type: "text", text: "Green." }])];
    await wake(chat);
    // Of the two, how they went last.
    expect(blockSent()).toContain("its checks passed");
    expect(blockSent()).not.toContain("its checks failed");
    expect((await eventsOf(chat)).every((event) => event.deliveredAt !== null)).toBe(true);

    // The app's CI writes a status with no queue to send on: the sweep sends the chat.
    const other = await watching("work/app-ci");
    await writeGitCommitStatus({
      repositoryId: id,
      sha: other.head,
      context: "Infrawrench CI / push",
      state: "failure",
      description: "Failed",
      targetUrl: null,
    });
    expect(await kindsOf(other.chat)).toEqual(["checks_finished"]);
    expect(wakesFor(other.chat)).toHaveLength(0);
    expect(await chatWakesDue(CHAT_LIMITS.leaseMs)).not.toContain(other.chat);
    expect(await chatWakesDue(CHAT_LIMITS.leaseMs, later())).toContain(other.chat);
    await db
      .update(gitChats)
      .set({ wakeAt: new Date(Date.now() - 1000) })
      .where(eq(gitChats.id, other.chat));
    await sweepJobs(world.env, { reconcile: false }, ctx);
    expect(wakesFor(other.chat)).toEqual([
      { message: { type: "chat-wake", chatId: other.chat }, delaySeconds: 0 },
    ]);
  });

  it("tells a chat when a review of its page is done, and of a must-fix written with no run", async () => {
    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { reviewAgentsEnabled: true, reviewerKinds: ["general"] },
    });
    await push("work/reviewed");
    const page = await pageOf("work/reviewed");
    await world.call("PUT", `${page.path}/draft`, { as: alice, body: { draft: false } });
    const [run] = await db
      .select()
      .from(gitReviewRuns)
      .where(eq(gitReviewRuns.pullRequestId, page.id));
    expect(run).toBeDefined();
    const chat = await newChat();
    await watchPage(chat, page.id);
    sent.length = 0;

    const review = () =>
      runReview(run!.id, {
        env: world.env,
        readers: world.storage.readers,
        model: () => quietReviewer,
        configured: true,
      });
    expect(await review()).toBe("done");
    // The run's message delivered again finds it finished.
    expect(await review()).toBe("ignored");
    expect(await eventsOf(chat)).toMatchObject([
      { kind: "review_done", detail: { mustFix: 0, shouldFix: 0, notes: 0 } },
    ]);
    expect(wakesFor(chat)).toHaveLength(1);

    // A reviewer outside the forge writes a must-fix, with no run to end.
    const reported = await world.call("POST", `${page.path}/findings`, {
      as: bob,
      body: { reviewerKind: "licenses", findings: [{ severity: "must_fix", title: "No header" }] },
    });
    expect(reported.status).toBe(200);
    expect((await eventsOf(chat)).map((event) => event.detail.mustFix)).toEqual([0, 1]);

    script = [message([{ type: "text", text: "One to fix." }])];
    await wake(chat);
    expect(blockSent()).toContain(
      "a review of it finished: 1 must-fix, 0 should-fix, 0 notes open",
    );
    expect(requests).toHaveLength(1);
  });

  it("tells a chat when its page is merged, and when one is closed", async () => {
    const storage = world.storage.repository(id);
    storage.branches.set("feature", world.storage.nextOid());
    const pull = (
      await world.call("POST", `${repo}/branch-pages`, {
        as: bob,
        body: { title: "Add the thing", base: "main", head: "feature" },
      })
    ).body;
    const chat = await newChat();
    await watchPage(chat, pull.id);
    sent.length = 0;
    const merged = await world.call("POST", `${pagePath(repo, pull.key)}/merge`, {
      as: bob,
      body: { method: "merge" },
    });
    expect(merged.status).toBe(200);
    expect(await kindsOf(chat)).toEqual(["merged"]);
    expect(wakesFor(chat)).toHaveLength(1);
    // Merged once, however it is told again.
    expect(await queueChatEvent({ pullRequestId: pull.id, kind: "merged", once: "once" })).toEqual(
      [],
    );
    expect(await kindsOf(chat)).toEqual(["merged"]);

    const closing = await watching("work/closing");
    expect(
      (await world.call("POST", `${closing.page.path}/close`, { as: bob })).status,
    ).toBeLessThan(300);
    expect(await kindsOf(closing.chat)).toEqual(["closed"]);
    expect(wakesFor(closing.chat)).toHaveLength(1);

    script = [message([{ type: "text", text: "It landed." }])];
    await wake(chat);
    expect(blockSent()).toContain("it was merged");
    // A merged page is no longer one the chat is waiting on.
    expect((await readChat(chat))["watching"]).toBe(0);
  });

  it("answers a burst in one turn", async () => {
    const { chat, page } = await watching("work/burst");
    const head = await push("work/burst");
    await status(head, "ci", "failure");
    const next = await push("work/burst");
    await status(next, "ci", "success");
    await world.call("PUT", `${page.path}/draft`, { as: bob, body: { draft: false } });
    expect(await kindsOf(chat)).toEqual([
      "version_pushed",
      "checks_finished",
      "version_pushed",
      "checks_finished",
      "ready_for_review",
    ]);
    // Sent to the queue for the first of them alone.
    expect(wakesFor(chat)).toHaveLength(1);

    script = [message([{ type: "text", text: "It is ready: I will read it." }])];
    await wake(chat);
    expect(requests).toHaveLength(1);
    const items = (await readChat(chat))["items"] as Array<Record<string, any>>;
    expect(items.map((item) => item["kind"])).toEqual(["events", "assistant"]);
    // The last of each kind: version 3, green, ready.
    expect(items[0]!["events"]).toMatchObject([
      { kind: "version_pushed", version: 3 },
      { kind: "checks_finished", passed: true },
      { kind: "ready_for_review" },
    ]);
    expect((await eventsOf(chat)).every((event) => event.deliveredAt !== null)).toBe(true);
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(1);
  });

  it("keeps the events of a chat that waits on its person, for their answer", async () => {
    const chat = await newChat();
    const name = repo.replace("/api/repos/", "");
    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-wait",
            name: "start_work",
            input: { repository: name, ask: "Something", branch: "chat/waiting" },
          },
        ],
        "tool_use",
      ),
    ];
    await turn(alice, chat, { message: "Open a page" });
    expect((await readChat(chat))["status"]).toBe("awaiting_approval");
    await push("work/meanwhile");
    const page = await pageOf("work/meanwhile");
    await watchPage(chat, page.id);
    await push("work/meanwhile");
    expect(await kindsOf(chat)).toEqual(["version_pushed"]);
    const asked = requests.length;

    // The job comes: nothing runs, nothing is lost, and the sweep leaves the chat alone.
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(asked);
    expect(await readChat(chat)).toMatchObject({ status: "awaiting_approval" });
    expect((await eventsOf(chat))[0]!.deliveredAt).toBeNull();
    expect(await chatWakesDue(CHAT_LIMITS.leaseMs, later())).not.toContain(chat);

    // Their answer carries what waited, after the call's result.
    script = [message([{ type: "text", text: "Opened, and I saw the push." }])];
    const answered = await turn(alice, chat, { approve: "t-wait" });
    expect(answered.some((event) => event.type === "events")).toBe(true);
    expect(blockSent()).toContain("version 2 was pushed");
    const opening = requests.at(-1)!.at(-1)!.content as Anthropic.ContentBlockParam[];
    expect(opening.map((block) => block.type)).toEqual(["tool_result", "text"]);
    expect((await eventsOf(chat))[0]!.deliveredAt).not.toBeNull();
    expect(await readChat(chat)).toMatchObject({ status: "idle", wakeAt: null });
    const kinds = ((await readChat(chat))["items"] as Array<{ kind: string }>).map(
      (item) => item.kind,
    );
    expect(kinds).toEqual(["user", "tool", "events", "assistant"]);
  });

  it("wakes nothing for a page no chat watches, or for another chat's page", async () => {
    const { chat } = await watching("work/watched");
    await push("work/unwatched");
    const head = await push("work/unwatched");
    await status(head, "ci", "failure");
    expect(await eventsOf(chat)).toHaveLength(0);
    expect(sent.filter(({ message }) => message.type === "chat-wake")).toHaveLength(0);
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(0);
  });

  it("does not wake a chat for what its own running turn did", async () => {
    const { chat, page } = await watching("work/own");
    expect(
      await claimTurn({ id: chat, userId: alice.id, repositoryId: id }, 60_000),
    ).not.toBeNull();
    // Its person's own call while its turn runs is the chat's doing; somebody else's is news.
    expect(
      await queueChatEvent({ pullRequestId: page.id, kind: "closed", byUserId: alice.id }),
    ).toEqual([]);
    expect(await eventsOf(chat)).toHaveLength(0);
    expect(
      await queueChatEvent({ pullRequestId: page.id, kind: "closed", byUserId: bob.id }),
    ).toEqual([chat]);
    // A turn holds the chat: the job comes back later, and runs nothing now.
    expect(await wake(chat)).toEqual({ again: 30 });
    expect(requests).toHaveLength(0);
  });

  it("leaves a chat that cannot run a turn, and gives its person the events with their next message", async () => {
    const { chat } = await watching("work/spent");
    await push("work/spent");
    expect(await wake(chat, { limits: { ...CHAT_LIMITS, chatBudgetMicros: 0 } })).toEqual({});
    expect(requests).toHaveLength(0);
    expect(await readChat(chat)).toMatchObject({ status: "idle", wakeAt: null });
    expect((await eventsOf(chat))[0]!.deliveredAt).toBeNull();

    script = [message([{ type: "text", text: "Yes: version 2 came in." }])];
    await turn(alice, chat, { message: "Anything new?" });
    expect(blockSent()).toContain("version 2 was pushed");
    const kinds = ((await readChat(chat))["items"] as Array<{ kind: string }>).map(
      (item) => item.kind,
    );
    expect(kinds).toEqual(["user", "events", "assistant"]);
    expect((await eventsOf(chat))[0]!.deliveredAt).not.toBeNull();
  });

  it("never tells a chat of a page its person can no longer read", async () => {
    const theirs = await world.repository(bob, bob.username, `closed-off-${count}`, "private");
    await world.call("PUT", `${theirs.path}/collaborators/${alice.username}`, {
      as: bob,
      body: { role: "read" },
    });
    await push("work/private", { in: theirs.id });
    const page = await pageOf("work/private", theirs.path, bob);
    const chat = await newChat();
    await watchPage(chat, page.id);
    await world.call("DELETE", `${theirs.path}/collaborators/${alice.username}`, { as: bob });
    await push("work/private", { in: theirs.id });
    expect(await kindsOf(chat)).toEqual(["version_pushed"]);

    // The turn finds nothing it may tell: the model is not asked, and the event stops waiting.
    expect(await wake(chat)).toEqual({});
    expect(requests).toHaveLength(0);
    const after = await readChat(chat);
    expect(after).toMatchObject({ status: "idle", wakeAt: null });
    expect(after["items"]).toEqual([]);
    expect(
      await db
        .select()
        .from(gitChatEvents)
        .where(and(eq(gitChatEvents.chatId, chat), eq(gitChatEvents.pullRequestId, page.id))),
    ).toMatchObject([{ deliveredAt: expect.any(Date) }]);
  });

  it("inherits the chat's autonomy on a woken turn: runs allowed changes and still asks for always-ask tools", async () => {
    const { chat, page } = await watching("work/autonomous-wake");
    const mode = await world.call("PUT", `${repo}/chats/${chat}/autonomy`, {
      as: alice,
      body: { autonomy: "full" },
    });
    expect(mode.status).toBe(200);
    const repository = repo.replace("/api/repos/", "");

    // Allowed acting tool runs automatically without parking for approval.
    await push("work/autonomous-wake");
    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-auto-comment",
            name: "comment_on_branch",
            input: { repository, branch: page.key, body: "Checked version 2 automatically." },
          },
        ],
        "tool_use",
      ),
      message([{ type: "text", text: "Left a note on version 2." }]),
    ];
    expect(await wake(chat)).toEqual({});
    const afterAuto = await readChat(chat);
    expect(afterAuto).toMatchObject({ status: "idle", autonomy: "full", wakeAt: null });
    const autoTool = (afterAuto["items"] as Array<Record<string, unknown>>).find(
      (item) => item["kind"] === "tool" && item["id"] === "t-auto-comment",
    );
    expect(autoTool).toMatchObject({ state: "ok", auto: true });

    // An `asksAlways` tool still parks for approval even on an autonomous woken turn.
    await push("work/autonomous-wake");
    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-auto-delete",
            name: "delete_branch",
            input: { repository, branch: page.key },
          },
        ],
        "tool_use",
      ),
    ];
    expect(await wake(chat)).toEqual({});
    const afterDelete = await readChat(chat);
    expect(afterDelete).toMatchObject({ status: "awaiting_approval", autonomy: "full" });
    const deleteTool = (afterDelete["items"] as Array<Record<string, unknown>>).find(
      (item) => item["kind"] === "tool" && item["id"] === "t-auto-delete",
    );
    expect(deleteTool).toMatchObject({ state: "pending", auto: false });
  });
});
