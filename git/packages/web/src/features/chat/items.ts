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

/** A tool call; `running` is one the turn being read has started and not finished. */
export type ToolView = Omit<ToolItem, "state"> & { readonly state: ChatToolState | "running" };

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
        state: "running",
        summary: null,
      };
      return updateTool(items, event.id, () => started) ?? [...items, started];
    }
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
        state: "pending",
        summary: null,
      };
      return updateTool(items, event.id, () => waiting) ?? [...items, waiting];
    }
    default:
      return [...items];
  }
}

/** The call the chat waits on the person for: the last pending one that changes something. */
export function pendingApproval(items: ReadonlyArray<ViewItem>): ToolView | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (isTool(item) && item.state === "pending" && item.acts) return item;
  }
  return null;
}

/** A tool's input for reading: indented when it is JSON, as it came otherwise. */
export function prettyInput(input: string): string {
  try {
    return JSON.stringify(JSON.parse(input), null, 2);
  } catch {
    return input;
  }
}

/** `$0.04`, from millionths of a dollar; under a cent shows as `<$0.01`. */
export function formatCost(costMicros: number): string {
  const dollars = costMicros / 1e6;
  if (dollars > 0 && dollars < 0.01) return "<$0.01";
  return `$${dollars.toFixed(2)}`;
}
