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
} from "drizzle-orm/pg-core";

import { users } from "./core-schema.js";
import { gitRepositories } from "./git-schema.js";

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
  }),
);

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
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.chatId, t.seq] }),
  }),
);
