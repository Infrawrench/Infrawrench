/**
 * What the forge reads and writes about agent machines: whether an
 * organisation offers them, what a branch page's machine is doing, and a
 * person's request to stop it. The pass does everything else.
 *
 * Light on purpose, like the rest of `git/`: the forge's Worker imports
 * it. No plugin loader, no socket driver.
 */
import { and, desc, eq, inArray } from "drizzle-orm";

import { db } from "../../db/client.js";
import {
  type GitAgentMachineOutcome,
  gitAgentMachineSettings,
  gitAgentMachines,
} from "../../db/schema.js";
import { IDLE_GRACE_MS } from "./decide.js";

/** Whether the organisation's branch pages can be worked on by an agent machine. */
export async function agentMachinesOffered(organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({
      enabled: gitAgentMachineSettings.enabled,
      accountId: gitAgentMachineSettings.accountId,
    })
    .from(gitAgentMachineSettings)
    .where(eq(gitAgentMachineSettings.organizationId, organizationId))
    .limit(1);
  return row?.enabled === true && row.accountId !== null;
}

/**
 * `starting`: being made. `working`: its agent is busy. `idle`: it waits
 * for work and is destroyed at `destroyAt` unless some arrives. `stopping`:
 * being destroyed. `gone`: there is none; `outcome` says how the last ended.
 */
export type AgentMachineActivity = "starting" | "working" | "idle" | "stopping" | "gone";

/** A branch page's machine, as its page shows it. */
export interface AgentMachineView {
  readonly id: string;
  readonly activity: AgentMachineActivity;
  /** The host's name for itself, e.g. "Claude Managed Agents". */
  readonly host: string;
  /** The host's name for the session, when it has one. */
  readonly session: string | null;
  readonly outcome: GitAgentMachineOutcome | null;
  /** Why it ended, or what its last turn failed with. */
  readonly reason: string | null;
  readonly startedAt: Date;
  /** When an idle machine is destroyed unless work arrives. */
  readonly destroyAt: Date | null;
  readonly finishedAt: Date | null;
  readonly costMinor: number | null;
  readonly currency: string | null;
  /** Whether a person asked for it to be stopped and it has not been yet. */
  readonly stopRequested: boolean;
}

/** The page's newest machine, or null when it never had one. */
export async function agentMachineForPage(pullRequestId: string): Promise<AgentMachineView | null> {
  const [row] = await db
    .select()
    .from(gitAgentMachines)
    .where(eq(gitAgentMachines.pullRequestId, pullRequestId))
    .orderBy(desc(gitAgentMachines.createdAt))
    .limit(1);
  if (!row) return null;
  const activity: AgentMachineActivity =
    row.state === "starting"
      ? "starting"
      : row.state === "stopping"
        ? "stopping"
        : row.state === "done"
          ? "gone"
          : row.idleSince
            ? "idle"
            : "working";
  return {
    id: row.id,
    activity,
    host: row.hostLabel,
    session: row.handle?.label ?? null,
    outcome: row.outcome,
    reason: row.reason ?? row.lastError,
    startedAt: row.createdAt,
    destroyAt:
      activity === "idle" && row.idleSince
        ? new Date(row.idleSince.getTime() + IDLE_GRACE_MS)
        : null,
    finishedAt: row.finishedAt,
    costMinor: row.costMinor,
    currency: row.currency,
    stopRequested: row.stopRequestedAt !== null && row.state !== "done",
  };
}

/**
 * A person asks for the page's machine to be stopped. The pass destroys it
 * within seconds, and the page is not worked on again until someone asks.
 * False when the page has no machine to stop.
 */
export async function requestAgentMachineStop(pullRequestId: string): Promise<boolean> {
  const now = new Date();
  const rows = await db
    .update(gitAgentMachines)
    .set({ stopRequestedAt: now, nextAttemptAt: now, updatedAt: now })
    .where(
      and(
        eq(gitAgentMachines.pullRequestId, pullRequestId),
        inArray(gitAgentMachines.state, ["starting", "running"]),
      ),
    )
    .returning({ id: gitAgentMachines.id });
  return rows.length > 0;
}
