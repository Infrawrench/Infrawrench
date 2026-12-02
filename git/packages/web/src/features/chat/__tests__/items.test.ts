// @vitest-environment node
import type { ChatTurnEvent } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import {
  applyEvent,
  formatCost,
  itemsForRequest,
  pendingApproval,
  prettyInput,
  type ViewItem,
} from "../items";

const run = (items: ReadonlyArray<ViewItem>, events: ReadonlyArray<ChatTurnEvent>) =>
  events.reduce<ViewItem[]>((acc, event) => applyEvent(acc, event), [...items]);

const pending: ViewItem = {
  kind: "tool",
  id: "toolu_9",
  name: "start_work",
  title: "Start a branch",
  input: '{"branch":"a"}',
  state: "pending",
  summary: null,
  acts: true,
};

describe("a turn's items", () => {
  it("adds the message, joins streamed text, and follows a tool call to its result", () => {
    const items = run(itemsForRequest([], { message: "Hi" }), [
      { type: "text", delta: "Look" },
      { type: "text", delta: "ing." },
      { type: "tool", id: "t1", name: "read_file", title: "Read", input: "{}", acts: false },
      { type: "text", delta: "Found it." },
      { type: "tool_result", id: "t1", state: "ok", summary: "line 1" },
      { type: "container", running: true },
      { type: "done", status: "idle", costMicros: 5 },
    ]);
    expect(items).toEqual([
      { kind: "user", text: "Hi" },
      { kind: "assistant", text: "Looking." },
      {
        kind: "tool",
        id: "t1",
        name: "read_file",
        title: "Read",
        input: "{}",
        acts: false,
        state: "ok",
        summary: "line 1",
      },
      { kind: "assistant", text: "Found it." },
    ]);
  });

  it("shows a call waiting for approval, and the same call running once approved", () => {
    const waiting = run(
      [],
      [
        {
          type: "approval",
          id: "toolu_9",
          name: "start_work",
          title: "Start a branch",
          input: "{}",
        },
      ],
    );
    expect(pendingApproval(waiting)).toMatchObject({ id: "toolu_9", state: "pending", acts: true });

    const approved = itemsForRequest([pending], { approve: "toolu_9" });
    expect(approved).toEqual([{ ...pending, state: "running" }]);
    expect(pendingApproval(approved)).toBeNull();
    // The server says the call started again: still one row.
    const started = run(approved, [
      {
        type: "tool",
        id: "toolu_9",
        name: "start_work",
        title: "Start a branch",
        input: "{}",
        acts: true,
      },
      { type: "tool_result", id: "toolu_9", state: "ok", summary: "Opened" },
    ]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ state: "ok", summary: "Opened" });
  });

  it("marks a declined call at once", () => {
    expect(itemsForRequest([pending], { decline: "toolu_9", reason: "No" })).toEqual([
      { ...pending, state: "declined" },
    ]);
  });

  it("does not offer a read-only call for approval", () => {
    expect(pendingApproval([{ ...pending, acts: false }])).toBeNull();
  });
});

describe("formatting", () => {
  it("indents JSON input and leaves anything else as it came", () => {
    expect(prettyInput('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyInput('{"a":1, ...')).toBe('{"a":1, ...');
  });

  it("writes a cost in dollars", () => {
    expect(formatCost(0)).toBe("$0.00");
    expect(formatCost(4_000)).toBe("<$0.01");
    expect(formatCost(41_200)).toBe("$0.04");
    expect(formatCost(12_345_678)).toBe("$12.35");
  });
});
