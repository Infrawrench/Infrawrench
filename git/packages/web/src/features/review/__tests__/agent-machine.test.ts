/**
 * A branch's agent machine as its page words it: each state's line, when an
 * idle one is destroyed, why the last one went, what is offered, and how
 * long the page keeps asking.
 */
import type { AgentLink, AgentMachine } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import { agentKindLabel, sessionLink } from "../Agent";
import {
  MACHINE_WAIT_MS,
  clockTime,
  machineCost,
  machineIsLive,
  machinePlace,
  machineStatus,
} from "../agent-machine";
import { isLive } from "../branch";

const ASKED = "2026-12-06T14:00:00.000Z";

const machine = (fields: Partial<AgentMachine> = {}): AgentMachine => ({
  id: "m_1",
  activity: "working",
  host: "Claude Managed Agents",
  session: "Session sesn_1",
  outcome: null,
  reason: null,
  startedAt: "2026-12-06T14:00:05.000Z",
  destroyAt: null,
  finishedAt: null,
  costMinor: null,
  currency: null,
  stopRequested: false,
  ...fields,
});

const link = (of: AgentMachine | null, fields: Partial<AgentLink> = {}): AgentLink => ({
  kind: "infrawrench",
  displayName: "Infrawrench agent",
  externalRefs: { machine: "1", machineAsk: "ask_1", organizationId: "org_acme" },
  t3EnvironmentId: null,
  onMachine: true,
  machine: of,
  connectedBy: null,
  createdAt: ASKED,
  updatedAt: ASKED,
  ...fields,
});

const gone = (outcome: AgentMachine["outcome"], reason: string | null) =>
  machine({ activity: "gone", outcome, reason, finishedAt: "2026-12-06T14:30:00.000Z" });

describe("an agent machine's state", () => {
  it("is nothing for an agent that is not a machine's", () => {
    expect(machineStatus(null)).toBeNull();
    expect(machineStatus(link(null, { onMachine: false }))).toBeNull();
    expect(machineIsLive(null)).toBe(false);
    expect(machineIsLive(link(null, { onMachine: false }))).toBe(false);
  });

  it("waits before the first machine, with nothing to stop", () => {
    expect(machineStatus(link(null))).toEqual({
      phase: "waiting",
      busy: true,
      failed: false,
      text: "Waiting for a machine",
      detail: null,
      canStop: false,
      again: null,
    });
  });

  it("says what a machine that exists is doing, and offers Stop", () => {
    expect(machineStatus(link(machine({ activity: "starting", session: null })))).toMatchObject({
      phase: "starting",
      busy: true,
      text: "Starting a machine",
      canStop: true,
      again: null,
    });
    expect(machineStatus(link(machine()))).toMatchObject({
      phase: "working",
      busy: true,
      text: "Working",
      detail: null,
      canStop: true,
    });
    const destroyAt = "2026-12-06T14:32:00.000Z";
    expect(machineStatus(link(machine({ activity: "idle", destroyAt })))).toMatchObject({
      phase: "idle",
      busy: false,
      failed: false,
      text: "Idle",
      detail: `Destroyed at ${clockTime(destroyAt)} unless work arrives`,
      canStop: true,
      again: null,
    });
    expect(clockTime(destroyAt)).toMatch(/^\d{1,2}:\d{2}( [AP]M)?$/);
  });

  it("says a stop is under way, and offers no second one", () => {
    for (const activity of ["starting", "working", "idle"] as const) {
      expect(machineStatus(link(machine({ activity, stopRequested: true })))).toMatchObject({
        phase: "stopping",
        busy: true,
        text: "Stopping",
        canStop: false,
        again: null,
      });
    }
    expect(machineStatus(link(machine({ activity: "stopping" })))).toMatchObject({
      phase: "stopping",
      text: "Destroying the machine",
      canStop: false,
    });
  });

  it("says why the last machine went, and offers to ask again", () => {
    expect(
      machineStatus(link(gone("error", "Its agent failed: the model refused the request."))),
    ).toEqual({
      phase: "gone",
      busy: false,
      failed: true,
      text: "The machine failed",
      detail: "Its agent failed: the model refused the request.",
      canStop: false,
      again: "Try again",
    });
    expect(machineStatus(link(gone("stopped", "It was stopped.")))).toMatchObject({
      failed: false,
      text: "Machine stopped",
      detail: null,
      again: "Try again",
    });
    for (const [outcome, reason] of [
      ["idle", "It had nothing to do for five minutes."],
      ["expired", "It reached the longest a machine runs."],
      ["closed", "Agent machines were turned off."],
    ] as const) {
      expect(machineStatus(link(gone(outcome, reason)))).toMatchObject({
        phase: "gone",
        failed: false,
        text: "Machine destroyed",
        detail: reason,
        again: "Start again",
      });
    }
  });

  it("waits again once the page was asked after its last machine ended", () => {
    const asked = link(gone("error", "Its agent failed."), {
      updatedAt: "2026-12-06T14:31:00.000Z",
    });
    expect(machineStatus(asked)).toMatchObject({ phase: "waiting", text: "Waiting for a machine" });
    // An ask from before it ended is the one it worked on.
    expect(machineStatus(link(gone("error", "Its agent failed.")))).toMatchObject({
      phase: "gone",
    });
  });
});

describe("how long the page keeps asking about a machine", () => {
  const state = (agent: AgentLink | null) =>
    ({ state: "waiting", agent, openInstructions: 0, reviewRun: null }) as Parameters<
      typeof isLive
    >[0];

  it("asks while one exists, and stops once it is gone", () => {
    for (const activity of ["starting", "working", "idle", "stopping"] as const) {
      expect(machineIsLive(link(machine({ activity })))).toBe(true);
      expect(isLive(state(link(machine({ activity }))))).toBe(true);
    }
    expect(machineIsLive(link(gone("idle", null)))).toBe(false);
    expect(isLive(state(link(gone("idle", null))))).toBe(false);
  });

  it("asks for a machine that was asked for, for ten minutes and no longer", () => {
    const at = Date.parse(ASKED);
    expect(machineIsLive(link(null), at + 1000)).toBe(true);
    expect(machineIsLive(link(null), at + MACHINE_WAIT_MS - 1)).toBe(true);
    expect(machineIsLive(link(null), at + MACHINE_WAIT_MS)).toBe(false);
  });
});

describe("what a machine cost and where it runs", () => {
  it("writes the cost in the currency's own units, when the host said", () => {
    expect(machineCost(null)).toBeNull();
    expect(machineCost(machine())).toBeNull();
    expect(machineCost(machine({ costMinor: 124, currency: null }))).toBeNull();
    expect(machineCost(machine({ costMinor: 124, currency: "USD" }))).toBe("Cost so far $1.24");
    expect(machineCost(machine({ costMinor: 0, currency: "USD" }))).toBe("Cost so far $0.00");
    expect(
      machineCost(machine({ activity: "gone", outcome: "idle", costMinor: 124, currency: "USD" })),
    ).toBe("Cost $1.24");
    // Yen has no minor unit: 124 is 124 yen.
    expect(machineCost(machine({ costMinor: 124, currency: "JPY" }))).toContain("124");
  });

  it("names the host, and the host's session once there is one", () => {
    expect(machinePlace(null)).toBeNull();
    expect(machinePlace(machine({ session: null }))).toBe("Claude Managed Agents");
    expect(machinePlace(machine())).toBe("Claude Managed Agents, Session sesn_1");
  });
});

describe("an agent on a machine, among the others", () => {
  it("is called an agent machine, and has no session in the app to open", () => {
    expect(agentKindLabel(link(null))).toBe("Agent machine");
    expect(agentKindLabel(link(null, { onMachine: false }))).toBe("Infrawrench");
    const app = "https://app.example.test/org/org_acme/agents";
    expect(sessionLink(link(machine()), [], app)).toBeNull();
    expect(sessionLink(link(null, { onMachine: false }), [], app)).toEqual({
      href: app,
      label: "Open in Infrawrench",
    });
  });
});
