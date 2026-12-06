/**
 * A branch's agent machine as its page words it: what it is doing, when an
 * idle one is destroyed, why the last one went, what it cost, and whether
 * Stop or asking again is offered. No React here: `Agent.tsx` draws it.
 *
 * The forge only reads a machine (`AgentLink.machine`): the app makes it and
 * destroys it. The link says the page is a machine's (`onMachine`) before
 * the first one exists, and its `updatedAt` is when the page was last asked,
 * since nothing else writes a machine's link. A machine that ended before
 * that is not the page's state any more: another is owed.
 */
import type { AgentLink, AgentMachine } from "@infrawrench/git-contract";
import { formatMoney } from "../../lib/amounts";

export type MachinePhase =
  /** Asked for, and none exists yet. */
  | "waiting"
  | "starting"
  | "working"
  | "idle"
  /** A person stopped it, or it is being destroyed. */
  | "stopping"
  | "gone";

export interface MachineStatus {
  readonly phase: MachinePhase;
  /** Drawn with a spinner. */
  readonly busy: boolean;
  /** Drawn as a failure. */
  readonly failed: boolean;
  readonly text: string;
  /** A second line: when it is destroyed, or why it went. */
  readonly detail: string | null;
  /** Whether there is a machine to stop. */
  readonly canStop: boolean;
  /** The label of asking again, where that is offered. */
  readonly again: "Try again" | "Start again" | null;
}

/** How long after an ask the page keeps asking for a machine that has not come. */
export const MACHINE_WAIT_MS = 10 * 60_000;

const clock = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" });

/** `14:32` or `2:32 PM`, as the reader's clock writes it. */
export const clockTime = (iso: string): string => clock.format(new Date(iso));

/** Whether the page was asked again after its last machine ended. */
const askedSince = (agent: AgentLink, machine: AgentMachine): boolean =>
  machine.finishedAt !== null && Date.parse(agent.updatedAt) > Date.parse(machine.finishedAt);

const WAITING: MachineStatus = {
  phase: "waiting",
  busy: true,
  failed: false,
  text: "Waiting for a machine",
  detail: null,
  canStop: false,
  again: null,
};

const GONE_TEXT: Record<NonNullable<AgentMachine["outcome"]>, string> = {
  idle: "Machine destroyed",
  closed: "Machine destroyed",
  expired: "Machine destroyed",
  stopped: "Machine stopped",
  error: "The machine failed",
};

/** A machine link's state. Null for a link that is not a machine's. */
export function machineStatus(agent: AgentLink | null): MachineStatus | null {
  if (agent === null || !agent.onMachine) return null;
  const { machine } = agent;
  if (machine === null) return WAITING;
  const live = { failed: false, detail: null, again: null } as const;
  if (machine.activity === "stopping" || (machine.activity !== "gone" && machine.stopRequested)) {
    return {
      ...live,
      phase: "stopping",
      busy: true,
      text: machine.activity === "stopping" ? "Destroying the machine" : "Stopping",
      canStop: false,
    };
  }
  switch (machine.activity) {
    case "starting":
      return { ...live, phase: "starting", busy: true, text: "Starting a machine", canStop: true };
    case "working":
      return { ...live, phase: "working", busy: true, text: "Working", canStop: true };
    case "idle":
      return {
        ...live,
        phase: "idle",
        busy: false,
        text: "Idle",
        detail:
          machine.destroyAt === null
            ? null
            : `Destroyed at ${clockTime(machine.destroyAt)} unless work arrives`,
        canStop: true,
      };
    case "gone": {
      if (askedSince(agent, machine)) return WAITING;
      const outcome = machine.outcome ?? "closed";
      return {
        phase: "gone",
        busy: false,
        failed: outcome === "error",
        text: GONE_TEXT[outcome],
        // "It was stopped." says nothing the line above does not.
        detail: outcome === "stopped" ? null : machine.reason,
        canStop: false,
        again: outcome === "error" || outcome === "stopped" ? "Try again" : "Start again",
      };
    }
  }
}

/**
 * Whether the page should keep asking: a machine exists, or one was asked
 * for a little while ago and has not come. Not for good: an organisation
 * that turns machines off leaves the ask unanswered.
 */
export function machineIsLive(agent: AgentLink | null, now: number = Date.now()): boolean {
  const status = machineStatus(agent);
  if (status === null || agent === null) return false;
  if (status.phase === "gone") return false;
  if (status.phase === "waiting") return now - Date.parse(agent.updatedAt) < MACHINE_WAIT_MS;
  return true;
}

/** How many minor units make one of a currency: 100 for dollars, 1 for yen. */
const minorPerUnit = (currency: string): number => {
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits;
    return 10 ** (digits ?? 2);
  } catch {
    return 100;
  }
};

/** What a machine cost, when its host said: `Cost so far $1.24`, `Cost $1.24` once it is gone. */
export function machineCost(machine: AgentMachine | null): string | null {
  if (machine === null || machine.costMinor === null || machine.currency === null) return null;
  const amount = formatMoney(machine.costMinor / minorPerUnit(machine.currency), machine.currency);
  return machine.activity === "gone" ? `Cost ${amount}` : `Cost so far ${amount}`;
}

/** Where the machine runs: its host's name, and the host's name for the session. */
export const machinePlace = (machine: AgentMachine | null): string | null =>
  machine === null
    ? null
    : machine.session === null
      ? machine.host
      : `${machine.host}, ${machine.session}`;
