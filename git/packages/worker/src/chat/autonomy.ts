/**
 * A chat in autonomous mode (`git_chats.autonomy = 'full'`): a tool that
 * changes the forge runs when the model calls it, with nobody asked first.
 * The person picks the mode per chat and can take it back at any time; `ask`
 * is what a chat starts in.
 *
 * What bounds it, all decided here and on the server:
 *
 * - **Its own repository.** A call that names another repository, or a
 *   fork's branch, waits for the person as in `ask`. A call that runs by
 *   itself is also given an API that refuses a write outside the chat's
 *   repository (`confine`), so a tool cannot reach elsewhere whatever its
 *   input said.
 * - **Some tools always ask** (`ChatTool.asksAlways`): deleting a branch,
 *   merging past blocking findings, dismissing a finding or a review.
 * - **Two limits put the chat back to `ask`**, saying why: what the chat has
 *   cost (`autonomousBudgetMicros`), and how many branch pages it has an
 *   agent at work on at once (`autonomousAgentPages`). The call that met the
 *   limit waits for the person.
 * - **The person's own access.** A call runs through the same API as the
 *   person (`acting-api.ts`); autonomy changes who is asked, never what may
 *   be done.
 *
 * The mode is read again for every call, so switching a chat to `ask` stops
 * a turn that is running at its next change.
 */
import type { GitChatAutonomy, GitChatToolCall } from "@infrawrench/server-core/db/schema";
import { type ApiCall, ToolFailure } from "../mcp/api";
import { repositoryPath } from "../mcp/tools";
import type { ChatLimits } from "./policy";
import type { ChatTool, ChatToolContext } from "./tools";

export type AutonomyDecision =
  | { readonly run: true }
  /** The call waits for the person. `reason` says why, in a chat that is autonomous. */
  | { readonly run: false; readonly reason: string | null };

/** A conversation's messages, as stored or as the turn holds them. */
export type Conversation = ReadonlyArray<{ readonly role: string; readonly content: unknown }>;

export interface Autonomy {
  /** The chat's mode when the turn began: what the model is told of its tools. */
  readonly atStart: GitChatAutonomy;
  /** Whether a call that acts runs now, with nobody asked. */
  decide(
    tool: ChatTool,
    call: GitChatToolCall,
    state: {
      /** What the chat has cost, this turn included. */
      readonly spentMicros: number;
      /** The conversation so far, with the results of the answer being worked through. */
      conversation(): Conversation;
    },
  ): Promise<AutonomyDecision>;
  /** The context a call that runs by itself gets: it writes to the chat's repository only. */
  confine(cx: ChatToolContext): ChatToolContext;
}

export const ASKS_ALWAYS_REASON = "Autonomous mode never does this without you";
export const OTHER_REPOSITORY_REASON =
  "It names another repository, and autonomous mode acts on this one only";
export const OUTSIDE_REPOSITORY =
  "Not run: in autonomous mode this chat changes its own repository only.";

const dollars = (micros: number): string => {
  const value = micros / 1e6;
  return `$${Number.isInteger(value) ? value : value.toFixed(2)}`;
};

export const budgetReached = (limits: ChatLimits): string =>
  `Autonomous mode is off: this chat has cost ${dollars(limits.autonomousBudgetMicros)}, the most it may before it asks. It asks before each change from here.`;

export const agentPagesReached = (limits: ChatLimits, branches: readonly string[]): string =>
  `Autonomous mode is off: this chat has an agent at work on ${branches.length} open branch pages (${branches.join(", ")}), and ${limits.autonomousAgentPages} is the most it may have at once. It asks before each change from here.`;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * A branch of the chat's own repository as its page's `headRef` has it, from
 * a tool's `branch`: `refs/heads/` and an earlier page's `~2` come off. Null
 * for a fork's branch (`owner/name:branch`), which is another repository's.
 */
export const ownBranch = (value: unknown): string | null => {
  if (typeof value !== "string" || value === "") return null;
  const short = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
  if (short.includes(":")) return null;
  return short.replace(/~\d+$/, "");
};

/**
 * The branches a conversation's own calls put an agent on: each call to a
 * tool that starts one (`names`) that went well. The branch is the one its
 * answer names (start_work makes a name up when it is given none), or else
 * the one it was asked for.
 */
export const agentBranches = (
  conversation: Conversation,
  names: ReadonlySet<string>,
): readonly string[] => {
  const asked = new Map<string, unknown>();
  const branches = new Set<string>();
  for (const message of conversation) {
    if (!Array.isArray(message.content)) continue;
    for (const raw of message.content) {
      const block = record(raw);
      if (block["type"] === "tool_use" && names.has(String(block["name"]))) {
        asked.set(String(block["id"]), record(block["input"])["branch"]);
      } else if (block["type"] === "tool_result" && block["is_error"] !== true) {
        const id = String(block["tool_use_id"]);
        if (!asked.has(id)) continue;
        let answered: unknown;
        try {
          answered = record(JSON.parse(String(block["content"])))["branch"];
        } catch {
          // Not JSON (cut off, or a tool that answers in words): the input says it.
        }
        const branch = ownBranch(answered) ?? ownBranch(asked.get(id));
        if (branch !== null) branches.add(branch);
      }
    }
  }
  return [...branches];
};

/** Whether a call's input names a repository other than `own` (an API path, lower case), or a fork's branch. */
const namesAnother = (
  input: Readonly<Record<string, unknown>>,
  own: string,
  origin: string,
): boolean => {
  for (const [key, value] of Object.entries(input)) {
    if (key === "repository" || key.endsWith("_repository")) {
      if (value === undefined || value === null) continue;
      try {
        if (repositoryPath(value, origin).toLowerCase() !== own) return true;
      } catch {
        // Not a repository's name at all: the person can look at it.
        return true;
      }
    }
  }
  return typeof input["branch"] === "string" && ownBranch(input["branch"]) === null;
};

/** `api`, refusing every write that is not under `own` (an API path, lower case). */
const ownRepositoryOnly =
  (api: ApiCall, own: string, origin: string): ApiCall =>
  async (method, path, options) => {
    if (method !== "GET") {
      const at = new URL(path, origin).pathname.toLowerCase();
      if (at !== own && !at.startsWith(`${own}/`)) throw new ToolFailure(OUTSIDE_REPOSITORY);
    }
    return api(method, path, options);
  };

export const chatAutonomy = (cx: {
  readonly limits: ChatLimits;
  readonly repository: { readonly owner: string; readonly name: string };
  /** The site's origin, as the tools read a repository's address. */
  readonly origin: string;
  readonly tools: readonly ChatTool[];
  readonly atStart: GitChatAutonomy;
  /** The chat's mode now. */
  mode(): Promise<GitChatAutonomy>;
  /** Which of these branches of the repository have an open page with an agent. */
  agentPages(branches: readonly string[]): Promise<readonly string[]>;
  /** Puts the chat back to `ask`, keeping why and telling the person. */
  drop(reason: string): Promise<void>;
}): Autonomy => {
  const own = repositoryPath(
    `${cx.repository.owner}/${cx.repository.name}`,
    cx.origin,
  ).toLowerCase();
  const starters = new Set(cx.tools.filter((tool) => tool.startsAgent).map((tool) => tool.name));
  const stop = async (reason: string): Promise<AutonomyDecision> => {
    await cx.drop(reason);
    return { run: false, reason };
  };
  return {
    atStart: cx.atStart,
    async decide(tool, call, state) {
      if ((await cx.mode()) !== "full") return { run: false, reason: null };
      if (state.spentMicros >= cx.limits.autonomousBudgetMicros) {
        return stop(budgetReached(cx.limits));
      }
      if (tool.asksAlways) return { run: false, reason: ASKS_ALWAYS_REASON };
      if (namesAnother(call.input, own, cx.origin)) {
        return { run: false, reason: OTHER_REPOSITORY_REASON };
      }
      if (tool.startsAgent) {
        const open = await cx.agentPages(agentBranches(state.conversation(), starters));
        // Handing a page that already has one to another agent adds none.
        const target = ownBranch(call.input["branch"]);
        const others = open.filter((branch) => branch !== target);
        if (others.length >= cx.limits.autonomousAgentPages) {
          return stop(agentPagesReached(cx.limits, others));
        }
      }
      return { run: true };
    },
    confine: (context) => ({ ...context, api: ownRepositoryOnly(context.api, own, cx.origin) }),
  };
};
