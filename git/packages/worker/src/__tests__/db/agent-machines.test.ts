/**
 * Agent machines, against a real Postgres: who is offered one, who may ask
 * for one, ask again and stop it, what the forge writes for the app's pass
 * to read (the page's agent link, a stop request) and what it shows of the
 * machine the pass made. The pass itself is the app's and is not run here:
 * its rows are written by hand where a test needs one.
 */
import { GIT_AGENT_MACHINE_LIMITS } from "@infrawrench/client-core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accounts,
  gitAgentLinks,
  gitAgentMachineSettings,
  gitAgentMachines,
} from "@infrawrench/server-core/db/schema";
import {
  GIT_AGENT_MACHINE_ASK_REF,
  GIT_AGENT_MACHINE_REF,
  INFRAWRENCH_AGENT_DISPLAY_NAME,
  gitWorkForMachine,
} from "@infrawrench/server-core/git/agent-work";
import type { Principal } from "../../auth/principal";
import { db, newId } from "../../db/client";
import { deliverInstructions } from "../../review/instructions";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

/** How long an idle machine is kept: what `destroyAt` is counted from. */
const IDLE_GRACE_MS = GIT_AGENT_MACHINE_LIMITS.idleMinutes * 60_000;

describe.skipIf(!configured)("agent machines, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person, dave: Person;
  let organization: { id: string; slug: string };
  let accountId: string;
  let repo: string;
  let id: string;
  let count = 0;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob, carol, dave] = (await Promise.all(
      ["alice", "bob", "carol", "dave"].map((name) => world.person(name)),
    )) as [Person, Person, Person, Person];
    organization = await world.organization("acme", { paid: true, members: [[alice, "owner"]] });
    accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      organizationId: organization.id,
      pluginId: "anthropic",
      displayName: "Anthropic",
      encryptedCredentials: "not-a-credential",
      credentialsIv: "not-an-iv",
    });
  });
  afterAll(() => world?.cleanup());

  const offer = async (enabled: boolean, account: string | null = accountId) => {
    await db
      .insert(gitAgentMachineSettings)
      .values({ organizationId: organization.id, enabled, accountId: account })
      .onConflictDoUpdate({
        target: gitAgentMachineSettings.organizationId,
        set: { enabled, accountId: account },
      });
  };

  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `machine-${++count}`, "private");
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
    await offer(true);
  });

  /** A page started from an ask, with or without a machine, and its path. */
  const start = async (machine: boolean, as: Person = bob) => {
    const started = await world.call("POST", `${repo}/work`, {
      as,
      body: { ask: "Add rate limits\n\nPer key, 100 a minute.", ...(machine ? { machine } : {}) },
    });
    if (started.status !== 200) throw new Error(`starting work: ${JSON.stringify(started)}`);
    return { started, page: pagePath(repo, started.body.page.key) };
  };

  const link = async () => {
    const [row] = await db.select().from(gitAgentLinks).where(eq(gitAgentLinks.repositoryId, id));
    return row ?? null;
  };

  /** A machine as the app's pass would have written it. */
  const machine = async (
    pullRequestId: string,
    values: Partial<typeof gitAgentMachines.$inferInsert> = {},
  ): Promise<string> => {
    const machineId = newId();
    await db.insert(gitAgentMachines).values({
      id: machineId,
      organizationId: organization.id,
      repositoryId: id,
      pullRequestId,
      accountId,
      pluginId: "anthropic",
      hostLabel: "Claude Managed Agents",
      state: "running",
      handle: { id: "sesn_1", label: "Session sesn_1" },
      expiresAt: new Date(Date.now() + 5 * 3600_000),
      ...values,
    });
    return machineId;
  };

  const viewer = async (options: Parameters<World["call"]>[2], of = repo) =>
    (await world.call("GET", of, options)).body?.viewer?.canUseAgentMachines;

  it("is offered to a person who can push, where the organisation turned machines on", async () => {
    expect(await viewer({ as: alice })).toBe(true);
    expect(await viewer({ as: bob })).toBe(true);
    expect(await viewer({ as: bob, scopes: ["repo:write"] })).toBe(true);
    // A reader, a token that only reads, and what is not a person (a job reads no repository page at all).
    expect(await viewer({ as: carol })).toBe(false);
    expect(await viewer({ as: bob, scopes: ["repo:read"] })).toBe(false);
    const apiKey: Principal = {
      kind: "api-key",
      apiKeyId: "key-1",
      organizationId: organization.id,
      userId: alice.id,
      permissions: ["git:read", "git:write"],
    };
    expect(await viewer({ principal: apiKey })).toBe(false);

    // Turned off, or on with no connection chosen: nobody.
    await offer(false);
    expect(await viewer({ as: alice })).toBe(false);
    await offer(true, null);
    expect(await viewer({ as: alice })).toBe(false);
    await offer(true);

    // A person's own repository has no organisation to run one in.
    const own = (await world.repository(alice, alice.username, `own-machine-${count}`)).path;
    expect(await viewer({ as: alice }, own)).toBe(false);
  });

  it("starts work on a machine: a link the app's pass reads, with a fresh ask", async () => {
    const { started, page } = await start(true);
    expect(started.body.agent).toMatchObject({
      kind: "infrawrench",
      displayName: INFRAWRENCH_AGENT_DISPLAY_NAME,
      onMachine: true,
      // The pass has not made one yet.
      machine: null,
      t3EnvironmentId: null,
      connectedBy: { id: bob.id },
    });
    const refs = started.body.agent.externalRefs as Record<string, string>;
    expect(Object.keys(refs).sort()).toEqual(
      [GIT_AGENT_MACHINE_REF, GIT_AGENT_MACHINE_ASK_REF, "organizationId"].sort(),
    );
    expect(refs[GIT_AGENT_MACHINE_REF]).toBe("1");
    expect(refs[GIT_AGENT_MACHINE_ASK_REF]).toMatch(/^[0-9a-f-]{36}$/);
    expect(refs["organizationId"]).toBe(organization.id);

    // What the pass finds for the page: the same work, asked by the same person.
    const row = (await link())!;
    const work = await gitWorkForMachine(organization.id, row.pullRequestId);
    expect(work).toMatchObject({
      ask: refs[GIT_AGENT_MACHINE_ASK_REF],
      userId: bob.id,
      work: {
        repositoryId: id,
        branch: started.body.branch,
        ref: `refs/heads/${started.body.branch}`,
        title: "Add rate limits",
      },
    });
    // Another organisation's pass does not.
    expect(await gitWorkForMachine("another-organisation", row.pullRequestId)).toBeNull();

    // The page's header and the agent itself say the same.
    const state = await world.call("GET", `${page}/branch-state`, { as: carol });
    expect(state.body.agent).toMatchObject({ onMachine: true, machine: null });
    const got = await world.call("GET", `${page}/agent`, { as: carol });
    expect(got.body.agent).toMatchObject({ onMachine: true, machine: null });
  });

  it("refuses to start work on a machine where there is none, before a branch is made", async () => {
    const body = (extra: Record<string, unknown>) => ({
      ask: "Do it",
      branch: "work/machine",
      ...extra,
    });
    const both = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: body({ machine: true, agent: { kind: "mcp", displayName: "Mine" } }),
    });
    expect(both.status).toBe(400);

    await offer(false);
    const off = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: body({ machine: true }),
    });
    expect(off.status).toBe(422);
    expect(off.body.code).toBe("agent_machines_unavailable");
    await offer(true, null);
    const unchosen = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: body({ machine: true }),
    });
    expect(unchosen.body.code).toBe("agent_machines_unavailable");

    const own = (await world.repository(alice, alice.username, `own-work-${count}`)).path;
    const personal = await world.call("POST", `${own}/work`, {
      as: alice,
      body: body({ machine: true }),
    });
    expect(personal.status).toBe(422);
    expect(personal.body.code).toBe("agent_machines_unavailable");
    expect(personal.body.error).toContain("Agent machines run in an organisation");

    // Nothing was made by any of them: the name is still free, here and there.
    expect(await link()).toBeNull();
    await offer(true);
    for (const [path, as] of [
      [repo, bob],
      [own, alice],
    ] as const) {
      const free = await world.call("POST", `${path}/work`, { as, body: body({}) });
      expect(free.status).toBe(200);
      expect(free.body.branch).toBe("work/machine");
    }
    // A job never starts work, with or without a machine.
    expect(
      (
        await world.call("POST", `${repo}/work`, {
          job: { repositoryId: id, write: true },
          body: { ask: "Do it", machine: true },
        })
      ).status,
    ).toBe(403);
  });

  it("names a machine on a page and asks again, for a signed-in person with write only", async () => {
    const { started, page } = await start(false);
    const pullRequestId = async () => (await link())?.pullRequestId;
    expect(await link()).toBeNull();

    const named = await world.call("POST", `${page}/agent/machine`, { as: bob });
    expect(named.status).toBe(200);
    expect(named.body.agent).toMatchObject({ kind: "infrawrench", onMachine: true, machine: null });
    const first = named.body.agent.externalRefs[GIT_AGENT_MACHINE_ASK_REF] as string;

    // Asking again is a new ask, whoever of them asks: that is what starts a machine again.
    const again = await world.call("POST", `${page}/agent/machine`, {
      as: alice,
      scopes: ["repo:write"],
    });
    expect(again.status).toBe(200);
    const second = again.body.agent.externalRefs[GIT_AGENT_MACHINE_ASK_REF] as string;
    expect(second).not.toBe(first);
    expect(again.body.agent.connectedBy).toMatchObject({ id: alice.id });
    await machine((await pullRequestId())!, { askRef: second });

    const ref = `refs/heads/${started.body.branch as string}`;
    const everyoneElse: ReadonlyArray<readonly [string, Parameters<World["call"]>[2], number]> = [
      ["a reader", { as: carol }, 403],
      ["a token that only reads", { as: bob, scopes: ["repo:read"] }, 403],
      // Somebody who cannot read a private repository is told it is not there.
      ["a stranger", { as: dave }, 404],
      ["a CI job", { job: { repositoryId: id, write: true } }, 403],
      // What the machine itself holds: its branch's push token.
      ["the machine's own token", { job: { repositoryId: id, write: true, ref } }, 403],
      [
        "an agent's marker token",
        {
          principal: {
            kind: "job",
            repositoryId: id,
            write: true,
            runId: `agent:${bob.id}`,
            agentRef: ref,
          },
        },
        403,
      ],
      [
        "an API key",
        {
          principal: {
            kind: "api-key",
            apiKeyId: "key-1",
            organizationId: organization.id,
            userId: alice.id,
            permissions: ["git:read", "git:write"],
          },
        },
        403,
      ],
      ["nobody", {}, 401],
    ];
    for (const [who, options, status] of everyoneElse) {
      for (const method of ["POST", "DELETE"]) {
        const answer = await world.call(method, `${page}/agent/machine`, options);
        expect(answer.status, `${method} as ${who}`).toBe(status);
      }
    }
    // None of them asked again or stopped anything.
    expect((await link())!.externalRefs[GIT_AGENT_MACHINE_ASK_REF]).toBe(second);
    const [row] = await db
      .select()
      .from(gitAgentMachines)
      .where(eq(gitAgentMachines.pullRequestId, (await pullRequestId())!));
    expect(row!.stopRequestedAt).toBeNull();

    // A private repository answers a stranger and a visitor as a missing one does.
    const missing = `/api/repos/${organization.slug}/no-such-repository/branches/x/agent/machine`;
    for (const options of [{ as: dave }, {}]) {
      for (const method of ["POST", "DELETE"]) {
        const [here, there] = await Promise.all([
          world.call(method, `${page}/agent/machine`, options),
          world.call(method, missing, options),
        ]);
        expect(here).toEqual(there);
      }
    }
    expect(
      (await world.call("POST", `${pagePath(repo, "no-such")}/agent/machine`, { as: bob })).status,
    ).toBe(404);
  });

  it("refuses a machine where the organisation has none, and on a page that is closed", async () => {
    const { page } = await start(false);
    await offer(false);
    const off = await world.call("POST", `${page}/agent/machine`, { as: bob });
    expect(off.status).toBe(422);
    expect(off.body.code).toBe("agent_machines_unavailable");
    expect(await link()).toBeNull();
    await offer(true);

    const own = (await world.repository(alice, alice.username, `own-page-${count}`)).path;
    const made = await world.call("POST", `${own}/work`, { as: alice, body: { ask: "Do it" } });
    const personal = await world.call(
      "POST",
      `${pagePath(own, made.body.page.key)}/agent/machine`,
      { as: alice },
    );
    expect(personal.status).toBe(422);
    expect(personal.body.code).toBe("agent_machines_unavailable");

    // A fork's branch is the fork's: a machine's credential is for this repository.
    const open = await world.repository(alice, organization.slug, `machine-open-${count}`);
    const fork = await world.call("POST", `${open.path}/forks`, {
      as: bob,
      body: { owner: bob.username, name: `machine-fork-${count}` },
    });
    expect(fork.status).toBe(200);
    const forkId = fork.body.id as string;
    world.storage
      .repository(forkId)
      .branches.set("main", world.storage.repository(open.id).branches.get("main")!);
    world.storage.repository(forkId).branches.set("feature/x", world.storage.nextOid());
    const proposed = await world.call("POST", `${open.path}/branch-pages`, {
      as: bob,
      body: { head: "feature/x", headRepository: `${bob.username}/machine-fork-${count}` },
    });
    expect(proposed.status).toBe(200);
    const forks = await world.call(
      "POST",
      `${pagePath(open.path, proposed.body.key)}/agent/machine`,
      { as: alice },
    );
    expect(forks.status).toBe(422);
    expect(forks.body.error).toContain("a fork's");
    expect(
      await db.select().from(gitAgentLinks).where(eq(gitAgentLinks.repositoryId, open.id)),
    ).toEqual([]);

    expect((await world.call("POST", `${page}/close`, { as: alice })).status).toBe(200);
    const closed = await world.call("POST", `${page}/agent/machine`, { as: bob });
    expect(closed.status).toBe(422);
    expect(closed.body.error).toContain("not open");
    expect(await link()).toBeNull();
  });

  it("shows what the machine is doing, and stops it when a person asks", async () => {
    const { page } = await start(true);
    const row = (await link())!;
    const ask = row.externalRefs[GIT_AGENT_MACHINE_ASK_REF]!;
    const idleSince = new Date(Date.now() - 60_000);
    const machineId = await machine(row.pullRequestId, {
      askRef: ask,
      idleSince,
      costMinor: 123,
      currency: "USD",
    });
    const shown = async (as: Person = carol) =>
      (await world.call("GET", `${page}/agent`, { as })).body.agent.machine;

    expect(await shown()).toMatchObject({
      id: machineId,
      activity: "idle",
      host: "Claude Managed Agents",
      session: "Session sesn_1",
      outcome: null,
      reason: null,
      destroyAt: new Date(idleSince.getTime() + IDLE_GRACE_MS).toISOString(),
      finishedAt: null,
      costMinor: 123,
      currency: "USD",
      stopRequested: false,
    });
    // The page's header carries the same.
    const state = await world.call("GET", `${page}/branch-state`, { as: carol });
    expect(state.body.agent.machine).toMatchObject({ id: machineId, activity: "idle" });

    await db
      .update(gitAgentMachines)
      .set({ idleSince: null })
      .where(eq(gitAgentMachines.id, machineId));
    expect(await shown()).toMatchObject({ activity: "working", destroyAt: null });

    const stopped = await world.call("DELETE", `${page}/agent/machine`, { as: bob });
    expect(stopped.status).toBe(200);
    // The agent stays named, and the machine says it is owed its stop.
    expect(stopped.body.agent).toMatchObject({
      onMachine: true,
      machine: { id: machineId, activity: "working", stopRequested: true },
    });
    const [after] = await db
      .select()
      .from(gitAgentMachines)
      .where(eq(gitAgentMachines.id, machineId));
    expect(after!.stopRequestedAt).not.toBeNull();
    expect(after!.state).toBe("running");
    // The link is as it was: stopping asks for nothing new.
    expect((await link())!.externalRefs[GIT_AGENT_MACHINE_ASK_REF]).toBe(ask);

    // The pass destroys it; the page says why.
    const finishedAt = new Date();
    await db
      .update(gitAgentMachines)
      .set({ state: "done", outcome: "stopped", reason: "It was stopped.", finishedAt })
      .where(eq(gitAgentMachines.id, machineId));
    expect(await shown()).toMatchObject({
      activity: "gone",
      outcome: "stopped",
      reason: "It was stopped.",
      finishedAt: finishedAt.toISOString(),
      stopRequested: false,
    });
    // Stopping what is gone changes nothing and is no error.
    const none = await world.call("DELETE", `${page}/agent/machine`, { as: bob });
    expect(none.status).toBe(200);
    expect(none.body.agent.machine).toMatchObject({ activity: "gone", outcome: "stopped" });

    // Try again: a new ask on the same link.
    const again = await world.call("POST", `${page}/agent/machine`, { as: bob });
    expect(again.body.agent.externalRefs[GIT_AGENT_MACHINE_ASK_REF]).not.toBe(ask);
    expect(again.body.agent.machine).toMatchObject({ id: machineId, activity: "gone" });

    // A newer machine is the one shown.
    const next = await machine(row.pullRequestId, {
      state: "starting",
      handle: null,
      createdAt: new Date(Date.now() + 1000),
    });
    expect(await shown()).toMatchObject({ id: next, activity: "starting", session: null });
  });

  it("stops nothing for an agent that is not a machine's, and takes no machine from a client", async () => {
    const { page } = await start(false);
    const none = await world.call("DELETE", `${page}/agent/machine`, { as: bob });
    expect(none.status).toBe(422);

    // Naming an agent is not a way to a machine: the refs that make one are the forge's.
    const refs = {
      [GIT_AGENT_MACHINE_REF]: "1",
      [GIT_AGENT_MACHINE_ASK_REF]: "mine",
      note: "kept",
    };
    for (const options of [
      { as: bob },
      {
        principal: {
          kind: "api-key",
          apiKeyId: "key-1",
          organizationId: organization.id,
          userId: alice.id,
          permissions: ["git:read", "git:write"],
        } satisfies Principal,
      },
    ]) {
      for (const kind of ["infrawrench", "mcp"]) {
        const set = await world.call("PUT", `${page}/agent`, {
          ...options,
          body: { kind, displayName: "Mine", externalRefs: refs },
        });
        expect(set.status, kind).toBe(200);
        expect(set.body.agent).toMatchObject({ onMachine: false, machine: null });
        expect(set.body.agent.externalRefs).toMatchObject({ note: "kept" });
        expect(set.body.agent.externalRefs).not.toHaveProperty(GIT_AGENT_MACHINE_REF);
        expect(set.body.agent.externalRefs).not.toHaveProperty(GIT_AGENT_MACHINE_ASK_REF);
        const row = (await link())!;
        expect(await gitWorkForMachine(organization.id, row.pullRequestId)).toBeNull();
      }
    }
    expect((await world.call("DELETE", `${page}/agent/machine`, { as: bob })).status).toBe(422);

    // Naming another agent over a machine's, or disconnecting it, ends the machine's work.
    await world.call("POST", `${page}/agent/machine`, { as: bob });
    const row = (await link())!;
    expect(await gitWorkForMachine(organization.id, row.pullRequestId)).not.toBeNull();
    await world.call("PUT", `${page}/agent`, {
      as: bob,
      body: { kind: "mcp", displayName: "Mine" },
    });
    expect(await gitWorkForMachine(organization.id, row.pullRequestId)).toBeNull();
    await world.call("POST", `${page}/agent/machine`, { as: bob });
    expect((await world.call("DELETE", `${page}/agent`, { as: bob })).status).toBe(200);
    expect(await gitWorkForMachine(organization.id, row.pullRequestId)).toBeNull();
  });

  it("leaves a machine's instructions queued, for the pass to take and its token to answer", async () => {
    const { started, page } = await start(true);
    const row = (await link())!;
    const branch = started.body.branch as string;
    const sent = await world.call("POST", `${page}/instructions`, {
      as: bob,
      body: { source: "text", body: "Use a sliding window." },
    });
    expect(sent.status).toBe(200);
    // Nothing is pushed to an Infrawrench agent: the app's pass claims it from the queue.
    expect(sent.body).toMatchObject({ status: "queued", deliveredVia: null });
    expect(await deliverInstructions(world.env, row.pullRequestId)).toEqual({
      delivered: 0,
      queued: 1,
    });

    // The machine's own credential, as the API makes of its Bearer header.
    const token = { job: { repositoryId: id, write: true, ref: `refs/heads/${branch}` } };
    const queued = await world.call("GET", `${page}/instructions?status=queued`, token);
    expect(queued.status).toBe(200);
    expect(queued.body.instructions).toHaveLength(1);
    const instruction = queued.body.instructions[0].id as string;
    const delivered = await world.call("PUT", `${page}/instructions/${instruction}/delivered`, {
      ...token,
      body: { via: "infrawrench" },
    });
    expect(delivered.body).toMatchObject({ status: "delivered", deliveredVia: "infrawrench" });
    const trace = await world.call("POST", `${repo}/traces`, {
      ...token,
      body: {
        branch,
        agent: { kind: "infrawrench", name: "Infrawrench agent", sessionRef: "machine-1" },
        entries: [{ kind: "step", body: "Switched to a sliding window." }],
      },
    });
    expect(trace.status).toBe(200);
    const answered = await world.call("PUT", `${page}/instructions/${instruction}/answered`, {
      ...token,
      body: {},
    });
    expect(answered.body).toMatchObject({ status: "answered" });

    // Another branch's trace is not its to write, and it sends no instruction.
    const elsewhere = await world.call("POST", `${repo}/traces`, {
      ...token,
      body: { branch: "work/other", entries: [{ kind: "step", body: "x" }] },
    });
    expect(elsewhere.status).toBe(403);
    expect(
      (
        await world.call("POST", `${page}/instructions`, {
          ...token,
          body: { source: "text", body: "More." },
        })
      ).status,
    ).toBe(403);
    // The link was never given a session: there is none in the app to open.
    const refs = (
      await db
        .select()
        .from(gitAgentLinks)
        .where(and(eq(gitAgentLinks.pullRequestId, row.pullRequestId)))
    )[0]!.externalRefs;
    expect(refs).not.toHaveProperty("sessionId");
    expect(refs).not.toHaveProperty("startUrl");
  });
});
