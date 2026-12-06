/**
 * The agent machines pass: starts a machine for a branch page that has work
 * for its agent, gives a machine that finished its turn whatever arrived
 * meanwhile, destroys one five minutes after it ran out of work, and makes
 * another the next time the page has something to do.
 *
 * `git_agent_machines` is the state. Every step claims its rows first (a
 * row's `next_attempt_at` is its lease, and inserting a `starting` row is
 * the claim that starts a machine, under a unique index), so two passes
 * running at once never start, feed or destroy the same machine twice.
 *
 * The pass knows no provider: it asks the connection's plugin through
 * {@link MachineHost}. What it does with the answers is `decide.ts`.
 *
 * Secrets: the machine's forge credential is minted here, handed to the
 * plugin as a secret for the host's own secret store, and kept nowhere. It
 * is never part of a message, a row or a log line, and whatever a failed
 * start says is scrubbed of it before it is stored.
 */
import { AGENT_HOST_MACHINE_TAG, AGENT_HOST_TAG } from "@infrawrench/plugin-base";
import type { AgentHostStartSpec } from "@infrawrench/plugin-base";

import type { GitMachineWork } from "../agent-work.js";
import {
  MACHINE_LIFETIME_MS,
  endingBeforeStatus,
  parked,
  retryDelayMs,
  stepAfterStatus,
  type Ending,
} from "./decide.js";
import type { MachineHost, MachineHostResolver } from "./host.js";
import {
  AGENT_MACHINE_SYSTEM,
  askAgainMessage,
  firstMessage,
  followUpMessage,
  type MachineInstruction,
} from "./prompt.js";
import type { MachineRow, MachineStore } from "./store.js";

/** How often a running machine's host is asked what it is doing. */
export const FOLLOW_EVERY_MS = 10_000;
/** How long one step may hold a row before another pass may take it. */
const FOLLOW_LEASE_MS = 60_000;
const START_LEASE_MS = 3 * 60_000;
const STOP_LEASE_MS = 2 * 60_000;
/** A machine that could not be started this many times is given up on. */
export const MAX_START_ATTEMPTS = 3;
/** How long destroying a machine is retried after it should have been gone. */
const STOP_GIVE_UP_MS = 24 * 60 * 60_000;
/** How often an organisation's host is searched for sessions no row owns. */
const REAP_EVERY_MS = 10 * 60_000;
/** A session this young may belong to a start that has not recorded it yet. */
const REAP_MIN_AGE_MS = 5 * 60_000;
const BATCH = 25;
const MAX_STARTS_PER_PASS = 10;
const MAX_REASON_LENGTH = 500;

/** The environment variable the sandbox reads its forge credential from. */
const TOKEN_ENV = "INFRAWRENCH_GIT_TOKEN";

export interface AgentMachinesDeps {
  readonly store: MachineStore;
  readonly host: MachineHostResolver;
  /** A credential that pushes the work's branch and nothing else. */
  readonly mintToken: (work: GitMachineWork["work"]) => Promise<string>;
}

/** What went wrong, in one line with nothing of `secret` in it. */
function describeFailure(error: unknown, secret?: string): string {
  let message = error instanceof Error ? error.message : String(error);
  if (secret) message = message.split(secret).join("[redacted]");
  message = message.replace(/\s+/g, " ").trim();
  return message.length > MAX_REASON_LENGTH
    ? `${message.slice(0, MAX_REASON_LENGTH - 1)}…`
    : message || "Unknown error.";
}

const scopeTag = (organizationId: string): string => `org-${organizationId}`;

/** A machine that never had a session, or whose session is gone: nothing left to destroy. */
async function finish(
  deps: AgentMachinesDeps,
  row: MachineRow,
  ending: Ending,
  now: Date,
  stopError: string | null = null,
): Promise<void> {
  await deps.store.update(row.id, {
    state: "done",
    outcome: ending.outcome,
    reason: ending.reason,
    finishedAt: now,
    stopError,
  });
  await deps.store.audit(row.organizationId, "git.agent_machine.stopped", row.id, {
    outcome: ending.outcome,
    reason: ending.reason,
    repositoryId: row.repositoryId,
    pullRequestId: row.pullRequestId,
    ...(stopError ? { stopError } : {}),
  });
}

/** Owe a machine its destruction. The stop step does it, this pass or the next. */
async function beginStop(
  deps: AgentMachinesDeps,
  row: MachineRow,
  ending: Ending,
  now: Date,
): Promise<void> {
  await deps.store.update(row.id, {
    state: "stopping",
    outcome: ending.outcome,
    reason: ending.reason,
    nextAttemptAt: now,
  });
}

async function stopOne(deps: AgentMachinesDeps, row: MachineRow, now: Date): Promise<void> {
  const ending: Ending = {
    outcome: row.outcome ?? "closed",
    reason: row.reason ?? "It was destroyed.",
  };
  if (!row.handle) return finish(deps, row, ending, now);
  const host = await deps.host(row.organizationId, row.accountId);
  if (!host) {
    return finish(
      deps,
      row,
      ending,
      now,
      "The connection it ran on can no longer be asked to destroy it.",
    );
  }
  try {
    await host.stop(row.handle);
  } catch (error) {
    const stopError = describeFailure(error);
    const attempts = row.stopAttempts + 1;
    if (now.getTime() > row.expiresAt.getTime() + STOP_GIVE_UP_MS) {
      return finish(deps, row, ending, now, stopError);
    }
    await deps.store.update(row.id, {
      stopAttempts: attempts,
      stopError,
      nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)),
    });
    return;
  }
  await finish(deps, row, ending, now);
}

async function followOne(deps: AgentMachinesDeps, row: MachineRow, now: Date): Promise<void> {
  const { store } = deps;
  const [settings, page] = await Promise.all([
    store.settings(row.organizationId),
    row.pullRequestId ? store.page(row.organizationId, row.pullRequestId) : null,
  ]);
  const early = endingBeforeStatus(now, row, page, settings);
  if (early) return beginStop(deps, row, early, now);
  if (!page || !row.handle) return;

  const host = await deps.host(row.organizationId, row.accountId);
  if (!host) {
    return beginStop(
      deps,
      row,
      { outcome: "error", reason: "The connection it runs on can no longer host a machine." },
      now,
    );
  }
  let status;
  try {
    status = await host.status(row.handle);
  } catch (error) {
    // The host could not be asked. The machine may be fine: ask again, and
    // let its lifetime end it if the host never answers.
    await store.update(row.id, {
      lastError: `Its host could not be asked: ${describeFailure(error)}`,
      nextAttemptAt: new Date(now.getTime() + 3 * FOLLOW_EVERY_MS),
    });
    return;
  }
  const seen = {
    lastSeenAt: now,
    lastError: null,
    ...(status.costMinor !== undefined ? { costMinor: status.costMinor } : {}),
    ...(status.currency !== undefined ? { currency: status.currency } : {}),
    nextAttemptAt: new Date(now.getTime() + FOLLOW_EVERY_MS),
  };
  const queued = await store.queuedInstructions(page.work.pageId);
  const step = stepAfterStatus(now, row, page, status, queued);
  switch (step.kind) {
    case "working":
      await store.update(row.id, { ...seen, workingAt: now, idleSince: null });
      return;
    case "idle":
      await store.update(row.id, { ...seen, idleSince: step.since });
      return;
    case "end":
      await store.update(row.id, {
        ...seen,
        ...(step.outcome === "error" ? { lastError: step.reason } : {}),
      });
      return beginStop(deps, row, step, now);
    case "send": {
      const instructions = await store.claimInstructions(page.work.pageId, now);
      if (!step.askAgain && instructions.length === 0) {
        // Somebody else took them between the count and the claim.
        await store.update(row.id, { ...seen, idleSince: row.idleSince ?? now });
        return;
      }
      const parts: string[] = [];
      if (step.askAgain) parts.push(askAgainMessage(page.work));
      if (instructions.length > 0) parts.push(followUpMessage(page.work, row.id, instructions));
      try {
        await host.send(row.handle, parts.join("\n\n"));
      } catch (error) {
        await store.releaseInstructions(instructions.map((instruction) => instruction.id));
        await store.update(row.id, {
          ...seen,
          lastError: `It could not be given its work: ${describeFailure(error)}`,
        });
        return;
      }
      await store.update(row.id, {
        ...seen,
        askRef: page.ask,
        ...(step.askAgain ? { launched: true } : {}),
        messages: row.messages + 1,
        lastMessageAt: now,
        workingAt: now,
        idleSince: null,
      });
      return;
    }
  }
}

/** Start the session of a `starting` row this pass holds. */
async function startOne(deps: AgentMachinesDeps, row: MachineRow, now: Date): Promise<void> {
  const { store } = deps;
  const [settings, page] = await Promise.all([
    store.settings(row.organizationId),
    row.pullRequestId ? store.page(row.organizationId, row.pullRequestId) : null,
  ]);
  const early = endingBeforeStatus(now, row, page, settings);
  if (early) return finish(deps, row, early, now);
  if (!page || !settings) return;

  const host = await deps.host(row.organizationId, row.accountId);
  if (!host) {
    return finish(
      deps,
      row,
      { outcome: "error", reason: "The chosen connection cannot host a machine." },
      now,
    );
  }
  const launch = await store.launchOwed(page.work.pageId, page.ask);
  const instructions = await store.claimInstructions(page.work.pageId, now);
  if (!launch && instructions.length === 0) {
    return finish(deps, row, { outcome: "idle", reason: "There was nothing left to do." }, now);
  }

  let token: string | undefined;
  let started;
  try {
    token = await deps.mintToken(page.work);
    const forgeHost = new URL(page.work.forgeOrigin).hostname;
    const spec: AgentHostStartSpec = {
      name: `${page.work.owner}/${page.work.repo} ${page.work.branch}`.slice(0, 200),
      prompt: firstMessage({ work: page.work, machineId: row.id, launch, instructions }),
      system: AGENT_MACHINE_SYSTEM,
      ...(row.model ? { model: row.model } : {}),
      hosts: [forgeHost],
      secrets: [{ name: TOKEN_ENV, value: token, hosts: [forgeHost] }],
      tags: {
        [AGENT_HOST_TAG]: scopeTag(row.organizationId),
        [AGENT_HOST_MACHINE_TAG]: row.id,
      },
      ...(settings.maxCostCents !== null
        ? { maxCostMinor: settings.maxCostCents, currency: "USD" }
        : {}),
      setup: settings.hostSetup,
    };
    started = await host.start(spec);
  } catch (error) {
    await store.releaseInstructions(instructions.map((instruction) => instruction.id));
    const message = describeFailure(error, token);
    const attempts = row.startAttempts + 1;
    if (attempts >= MAX_START_ATTEMPTS) {
      await store.update(row.id, { startAttempts: attempts, lastError: message });
      return finish(
        deps,
        row,
        { outcome: "error", reason: `It could not be started: ${message}` },
        now,
      );
    }
    await store.update(row.id, {
      startAttempts: attempts,
      lastError: message,
      nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)),
    });
    return;
  }

  await store.update(row.id, {
    state: "running",
    handle: {
      id: started.handle.id,
      label: started.handle.label,
      ...(started.handle.url ? { url: started.handle.url } : {}),
      ...(started.handle.data ? { data: { ...started.handle.data } } : {}),
    },
    askRef: page.ask,
    launched: launch,
    messages: 1,
    lastMessageAt: now,
    workingAt: now,
    idleSince: null,
    lastSeenAt: now,
    lastError: null,
    startAttempts: row.startAttempts + 1,
    nextAttemptAt: new Date(now.getTime() + FOLLOW_EVERY_MS),
  });
  await store.saveHostSetup(row.organizationId, row.accountId, { ...started.setup });
  await store.audit(row.organizationId, "git.agent_machine.started", row.id, {
    repositoryId: row.repositoryId,
    pullRequestId: row.pullRequestId,
    accountId: row.accountId,
    host: host.label,
    session: started.handle.id,
    instructions: instructions.length,
    launch,
  });
}

/** Claim a machine for every page that has work and none, within each organisation's limit. */
async function claimOwed(deps: AgentMachinesDeps, now: Date): Promise<MachineRow[]> {
  const { store } = deps;
  const claimed: MachineRow[] = [];
  const room = new Map<string, number>();
  for (const page of await store.owedPages()) {
    if (claimed.length >= MAX_STARTS_PER_PASS) break;
    if (parked(page.last, page.ask, page.personAskedAt)) continue;
    const settings = await store.settings(page.organizationId);
    if (!settings?.enabled || !settings.accountId) continue;
    let left = room.get(page.organizationId);
    if (left === undefined) {
      left = settings.maxMachines - (await store.liveCount(page.organizationId));
    }
    if (left <= 0) {
      room.set(page.organizationId, left);
      continue;
    }
    const host = await deps.host(page.organizationId, settings.accountId);
    if (!host) continue;
    const row = await store.insertStarting({
      organizationId: page.organizationId,
      repositoryId: page.repositoryId,
      pullRequestId: page.pullRequestId,
      accountId: settings.accountId,
      pluginId: host.pluginId,
      hostLabel: host.label,
      model: settings.model,
      askRef: page.ask,
      expiresAt: new Date(now.getTime() + MACHINE_LIFETIME_MS),
      nextAttemptAt: new Date(now.getTime() + START_LEASE_MS),
      now,
    });
    room.set(page.organizationId, row ? left - 1 : left);
    if (row) claimed.push(row);
  }
  return claimed;
}

const lastReap = new Map<string, number>();

/**
 * Destroy sessions this organisation's machines started that no row owns
 * any more: what a start left behind when its answer was lost, or a row
 * that was deleted with its organisation's page. The plugin only lists
 * what carries the machine tag, and only this organisation's are touched.
 */
async function reap(deps: AgentMachinesDeps, now: Date): Promise<void> {
  for (const org of await deps.store.hostSetups()) {
    const key = `${org.organizationId}:${org.accountId}`;
    if (now.getTime() - (lastReap.get(key) ?? 0) < REAP_EVERY_MS) continue;
    lastReap.set(key, now.getTime());
    const host = await deps.host(org.organizationId, org.accountId);
    if (!host) continue;
    let listed;
    try {
      listed = await host.list(AGENT_HOST_TAG, org.hostSetup);
    } catch {
      continue;
    }
    const owned = await deps.store.ownedSessions(org.organizationId);
    for (const session of listed) {
      if (session.tags[AGENT_HOST_TAG] !== scopeTag(org.organizationId)) continue;
      const row = owned.get(session.tags[AGENT_HOST_MACHINE_TAG] ?? "");
      // A machine that is still starting may be about to record this
      // session, and a row that names it destroys it by itself.
      if (row && (row.state === "starting" || row.sessionId === session.handle.id)) continue;
      const created = session.createdAt ? Date.parse(session.createdAt) : Number.NaN;
      if (Number.isFinite(created) && now.getTime() - created < REAP_MIN_AGE_MS) continue;
      try {
        await host.stop(session.handle);
      } catch {
        // Tried again at the next reap.
      }
    }
  }
}

/** Forget when each organisation was last reaped. For tests. */
export function resetAgentMachineReaper(): void {
  lastReap.clear();
}

async function each<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  // One at a time per organisation would be enough to keep a connection's
  // setup from being made twice; one at a time overall is simpler and a
  // pass handles few machines.
  for (const item of items) {
    try {
      await run(item);
    } catch (error) {
      console.error("[git-agent-machines] step failed:", describeFailure(error));
    }
  }
}

/** One pass. Idle, it is three reads. */
export async function runAgentMachinesPass(
  deps: AgentMachinesDeps,
  now: Date = new Date(),
): Promise<void> {
  const { store } = deps;
  await each(await store.claimDue("running", now, FOLLOW_LEASE_MS, BATCH), (row) =>
    followOne(deps, row, now),
  );
  const starting = [
    ...(await store.claimDue("starting", now, START_LEASE_MS, BATCH)),
    ...(await claimOwed(deps, now)),
  ];
  await each(starting, (row) => startOne(deps, row, now));
  await each(await store.claimDue("stopping", now, STOP_LEASE_MS, BATCH), (row) =>
    stopOne(deps, row, now),
  );
  await reap(deps, now);
}

export type { MachineHost };
export type { MachineInstruction };
