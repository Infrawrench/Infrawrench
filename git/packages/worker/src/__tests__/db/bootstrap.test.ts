/**
 * Starting a repository with an agent, against a real Postgres: the
 * repository and its chat are made together (README from the brief, the
 * licence, the settings and the autonomy on the chat), everything that can
 * refuse it does so before anything exists, and the chat's first turn is
 * told the project.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  gitChats,
  gitNamespaces,
  gitRepositories,
  gitT3Environments,
} from "@infrawrench/server-core/db/schema";
import type { ChatTurnEvent } from "@infrawrench/git-contract";
import type { ChatModel } from "../../chat/agent";
import { CHAT_REPO_NEEDS_ORGANISATION } from "../../chat/policy";
import { chatTurnFetch } from "../../chat/route";
import { db } from "../../db/client";
import { type Person, type World, configured, makeWorld } from "./world";

describe.skipIf(!configured)("starting a repository with an agent, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let environmentId: string;
  let pendingEnvironmentId: string;

  const start = (as: Person | undefined, body: Record<string, unknown>) =>
    world.call("POST", "/api/repos/with-agent", { as, body });

  const base = (name: string) => ({
    owner: organization.slug,
    name,
    visibility: "public",
    brief: "A notes app people can share.\nMarkdown, tags and search.",
  });

  const repositoriesNamed = async (name: string) =>
    db
      .select({ id: gitRepositories.id })
      .from(gitRepositories)
      .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
      .where(and(eq(gitNamespaces.slug, organization.slug), eq(gitRepositories.name, name)));

  beforeAll(async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "test-account");
    vi.stubEnv("AI_GATEWAY_ID", "test-gateway");
    vi.stubEnv("AI_GATEWAY_TOKEN", "test-gateway-token");
    world = makeWorld();
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("builders", {
      paid: true,
      members: [[alice, "owner"]],
    });
    environmentId = `t3env_${world.suffix}_a`;
    pendingEnvironmentId = `t3env_${world.suffix}_p`;
    await db.insert(gitT3Environments).values([
      {
        id: environmentId,
        userId: alice.id,
        label: "Studio",
        baseUrl: `https://studio-${world.suffix}.example.test`,
        status: "connected",
      },
      {
        id: pendingEnvironmentId,
        userId: alice.id,
        label: "Laptop",
        baseUrl: `https://laptop-${world.suffix}.example.test`,
        status: "pending",
      },
    ]);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await world?.cleanup();
  });

  it("creates the repository, its README and licence, and a chat that holds the settings", async () => {
    const made = await start(alice, {
      ...base("notes"),
      stack: " Rust + Axum ",
      license: "MIT",
      targets: ["fly", "neon"],
      t3EnvironmentId: environmentId,
      t3Model: { providerId: "anthropic", model: "claude-opus-5-5" },
    });
    expect(made.status).toBe(200);
    expect(made.body.repository).toMatchObject({
      name: "notes",
      description: "A notes app people can share.",
      defaultBranch: "main",
      isEmpty: false,
    });
    expect(made.body.chat).toMatchObject({
      title: "A notes app people can share.",
      ref: "main",
      status: "idle",
    });
    expect(made.body.message).toContain(`Build this project in ${organization.slug}/notes.`);
    expect(made.body.message).toContain("Markdown, tags and search.");
    expect(made.body.message).toContain("\nStack: Rust + Axum\n");
    expect(made.body.message).toContain("\nDeploy targets: Fly.io, Neon\n");

    const repo = `/api/repos/${organization.slug}/notes`;
    const readme = await world.call("GET", `${repo}/blob?path=README.md`, { as: alice });
    expect(readme.body.text).toBe(
      "# notes\n\nA notes app people can share.\nMarkdown, tags and search.\n",
    );
    const license = await world.call("GET", `${repo}/blob?path=LICENSE`, { as: alice });
    expect(license.body.text).toContain("MIT License");

    const [row] = await db.select().from(gitChats).where(eq(gitChats.id, made.body.chat.id));
    expect(row).toMatchObject({
      userId: alice.id,
      repositoryId: made.body.repository.id,
      // Fully autonomous unless the form says otherwise.
      autonomy: "full",
      bootstrap: {
        brief: "A notes app people can share.\nMarkdown, tags and search.",
        stack: "Rust + Axum",
        license: "MIT",
        targets: ["fly", "neon"],
        t3EnvironmentId: environmentId,
        t3Model: { providerId: "anthropic", model: "claude-opus-5-5" },
      },
    });
    // The chat is its person's, like any other.
    const listed = await world.call("GET", `${repo}/chats`, { as: alice });
    expect(listed.body.chats.map((chat: { id: string }) => chat.id)).toEqual([made.body.chat.id]);
    expect(
      (await world.call("GET", `${repo}/chats/${made.body.chat.id}`, { as: carol })).status,
    ).toBe(404);
  });

  it("keeps `ask` when the person chose it, and a description of their own", async () => {
    const made = await start(alice, {
      ...base("asked"),
      description: "Shared notes",
      autonomy: "ask",
    });
    expect(made.status).toBe(200);
    expect(made.body.repository.description).toBe("Shared notes");
    const [row] = await db.select().from(gitChats).where(eq(gitChats.id, made.body.chat.id));
    expect(row).toMatchObject({
      autonomy: "ask",
      bootstrap: { stack: null, license: null, targets: [], t3EnvironmentId: null, t3Model: null },
    });
  });

  it("refuses a deploy target that does not exist, and makes nothing", async () => {
    const refused = await start(alice, { ...base("no-target"), targets: ["fly", "heroku"] });
    expect(refused.status).toBe(400);
    expect(await repositoriesNamed("no-target")).toEqual([]);
  });

  it("refuses what the form cannot mean", async () => {
    for (const [name, change] of [
      ["no-brief", { brief: "" }],
      ["blank-brief", { brief: "   \n " }],
      ["long-brief", { brief: "x".repeat(8001) }],
      ["no-licence", { license: "WTFPL" }],
      ["no-autonomy", { autonomy: "yolo" }],
      ["model-alone", { t3Model: { providerId: "anthropic", model: "claude-opus-5-5" } }],
      ["bad name!", {}],
    ] as const) {
      const refused = await start(alice, { ...base(name), ...change });
      expect(refused.status, name).toBe(400);
      expect(await repositoriesNamed(name), name).toEqual([]);
    }
    expect((await start(undefined, base("signed-out"))).status).toBe(401);
    // Somebody with no place in the organisation cannot create there.
    expect((await start(bob, base("not-theirs"))).status).toBe(403);
    expect(await repositoriesNamed("not-theirs")).toEqual([]);
    // A name that is taken, as `create` answers it.
    expect((await start(alice, base("notes"))).body).toMatchObject({ code: "name_taken" });
  });

  it("refuses an environment that is not the caller's, or not signed in to", async () => {
    await world.organization("others", { paid: true, members: [[carol, "owner"]] });
    const theirs = await world.call("POST", "/api/repos/with-agent", {
      as: carol,
      body: {
        ...base("borrowed"),
        owner: `others-${world.suffix}`,
        t3EnvironmentId: environmentId,
      },
    });
    expect(theirs.status).toBe(422);
    expect(theirs.body.error).toBe("That is not one of your T3 Code environments");
    const pending = await start(alice, {
      ...base("pending"),
      t3EnvironmentId: pendingEnvironmentId,
    });
    expect(pending.status).toBe(422);
    expect(pending.body.error).toContain("Sign in to Laptop");
    expect(await repositoriesNamed("pending")).toEqual([]);
  });

  it("refuses a namespace with nobody to pay for the chat, before the repository exists", async () => {
    const refused = await start(bob, { ...base("unpaid"), owner: bob.username });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: "chat_unavailable",
      error: CHAT_REPO_NEEDS_ORGANISATION,
    });
    const mine = await world.call("GET", `/api/namespaces/${bob.username}/repos`, { as: bob });
    expect(mine.body.items).toEqual([]);
  });

  it("tells the chat's first turn the project, and an ordinary chat nothing of it", async () => {
    const made = await start(alice, {
      ...base("told"),
      targets: ["cloudflare"],
      t3EnvironmentId: environmentId,
    });
    const systems: string[] = [];
    const model = (): ChatModel => ({
      async stream(params, { onText }) {
        systems.push(
          typeof params.system === "string"
            ? params.system
            : (params.system ?? []).map((block) => block.text).join("\n"),
        );
        onText("TanStack Start, then the scaffold.");
        return {
          id: "m",
          type: "message",
          role: "assistant",
          model: "x",
          content: [{ type: "text", text: "TanStack Start, then the scaffold." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        } as unknown as Anthropic.Message;
      },
    });
    const turn = async (repo: string, chatId: string, message: string) => {
      const response = await chatTurnFetch(
        new Request(
          `https://git.example.test/api/repos/${organization.slug}/${repo}/chats/${chatId}/turn`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ message }),
          },
        ),
        world.env,
        { waitUntil: () => undefined },
        { owner: organization.slug, repo, chatId },
        {
          model,
          configured: true,
          readers: world.storage.readers,
          authenticate: async () => ({
            principal: {
              kind: "user",
              userId: alice.id,
              via: "session",
              scopes: null,
              credentialId: null,
            },
            refused: false,
            setCookies: [],
            email: null,
          }),
          scope: (_env, _ctx, fn) => fn(),
        },
      );
      expect(response.status).toBe(200);
      return (await response.text())
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ChatTurnEvent);
    };

    const events = await turn("told", made.body.chat.id, made.body.message);
    expect(events.at(-1)).toMatchObject({ type: "done", status: "idle" });
    expect(systems[0]).toContain("## This chat builds a project");
    expect(systems[0]).toContain("Default to TanStack Start (TypeScript).");
    expect(systems[0]).toContain("`CLOUDFLARE_API_TOKEN`");
    expect(systems[0]).toContain(JSON.stringify(environmentId));
    // The title came from the brief, not from the first message's first line.
    const chat = await world.call(
      "GET",
      `/api/repos/${organization.slug}/told/chats/${made.body.chat.id}`,
      { as: alice },
    );
    expect(chat.body.title).toBe("A notes app people can share.");
    expect(chat.body.items[0]).toMatchObject({ kind: "user", text: made.body.message });

    const plain = await world.call("POST", `/api/repos/${organization.slug}/told/chats`, {
      as: alice,
      body: {},
    });
    await turn("told", plain.body.id, "What is here?");
    expect(systems[1]).not.toContain("This chat builds a project");
  });
});
