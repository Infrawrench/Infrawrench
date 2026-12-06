import type {
  AgentHostHandle,
  AgentHostStartSpec,
  AgentHostStatus,
} from "@infrawrench/plugin-base";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The pass is tested on a store and a host of its own: nothing here opens
// a database or loads a plugin.
vi.mock("../../../db/client.js", () => ({ db: {} }));
vi.mock("../../../org-accounts.js", () => ({ getOrgAccountClient: vi.fn() }));

import type { GitMachineWork } from "../../agent-work.js";
import { IDLE_GRACE_MS, MACHINE_LIFETIME_MS, parked } from "../decide.js";
import type { MachineHost } from "../host.js";
import {
  type AgentMachinesDeps,
  FOLLOW_EVERY_MS,
  MAX_START_ATTEMPTS,
  resetAgentMachineReaper,
  runAgentMachinesPass,
} from "../pass.js";
import type { MachineInstruction } from "../prompt.js";
import type { MachinePatch, MachineRow, MachineStore, OwedPage } from "../store.js";

const ORG = "org_1";
const ACCOUNT = "acct_1";
const PAGE = "page_1";
const TOKEN = "iwj_not-a-real-token.signature";

type Row = { -readonly [K in keyof MachineRow]: MachineRow[K] } & {
  launched: boolean;
  nextAttemptAt: Date;
  finishedAt: Date | null;
  lastError: string | null;
  stopError: string | null;
};

interface Instruction extends MachineInstruction {
  status: "queued" | "delivered";
  byPerson: boolean;
  createdAt: Date;
}

interface World {
  rows: Row[];
  instructions: Instruction[];
  page: GitMachineWork | null;
  settings: {
    enabled: boolean;
    accountId: string | null;
    model: string | null;
    maxMachines: number;
    maxCostCents: number | null;
    hostSetup: Record<string, string>;
  };
  audits: Array<{ action: string; machineId: string }>;
  sessions: Map<
    string,
    { activity: AgentHostStatus["activity"]; detail?: string; spec: AgentHostStartSpec }
  >;
  sent: Array<{ session: string; message: string }>;
  stopped: string[];
  startFailures: number;
  stopFailures: number;
}

const work = (): GitMachineWork => ({
  ask: "ask-1",
  userId: "user_1",
  work: {
    organizationId: ORG,
    repositoryId: "repo_1",
    pageId: PAGE,
    owner: "acme",
    repo: "app",
    key: "work/fix-login",
    branch: "work/fix-login",
    ref: "refs/heads/work/fix-login",
    title: "Fix the login form",
    body: "It rejects valid passwords.",
    cloneUrl: "https://git.example.test/acme/app.git",
    pageUrl: "https://git.example.test/acme/app/branches/work/fix-login",
    forgeOrigin: "https://git.example.test",
  },
});

function world(): World {
  return {
    rows: [],
    instructions: [],
    page: work(),
    settings: {
      enabled: true,
      accountId: ACCOUNT,
      model: null,
      maxMachines: 3,
      maxCostCents: null,
      hostSetup: {},
    },
    audits: [],
    sessions: new Map(),
    sent: [],
    stopped: [],
    startFailures: 0,
    stopFailures: 0,
  };
}

const live = (row: Row): boolean => row.state === "starting" || row.state === "running";

function store(w: World): MachineStore {
  let next = 0;
  return {
    async claimDue(state, now, leaseMs, limit) {
      const due = w.rows
        .filter((row) => row.state === state && row.nextAttemptAt.getTime() <= now.getTime())
        .slice(0, limit);
      for (const row of due) row.nextAttemptAt = new Date(now.getTime() + leaseMs);
      return due.map((row) => ({ ...row }));
    },
    async update(id, patch: MachinePatch) {
      Object.assign(
        w.rows.find((row) => row.id === id)!,
        patch,
      );
    },
    async settings() {
      return w.settings;
    },
    async saveHostSetup(_org, accountId, setup) {
      if (w.settings.accountId === accountId) w.settings.hostSetup = setup;
    },
    async page() {
      return w.page;
    },
    async launchOwed(_page, ask) {
      return !w.rows.some((row) => row.launched && (row.askRef ?? "") === ask);
    },
    async queuedInstructions() {
      return w.instructions.filter((instruction) => instruction.status === "queued").length;
    },
    async claimInstructions() {
      const queued = w.instructions.filter((instruction) => instruction.status === "queued");
      for (const instruction of queued) instruction.status = "delivered";
      return queued.map(({ id, source, body }) => ({ id, source, body }));
    },
    async releaseInstructions(ids) {
      for (const instruction of w.instructions) {
        if (ids.includes(instruction.id)) instruction.status = "queued";
      }
    },
    async owedPages(): Promise<OwedPage[]> {
      if (!w.page || !w.settings.enabled || !w.settings.accountId) return [];
      if (w.rows.some((row) => row.pullRequestId === PAGE && live(row))) return [];
      const queued = w.instructions.filter((instruction) => instruction.status === "queued");
      const launched = w.rows.some((row) => row.launched && (row.askRef ?? "") === w.page!.ask);
      if (launched && queued.length === 0) return [];
      const done = w.rows
        .filter((row) => row.state === "done")
        .sort((a, b) => b.finishedAt!.getTime() - a.finishedAt!.getTime())[0];
      const person = queued
        .filter((instruction) => instruction.byPerson)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      return [
        {
          organizationId: ORG,
          repositoryId: "repo_1",
          pullRequestId: PAGE,
          ask: w.page.ask,
          last: done
            ? { outcome: done.outcome, askRef: done.askRef, finishedAt: done.finishedAt }
            : null,
          personAskedAt: person?.createdAt ?? null,
        },
      ];
    },
    async liveCount() {
      return w.rows.filter((row) => row.state === "starting" || row.state === "running").length;
    },
    async insertStarting(machine) {
      if (w.rows.some((row) => row.pullRequestId === machine.pullRequestId && live(row))) {
        return null;
      }
      const row: Row = {
        id: `m_${++next}`,
        organizationId: machine.organizationId,
        repositoryId: machine.repositoryId,
        pullRequestId: machine.pullRequestId,
        accountId: machine.accountId,
        model: machine.model,
        state: "starting",
        outcome: null,
        reason: null,
        handle: null,
        askRef: machine.askRef,
        messages: 0,
        idleSince: null,
        expiresAt: machine.expiresAt,
        stopRequestedAt: null,
        startAttempts: 0,
        stopAttempts: 0,
        launched: false,
        nextAttemptAt: machine.nextAttemptAt,
        finishedAt: null,
        lastError: null,
        stopError: null,
      };
      w.rows.push(row);
      return { ...row };
    },
    async audit(_org, action, machineId) {
      w.audits.push({ action, machineId });
    },
    async hostSetups() {
      return w.settings.accountId && Object.keys(w.settings.hostSetup).length > 0
        ? [
            {
              organizationId: ORG,
              accountId: w.settings.accountId,
              hostSetup: w.settings.hostSetup,
            },
          ]
        : [];
    },
    async ownedSessions() {
      return new Map(
        w.rows
          .filter((row) => row.state !== "done")
          .map((row) => [row.id, { state: row.state, sessionId: row.handle?.id ?? null }]),
      );
    },
  };
}

function host(w: World): MachineHost {
  let next = 0;
  return {
    pluginId: "fake",
    label: "Fake host",
    async start(spec) {
      if (w.startFailures > 0) {
        w.startFailures--;
        throw new Error(`The host refused ${spec.secrets[0]!.value} for now.`);
      }
      const id = `sesn_${++next}`;
      w.sessions.set(id, { activity: "working", spec });
      return { handle: { id, label: `Session ${id}` }, setup: { agentId: "agent_1" } };
    },
    async send(handle: AgentHostHandle, message) {
      w.sent.push({ session: handle.id, message });
      w.sessions.get(handle.id)!.activity = "working";
    },
    async status(handle) {
      const session = w.sessions.get(handle.id);
      if (!session) return { activity: "ended" };
      return { activity: session.activity, ...(session.detail ? { detail: session.detail } : {}) };
    },
    async stop(handle) {
      if (w.stopFailures > 0) {
        w.stopFailures--;
        throw new Error("The host is busy.");
      }
      w.stopped.push(handle.id);
      w.sessions.delete(handle.id);
    },
    async list() {
      return [...w.sessions.entries()].map(([id, session]) => ({
        handle: { id, label: `Session ${id}` },
        tags: { ...session.spec.tags },
        createdAt: "2026-12-01T00:00:00Z",
      }));
    },
  };
}

let w: World;
let deps: AgentMachinesDeps;
let clock: number;

const pass = (advanceMs = FOLLOW_EVERY_MS) => {
  clock += advanceMs;
  return runAgentMachinesPass(deps, new Date(clock));
};

const queue = (id: string, byPerson = true, source: MachineInstruction["source"] = "text") => {
  w.instructions.push({
    id,
    source,
    body: `Instruction ${id}`,
    status: "queued",
    byPerson,
    createdAt: new Date(clock),
  });
};

const finishTurn = (session: string) => {
  w.sessions.get(session)!.activity = "idle";
};

beforeEach(() => {
  resetAgentMachineReaper();
  w = world();
  clock = Date.parse("2026-12-06T12:00:00Z");
  const fake = host(w);
  deps = {
    store: store(w),
    host: async (_org, accountId) => (accountId === ACCOUNT ? fake : null),
    mintToken: async () => TOKEN,
  };
});

describe("the agent machines pass", () => {
  it("starts a machine for a page that was asked, with the ask and its credential as a secret", async () => {
    await pass();

    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({
      state: "running",
      launched: true,
      askRef: "ask-1",
      messages: 1,
      handle: { id: "sesn_1" },
    });
    expect(w.rows[0]!.expiresAt.getTime() - clock).toBe(MACHINE_LIFETIME_MS);
    const spec = w.sessions.get("sesn_1")!.spec;
    expect(spec.prompt).toContain("Fix the login form");
    expect(spec.prompt).toContain("git clone --branch work/fix-login");
    expect(spec.secrets).toEqual([
      { name: "INFRAWRENCH_GIT_TOKEN", value: TOKEN, hosts: ["git.example.test"] },
    ]);
    // The credential is a secret of the host's, never part of what the agent reads.
    expect(spec.prompt).not.toContain(TOKEN);
    expect(spec.system).not.toContain(TOKEN);
    expect(spec.tags).toEqual({
      "infrawrench-agent": "org-org_1",
      "infrawrench-agent-machine": "m_1",
    });
    expect(w.settings.hostSetup).toEqual({ agentId: "agent_1" });
    expect(w.audits).toEqual([{ action: "git.agent_machine.started", machineId: "m_1" }]);
  });

  it("does not start a second machine for a page that has one", async () => {
    await pass();
    await pass();
    await pass();
    expect(w.rows).toHaveLength(1);
    expect(w.sessions.size).toBe(1);
  });

  it("keeps an idle machine for five minutes, then destroys it", async () => {
    await pass();
    finishTurn("sesn_1");

    await pass();
    expect(w.rows[0]).toMatchObject({ state: "running" });
    expect(w.rows[0]!.idleSince).toEqual(new Date(clock));

    await pass(IDLE_GRACE_MS - FOLLOW_EVERY_MS);
    expect(w.rows[0]!.state).toBe("running");
    expect(w.stopped).toEqual([]);

    await pass(FOLLOW_EVERY_MS);
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "idle" });
    expect(w.stopped).toEqual(["sesn_1"]);
    expect(w.audits.at(-1)).toEqual({ action: "git.agent_machine.stopped", machineId: "m_1" });
  });

  it("gives work that arrives inside the five minutes to the machine that is still there", async () => {
    await pass();
    finishTurn("sesn_1");
    await pass();
    await pass(4 * 60_000);

    queue("ins_1");
    await pass();

    expect(w.sessions.size).toBe(1);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.session).toBe("sesn_1");
    expect(w.sent[0]!.message).toContain("Instruction ins_1");
    expect(w.sent[0]!.message).toContain("/instructions/ins_1/answered");
    expect(w.instructions[0]!.status).toBe("delivered");
    expect(w.rows[0]).toMatchObject({ state: "running", idleSince: null, messages: 2 });

    // The clock starts again from the end of that turn, not from the first.
    finishTurn("sesn_1");
    await pass();
    await pass(4 * 60_000);
    expect(w.rows[0]!.state).toBe("running");
    await pass(60_000);
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "idle" });
  });

  it("makes a new machine when work arrives after the last one was destroyed", async () => {
    await pass();
    finishTurn("sesn_1");
    await pass();
    await pass(IDLE_GRACE_MS);
    expect(w.rows[0]!.state).toBe("done");

    // Nothing to do: nothing is made.
    await pass();
    expect(w.rows).toHaveLength(1);

    queue("ins_1", false, "ci_failure");
    await pass();

    expect(w.rows).toHaveLength(2);
    expect(w.rows[1]).toMatchObject({
      state: "running",
      launched: false,
      handle: { id: "sesn_2" },
    });
    const prompt = w.sessions.get("sesn_2")!.spec.prompt;
    expect(prompt).toContain("An earlier session already worked on this ask");
    expect(prompt).toContain("Instruction ins_1");
    expect(prompt).toContain("failing checks");
    expect(w.instructions[0]!.status).toBe("delivered");
  });

  it("leaves a working machine alone, and its instructions queued", async () => {
    await pass();
    queue("ins_1");
    await pass(30 * 60_000);
    expect(w.sent).toEqual([]);
    expect(w.instructions[0]!.status).toBe("queued");
    expect(w.rows[0]).toMatchObject({ state: "running", idleSince: null });
  });

  it("gives a machine that is still there the ask again when the page is asked again", async () => {
    await pass();
    finishTurn("sesn_1");
    await pass();
    w.page = { ...w.page!, ask: "ask-2" };
    await pass();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.message).toContain("asked to work on the branch `work/fix-login` again");
    expect(w.rows[0]).toMatchObject({ askRef: "ask-2", launched: true });
  });

  it("destroys the machine at once when a person stops it, and waits for a person before making another", async () => {
    await pass();
    w.rows[0]!.stopRequestedAt = new Date(clock);
    w.rows[0]!.nextAttemptAt = new Date(clock);
    await pass();
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "stopped" });
    expect(w.stopped).toEqual(["sesn_1"]);

    // What the forge queues by itself does not bring it back.
    queue("ins_ci", false, "ci_failure");
    await pass(60_000);
    expect(w.rows).toHaveLength(1);

    // A person's own instruction does.
    queue("ins_person", true);
    await pass(60_000);
    expect(w.rows).toHaveLength(2);
    expect(w.rows[1]!.state).toBe("running");
  });

  it("destroys the machine when its page closes or the organisation turns machines off", async () => {
    await pass();
    w.page = null;
    await pass();
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "closed" });

    w.page = work();
    w.page = { ...w.page, ask: "ask-2" };
    await pass();
    expect(w.rows[1]!.state).toBe("running");
    w.settings.enabled = false;
    await pass();
    expect(w.rows[1]).toMatchObject({ state: "done", outcome: "closed" });
    expect(w.sessions.size).toBe(0);
  });

  it("destroys a machine that reached the longest one runs, even mid-turn", async () => {
    await pass();
    await pass(MACHINE_LIFETIME_MS);
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "expired" });
    expect(w.stopped).toEqual(["sesn_1"]);
  });

  it("ends a machine whose agent failed and does not loop on the same ask", async () => {
    await pass();
    const session = w.sessions.get("sesn_1")!;
    session.activity = "failed";
    session.detail = "The model is overloaded.";
    await pass();
    expect(w.rows[0]).toMatchObject({
      state: "done",
      outcome: "error",
      reason: "Its agent failed: The model is overloaded.",
    });
    await pass(60_000);
    await pass(60_000);
    expect(w.rows).toHaveLength(1);
  });

  it("tries a failed start again, then gives up with a reason that holds no credential", async () => {
    queue("ins_1");
    w.startFailures = MAX_START_ATTEMPTS;
    await pass();
    expect(w.rows[0]).toMatchObject({ state: "starting", startAttempts: 1 });
    // The instruction is not lost with the failed start.
    expect(w.instructions[0]!.status).toBe("queued");

    await pass(60_000);
    await pass(10 * 60_000);
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "error", startAttempts: 3 });
    expect(w.rows[0]!.reason).toContain("It could not be started");
    expect(w.rows[0]!.reason).not.toContain(TOKEN);
    expect(w.rows[0]!.lastError).not.toContain(TOKEN);
    expect(w.instructions[0]!.status).toBe("queued");
  });

  it("keeps trying to destroy a machine its host would not destroy", async () => {
    await pass();
    w.page = null;
    w.stopFailures = 2;
    await pass();
    expect(w.rows[0]).toMatchObject({
      state: "stopping",
      stopAttempts: 1,
      stopError: "The host is busy.",
    });
    await pass(60_000);
    expect(w.rows[0]!.state).toBe("stopping");
    await pass(10 * 60_000);
    expect(w.rows[0]).toMatchObject({ state: "done", outcome: "closed" });
    expect(w.sessions.size).toBe(0);
  });

  it("never runs more machines than the organisation allows", async () => {
    w.settings.maxMachines = 1;
    // Another page's machine, mid-turn and not due for a while.
    const other = await deps.store.insertStarting({
      organizationId: ORG,
      repositoryId: "repo_2",
      pullRequestId: "page_other",
      accountId: ACCOUNT,
      pluginId: "fake",
      hostLabel: "Fake host",
      model: null,
      askRef: "x",
      expiresAt: new Date(clock + MACHINE_LIFETIME_MS),
      nextAttemptAt: new Date(clock + 60 * 60_000),
      now: new Date(clock),
    });
    expect(other).not.toBeNull();

    await pass();
    expect(w.rows).toHaveLength(1);
    expect(w.sessions.size).toBe(0);

    w.settings.maxMachines = 2;
    await pass();
    expect(w.rows).toHaveLength(2);
    expect(w.sessions.size).toBe(1);
  });

  it("destroys a session of its own that no machine owns", async () => {
    await pass();
    w.sessions.set("sesn_stray", {
      activity: "idle",
      spec: {
        ...w.sessions.get("sesn_1")!.spec,
        tags: { "infrawrench-agent": "org-org_1", "infrawrench-agent-machine": "m_gone" },
      },
    });
    w.sessions.set("sesn_other", {
      activity: "idle",
      spec: {
        ...w.sessions.get("sesn_1")!.spec,
        tags: { "infrawrench-agent": "org-someone-else", "infrawrench-agent-machine": "m_x" },
      },
    });
    await pass(11 * 60_000);
    expect(w.stopped).toEqual(["sesn_stray"]);
    expect(w.sessions.has("sesn_1")).toBe(true);
    expect(w.sessions.has("sesn_other")).toBe(true);
  });
});

describe("parked", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 6, 12, minute));

  it("is false for a page whose last machine just ran out of work", () => {
    expect(parked({ outcome: "idle", askRef: "a", finishedAt: at(0) }, "a", null)).toBe(false);
    expect(parked(null, "a", null)).toBe(false);
  });

  it("holds after a failure until a person asks again or sends an instruction", () => {
    const last = { outcome: "error" as const, askRef: "a", finishedAt: at(10) };
    expect(parked(last, "a", null)).toBe(true);
    expect(parked(last, "a", at(5))).toBe(true);
    expect(parked(last, "a", at(11))).toBe(false);
    expect(parked(last, "b", null)).toBe(false);
  });
});
