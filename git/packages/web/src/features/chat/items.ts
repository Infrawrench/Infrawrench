/**
 * The conversation as the page draws it: the chat's stored items, then what
 * a turn streams on top of them until the chat is read again. Pure, and
 * tested.
 */
import type {
  ChatItem,
  ChatToolState,
  ChatTurnEvent,
  ChatTurnRequest,
} from "@infrawrench/git-contract";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/**
 * A tool call; `running` is one the turn being read has started and not
 * finished. `output` is what it printed while the turn streamed (a
 * command's output), its end only; a chat read from the server has none.
 */
export type ToolView = Omit<ToolItem, "state"> & {
  readonly state: ChatToolState | "running";
  readonly output?: string;
};

/** The most of a call's live output the page keeps: the end of it. */
export const LIVE_OUTPUT_CHARS = 64_000;

export type ViewItem = Exclude<ChatItem, ToolItem> | ToolView;

const isTool = (item: ViewItem): item is ToolView => item.kind === "tool";

const updateTool = (
  items: ReadonlyArray<ViewItem>,
  id: string,
  change: (tool: ToolView) => ToolView,
): ViewItem[] | null => {
  const index = items.findIndex((item) => isTool(item) && item.id === id);
  if (index === -1) return null;
  const next = [...items];
  next[index] = change(items[index] as ToolView);
  return next;
};

/** What the page shows the moment a turn is sent, before the server says anything. */
export function itemsForRequest(
  stored: ReadonlyArray<ViewItem>,
  request: ChatTurnRequest,
): ViewItem[] {
  if ("message" in request) return [...stored, { kind: "user", text: request.message }];
  if ("approve" in request) {
    return (
      updateTool(stored, request.approve, (tool) => ({ ...tool, state: "running" })) ?? [...stored]
    );
  }
  return (
    updateTool(stored, request.decline, (tool) => ({ ...tool, state: "declined" })) ?? [...stored]
  );
}

/** The items after one event of a turn. Events that do not change the items answer them as they were. */
export function applyEvent(items: ReadonlyArray<ViewItem>, event: ChatTurnEvent): ViewItem[] {
  switch (event.type) {
    case "text": {
      const last = items.at(-1);
      if (last?.kind === "assistant") {
        return [...items.slice(0, -1), { kind: "assistant", text: last.text + event.delta }];
      }
      return [...items, { kind: "assistant", text: event.delta }];
    }
    case "tool": {
      const started: ToolView = {
        kind: "tool",
        id: event.id,
        name: event.name,
        title: event.title,
        input: event.input,
        acts: event.acts,
        auto: event.auto === true,
        reason: null,
        state: "running",
        summary: null,
      };
      return updateTool(items, event.id, () => started) ?? [...items, started];
    }
    case "tool_output":
      return (
        updateTool(items, event.id, (tool) => ({
          ...tool,
          output: ((tool.output ?? "") + event.chunk).slice(-LIVE_OUTPUT_CHARS),
        })) ?? [...items]
      );
    case "tool_result":
      return (
        updateTool(items, event.id, (tool) => ({
          ...tool,
          state: event.state,
          summary: event.summary,
        })) ?? [...items]
      );
    case "approval": {
      const waiting: ToolView = {
        kind: "tool",
        id: event.id,
        name: event.name,
        title: event.title,
        input: event.input,
        acts: true,
        auto: false,
        reason: event.reason ?? null,
        state: "pending",
        summary: null,
      };
      return updateTool(items, event.id, () => waiting) ?? [...items, waiting];
    }
    case "events":
      // What waited for the chat goes with the turn the person sent.
      return [...items, { kind: "events", events: [...event.events], woke: false }];
    default:
      return [...items];
  }
}

/**
 * The conversation of a chat whose turn runs where this page cannot hear it
 * (the forge started it, or another window sent it), as the chat was last
 * read: the calls at its end that have no answer yet are the ones running,
 * not ones "not run yet".
 */
export function followedItems(items: ReadonlyArray<ViewItem>): ViewItem[] {
  const next = [...items];
  for (let index = next.length - 1; index >= 0; index--) {
    const item = next[index]!;
    if (!isTool(item) || item.state !== "queued") break;
    next[index] = { ...item, state: "running" };
  }
  return next;
}

/** Whether the turn being answered is one the forge started, for what happened to a page. */
export function wokenByForge(items: ReadonlyArray<ViewItem>): boolean {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "events") return item.woke;
    if (item.kind === "user") return false;
  }
  return false;
}

/**
 * The call the chat waits on the person for. The server marks it: of an
 * answer's calls that each need the person, only the one it will take an
 * answer to is `pending`, and those after it are `queued` until it is their
 * turn. Naming any other call is refused, so nothing is guessed here.
 */
export function pendingApproval(items: ReadonlyArray<ViewItem>): ToolView | null {
  return (
    items.find((item): item is ToolView => isTool(item) && item.state === "pending" && item.acts) ??
    null
  );
}

/** A tool's input for reading: indented when it is JSON, as it came otherwise. */
export function prettyInput(input: string): string {
  try {
    return JSON.stringify(JSON.parse(input), null, 2);
  } catch {
    return input;
  }
}

/** The command a call ran, when it ran one. */
export function commandOf(tool: Pick<ToolView, "input">): string | null {
  try {
    const value = JSON.parse(tool.input) as unknown;
    if (value !== null && typeof value === "object" && "command" in value) {
      const command = (value as { command?: unknown }).command;
      return typeof command === "string" ? command : null;
    }
  } catch {
    // Cut off: a long input is shortened, and is not JSON any more.
  }
  return null;
}

// Colour and cursor codes: ESC [ ... letter, and ESC ] ... BEL (titles).
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/**
 * Terminal output as plain lines: colour codes dropped, and a line a
 * progress bar redrew with carriage returns shown as it was drawn last.
 */
export function terminalText(output: string): string {
  return output
    .replace(ESCAPES, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const drawn = line.split("\r").filter((each) => each !== "");
      return drawn.at(-1) ?? "";
    })
    .join("\n");
}

/** The last `count` lines of some output that are not blank. */
export function lastLines(output: string, count: number): string[] {
  const lines = output.split("\n");
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  return lines.slice(-count);
}

/** `9s`, `2m 05s`: how long a call has run. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** `$0.04`, from millionths of a dollar; under a cent shows as `<$0.01`. */
export function formatCost(costMicros: number): string {
  const dollars = costMicros / 1e6;
  if (dollars > 0 && dollars < 0.01) return "<$0.01";
  return `$${dollars.toFixed(2)}`;
}
