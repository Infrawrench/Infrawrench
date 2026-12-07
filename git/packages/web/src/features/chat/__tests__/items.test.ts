// @vitest-environment node
import type { ChatEvent, ChatTurnEvent } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import {
  LIVE_OUTPUT_CHARS,
  applyEvent,
  commandOf,
  followedItems,
  formatCost,
  formatElapsed,
  lastLines,
  terminalText,
  itemsForRequest,
  pendingApproval,
  prettyInput,
  type ViewItem,
  wokenByForge,
} from "../items";
import { FOLLOW_OWED_MS, FOLLOW_RUNNING_MS, FOLLOW_WATCHING_MS, followEvery } from "../live";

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
  auto: false,
  reason: null,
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
        auto: false,
        reason: null,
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

  it("marks a call an autonomous chat ran by itself, and says why another still waits", () => {
    const items = run(
      [],
      [
        {
          type: "tool",
          id: "t1",
          name: "merge_branch",
          title: "Merge a branch",
          input: "{}",
          acts: true,
          auto: true,
        },
        { type: "tool_result", id: "t1", state: "ok", summary: "Merged" },
        {
          type: "approval",
          id: "t2",
          name: "delete_branch",
          title: "Delete a page's branch",
          input: "{}",
          reason: "Autonomous mode never does this without you",
        },
        // The mode changing is not an item.
        { type: "autonomy", autonomy: "ask", reason: "It reached its limit" },
      ],
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: "t1", state: "ok", auto: true, reason: null });
    // It ran: there is nothing to approve about it.
    expect(pendingApproval(items)).toMatchObject({
      id: "t2",
      auto: false,
      reason: "Autonomous mode never does this without you",
    });
  });

  it("marks a declined call at once", () => {
    expect(itemsForRequest([pending], { decline: "toolu_9", reason: "No" })).toEqual([
      { ...pending, state: "declined" },
    ]);
  });

  it("does not offer a read-only call for approval", () => {
    expect(pendingApproval([{ ...pending, acts: false }])).toBeNull();
  });

  it("offers the call the server waits on, not one queued behind it in the same answer", () => {
    const queued = (id: string): ViewItem => ({ ...pending, id, state: "queued" });
    const stored = [pending, queued("toolu_10"), queued("toolu_11")];
    expect(pendingApproval(stored)?.id).toBe("toolu_9");

    // Approved: it runs, and the server asks about the next one. The last stays queued.
    const next = run(itemsForRequest(stored, { approve: "toolu_9" }), [
      {
        type: "tool",
        id: "toolu_9",
        name: "start_work",
        title: "Start a branch",
        input: "{}",
        acts: true,
      },
      { type: "tool_result", id: "toolu_9", state: "ok", summary: "Opened" },
      {
        type: "approval",
        id: "toolu_10",
        name: "start_work",
        title: "Start a branch",
        input: "{}",
      },
    ]);
    expect(next.map((item) => (item.kind === "tool" ? item.state : null))).toEqual([
      "ok",
      "pending",
      "queued",
    ]);
    expect(pendingApproval(next)?.id).toBe("toolu_10");

    // Declined: the server says the queued ones do not run either, so nothing is offered.
    const declined = run(itemsForRequest(stored, { decline: "toolu_9" }), [
      { type: "tool_result", id: "toolu_9", state: "declined", summary: "Declined" },
      { type: "tool_result", id: "toolu_10", state: "declined", summary: "Not run" },
      { type: "tool_result", id: "toolu_11", state: "declined", summary: "Not run" },
    ]);
    expect(pendingApproval(declined)).toBeNull();
  });
});

describe("a command's live output", () => {
  const started: ChatTurnEvent = {
    type: "tool",
    id: "t1",
    name: "run_command",
    title: "Run a command",
    input: '{"command":"pnpm i","timeout_seconds":300}',
    acts: false,
  };

  it("grows as the command prints, and stays when it ends", () => {
    const items = run(
      [],
      [
        started,
        { type: "tool_output", id: "t1", chunk: "Progress: resolved 1\n" },
        { type: "tool_output", id: "t1", chunk: "Done\n" },
        { type: "tool_result", id: "t1", state: "ok", summary: "exit code 0\nDone" },
      ],
    );
    expect(items[0]).toMatchObject({
      state: "ok",
      output: "Progress: resolved 1\nDone\n",
      summary: "exit code 0\nDone",
    });
  });

  it("keeps only the end of a long output", () => {
    const items = run(
      [],
      [
        started,
        { type: "tool_output", id: "t1", chunk: "a".repeat(LIVE_OUTPUT_CHARS) },
        { type: "tool_output", id: "t1", chunk: "end" },
      ],
    );
    const output = (items[0] as { output: string }).output;
    expect(output).toHaveLength(LIVE_OUTPUT_CHARS);
    expect(output.endsWith("aend")).toBe(true);
  });

  it("ignores output for a call it has not seen", () => {
    expect(run([], [{ type: "tool_output", id: "nope", chunk: "x" }])).toEqual([]);
  });

  it("reads the command out of the call's input", () => {
    expect(commandOf({ input: '{"command":"ls -la"}' })).toBe("ls -la");
    expect(commandOf({ input: '{"path":"a"}' })).toBeNull();
    expect(commandOf({ input: '{"command":"ls…' })).toBeNull();
  });

  it("shows terminal output as plain lines", () => {
    expect(terminalText("\x1b[32mok\x1b[0m\r\nProgress 1\rProgress 2\rProgress 3\n")).toBe(
      "ok\nProgress 3\n",
    );
    expect(lastLines("a\nb\nc\n\n", 2)).toEqual(["b", "c"]);
  });

  it("writes how long a call has run", () => {
    expect(formatElapsed(9_400)).toBe("9s");
    expect(formatElapsed(125_000)).toBe("2m 05s");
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

describe("what the forge told the chat", () => {
  const pushed: ChatEvent = {
    kind: "version_pushed",
    at: "2026-12-07T10:00:00.000Z",
    page: { repository: "acme/infra", key: "feat/retry", number: 12, title: "Retry uploads" },
    version: 3,
  };
  const queued: ViewItem = { ...pending, id: "toolu_q", state: "queued" };

  it("is a row of its own in a turn the person sent, never their words", () => {
    const items = run(itemsForRequest([], { message: "Anything new?" }), [
      { type: "events", events: [pushed] },
      { type: "text", delta: "Yes." },
    ]);
    expect(items).toEqual([
      { kind: "user", text: "Anything new?" },
      { kind: "events", events: [pushed], woke: false },
      { kind: "assistant", text: "Yes." },
    ]);
  });

  it("knows a turn the forge started from one the person sent", () => {
    const woke: ViewItem = { kind: "events", events: [pushed], woke: true };
    expect(wokenByForge([{ kind: "assistant", text: "Done." }, woke])).toBe(true);
    expect(wokenByForge([woke, { kind: "assistant", text: "Reading it." }, queued])).toBe(true);
    // Events that went with the person's own message are their turn.
    expect(
      wokenByForge([
        { kind: "user", text: "Anything new?" },
        { kind: "events", events: [pushed], woke: false },
      ]),
    ).toBe(false);
    // And so is a message sent after a turn the forge started.
    expect(wokenByForge([woke, { kind: "user", text: "Thanks" }])).toBe(false);
    expect(wokenByForge([])).toBe(false);
  });

  it("shows the calls at the end of a turn followed from afar as running", () => {
    const done: ViewItem = { ...pending, id: "toolu_d", state: "ok", summary: "ok" };
    const followed = followedItems([done, { kind: "assistant", text: "Next." }, queued, queued]);
    expect(followed.map((item) => (item.kind === "tool" ? item.state : item.kind))).toEqual([
      "ok",
      "assistant",
      "running",
      "running",
    ]);
    // A call before the last thing said stays as it was read.
    expect(followedItems([queued, { kind: "assistant", text: "Then." }])[0]).toEqual(queued);
  });

  it("reads a chat again while a turn it did not send may run", () => {
    const idle = { status: "idle", wakeAt: null, watching: 0 } as const;
    expect(followEvery(undefined, false)).toBe(false);
    expect(followEvery(idle, false)).toBe(false);
    expect(followEvery({ ...idle, watching: 2 }, false)).toBe(FOLLOW_WATCHING_MS);
    expect(followEvery({ ...idle, wakeAt: "2026-12-07T10:00:30.000Z" }, false)).toBe(
      FOLLOW_OWED_MS,
    );
    expect(followEvery({ ...idle, status: "running" }, false)).toBe(FOLLOW_RUNNING_MS);
    // What is queued waits for the person's answer: nothing starts by itself.
    expect(
      followEvery(
        { status: "awaiting_approval", wakeAt: "2026-12-07T10:00:30.000Z", watching: 1 },
        false,
      ),
    ).toBe(false);
    // This page streams the turn itself.
    expect(followEvery({ ...idle, status: "running" }, true)).toBe(false);
  });
});
