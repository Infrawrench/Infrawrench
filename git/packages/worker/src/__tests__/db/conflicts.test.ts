/**
 * Merge conflicts sent to the branch's agent, against a real Postgres: a
 * push to the base or the head that leaves a page conflicting queues one
 * `conflict` instruction, once; the next clean push settles it; the
 * repository's option and a page with no agent send nothing; a person sends
 * them by hand; and a T3 Code agent is told at once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setAgentLink } from "../../db/review";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { watchConflicts } from "../../review/conflicts";
import type { InstructionSenders } from "../../review/instructions";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);

describe.skipIf(!configured)("merge conflicts sent to the agent, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person;
  let repo: string;
  let id: string;
  let pull: string;
  let pullRequestId: string;
  let count = 0;

  /** A push of one new commit to `branch`, delivered twice as a queue may. */
  const push = async (branch: string, options: { conflicting?: boolean } = {}) => {
    const at = Date.now();
    const newOid = world.storage.nextOid();
    world.storage.commits.set(newOid, { message: "A change", email: alice.email });
    if (options.conflicting) world.storage.conflicting.add(newOid);
    const oldOid = world.storage.moveBranch(id, branch, newOid, { forced: false, at }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: id,
      actor: { kind: "user", userId: alice.id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: false }],
      at,
    };
    await handlePush(event, world.env, world.storage.readers);
    await handlePush(event, world.env, world.storage.readers);
    return newOid;
  };

  const instructions = async () =>
    (await world.call("GET", `${pull}/instructions`, { as: bob })).body.instructions as Array<
      Record<string, any>
    >;
  const conflicts = async () =>
    (await instructions()).filter((each) => each["source"] === "conflict");

  /** An agent that asks for its instructions: they stay queued for it. */
  const link = (kind: "t3" | "mcp" = "mcp") =>
    setAgentLink({
      pullRequestId,
      repositoryId: id,
      kind,
      displayName: "An agent",
      externalRefs: {},
      t3EnvironmentId: null,
      connectedByUserId: bob.id,
    });

  const headOf = (branch: string) => world.storage.repository(id).branches.get(branch)!;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
  });
  afterAll(() => world?.cleanup());
  beforeEach(async () => {
    const made = await world.repository(alice, alice.username, `conflicts-${++count}`);
    repo = made.path;
    id = made.id;
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    await push("feature");
    const [page] = (
      await world.call("GET", `${repo}/branch-pages?state=all&head=feature`, { as: alice })
    ).body.items as Array<Record<string, any>>;
    pull = pagePath(repo, page!["key"]);
    pullRequestId = page!["id"];
  });

  it("is on by default, and an administrator can switch it off", async () => {
    const settings = await world.call("GET", `${repo}/review-settings`, { as: alice });
    expect(settings.body.conflictsToAgent).toBe(true);
    const changed = await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { conflictsToAgent: false },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ conflictsToAgent: false, mustFixBlocksMerge: true });
  });

  it("sends the conflicts once when a push to the base leaves the page conflicting", async () => {
    await link();
    world.storage.conflicting.add(headOf("feature"));
    const base = await push("main");

    const [sent, ...more] = await conflicts();
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ status: "queued", createdBy: null, findingId: null });
    expect(sent!["body"]).toContain("`feature` no longer merges cleanly into `main`");
    expect(sent!["body"]).toContain(`(at ${base.slice(0, 12)})`);
    expect(sent!["body"]).toContain("- `README.md`");
    expect(sent!["body"]).toContain("rebase the branch onto it");

    // The page says so without waiting for a visit.
    const page = (await world.call("GET", pull, { as: bob })).body;
    expect(page.mergeability.state).toBe("conflicting");

    // The base moving again while the agent has it is not a second instruction.
    await push("main");
    expect(await conflicts()).toHaveLength(1);
  });

  it("is settled by the push that resolves them, and sent again when they come back", async () => {
    await link();
    world.storage.conflicting.add(headOf("feature"));
    await push("main");
    expect(await conflicts()).toHaveLength(1);

    // The agent's resolution: the head moves to a commit that merges cleanly.
    await push("feature");
    const [settled] = await conflicts();
    expect(settled).toMatchObject({ status: "answered", answeredInVersion: 2 });

    // A later push to the base conflicts again: a new instruction.
    world.storage.conflicting.add(headOf("feature"));
    await push("main");
    expect((await conflicts()).map((each) => each["status"])).toEqual(["answered", "queued"]);
  });

  it("sends them when the head itself is pushed still conflicting", async () => {
    await link();
    await push("feature", { conflicting: true });
    expect(await conflicts()).toHaveLength(1);
  });

  it("withdraws its own when the base moves so the page merges cleanly", async () => {
    await link();
    const head = headOf("feature");
    world.storage.conflicting.add(head);
    await push("main");
    // Whatever conflicted is gone from the base: the same head merges cleanly now.
    world.storage.conflicting.delete(head);
    await push("main");
    expect((await conflicts()).map((each) => each["status"])).toEqual(["dismissed"]);
  });

  it("sends nothing for a page with no agent, or with the option off", async () => {
    world.storage.conflicting.add(headOf("feature"));
    await push("main");
    expect(await conflicts()).toEqual([]);

    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { conflictsToAgent: false },
    });
    await link();
    await push("main");
    await push("feature", { conflicting: true });
    expect(await conflicts()).toEqual([]);
  });

  it("is sent by a person by hand, and the watch then sends no second one", async () => {
    await link();
    const clean = await world.call("POST", `${pull}/instructions`, {
      as: bob,
      body: { source: "conflict" },
    });
    expect(clean.status).toBe(422);

    world.storage.conflicting.add(headOf("feature"));
    const sent = await world.call("POST", `${pull}/instructions`, {
      as: bob,
      body: { source: "conflict", body: "Keep the new limiter." },
    });
    expect(sent.status).toBe(200);
    expect(sent.body.createdBy.username).toBe(bob.username);
    expect(sent.body.body).toContain("- `README.md`");
    expect(sent.body.body.endsWith("Keep the new limiter.")).toBe(true);

    await push("main");
    expect(await conflicts()).toHaveLength(1);
  });

  it("tells a T3 Code agent at once", async () => {
    await link("t3");
    world.storage.conflicting.add(headOf("feature"));
    // As a push does, with the sender a test can see.
    const told: string[] = [];
    const senders: InstructionSenders = {
      t3: async (_env, _target, instruction) => {
        told.push(instruction.body);
      },
    };
    const reader = world.storage.readers(world.env, {
      id,
      owner: alice.username,
      name: `conflicts-${count}`,
    });
    expect(await watchConflicts(world.env, reader, pullRequestId, { senders })).toBe("sent");
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Merge conflicts:");
    expect(await conflicts()).toMatchObject([{ status: "delivered", deliveredVia: "t3" }]);
    // The same pair of heads again: already with the agent.
    expect(await watchConflicts(world.env, reader, pullRequestId, { senders })).toBe(
      "already_open",
    );
  });
});
