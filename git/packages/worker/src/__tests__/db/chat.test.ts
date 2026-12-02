/**
 * Chats against a real Postgres: who may chat and who pays, that a chat is
 * found by its person alone, a turn end to end (stored conversation, the
 * usage billed to the right organisation), a call that acts waiting for the
 * person and running only when approved, and the lease.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gitChats, gitPullRequests, workflowAiUsage } from "@infrawrench/server-core/db/schema";
import type { ChatTurnEvent } from "@infrawrench/git-contract";
import type { Principal } from "../../auth/principal";
import type { ChatModel } from "../../chat/agent";
import { CHAT_NEEDS_ORGANISATION, chatUsageSource } from "../../chat/policy";
import { chatTurnFetch } from "../../chat/route";
import { claimTurn, clearContainer, containerCounts, markContainer } from "../../chat/store";
import { db } from "../../db/client";
import { type Person, type World, configured, makeWorld } from "./world";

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

describe.skipIf(!configured)("chats, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let repositoryId: string;
  let script: Anthropic.Message[] = [];

  const model = (): ChatModel => ({
    async stream(_params, { onText }) {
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

  /** One turn, read to its end. */
  const turn = async (person: Person, chatId: string, body: unknown) => {
    const [owner, name] = repo.replace("/api/repos/", "").split("/") as [string, string];
    const response = await chatTurnFetch(
      new Request(`https://git.example.test${repo}/chats/${chatId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      world.env,
      { waitUntil: () => undefined },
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
    const events =
      response.status === 200
        ? text
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as ChatTurnEvent)
        : [];
    return {
      status: response.status,
      events,
      body: response.status === 200 ? null : JSON.parse(text),
    };
  };

  beforeAll(async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "test-account");
    vi.stubEnv("AI_GATEWAY_ID", "test-gateway");
    vi.stubEnv("AI_GATEWAY_TOKEN", "test-gateway-token");
    world = makeWorld();
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("acme", { paid: true, members: [[alice, "owner"]] });
    const made = await world.repository(alice, organization.slug, "chatty", "public");
    repo = made.path;
    repositoryId = made.id;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await world?.cleanup();
  });

  it("lets a writer chat on the repository's organisation, and a reader with no organisation not at all", async () => {
    const mine = await world.call("GET", `${repo}/chats`, { as: alice });
    expect(mine.status).toBe(200);
    expect(mine.body.availability).toMatchObject({ chat: true });
    const theirs = await world.call("GET", `${repo}/chats`, { as: bob });
    expect(theirs.body.availability).toMatchObject({
      chat: false,
      reason: CHAT_NEEDS_ORGANISATION,
      container: false,
    });
    expect((await world.call("POST", `${repo}/chats`, { as: bob, body: {} })).status).toBe(422);
    expect((await world.call("GET", `${repo}/chats`)).status).toBe(401);
  });

  it("keeps a chat to the person who started it", async () => {
    const created = await world.call("POST", `${repo}/chats`, { as: alice, body: {} });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ title: "New chat", ref: "main", status: "idle" });
    const id = created.body.id as string;
    expect((await world.call("GET", `${repo}/chats/${id}`, { as: alice })).status).toBe(200);
    expect((await world.call("GET", `${repo}/chats/${id}`, { as: carol })).status).toBe(404);
    expect((await world.call("DELETE", `${repo}/chats/${id}`, { as: carol })).status).toBe(404);
    expect((await turn(carol, id, { message: "hi" })).status).toBe(404);
    const renamed = await world.call("PATCH", `${repo}/chats/${id}`, {
      as: alice,
      body: { title: "Auth" },
    });
    expect(renamed.body.title).toBe("Auth");
    expect((await world.call("DELETE", `${repo}/chats/${id}`, { as: alice })).body).toEqual({
      removed: true,
    });
    expect((await world.call("GET", `${repo}/chats/${id}`, { as: alice })).status).toBe(404);
  });

  it("refuses a branch that does not exist", async () => {
    const created = await world.call("POST", `${repo}/chats`, { as: alice, body: { ref: "nope" } });
    expect(created.status).toBe(404);
  });

  it("runs a turn, stores it, titles the chat and bills the repository's organisation", async () => {
    const id = (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body
      .id as string;
    script = [
      message([{ type: "tool_use", id: "t1", name: "list_issues", input: {} }], "tool_use"),
      message([{ type: "text", text: "It has no open issues." }]),
    ];
    const ran = await turn(alice, id, { message: "What is in this repository?" });
    expect(ran.status).toBe(200);
    expect(ran.events.map((event) => event.type)).toEqual(["tool", "tool_result", "text", "done"]);
    expect(ran.events[1]).toMatchObject({ state: "ok" });
    expect(ran.events.at(-1)).toMatchObject({ status: "idle" });

    const chat = await world.call("GET", `${repo}/chats/${id}`, { as: alice });
    expect(chat.body.title).toBe("What is in this repository?");
    expect(chat.body.items.map((item: { kind: string }) => item.kind)).toEqual([
      "user",
      "tool",
      "assistant",
    ]);
    expect(chat.body.costMicros).toBeGreaterThan(0);
    const billed = await db
      .select()
      .from(workflowAiUsage)
      .where(eq(workflowAiUsage.workflowId, chatUsageSource(repositoryId)));
    expect(billed.length).toBe(2);
    expect(billed.every((row) => row.organizationId === organization.id)).toBe(true);
  });

  it("holds a call that acts for the person, and runs it only when they approve", async () => {
    const id = (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body
      .id as string;
    script = [
      message(
        [
          { type: "text", text: "I will open a page." },
          {
            type: "tool_use",
            id: "t-start",
            name: "start_work",
            input: {
              repository: repo.replace("/api/repos/", ""),
              ask: "Add a changelog",
              branch: "chat/changelog",
            },
          },
        ],
        "tool_use",
      ),
    ];
    const asked = await turn(alice, id, { message: "Open a page for a changelog" });
    expect(asked.events.some((event) => event.type === "approval" && event.id === "t-start")).toBe(
      true,
    );
    expect(asked.events.at(-1)).toMatchObject({ type: "done", status: "awaiting_approval" });
    const pages = () =>
      db
        .select()
        .from(gitPullRequests)
        .where(
          and(
            eq(gitPullRequests.repositoryId, repositoryId),
            eq(gitPullRequests.headRef, "chat/changelog"),
          ),
        );
    expect(await pages()).toHaveLength(0);

    // An answer to another call is refused, and nothing runs.
    const wrong = await turn(alice, id, { approve: "someone-else" });
    expect(wrong.events.at(-1)).toMatchObject({ status: "awaiting_approval" });
    expect(await pages()).toHaveLength(0);

    script = [message([{ type: "text", text: "The page is open." }])];
    const approved = await turn(alice, id, { approve: "t-start" });
    expect(approved.events.find((event) => event.type === "tool_result")).toMatchObject({
      id: "t-start",
      state: "ok",
    });
    expect(approved.events.at(-1)).toMatchObject({ status: "idle" });
    expect(await pages()).toHaveLength(1);
  });

  it("does not run a declined call", async () => {
    const id = (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body
      .id as string;
    script = [
      message(
        [
          {
            type: "tool_use",
            id: "t-2",
            name: "start_work",
            input: {
              repository: repo.replace("/api/repos/", ""),
              ask: "x",
              branch: "chat/declined",
            },
          },
        ],
        "tool_use",
      ),
    ];
    await turn(alice, id, { message: "Open one" });
    script = [message([{ type: "text", text: "Fine." }])];
    const declined = await turn(alice, id, { decline: "t-2", reason: "Not now" });
    expect(declined.events.find((event) => event.type === "tool_result")).toMatchObject({
      state: "declined",
    });
    const items = (await world.call("GET", `${repo}/chats/${id}`, { as: alice })).body.items;
    expect(items.find((item: { kind: string }) => item.kind === "tool")).toMatchObject({
      state: "declined",
    });
    const page = await db
      .select()
      .from(gitPullRequests)
      .where(
        and(
          eq(gitPullRequests.repositoryId, repositoryId),
          eq(gitPullRequests.headRef, "chat/declined"),
        ),
      );
    expect(page).toHaveLength(0);
  });

  it("lets one turn hold a chat at a time", async () => {
    const id = (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body
      .id as string;
    const key = { id, userId: alice.id, repositoryId };
    expect(await claimTurn(key, 60_000)).not.toBeNull();
    expect(await claimTurn(key, 60_000)).toBeNull();
    const busy = await turn(alice, id, { message: "hello" });
    expect(busy.status).toBe(409);
    // A lease older than its limit is taken over.
    await db
      .update(gitChats)
      .set({ runningSince: new Date(Date.now() - 120_000) })
      .where(eq(gitChats.id, id));
    expect(await claimTurn(key, 60_000)).not.toBeNull();
  });

  it("counts a person's containers running now and started in the last day", async () => {
    const made = (await world.call("POST", `${repo}/chats`, { as: alice, body: {} })).body
      .id as string;
    const now = Date.now();
    const counts = () =>
      containerCounts(alice.id, new Date(now - 30 * 60_000), new Date(now - 24 * 60 * 60_000));
    expect(await counts()).toEqual({ running: 0, today: 0 });
    await markContainer(made, "a".repeat(40), new Date(now - 60_000));
    expect(await counts()).toEqual({ running: 1, today: 1 });
    // Stopped: no longer running, still started today.
    await clearContainer(made);
    expect(await counts()).toEqual({ running: 0, today: 1 });
    // Started two hours ago and still marked: past its life, so not running.
    await markContainer(made, "b".repeat(40), new Date(now - 2 * 60 * 60_000));
    expect(await counts()).toEqual({ running: 0, today: 1 });
  });
});
