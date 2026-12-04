/**
 * A branch page's deployment steps, against a real Postgres: the agent's
 * token adds, rewords and removes what an agent wrote and never ticks a step
 * off; a person with `write` does all of it; readers read; secrets are
 * masked on the way in; and the branch's state counts them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyJobToken } from "../../auth/job-token";
import type { Principal } from "../../auth/principal";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);
const KEY = "a-job-token-key-of-at-least-thirty-two-characters";

describe.skipIf(!configured)("deployment steps, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let id: string;
  let count = 0;

  beforeAll(async () => {
    world = makeWorld();
    Object.assign(world.env, { GIT_JOB_TOKEN_KEY: KEY });
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("acme", { paid: true, members: [[alice, "owner"]] });
  });
  afterAll(() => world?.cleanup());
  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `steps-${++count}`, "private");
    repo = made.path;
    id = made.id;
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    await world.call("PUT", `${repo}/collaborators/${carol.username}`, {
      as: alice,
      body: { role: "read" },
    });
    await push("work/a");
    await push("work/b");
  });

  const push = async (branch: string) => {
    const at = Date.now();
    const newOid = world.storage.nextOid();
    world.storage.commits.set(newOid, { message: "A change", email: alice.email });
    const oldOid = world.storage.moveBranch(id, branch, newOid, { forced: false, at }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: id,
      actor: { kind: "user", userId: alice.id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: false }],
      at,
    };
    await handlePush(event, world.env, world.storage.readers);
  };

  const steps = (branch: string) => `${pagePath(repo, branch)}/deploy-steps`;

  const agentFor = async (branch: string): Promise<{ principal: Principal }> => {
    const given = await world.call("POST", `${pagePath(repo, branch)}/agent/token`, { as: bob });
    const claims = await verifyJobToken(KEY, given.body.token, undefined, { agent: true });
    if (!claims) throw new Error("The token did not verify");
    return {
      principal: {
        kind: "job",
        repositoryId: claims.repositoryId,
        write: claims.write,
        runId: claims.runId,
        workspaceId: claims.workspaceId,
        ref: claims.ref,
        agentRef: claims.agentRef,
      },
    };
  };

  it("are added by the agent in order, ticked off by a person and counted in the state", async () => {
    const agent = await agentFor("work/a");
    const added = await world.call("POST", steps("work/a"), {
      ...agent,
      body: {
        agent: { kind: "mcp", name: "Claude Code" },
        steps: [
          { body: "Run `pnpm db:migrate` against production." },
          { body: "Set `FEATURE_X` in the app_env map." },
        ],
      },
    });
    expect(added.status).toBe(200);
    expect(added.body.steps.map((step: { body: string }) => step.body)).toEqual([
      "Run `pnpm db:migrate` against production.",
      "Set `FEATURE_X` in the app_env map.",
    ]);
    expect(added.body.steps[0]).toMatchObject({
      author: null,
      agent: { kind: "mcp", name: "Claude Code" },
      done: false,
      doneBy: null,
    });
    const [first, second] = added.body.steps as Array<{ id: string }>;

    // A person adds one after them, as themselves.
    const mine = await world.call("POST", steps("work/a"), {
      as: bob,
      body: { steps: [{ body: "Tell the platform channel." }] },
    });
    expect(mine.body.steps).toHaveLength(3);
    expect(mine.body.steps[2]).toMatchObject({ author: { id: bob.id }, agent: null });

    // The agent never ticks one off; the person does, and can untick.
    expect(
      (
        await world.call("PATCH", `${steps("work/a")}/${first!.id}`, {
          ...agent,
          body: { done: true },
        })
      ).status,
    ).toBe(403);
    const ticked = await world.call("PATCH", `${steps("work/a")}/${first!.id}`, {
      as: bob,
      body: { done: true },
    });
    expect(ticked.body).toMatchObject({ done: true, doneBy: { id: bob.id } });

    const state = await world.call("GET", `${pagePath(repo, "work/a")}/branch-state`, {
      as: carol,
    });
    expect(state.body.deploySteps).toEqual({ total: 3, done: 1 });

    // Rewording a done step clears the tick: it asks for something else now.
    const reworded = await world.call("PATCH", `${steps("work/a")}/${first!.id}`, {
      ...agent,
      body: { body: "Run `pnpm db:migrate` against production, then restart the poller." },
    });
    expect(reworded.status).toBe(200);
    expect(reworded.body).toMatchObject({ done: false, doneBy: null });

    // The agent removes what an agent wrote, never what a person wrote.
    expect(
      (await world.call("DELETE", `${steps("work/a")}/${mine.body.steps[2].id}`, agent)).status,
    ).toBe(403);
    expect((await world.call("DELETE", `${steps("work/a")}/${second!.id}`, agent)).status).toBe(
      200,
    );
    const left = await world.call("GET", steps("work/a"), { as: carol });
    expect(left.body.steps).toHaveLength(2);
  });

  it("are read by readers and written by nobody below write", async () => {
    await world.call("POST", steps("work/a"), {
      as: bob,
      body: { steps: [{ body: "Apply the plan." }] },
    });
    expect((await world.call("GET", steps("work/a"), { as: carol })).body.steps).toHaveLength(1);
    expect(
      (
        await world.call("POST", steps("work/a"), {
          as: carol,
          body: { steps: [{ body: "Nope." }] },
        })
      ).status,
    ).toBe(403);
    // A CI job's token is not the branch's agent.
    expect(
      (
        await world.call("POST", steps("work/a"), {
          job: { repositoryId: id, write: true },
          body: { steps: [{ body: "Nope." }] },
        })
      ).status,
    ).toBe(403);
    expect((await world.call("GET", steps("work/a"), {})).status).toBe(404);
  });

  it("keep an agent's token to its own branch", async () => {
    const agent = await agentFor("work/a");
    expect(
      (await world.call("POST", steps("work/b"), { ...agent, body: { steps: [{ body: "X" }] } }))
        .status,
    ).toBe(403);
    expect((await world.call("GET", steps("work/b"), agent)).status).toBe(403);
  });

  it("mask what looks like a credential, refuse an empty step and stop at the page's limit", async () => {
    const leaked = await world.call("POST", steps("work/a"), {
      as: bob,
      body: { steps: [{ body: "Run the import with db_password=correct-horse-staple set." }] },
    });
    expect(leaked.status).toBe(200);
    expect(leaked.body.steps[0].body).not.toContain("correct-horse-staple");
    expect(leaked.body.steps[0].body).toContain("db_password=***");

    expect(
      (await world.call("POST", steps("work/a"), { as: bob, body: { steps: [{ body: "   " }] } }))
        .status,
    ).toBe(400);

    const many = Array.from({ length: 20 }, (_, index) => ({ body: `Step ${index + 1}` }));
    expect(
      (await world.call("POST", steps("work/a"), { as: bob, body: { steps: many } })).status,
    ).toBe(200);
    expect(
      (await world.call("POST", steps("work/a"), { as: bob, body: { steps: many } })).status,
    ).toBe(200);
    // 1 + 40 so far: ten more would pass fifty.
    expect(
      (
        await world.call("POST", steps("work/a"), {
          as: bob,
          body: { steps: many.slice(0, 10) },
        })
      ).status,
    ).toBe(422);
  });

  it("are settled once the page is closed", async () => {
    await world.call("POST", steps("work/a"), {
      as: bob,
      body: { steps: [{ body: "Apply the plan." }] },
    });
    expect(
      (await world.call("POST", `${pagePath(repo, "work/a")}/close`, { as: alice })).status,
    ).toBe(200);
    expect(
      (await world.call("POST", steps("work/a"), { as: bob, body: { steps: [{ body: "More." }] } }))
        .status,
    ).toBe(422);
    expect((await world.call("GET", steps("work/a"), { as: carol })).body.steps).toHaveLength(1);
  });
});
