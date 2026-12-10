/**
 * git.infrawrench.com: chatting with a repository. A person opens a chat on a
 * repository, talks with a model that reads the code through the forge's own
 * API with that person's credential, may get a short-lived container to run
 * commands in, and ends, when the discussion has settled, by opening a branch
 * page and handing it to an agent (a T3 Code thread on another machine).
 *
 * A chat belongs to the person who started it and to nobody else: it is read
 * and continued only by them, and only while they can still read the
 * repository (the worker's `chat/` checks `repoAccess` on every turn). The
 * messages are the model's conversation as it was sent, content blocks and
 * all, so a turn can be replayed whole; they hold the repository's code the
 * model read, which is why they are as private as the chat.
 *
 * A chat that opens a branch page, or hands one to an agent, is linked to it
 * (`git_chat_pages`), and what then happens to the page (a version pushed,
 * its checks finished, a review done, marked ready, merged, closed) is
 * queued for the chat (`git_chat_events`, `git/chat-events.ts`) and starts a
 * turn of it by itself: the worker's `chat/wake.ts`.
 *
 * Lives in its own module and is re-exported from `schema.ts`, the
 * satellite-schema convention.
 */
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "./core-schema.js";
import { gitPullRequests, gitRepositories } from "./git-schema.js";

/** `idle` between turns, `running` while a turn holds the lease, `awaiting_approval` while a tool waits for the person. */
export type GitChatStatus = "idle" | "running" | "awaiting_approval";
export type GitChatRole = "user" | "assistant";
/**
 * Who decides on a call that changes the forge. `ask`: the person, each time.
 * `full`: nobody, it runs at once, on the chat's own repository and within
 * its limits (the worker's `chat/autonomy.ts`). The person picks it per chat.
 */
export type GitChatAutonomy = "ask" | "full";

/** One tool call of the model's, as it asked for it. */
export interface GitChatToolCall {
  readonly toolUseId: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}

/**
 * A tool call the model made that acts, held until the person approves or
 * declines it, with what the same answer of the model's still owes: the
 * results of the calls before it, which already ran, and the calls after
 * it, which wait their turn.
 */
export interface GitChatPendingAction extends GitChatToolCall {
  /** `tool_result` blocks of the calls before it. */
  readonly done?: readonly unknown[];
  readonly rest?: readonly GitChatToolCall[];
  /** The ids of the calls in `done` that ran with nobody asked: the chat was in `full`. */
  readonly auto?: readonly string[];
  /** Why this call waits for the person in a chat that is in `full`. */
  readonly reason?: string;
}

/**
 * What a chat was started with when it is to build a project from nothing
 * (the new-repository page's "Start with an agent"): what to build, and what
 * every thread it starts is given. The worker's `chat/bootstrap.ts` checks
 * it on the way in; contract `ChatBootstrap` is its shape on the wire.
 */
export interface GitChatBootstrapHosting {
  readonly enabled: true;
  readonly runtime: "auto" | "static" | "worker" | "hybrid";
  readonly database: boolean;
  readonly hyperdrive: boolean;
  readonly previewProtection: "auto" | "public" | "repo_members" | "password";
}

export interface GitChatBootstrap {
  /** What to build, in the person's words. */
  readonly brief: string;
  /** The language or stack the person asked for. Null leaves it to the chat. */
  readonly stack: string | null;
  /** The licence the repository was started with, an SPDX id. */
  readonly license: string | null;
  /** Deploy target ids (contract `DEPLOY_TARGETS`). */
  readonly targets: readonly string[];
  /** Present when "Host on Ombud (one-click deploy & branch previews)" was enabled. */
  readonly hosting?: GitChatBootstrapHosting;
  /** The T3 Code environment its threads run on. Null when none was chosen. */
  readonly t3EnvironmentId: string | null;
  /** The model its threads run, as `t3.listModels` names it. */
  readonly t3Model: {
    readonly providerId: string;
    readonly model: string;
    readonly reasoning?: { readonly optionId: string; readonly level: string };
  } | null;
}

export const gitChats = pgTable(
  "git_chats",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** The branch the chat reads by default, as the person picked it. */
    ref: text("ref").notNull(),
    status: text("status").$type<GitChatStatus>().notNull().default("idle"),
    /** When the running turn took the lease. A lease this old is taken to be dead. */
    runningSince: timestamp("running_since"),
    pendingAction: jsonb("pending_action").$type<GitChatPendingAction>(),
    autonomy: text("autonomy").$type<GitChatAutonomy>().notNull().default("ask"),
    /**
     * Why the chat was put back to `ask` by one of its limits, until the
     * person sets the mode again.
     */
    autonomyNote: text("autonomy_note"),
    /**
     * When the chat is owed a turn the forge starts by itself, for the events
     * queued for it (`git_chat_events`). Null when it is owed none: nothing
     * is queued, or what is queued waits for the person's next turn.
     */
    wakeAt: timestamp("wake_at"),
    /** The model and effort of the person's last turn, which a turn the forge starts answers with. */
    model: text("model"),
    effort: text("effort"),
    /** Set on a chat that builds a project from a description; null on every other. */
    bootstrap: jsonb("bootstrap").$type<GitChatBootstrap>(),
    /** The commit the chat's container was filled from, while it has one. */
    sandboxCommit: text("sandbox_commit"),
    sandboxStartedAt: timestamp("sandbox_started_at"),
    /** Every container the chat has had, for the per-person daily limit. */
    sandboxStarts: integer("sandbox_starts").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    /** As billed, in millionths of a dollar. */
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    userRepositoryIdx: index("git_chats_user_repository_idx").on(
      t.userId,
      t.repositoryId,
      t.updatedAt,
    ),
    sandboxIdx: index("git_chats_sandbox_idx").on(t.userId, t.sandboxStartedAt),
    // The sweep: the chats owed a turn.
    wakeIdx: index("git_chats_wake_idx").on(t.wakeAt),
  }),
);

/**
 * What the forge reported to the chat with a message, as the page draws it:
 * the events themselves, which of the message's content blocks says them to
 * the model, and whether they started the turn (`woke`) or went with one the
 * person started.
 */
export interface GitChatMessageEvents {
  readonly woke: boolean;
  /** The index, in `content`, of the text block made from `events`. */
  readonly block: number;
  readonly events: readonly GitChatReportedEvent[];
}

/** What happened to a page. */
export type GitChatEventKind =
  | "version_pushed"
  | "checks_finished"
  | "review_done"
  | "deploy_steps_added"
  | "ready_for_review"
  | "merged"
  | "closed";

/** What an event says beyond its kind. Numbers and flags only: nothing a person wrote. */
export interface GitChatEventDetail {
  /** `version_pushed`: the version's number. */
  readonly version?: number;
  /** `checks_finished`: whether every check passed, and how many failed or did not finish. */
  readonly passed?: boolean;
  readonly failed?: number;
  readonly errored?: number;
  /** `review_done`: the page's open findings. */
  readonly mustFix?: number;
  readonly shouldFix?: number;
  readonly notes?: number;
  /** `deploy_steps_added`: total and completed before-merging steps on the page. */
  readonly deployStepsTotal?: number;
  readonly deployStepsDone?: number;
}

/** An event as a message keeps it: with the page as it was named when the chat was told. */
export interface GitChatReportedEvent extends GitChatEventDetail {
  readonly kind: GitChatEventKind;
  readonly at: string;
  readonly page: {
    /** `owner/name`. */
    readonly repository: string;
    readonly key: string;
    readonly number: number;
    /** For the person only: the model is never shown a title. */
    readonly title: string;
  };
}

export const gitChatMessages = pgTable(
  "git_chat_messages",
  {
    chatId: text("chat_id")
      .notNull()
      .references(() => gitChats.id, { onDelete: "cascade" }),
    /** 1, 2, 3...: the conversation's order. */
    seq: integer("seq").notNull(),
    role: text("role").$type<GitChatRole>().notNull(),
    /** The message's content blocks, as sent to the model. */
    content: jsonb("content").$type<unknown[]>().notNull(),
    /**
     * The ids of the tool results in this message whose calls ran with nobody
     * asked (the chat was in `full`). Kept beside the content, never in it:
     * the content is what the model is sent.
     */
    autoRan: jsonb("auto_ran").$type<string[]>(),
    /** Set on a message that carries the forge's events to the model. */
    forgeEvents: jsonb("forge_events").$type<GitChatMessageEvents>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.chatId, t.seq] }),
  }),
);

/**
 * The branch pages a chat watches: the ones it opened (`start_work`) or
 * handed to an agent (`set_branch_agent`). What happens to a page here is
 * queued for the chat.
 */
export const gitChatPages = pgTable(
  "git_chat_pages",
  {
    chatId: text("chat_id")
      .notNull()
      .references(() => gitChats.id, { onDelete: "cascade" }),
    pullRequestId: text("pull_request_id")
      .notNull()
      .references(() => gitPullRequests.issueId, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.chatId, t.pullRequestId] }),
    // An event on a page: the chats that watch it.
    pullRequestIdx: index("git_chat_pages_pull_request_idx").on(t.pullRequestId),
  }),
);

/**
 * Something that happened to a page a chat watches, waiting to be told to
 * the chat (`delivered_at` null) or told (`git/chat-events.ts`). A row is
 * kept after it is told: `dedupe_key` is what stops a second delivery of
 * the same push, status or run from telling the chat twice.
 */
export const gitChatEvents = pgTable(
  "git_chat_events",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => gitChats.id, { onDelete: "cascade" }),
    pullRequestId: text("pull_request_id")
      .notNull()
      .references(() => gitPullRequests.issueId, { onDelete: "cascade" }),
    kind: text("kind").$type<GitChatEventKind>().notNull(),
    detail: jsonb("detail").$type<GitChatEventDetail>().notNull().default({}),
    /** What happened, once: the page, the kind and what tells two of a kind apart. */
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    /** When a turn of the chat was told it. */
    deliveredAt: timestamp("delivered_at"),
  },
  (t) => ({
    onceIdx: uniqueIndex("git_chat_events_once_idx").on(t.chatId, t.dedupeKey),
    // A turn: what waits for this chat.
    waitingIdx: index("git_chat_events_waiting_idx").on(t.chatId, t.deliveredAt),
  }),
);
