/**
 * What the agent machines pass reads and writes, behind an interface so
 * the pass can be tested without a database. {@link databaseMachineStore}
 * is the one the poller runs.
 */
import { and, asc, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";

import { db } from "../../db/client.js";
import {
  type GitAgentMachineHandle,
  type GitAgentMachineOutcome,
  type GitAgentMachineState,
  auditLogs,
  gitAgentLinks,
  gitAgentMachineSettings,
  gitAgentMachines,
  gitInstructions,
  gitIssues,
  gitNamespaces,
  gitPullRequests,
  gitRepositories,
} from "../../db/schema.js";
import { type GitMachineWork, gitWorkForMachine } from "../agent-work.js";
import type { FinishedMachine } from "./decide.js";
import type { MachineInstruction } from "./prompt.js";

/** A machine's row, as the pass reads it. */
export interface MachineRow {
  readonly id: string;
  readonly organizationId: string;
  readonly repositoryId: string | null;
  readonly pullRequestId: string | null;
  readonly accountId: string;
  readonly model: string | null;
  readonly state: GitAgentMachineState;
  readonly outcome: GitAgentMachineOutcome | null;
  readonly reason: string | null;
  readonly handle: GitAgentMachineHandle | null;
  readonly askRef: string | null;
  readonly messages: number;
  readonly idleSince: Date | null;
  readonly expiresAt: Date;
  readonly stopRequestedAt: Date | null;
  readonly startAttempts: number;
  readonly stopAttempts: number;
}

/** What a step may change on a row. */
export interface MachinePatch {
  state?: GitAgentMachineState;
  outcome?: GitAgentMachineOutcome;
  reason?: string;
  handle?: GitAgentMachineHandle;
  askRef?: string;
  launched?: boolean;
  messages?: number;
  lastMessageAt?: Date;
  workingAt?: Date;
  idleSince?: Date | null;
  lastError?: string | null;
  costMinor?: number;
  currency?: string;
  lastSeenAt?: Date;
  finishedAt?: Date;
  startAttempts?: number;
  stopAttempts?: number;
  stopError?: string | null;
  nextAttemptAt?: Date;
}

export interface MachineSettingsRow {
  readonly enabled: boolean;
  readonly accountId: string | null;
  readonly model: string | null;
  readonly maxMachines: number;
  readonly maxCostCents: number | null;
  readonly hostSetup: Record<string, string>;
}

/** A branch page with work for its agent and no machine. */
export interface OwedPage {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly ask: string;
  /** The page's last machine that is gone. */
  readonly last: FinishedMachine | null;
  /** When a person last queued an instruction that still waits. */
  readonly personAskedAt: Date | null;
}

export interface NewMachine {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly accountId: string;
  readonly pluginId: string;
  readonly hostLabel: string;
  readonly model: string | null;
  readonly askRef: string;
  readonly expiresAt: Date;
  readonly nextAttemptAt: Date;
  readonly now: Date;
}

export interface MachineStore {
  /** Take the rows of `state` that are due, holding each for `leaseMs`. */
  claimDue(
    state: GitAgentMachineState,
    now: Date,
    leaseMs: number,
    limit: number,
  ): Promise<MachineRow[]>;
  update(id: string, patch: MachinePatch): Promise<void>;
  settings(organizationId: string): Promise<MachineSettingsRow | null>;
  /** Keep what the plugin made on the connection, while it is still the chosen one. */
  saveHostSetup(
    organizationId: string,
    accountId: string,
    setup: Record<string, string>,
  ): Promise<void>;
  /** The page's work, or null when a machine may no longer work on it. */
  page(organizationId: string, pullRequestId: string): Promise<GitMachineWork | null>;
  /** Whether no machine has yet been given this ask of the page's. */
  launchOwed(pullRequestId: string, ask: string): Promise<boolean>;
  queuedInstructions(pullRequestId: string): Promise<number>;
  /** Mark the page's queued instructions delivered and return them, oldest first. */
  claimInstructions(pullRequestId: string, now: Date): Promise<MachineInstruction[]>;
  /** Back to queued: the machine could not be told after all. */
  releaseInstructions(ids: readonly string[]): Promise<void>;
  owedPages(): Promise<OwedPage[]>;
  /** The organisation's machines that exist or are being made. */
  liveCount(organizationId: string): Promise<number>;
  /** The claim that starts a machine: null when the page already has one. */
  insertStarting(machine: NewMachine): Promise<MachineRow | null>;
  audit(
    organizationId: string,
    action: string,
    machineId: string,
    metadata: Record<string, unknown>,
  ): Promise<void>;
  /** Every organisation whose connection holds something the plugin made. */
  hostSetups(): Promise<
    Array<{ organizationId: string; accountId: string; hostSetup: Record<string, string> }>
  >;
  /** The organisation's machines that are not done, by id, with the session each names. */
  ownedSessions(
    organizationId: string,
  ): Promise<Map<string, { state: GitAgentMachineState; sessionId: string | null }>>;
}

const rowColumns = {
  id: gitAgentMachines.id,
  organizationId: gitAgentMachines.organizationId,
  repositoryId: gitAgentMachines.repositoryId,
  pullRequestId: gitAgentMachines.pullRequestId,
  accountId: gitAgentMachines.accountId,
  model: gitAgentMachines.model,
  state: gitAgentMachines.state,
  outcome: gitAgentMachines.outcome,
  reason: gitAgentMachines.reason,
  handle: gitAgentMachines.handle,
  askRef: gitAgentMachines.askRef,
  messages: gitAgentMachines.messages,
  idleSince: gitAgentMachines.idleSince,
  expiresAt: gitAgentMachines.expiresAt,
  stopRequestedAt: gitAgentMachines.stopRequestedAt,
  startAttempts: gitAgentMachines.startAttempts,
  stopAttempts: gitAgentMachines.stopAttempts,
};

const LIVE: GitAgentMachineState[] = ["starting", "running"];
/** Pages looked at for work in one pass. Parked ones are among them, so well above what one pass starts. */
const OWED_LIMIT = 500;

const linkAsk = sql<string>`coalesce(${gitAgentLinks.externalRefs}->>'machineAsk', '')`;

export const databaseMachineStore: MachineStore = {
  async claimDue(state, now, leaseMs, limit) {
    const due = await db
      .select({ id: gitAgentMachines.id })
      .from(gitAgentMachines)
      .where(and(eq(gitAgentMachines.state, state), lte(gitAgentMachines.nextAttemptAt, now)))
      .orderBy(asc(gitAgentMachines.nextAttemptAt))
      .limit(limit);
    if (due.length === 0) return [];
    return db
      .update(gitAgentMachines)
      .set({ nextAttemptAt: new Date(now.getTime() + leaseMs), updatedAt: now })
      .where(
        and(
          inArray(
            gitAgentMachines.id,
            due.map((row) => row.id),
          ),
          eq(gitAgentMachines.state, state),
          lte(gitAgentMachines.nextAttemptAt, now),
        ),
      )
      .returning(rowColumns);
  },

  async update(id, patch) {
    await db
      .update(gitAgentMachines)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(gitAgentMachines.id, id));
  },

  async settings(organizationId) {
    const [row] = await db
      .select({
        enabled: gitAgentMachineSettings.enabled,
        accountId: gitAgentMachineSettings.accountId,
        model: gitAgentMachineSettings.model,
        maxMachines: gitAgentMachineSettings.maxMachines,
        maxCostCents: gitAgentMachineSettings.maxCostCents,
        hostSetup: gitAgentMachineSettings.hostSetup,
      })
      .from(gitAgentMachineSettings)
      .where(eq(gitAgentMachineSettings.organizationId, organizationId))
      .limit(1);
    return row ?? null;
  },

  async saveHostSetup(organizationId, accountId, setup) {
    await db
      .update(gitAgentMachineSettings)
      .set({ hostSetup: setup })
      .where(
        and(
          eq(gitAgentMachineSettings.organizationId, organizationId),
          eq(gitAgentMachineSettings.accountId, accountId),
        ),
      );
  },

  page: (organizationId, pullRequestId) => gitWorkForMachine(organizationId, pullRequestId),

  async launchOwed(pullRequestId, ask) {
    const [row] = await db
      .select({ id: gitAgentMachines.id })
      .from(gitAgentMachines)
      .where(
        and(
          eq(gitAgentMachines.pullRequestId, pullRequestId),
          eq(gitAgentMachines.launched, true),
          sql`coalesce(${gitAgentMachines.askRef}, '') = ${ask}`,
        ),
      )
      .limit(1);
    return !row;
  },

  async queuedInstructions(pullRequestId) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(gitInstructions)
      .where(
        and(eq(gitInstructions.pullRequestId, pullRequestId), eq(gitInstructions.status, "queued")),
      );
    return row?.count ?? 0;
  },

  async claimInstructions(pullRequestId, now) {
    const rows = await db
      .update(gitInstructions)
      .set({ status: "delivered", deliveredVia: "infrawrench", deliveredAt: now, updatedAt: now })
      .where(
        and(eq(gitInstructions.pullRequestId, pullRequestId), eq(gitInstructions.status, "queued")),
      )
      .returning({
        id: gitInstructions.id,
        source: gitInstructions.source,
        body: gitInstructions.body,
        createdAt: gitInstructions.createdAt,
      });
    return rows
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map(({ id, source, body }) => ({ id, source, body }));
  },

  async releaseInstructions(ids) {
    if (ids.length === 0) return;
    await db
      .update(gitInstructions)
      .set({ status: "queued", deliveredVia: null, deliveredAt: null, updatedAt: new Date() })
      .where(and(inArray(gitInstructions.id, [...ids]), eq(gitInstructions.status, "delivered")));
  },

  async owedPages() {
    const pages = await db
      .select({
        organizationId: gitAgentMachineSettings.organizationId,
        repositoryId: gitAgentLinks.repositoryId,
        pullRequestId: gitAgentLinks.pullRequestId,
        ask: linkAsk,
      })
      .from(gitAgentLinks)
      .innerJoin(gitPullRequests, eq(gitPullRequests.issueId, gitAgentLinks.pullRequestId))
      .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
      .innerJoin(gitRepositories, eq(gitRepositories.id, gitPullRequests.repositoryId))
      .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
      .innerJoin(
        gitAgentMachineSettings,
        eq(gitAgentMachineSettings.organizationId, gitNamespaces.organizationId),
      )
      .where(
        and(
          eq(gitAgentLinks.kind, "infrawrench"),
          sql`${gitAgentLinks.externalRefs}->>'machine' = '1'`,
          eq(gitIssues.state, "open"),
          eq(gitIssues.isPullRequest, true),
          eq(gitRepositories.archived, false),
          eq(gitNamespaces.kind, "org"),
          eq(gitPullRequests.headRepositoryId, gitRepositories.id),
          eq(gitAgentMachineSettings.enabled, true),
          isNotNull(gitAgentMachineSettings.accountId),
          sql`NOT EXISTS (SELECT 1 FROM ${gitAgentMachines} m WHERE m.pull_request_id = ${gitAgentLinks.pullRequestId} AND m.state IN ('starting', 'running'))`,
          sql`(NOT EXISTS (SELECT 1 FROM ${gitAgentMachines} m WHERE m.pull_request_id = ${gitAgentLinks.pullRequestId} AND m.launched AND coalesce(m.ask_ref, '') = ${linkAsk}) OR EXISTS (SELECT 1 FROM ${gitInstructions} i WHERE i.pull_request_id = ${gitAgentLinks.pullRequestId} AND i.status = 'queued'))`,
        ),
      )
      .orderBy(asc(gitAgentLinks.updatedAt))
      .limit(OWED_LIMIT);
    if (pages.length === 0) return [];
    const ids = pages.map((page) => page.pullRequestId);
    const [finished, asked] = await Promise.all([
      db
        .select({
          pullRequestId: gitAgentMachines.pullRequestId,
          outcome: gitAgentMachines.outcome,
          askRef: gitAgentMachines.askRef,
          finishedAt: gitAgentMachines.finishedAt,
        })
        .from(gitAgentMachines)
        .where(
          and(inArray(gitAgentMachines.pullRequestId, ids), eq(gitAgentMachines.state, "done")),
        )
        .orderBy(desc(gitAgentMachines.finishedAt)),
      db
        .select({
          pullRequestId: gitInstructions.pullRequestId,
          createdAt: gitInstructions.createdAt,
        })
        .from(gitInstructions)
        .where(
          and(
            inArray(gitInstructions.pullRequestId, ids),
            eq(gitInstructions.status, "queued"),
            isNotNull(gitInstructions.createdByUserId),
          ),
        )
        .orderBy(desc(gitInstructions.createdAt)),
    ]);
    // Newest first in both, so the first seen per page is the one wanted.
    const last = new Map<string, FinishedMachine>();
    for (const row of finished) {
      if (row.pullRequestId && !last.has(row.pullRequestId)) last.set(row.pullRequestId, row);
    }
    const personAskedAt = new Map<string, Date>();
    for (const row of asked) {
      if (!personAskedAt.has(row.pullRequestId))
        personAskedAt.set(row.pullRequestId, row.createdAt);
    }
    return pages.map((page) => ({
      ...page,
      last: last.get(page.pullRequestId) ?? null,
      personAskedAt: personAskedAt.get(page.pullRequestId) ?? null,
    }));
  },

  async liveCount(organizationId) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(gitAgentMachines)
      .where(
        and(
          eq(gitAgentMachines.organizationId, organizationId),
          inArray(gitAgentMachines.state, LIVE),
        ),
      );
    return row?.count ?? 0;
  },

  async insertStarting(machine) {
    const [row] = await db
      .insert(gitAgentMachines)
      .values({
        id: crypto.randomUUID(),
        organizationId: machine.organizationId,
        repositoryId: machine.repositoryId,
        pullRequestId: machine.pullRequestId,
        accountId: machine.accountId,
        pluginId: machine.pluginId,
        hostLabel: machine.hostLabel,
        model: machine.model,
        state: "starting",
        askRef: machine.askRef,
        expiresAt: machine.expiresAt,
        nextAttemptAt: machine.nextAttemptAt,
        createdAt: machine.now,
        updatedAt: machine.now,
      })
      .onConflictDoNothing()
      .returning(rowColumns);
    return row ?? null;
  },

  // Written directly rather than through the web's `logAudit`: the caller
  // is a poller pass, with no request principal to attribute it to.
  async audit(organizationId, action, machineId, metadata) {
    await db.insert(auditLogs).values({
      id: crypto.randomUUID(),
      organizationId,
      userId: null,
      action,
      entityType: "git_agent_machine",
      entityId: machineId,
      metadata,
    });
  },

  async hostSetups() {
    const rows = await db
      .select({
        organizationId: gitAgentMachineSettings.organizationId,
        accountId: gitAgentMachineSettings.accountId,
        hostSetup: gitAgentMachineSettings.hostSetup,
      })
      .from(gitAgentMachineSettings)
      .where(
        and(
          isNotNull(gitAgentMachineSettings.accountId),
          sql`${gitAgentMachineSettings.hostSetup} <> '{}'::jsonb`,
        ),
      );
    return rows.flatMap((row) => (row.accountId ? [{ ...row, accountId: row.accountId }] : []));
  },

  async ownedSessions(organizationId) {
    const rows = await db
      .select({
        id: gitAgentMachines.id,
        state: gitAgentMachines.state,
        handle: gitAgentMachines.handle,
      })
      .from(gitAgentMachines)
      .where(
        and(
          eq(gitAgentMachines.organizationId, organizationId),
          inArray(gitAgentMachines.state, ["starting", "running", "stopping"]),
        ),
      );
    return new Map(
      rows.map((row) => [row.id, { state: row.state, sessionId: row.handle?.id ?? null }]),
    );
  },
};
