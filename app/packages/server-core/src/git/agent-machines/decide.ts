/**
 * What happens to an agent machine next, decided from what is known about
 * it. No I/O: the pass (`pass.ts`) gathers the facts and acts on the answer.
 *
 * The rules:
 *
 * - A machine is destroyed at once when a person stopped it, its page can
 *   no longer be worked on or names another agent, the organisation turned
 *   machines off or chose another connection, or it reached the longest a
 *   machine lives.
 * - A machine that is working is left alone.
 * - A machine that has finished its turn is given whatever is waiting: the
 *   ask, when the page was asked again, and every queued instruction.
 * - A machine with nothing waiting starts its idle clock, and is destroyed
 *   {@link IDLE_GRACE_MS} later. Work that arrives before then goes to it,
 *   and stops the clock.
 * - A machine whose agent failed, or waits for something no message can
 *   give it, is destroyed and its page is not worked on again until a
 *   person asks ({@link parked}).
 */
import { GIT_AGENT_MACHINE_LIMITS } from "@infrawrench/client-core";
import type { AgentHostStatus } from "@infrawrench/plugin-base";

import type { GitAgentMachineOutcome } from "../../db/schema.js";

/** How long a machine with nothing to do is kept, in case more work arrives. */
export const IDLE_GRACE_MS = GIT_AGENT_MACHINE_LIMITS.idleMinutes * 60_000;
/** How long the forge credential a machine holds lasts: the longest a job token may. */
export const MACHINE_TOKEN_TTL_SECONDS = 6 * 60 * 60;
/**
 * The longest a machine lives, whatever it is doing: half an hour short of
 * its credential, so the credential never runs out under a machine that is
 * still pushing. A page with more work gets a new machine and a new one.
 */
export const MACHINE_LIFETIME_MS = (MACHINE_TOKEN_TTL_SECONDS - 30 * 60) * 1000;

export interface MachineFacts {
  readonly accountId: string;
  readonly askRef: string | null;
  readonly idleSince: Date | null;
  readonly expiresAt: Date;
  readonly stopRequestedAt: Date | null;
}

/** The machine's page as it stands. Null: it cannot be worked on by a machine any more. */
export interface PageFacts {
  /** The page's current ask (`machineAsk`). */
  readonly ask: string;
}

export interface SettingsFacts {
  readonly enabled: boolean;
  readonly accountId: string | null;
}

export interface Ending {
  readonly outcome: GitAgentMachineOutcome;
  readonly reason: string;
}

/** Why a machine is destroyed before its host is even asked about it, or null. */
export function endingBeforeStatus(
  now: Date,
  machine: MachineFacts,
  page: PageFacts | null,
  settings: SettingsFacts | null,
): Ending | null {
  if (machine.stopRequestedAt) return { outcome: "stopped", reason: "It was stopped." };
  if (!page) {
    return {
      outcome: "closed",
      reason: "Its branch's page closed or was given another agent.",
    };
  }
  if (!settings?.enabled) {
    return { outcome: "closed", reason: "Agent machines were turned off." };
  }
  if (settings.accountId !== machine.accountId) {
    return { outcome: "closed", reason: "Agent machines were moved to another connection." };
  }
  if (now.getTime() >= machine.expiresAt.getTime()) {
    return { outcome: "expired", reason: "It reached the longest a machine runs." };
  }
  return null;
}

export type MachineStep =
  /** Busy: leave it. */
  | { readonly kind: "working" }
  /** Waiting for a message, and there is something to send. */
  | { readonly kind: "send"; readonly askAgain: boolean }
  /** Waiting for a message with nothing to send: the idle clock runs from `since`. */
  | { readonly kind: "idle"; readonly since: Date }
  | ({ readonly kind: "end" } & Ending);

/** What to do with a machine whose host answered `status`. */
export function stepAfterStatus(
  now: Date,
  machine: MachineFacts,
  page: PageFacts,
  status: AgentHostStatus,
  /** How many instructions are queued for the page. */
  queued: number,
): MachineStep {
  switch (status.activity) {
    case "working":
      return { kind: "working" };
    case "failed":
      return {
        kind: "end",
        outcome: "error",
        reason: status.detail ? `Its agent failed: ${status.detail}` : "Its agent failed.",
      };
    case "blocked":
      return {
        kind: "end",
        outcome: "error",
        reason: status.detail
          ? `Its agent cannot go on: ${status.detail}`
          : "Its agent cannot go on.",
      };
    case "ended":
      return {
        kind: "end",
        outcome: "error",
        reason: status.detail
          ? `Its host ended it: ${status.detail}`
          : "Its host no longer has it.",
      };
    case "idle": {
      const askAgain = page.ask !== (machine.askRef ?? "");
      if (askAgain || queued > 0) return { kind: "send", askAgain };
      const since = machine.idleSince ?? now;
      if (now.getTime() - since.getTime() >= IDLE_GRACE_MS) {
        return { kind: "end", outcome: "idle", reason: "It had nothing to do for five minutes." };
      }
      return { kind: "idle", since };
    }
  }
}

/** The last machine of a page that is gone. */
export interface FinishedMachine {
  readonly outcome: GitAgentMachineOutcome | null;
  readonly askRef: string | null;
  readonly finishedAt: Date | null;
}

/**
 * Whether a page with work waiting is left without a machine. After a
 * machine failed or a person stopped it, the same ask and whatever the
 * forge queues by itself (failing checks, merge conflicts) do not start
 * another: that would spend the organisation's money on a loop. A person
 * asking again, or sending an instruction of their own, does.
 */
export function parked(
  last: FinishedMachine | null,
  ask: string,
  /** When a person last queued an instruction that still waits. */
  personAskedAt: Date | null,
): boolean {
  if (!last || (last.outcome !== "error" && last.outcome !== "stopped")) return false;
  if ((last.askRef ?? "") !== ask) return false;
  if (personAskedAt && last.finishedAt && personAskedAt.getTime() > last.finishedAt.getTime()) {
    return false;
  }
  return true;
}

/** How long until a failed start or stop is tried again. */
export function retryDelayMs(attempts: number): number {
  return Math.min(10 * 60_000, 15_000 * 2 ** Math.max(0, attempts - 1));
}
