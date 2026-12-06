/**
 * Agent machines against a real Postgres: the pass on its database store
 * (which pages are owed a machine, the claims, the one-machine-per-page
 * index, instructions handed over and put back) with a host of the test's
 * own, and what the forge reads and writes (`state.ts`).
 *
 * Skipped unless DATABASE_URL is set, migrations applied, scratch databases
 * only: it writes an organisation and its forge rows, and deletes them after.
 */
import { randomUUID } from "node:crypto";
import type { AgentHostStartSpec, AgentHostStatus } from "@infrawrench/plugin-base";
import { afterAll, describe, expect, it } from "vitest";

import type { AgentMachineSettingsInput } from "../../git/agent-machines/settings";

const configured = !!process.env["DATABASE_URL"];

const orgId = `test-org-${randomUUID()}`;
const userId = `test-user-${randomUUID()}`;
const accountId = `test-account-${randomUUID()}`;
const suffix = randomUUID().slice(0, 8);
const namespace = `machines-${suffix}`;
const ids = { namespace: randomUUID(), repo: randomUUID() };
const OID = "b".repeat(40);
const TOKEN = "iwj_not-a-real-token.signature";

describe.skipIf(!configured)("agent machines on git.infrawrench.com", () => {
  async function modules() {
    const { db } = await import("../../db/client");
    const schema = await import("../../db/schema");
    const { runAgentMachinesPass, resetAgentMachineReaper } =
      await import("../../git/agent-machines/pass");
    const { databaseMachineStore } = await import("../../git/agent-machines/store");
    const state = await import("../../git/agent-machines/state");
    const drizzle = await import("drizzle-orm");
    return {
      db,
      schema,
      runAgentMachinesPass,
      resetAgentMachineReaper,
      databaseMachineStore,
      state,
      drizzle,
    };
  }

  const sessions = new Map<
    string,
    { activity: AgentHostStatus["activity"]; spec: AgentHostStartSpec }
  >();
  const sent: Array<{ session: string; message: string }> = [];
  const stopped: string[] = [];
  let nextSession = 0;
  const host = {
    pluginId: "fake",
    label: "Fake host",
    async start(spec: AgentHostStartSpec) {
      const id = `sesn_${++nextSession}`;
      sessions.set(id, { activity: "working", spec });
      return { handle: { id, label: `Session ${id}` }, setup: { agentId: "agent_1" } };
    },
    async send(handle: { id: string }, message: string) {
      sent.push({ session: handle.id, message });
      sessions.get(handle.id)!.activity = "working";
    },
    async status(handle: { id: string }): Promise<AgentHostStatus> {
      const session = sessions.get(handle.id);
      return session
        ? { activity: session.activity, costMinor: 42, currency: "USD" }
        : { activity: "ended" };
    },
    async stop(handle: { id: string }) {
      stopped.push(handle.id);
      sessions.delete(handle.id);
    },
    async list() {
      return [];
    },
  };

  // The pass runs on a clock of the test's own, ahead of the real one: what
  // the forge writes with the real time (a stop request) is then already due.
  let clock = Date.parse("2031-01-01T12:00:00Z");
  async function pass(advanceMs = 10_000) {
    const { runAgentMachinesPass, databaseMachineStore } = await modules();
    clock += advanceMs;
    await runAgentMachinesPass(
      {
        store: {
          ...databaseMachineStore,
          // Only this test's organisation: a scratch database may hold others.
          owedPages: async () =>
            (await databaseMachineStore.owedPages()).filter(
              (page) => page.organizationId === orgId,
            ),
          claimDue: async (state, now, leaseMs, limit) =>
            (await databaseMachineStore.claimDue(state, now, leaseMs, limit)).filter(
              (row) => row.organizationId === orgId,
            ),
          hostSetups: async () => [],
        },
        host: async (organizationId, account) =>
          organizationId === orgId && account === accountId ? host : null,
        mintToken: async () => TOKEN,
      },
      new Date(clock),
    );
  }

  async function machines() {
    const { db, schema, drizzle } = await modules();
    return db
      .select()
      .from(schema.gitAgentMachines)
      .where(drizzle.eq(schema.gitAgentMachines.organizationId, orgId))
      .orderBy(drizzle.asc(schema.gitAgentMachines.createdAt));
  }

  async function instruction(byPerson: boolean, body: string) {
    const { db, schema } = await modules();
    const id = randomUUID();
    await db.insert(schema.gitInstructions).values({
      id,
      repositoryId: ids.repo,
      pullRequestId: pageId,
      source: byPerson ? "text" : "ci_failure",
      body,
      createdByUserId: byPerson ? userId : null,
      // After whatever machine just finished, on the test's own clock.
      createdAt: new Date(clock + 1000),
    });
    return id;
  }

  async function instructionStatus(id: string) {
    const { db, schema, drizzle } = await modules();
    const [row] = await db
      .select({ status: schema.gitInstructions.status, via: schema.gitInstructions.deliveredVia })
      .from(schema.gitInstructions)
      .where(drizzle.eq(schema.gitInstructions.id, id));
    return row;
  }

  afterAll(async () => {
    if (!configured) return;
    const { db, schema, drizzle } = await modules();
    await db.delete(schema.organizations).where(drizzle.eq(schema.organizations.id, orgId));
    await db.delete(schema.users).where(drizzle.eq(schema.users.id, userId));
    await db.$client.end();
  });

  let pageId = "";

  it("sets up an organisation with a page in machine mode", async () => {
    const { db, schema } = await modules();
    await db.insert(schema.users).values({ id: userId, email: `${userId}@example.test` });
    await db.insert(schema.organizations).values({ id: orgId, displayName: "Agent machines" });
    await db.insert(schema.accounts).values({
      id: accountId,
      organizationId: orgId,
      pluginId: "fake",
      displayName: "Fake",
      encryptedCredentials: "x",
      credentialsIv: "x",
    });
    await db.insert(schema.gitNamespaces).values({
      id: ids.namespace,
      slug: namespace,
      slugLower: namespace,
      kind: "org",
      organizationId: orgId,
    });
    await db
      .insert(schema.gitRepositories)
      .values({ id: ids.repo, namespaceId: ids.namespace, name: "app", nameLower: "app" });
    pageId = randomUUID();
    await db.insert(schema.gitIssues).values({
      id: pageId,
      repositoryId: ids.repo,
      number: 1,
      isPullRequest: true,
      title: "Fix the login form",
      body: "It rejects valid passwords.",
      state: "open",
    });
    await db.insert(schema.gitPullRequests).values({
      issueId: pageId,
      repositoryId: ids.repo,
      baseRef: "main",
      headRepositoryId: ids.repo,
      headRef: "work/fix-login",
      headOid: OID,
      baseOid: OID,
    });
    await db.insert(schema.gitAgentLinks).values({
      pullRequestId: pageId,
      repositoryId: ids.repo,
      kind: "infrawrench",
      displayName: "Infrawrench agent",
      externalRefs: { machine: "1", machineAsk: "ask-1", organizationId: orgId },
      connectedByUserId: userId,
    });
  });

  it("starts nothing until the organisation turns machines on", async () => {
    const { state, db, schema } = await modules();
    expect(await state.agentMachinesOffered(orgId)).toBe(false);
    await pass();
    expect(await machines()).toHaveLength(0);

    await db.insert(schema.gitAgentMachineSettings).values({
      organizationId: orgId,
      enabled: true,
      accountId,
      maxMachines: 2,
      maxCostCents: 500,
    });
    expect(await state.agentMachinesOffered(orgId)).toBe(true);
  });

  it("starts one machine for the page, and keeps what the host made", async () => {
    const { db, schema, drizzle, state } = await modules();
    await pass();
    await pass();
    const rows = await machines();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "running",
      launched: true,
      askRef: "ask-1",
      pluginId: "fake",
      hostLabel: "Fake host",
      handle: { id: "sesn_1", label: "Session sesn_1" },
      costMinor: 42,
    });
    const spec = sessions.get("sesn_1")!.spec;
    expect(spec.prompt).toContain(`${namespace}/app`);
    expect(spec.prompt).not.toContain(TOKEN);
    expect(spec.maxCostMinor).toBe(500);
    const [settings] = await db
      .select({ setup: schema.gitAgentMachineSettings.hostSetup })
      .from(schema.gitAgentMachineSettings)
      .where(drizzle.eq(schema.gitAgentMachineSettings.organizationId, orgId));
    expect(settings!.setup).toEqual({ agentId: "agent_1" });
    expect(await state.agentMachineForPage(pageId)).toMatchObject({
      activity: "working",
      host: "Fake host",
      session: "Session sesn_1",
      destroyAt: null,
    });
  });

  it("refuses a second live machine for the same page", async () => {
    const { databaseMachineStore } = await modules();
    const second = await databaseMachineStore.insertStarting({
      organizationId: orgId,
      repositoryId: ids.repo,
      pullRequestId: pageId,
      accountId,
      pluginId: "fake",
      hostLabel: "Fake host",
      model: null,
      askRef: "ask-1",
      expiresAt: new Date(clock + 60_000),
      nextAttemptAt: new Date(clock + 60_000),
      now: new Date(clock),
    });
    expect(second).toBeNull();
  });

  it("gives an idle machine a queued instruction, then destroys it five minutes after it ran out", async () => {
    const { state } = await modules();
    sessions.get("sesn_1")!.activity = "idle";
    await pass();
    const idle = await state.agentMachineForPage(pageId);
    expect(idle).toMatchObject({ activity: "idle" });
    expect(idle!.destroyAt).toEqual(new Date(clock + 5 * 60_000));

    const id = await instruction(false, "The checks fail on the head.");
    await pass(4 * 60_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toContain("The checks fail on the head.");
    expect(await instructionStatus(id)).toEqual({ status: "delivered", via: "infrawrench" });
    expect((await machines())[0]).toMatchObject({ state: "running", idleSince: null, messages: 2 });

    sessions.get("sesn_1")!.activity = "idle";
    await pass();
    await pass(5 * 60_000);
    expect((await machines())[0]).toMatchObject({ state: "done", outcome: "idle" });
    expect(stopped).toEqual(["sesn_1"]);
    expect(await state.agentMachineForPage(pageId)).toMatchObject({
      activity: "gone",
      outcome: "idle",
    });
  });

  it("makes a new machine when work arrives after that", async () => {
    await pass();
    expect(await machines()).toHaveLength(1);

    const id = await instruction(false, "The branch conflicts with main.");
    await pass();
    const rows = await machines();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ state: "running", launched: false, handle: { id: "sesn_2" } });
    expect(sessions.get("sesn_2")!.spec.prompt).toContain("The branch conflicts with main.");
    expect(await instructionStatus(id)).toEqual({ status: "delivered", via: "infrawrench" });
  });

  it("stops at a person's request, and waits for a person before making another", async () => {
    const { state } = await modules();
    expect(await state.requestAgentMachineStop(pageId)).toBe(true);
    await pass(0);
    expect((await machines())[1]).toMatchObject({ state: "done", outcome: "stopped" });
    expect(stopped).toEqual(["sesn_1", "sesn_2"]);
    expect(await state.requestAgentMachineStop(pageId)).toBe(false);

    const automatic = await instruction(false, "The checks fail again.");
    await pass(60_000);
    expect(await machines()).toHaveLength(2);
    expect(await instructionStatus(automatic)).toMatchObject({ status: "queued" });

    await instruction(true, "Please also update the README.");
    await pass(60_000);
    const rows = await machines();
    expect(rows).toHaveLength(3);
    expect(rows[2]!.state).toBe("running");
    // Both waiting instructions went to the new machine.
    expect(sessions.get("sesn_3")!.spec.prompt).toContain("The checks fail again.");
    expect(sessions.get("sesn_3")!.spec.prompt).toContain("Please also update the README.");
  });

  it("destroys the machine when the page closes, and records both ends in the audit log", async () => {
    const { db, schema, drizzle } = await modules();
    await db
      .update(schema.gitIssues)
      .set({ state: "closed" })
      .where(drizzle.eq(schema.gitIssues.id, pageId));
    await pass();
    expect((await machines())[2]).toMatchObject({ state: "done", outcome: "closed" });
    expect(sessions.size).toBe(0);

    const audits = await db
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(drizzle.eq(schema.auditLogs.organizationId, orgId));
    expect(audits.filter((row) => row.action === "git.agent_machine.started")).toHaveLength(3);
    expect(audits.filter((row) => row.action === "git.agent_machine.stopped")).toHaveLength(3);
  });

  it("lets the organisation choose only a connection whose plugin hosts agents", async () => {
    const { db, schema, drizzle } = await modules();
    const settings = await import("../../git/agent-machines/settings");
    const anthropicAccount = `test-account-${randomUUID()}`;
    await db.insert(schema.accounts).values({
      id: anthropicAccount,
      organizationId: orgId,
      pluginId: "anthropic",
      displayName: "Claude",
      encryptedCredentials: "x",
      credentialsIv: "x",
    });

    const before = await settings.getAgentMachineSettings(orgId);
    expect(before).toMatchObject({ enabled: true, accountId, maxMachines: 2, running: 0 });
    expect(before.hosts).toEqual([
      expect.objectContaining({
        accountId: anthropicAccount,
        name: "Claude",
        pluginId: "anthropic",
        label: "Claude Managed Agents",
        spendLimit: true,
      }),
    ]);
    expect(before.hosts[0]!.models.length).toBeGreaterThan(0);

    const input: AgentMachineSettingsInput = {
      enabled: true,
      accountId: anthropicAccount,
      model: null,
      maxMachines: 4,
      maxCostCents: 2500,
    };
    const refused = async (change: Partial<typeof input>): Promise<unknown> =>
      settings.setAgentMachineSettings(orgId, { ...input, ...change }, userId).then(
        () => null,
        (error: unknown) => error,
      );
    expect(await refused({ accountId })).toBeInstanceOf(settings.AgentMachineInputError);
    expect(await refused({ accountId: null })).toBeInstanceOf(settings.AgentMachineInputError);
    expect(await refused({ maxMachines: 0 })).toBeInstanceOf(settings.AgentMachineInputError);
    expect(await refused({ maxMachines: 21 })).toBeInstanceOf(settings.AgentMachineInputError);
    expect(await refused({ maxCostCents: 5 })).toBeInstanceOf(settings.AgentMachineInputError);
    expect(await refused({ model: "not a model" })).toBeInstanceOf(settings.AgentMachineInputError);

    const saved = await settings.setAgentMachineSettings(orgId, input, userId);
    expect(saved).toMatchObject({
      enabled: true,
      accountId: anthropicAccount,
      maxMachines: 4,
      maxCostCents: 2500,
    });
    // What the plugin made on the old connection means nothing on the new one.
    const [row] = await db
      .select({ setup: schema.gitAgentMachineSettings.hostSetup })
      .from(schema.gitAgentMachineSettings)
      .where(drizzle.eq(schema.gitAgentMachineSettings.organizationId, orgId));
    expect(row!.setup).toEqual({});

    // Turning machines off keeps the choice.
    const off = await settings.setAgentMachineSettings(
      orgId,
      { ...input, enabled: false, model: "claude-sonnet-5-5" },
      userId,
    );
    expect(off).toMatchObject({ enabled: false, model: "claude-sonnet-5-5" });
  });
});
