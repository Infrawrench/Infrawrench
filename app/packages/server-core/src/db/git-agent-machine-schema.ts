/**
 * git.infrawrench.com: agent machines. The agent behind a branch page can
 * be one the app runs by itself, in a sandbox an agent host makes for it in
 * one of the organisation's connected accounts (a plugin that declares
 * `agentHost`, such as Claude Managed Agents on an Anthropic connection).
 * The branch page says so with `git_agent_links.kind` `infrawrench` and
 * `externalRefs.machine`.
 *
 * A machine is made when the branch has work for its agent (the ask, an
 * instruction, failing checks, merge conflicts), destroyed once it has had
 * nothing to do for five minutes, and made again the next time there is
 * something to do. Work that arrives inside those five minutes goes to the
 * machine that is still there.
 *
 * - `git_agent_machine_settings`: which connection an organisation's
 *   machines run on, with which model, how many at once and how much one
 *   may spend. One row per organisation.
 * - `git_agent_machines`: one row per machine, kept after it is gone. The
 *   row is the state: the app's `git-agent-machines` pass starts, follows
 *   and destroys machines from these rows, and the forge reads them to say
 *   what a branch's machine is doing.
 *
 * Both sides read these tables (CLAUDE.md, "git.infrawrench.com"): the app
 * writes them (`server-core/src/git/agent-machines/`), and the forge reads
 * them and writes only `stop_requested_at`.
 *
 * Lives in its own module and is re-exported from `schema.ts`, the
 * satellite-schema convention.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { accounts, organizations, users } from "./core-schema.js";
import { gitPullRequests, gitRepositories } from "./git-schema.js";

/**
 * `starting`: the host was asked for a session and has not answered yet.
 * `running`: there is one, working or waiting for work. `stopping`: it is
 * owed its destruction. `done`: nothing of it is left to do.
 */
export type GitAgentMachineState = "starting" | "running" | "stopping" | "done";

/**
 * Why a machine ended. `idle`: nothing to do for five minutes. `closed`:
 * its branch's page was merged, closed or given another agent, or the
 * organisation turned machines off. `stopped`: a person stopped it.
 * `expired`: it reached the longest a machine lives. `error`: it could not
 * start, its agent failed, or the host lost it.
 */
export type GitAgentMachineOutcome = "idle" | "closed" | "stopped" | "expired" | "error";

/** What the plugin started, as it gave it (`AgentHostHandle`). Nothing in it is secret. */
export interface GitAgentMachineHandle {
  id: string;
  label: string;
  url?: string;
  data?: Record<string, string>;
}

/** An organisation's agent machines: where they run and within what limits. */
export const gitAgentMachineSettings = pgTable("git_agent_machine_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  /** The connection machines run on. Its plugin declares `agentHost`. */
  accountId: text("account_id").references(() => accounts.id, { onDelete: "set null" }),
  /** The host's model name. Null: the host's own default. */
  model: text("model"),
  /** The most machines the organisation runs at once. */
  maxMachines: integer("max_machines").notNull().default(3),
  /** The most one machine may spend, in US cents, where the host can hold it to that. Null: no limit. */
  maxCostCents: integer("max_cost_cents"),
  /**
   * What the plugin made once on this connection and reuses (an agent
   * definition, an environment): `AgentHostStarted.setup`, sent back on the
   * next start. Cleared when the connection changes. Not secret.
   */
  hostSetup: jsonb("host_setup").$type<Record<string, string>>().notNull().default({}),
  updatedByUserId: text("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** One machine that ran, or runs, a branch's agent. */
export const gitAgentMachines = pgTable(
  "git_agent_machines",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /**
     * The repository and the branch page it works on. Set null rather than
     * cascaded: a machine whose page was deleted still has to be destroyed,
     * which the pass does from this row.
     */
    repositoryId: text("repository_id").references(() => gitRepositories.id, {
      onDelete: "set null",
    }),
    pullRequestId: text("pull_request_id").references(() => gitPullRequests.issueId, {
      onDelete: "set null",
    }),
    /** The connection it runs on. Without it the machine cannot be destroyed, so it is not set null. */
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    /** The host's name for itself when the machine was made, e.g. "Claude Managed Agents". */
    hostLabel: text("host_label").notNull(),
    model: text("model"),
    state: text("state").$type<GitAgentMachineState>().notNull(),
    outcome: text("outcome").$type<GitAgentMachineOutcome>(),
    /** Why it ended, in a sentence a person can act on. Never a secret. */
    reason: text("reason"),
    /** Null until the host has started something. */
    handle: jsonb("handle").$type<GitAgentMachineHandle>(),
    /**
     * The agent link's `machineAsk` when this machine was made: which ask
     * of the branch's it works for. A page asked again (Try again) names a
     * new one.
     */
    askRef: text("ask_ref"),
    /** Whether the machine's first message was the ask itself, not only instructions. */
    launched: boolean("launched").notNull().default(false),
    /** Messages sent to the machine so far, the first included. */
    messages: integer("messages").notNull().default(0),
    /** When it was last given something to do. */
    lastMessageAt: timestamp("last_message_at"),
    /** When the host last said it was working. */
    workingAt: timestamp("working_at"),
    /** When it ran out of work. Five minutes on, with nothing new, it is destroyed. */
    idleSince: timestamp("idle_since"),
    /** What its last turn failed with. Null when it passed. */
    lastError: text("last_error"),
    /** What it has cost so far, in minor units of `currency`, when the host says. */
    costMinor: integer("cost_minor"),
    currency: text("currency"),
    /** When the host last answered for it. */
    lastSeenAt: timestamp("last_seen_at"),
    /** After this it is destroyed whatever it is doing: its forge credential ends then. */
    expiresAt: timestamp("expires_at").notNull(),
    /** Set by the forge when a person stops the machine. */
    stopRequestedAt: timestamp("stop_requested_at"),
    finishedAt: timestamp("finished_at"),
    startAttempts: integer("start_attempts").notNull().default(0),
    stopAttempts: integer("stop_attempts").notNull().default(0),
    stopError: text("stop_error"),
    nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    pullIdx: index("git_agent_machines_pull_idx").on(t.pullRequestId, t.createdAt),
    // One machine per branch page at a time: inserting the row is the claim
    // that starts one, so two passes never start two.
    liveIdx: uniqueIndex("git_agent_machines_live_idx")
      .on(t.pullRequestId)
      .where(sql`${t.state} IN ('starting', 'running')`),
    stateIdx: index("git_agent_machines_state_idx").on(t.state, t.nextAttemptAt),
    orgIdx: index("git_agent_machines_org_idx").on(t.organizationId, t.state),
  }),
);
