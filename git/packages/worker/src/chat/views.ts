/**
 * A chat as the person sees it: the stored conversation turned into
 * `ChatItem`s. The model's thinking stays out, and a tool call is shown by
 * what it was asked and the first lines of what it answered, never the whole
 * answer (a file it read, a command's output). What the forge told the chat
 * about its pages is a row of its own (`events`), never the person speaking:
 * the text the model read is left out and the events it was made from shown.
 */
import type { Chat, ChatItem, ChatSummary } from "@infrawrench/git-contract";
import type {
  GitChatMessageEvents,
  GitChatPendingAction,
} from "@infrawrench/server-core/db/schema";
import { DECLINED, NOT_RUN } from "./agent";
import type { ChatRow } from "./store";
import { APPROVAL_INPUT_CHARS, chatTools, describeInput } from "./tools";

const TOOL_INFO = new Map(chatTools(true).map((tool) => [tool.name, tool]));

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text"
          ? String((block as { text?: unknown }).text ?? "")
          : "",
      )
      .join("\n");
  }
  return "";
};

const summaryOf = (text: string): string => {
  const lines = text.split("\n").slice(0, 6).join("\n");
  return lines.length > 400 ? `${lines.slice(0, 399)}…` : lines;
};

/** A tool's own summary of a good answer where it has one (a command's is its end). */
const summaryFor = (name: string, state: string, text: string): string => {
  const summarize = state === "ok" ? TOOL_INFO.get(name)?.summarize : undefined;
  return summarize ? summarize(text) : summaryOf(text);
};

type Block = { readonly type?: unknown } & Record<string, unknown>;

/** A stored message, as much of it as the page is made from. */
export interface ViewedMessage {
  readonly role: string;
  readonly content: unknown[];
  /** The ids of this message's tool results whose calls ran with nobody asked. */
  readonly autoRan?: readonly string[] | null;
  /** Set on the message that told the chat what happened to its pages. */
  readonly forgeEvents?: GitChatMessageEvents | null;
}

/**
 * `pending` is the chat's stored call and what ran before it; `waiting` says
 * the chat waits on the person for it (it is `awaiting_approval`). Only that
 * call is `pending`: the page offers it for approval and the turn takes an
 * answer to no other, so the two cannot disagree on which call is asked
 * about. Every other call without a result is `queued`.
 */
export const chatItems = (
  messages: readonly ViewedMessage[],
  pending: GitChatPendingAction | null,
  waiting: boolean = pending !== null,
): ChatItem[] => {
  const items: ChatItem[] = [];
  const tools = new Map<string, number>();
  // The calls that ran with nobody asked: stored beside their results.
  const auto = new Set<string>(pending?.auto ?? []);
  for (const message of messages) for (const id of message.autoRan ?? []) auto.add(id);
  for (const message of messages) {
    for (const [index, raw] of message.content.entries()) {
      const block = raw as Block;
      if (message.forgeEvents && index === message.forgeEvents.block) {
        // The block code wrote for the model: shown as the events it says.
        items.push({
          kind: "events",
          events: [...message.forgeEvents.events],
          woke: message.forgeEvents.woke,
        });
      } else if (block.type === "text") {
        const text = String(block["text"] ?? "");
        if (text.trim() === "") continue;
        const last = items[items.length - 1];
        if (message.role === "assistant" && last?.kind === "assistant") {
          items[items.length - 1] = { kind: "assistant", text: `${last.text}\n\n${text}` };
        } else {
          items.push({ kind: message.role === "user" ? "user" : "assistant", text });
        }
      } else if (block.type === "tool_use" && message.role === "assistant") {
        const name = String(block["name"] ?? "");
        const info = TOOL_INFO.get(name);
        tools.set(String(block["id"]), items.length);
        items.push({
          kind: "tool",
          id: String(block["id"]),
          name,
          title: info?.title ?? name,
          input: describeInput(block["input"]),
          state: "queued",
          summary: null,
          acts: info?.acts ?? false,
          auto: auto.has(String(block["id"])),
          reason: null,
        });
      } else if (block.type === "tool_result" && message.role === "user") {
        const at = tools.get(String(block["tool_use_id"]));
        const item = at === undefined ? undefined : items[at];
        if (item?.kind !== "tool") continue;
        const text = textOf(block["content"]);
        const declined = text.startsWith(DECLINED) || text.startsWith(NOT_RUN);
        const state = declined ? "declined" : block["is_error"] === true ? "error" : "ok";
        items[at!] = { ...item, state, summary: summaryFor(item.name, state, text) };
      }
    }
  }
  // Calls that ran while the chat waits on one are in `pending.done`, not yet stored.
  for (const raw of pending?.done ?? []) {
    const block = raw as Block;
    const at = tools.get(String(block["tool_use_id"]));
    const item = at === undefined ? undefined : items[at];
    if (item?.kind !== "tool") continue;
    const state = block["is_error"] === true ? "error" : "ok";
    items[at!] = {
      ...item,
      state,
      summary: summaryFor(item.name, state, textOf(block["content"])),
    };
  }
  const asked = waiting && pending ? tools.get(pending.toolUseId) : undefined;
  const item = asked === undefined ? undefined : items[asked];
  if (item?.kind === "tool" && item.state === "queued") {
    // The input that runs on approval, and enough of it to decide on.
    items[asked!] = {
      ...item,
      state: "pending",
      input: describeInput(pending!.input, APPROVAL_INPUT_CHARS),
      reason: pending!.reason ?? null,
    };
  }
  return items;
};

export const chatSummary = (row: ChatRow, containerLive: boolean): ChatSummary => ({
  id: row.id,
  title: row.title,
  ref: row.ref,
  status: row.status,
  container: containerLive,
  autonomy: row.autonomy,
  autonomyNote: row.autonomyNote,
  costMicros: row.costMicros,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  wakeAt: row.wakeAt?.toISOString() ?? null,
});

/** `watching` is how many open pages the chat watches (`events.ts` `watchedOpenPages`). */
export const chatView = (
  row: ChatRow,
  containerLive: boolean,
  messages: readonly ViewedMessage[],
  watching: number,
): Chat => ({
  ...chatSummary(row, containerLive),
  watching,
  items: chatItems(messages, row.pendingAction ?? null, row.status === "awaiting_approval"),
});

/** A chat's title from the first thing said in it. */
export const titleFrom = (text: string): string => {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  if (line === "") return "New chat";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};
