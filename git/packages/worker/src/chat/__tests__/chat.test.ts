import type Anthropic from "@anthropic-ai/sdk";
import type { ChatTurnEvent } from "@infrawrench/git-contract";
import type { GitChatPendingAction } from "@infrawrench/server-core/db/schema";
import { describe, expect, it, vi } from "vitest";
import type { Principal } from "../../auth/principal";
import type { RepositoryWithOwner } from "../../db/repositories";
import type { Env } from "../../env";
import { routeOf } from "../../http/router";
import {
  DECLINED,
  NOT_RUN,
  type StoredMessage,
  type TurnDeps,
  repairTail,
  runTurn,
} from "../agent";
import {
  CHAT_LIMITS,
  CHAT_NEEDS_ORGANISATION,
  CHAT_NEEDS_SIGN_IN,
  CONTAINER_NEEDS_WRITE,
  chatAvailability,
} from "../policy";
import { parseTurnInput, parseTurnOptions } from "../route";
import { workspacePath } from "../sandbox";
import { COMMAND_SUMMARY_LINES, type ChatTool, TOOL_BROKE, chatTools } from "../tools";
import { chatItems, titleFrom } from "../views";

// ---------------------------------------------------------------------------
// The turn loop
// ---------------------------------------------------------------------------

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const answer = (
  content: Anthropic.ContentBlock[],
  stop: Anthropic.StopReason = "end_turn",
): Anthropic.Message =>
  ({
    id: "m",
    type: "message",
    role: "assistant",
    model: "x",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  }) as unknown as Anthropic.Message;

const text = (value: string) =>
  ({ type: "text", text: value, citations: null }) as Anthropic.ContentBlock;
const call = (id: string, name: string, input: Record<string, unknown> = {}) =>
  ({ type: "tool_use", id, name, input }) as Anthropic.ContentBlock;

const tool = (name: string, acts: boolean, ran: string[]): ChatTool => ({
  name,
  title: name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  acts,
  async run(input) {
    ran.push(`${name}:${JSON.stringify(input)}`);
    return `${name} done`;
  },
});

interface Harness {
  readonly deps: TurnDeps;
  readonly stored: StoredMessage[];
  readonly events: ChatTurnEvent[];
  readonly ran: string[];
  readonly asked: Anthropic.MessageCreateParamsNonStreaming[];
}

const harness = (
  script: Anthropic.Message[],
  options: { history?: StoredMessage[]; pending?: GitChatPendingAction | null } = {},
): Harness => {
  const stored: StoredMessage[] = [];
  const events: ChatTurnEvent[] = [];
  const ran: string[] = [];
  const asked: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const queue = [...script];
  const deps: TurnDeps = {
    model: {
      async stream(params, { onText }) {
        asked.push(structuredClone(params));
        const next = queue.shift();
        if (!next) throw new Error("the script ran out");
        for (const block of next.content) if (block.type === "text") onText(block.text);
        return next;
      },
    },
    modelId: "claude-opus-5-5",
    effort: "medium",
    system: "system",
    tools: [
      tool("read_file", false, ran),
      tool("merge_branch", true, ran),
      tool("list_files", false, ran),
    ],
    toolContext: { limits: CHAT_LIMITS } as never,
    limits: CHAT_LIMITS,
    history: options.history ?? [],
    pending: options.pending ?? null,
    spentMicros: 0,
    append: async (messages) => void stored.push(...messages),
    bill: async () => 7,
    heartbeat: async () => true,
    emit: (event) => void events.push(event),
    signal: new AbortController().signal,
  };
  return { deps, stored, events, ran, asked };
};

describe("runTurn", () => {
  it("answers a message, running the tools that only read", async () => {
    const h = harness([
      answer([text("Looking."), call("t1", "read_file", { path: "a.ts" })], "tool_use"),
      answer([text("It exports one function.")]),
    ]);
    const out = await runTurn({ kind: "message", text: "What is in a.ts?" }, h.deps);
    expect(out).toEqual({ status: "idle", pending: null, costMicros: 14, note: null });
    expect(h.ran).toEqual(['read_file:{"path":"a.ts"}']);
    expect(h.stored.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(
      h.events
        .filter((event) => event.type === "text")
        .map((event) => (event as { delta: string }).delta),
    ).toEqual(["Looking.", "It exports one function."]);
    expect(h.asked[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: "read_file done" }],
    });
  });

  it("tells the model a tool broke and goes on, rather than ending the turn", async () => {
    const h = harness([
      answer([call("t1", "start_container")], "tool_use"),
      answer([text("The container could not start.")]),
    ]);
    const broken: ChatTool = {
      ...tool("start_container", false, h.ran),
      async run() {
        throw new TypeError("a query the database could not take");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const out = await runTurn(
      { kind: "message", text: "Start a container." },
      { ...h.deps, tools: [broken] },
    );
    logged.mockRestore();
    expect(out).toMatchObject({ status: "idle", note: null });
    expect(h.events).toContainEqual({
      type: "tool_result",
      id: "t1",
      state: "error",
      summary: TOOL_BROKE.slice(0, 300),
    });
    expect(h.asked[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: TOOL_BROKE, is_error: true }],
    });
  });

  it("stops at a call that acts, keeping what ran before it and what comes after", async () => {
    const h = harness([
      answer(
        [
          call("t1", "read_file"),
          call("t2", "merge_branch", { branch: "x" }),
          call("t3", "list_files"),
        ],
        "tool_use",
      ),
    ]);
    const out = await runTurn({ kind: "message", text: "Merge it" }, h.deps);
    expect(out.status).toBe("awaiting_approval");
    expect(out.pending?.toolUseId).toBe("t2");
    expect(out.pending?.done).toEqual([
      { type: "tool_result", tool_use_id: "t1", content: "read_file done" },
    ]);
    expect(out.pending?.rest?.map((next) => next.toolUseId)).toEqual(["t3"]);
    expect(h.ran).toEqual(["read_file:{}"]);
    expect(h.events.some((event) => event.type === "approval" && event.id === "t2")).toBe(true);
    // Nothing owes a result yet: the tool results are stored only when the answer is whole.
    expect(h.stored.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("runs the approved call with the input the model gave, then the rest, then goes on", async () => {
    const pending: GitChatPendingAction = {
      toolUseId: "t2",
      name: "merge_branch",
      input: { branch: "x" },
      done: [{ type: "tool_result", tool_use_id: "t1", content: "read_file done" }],
      rest: [{ toolUseId: "t3", name: "list_files", input: {} }],
    };
    const h = harness([answer([text("Merged.")])], { pending });
    const out = await runTurn({ kind: "approve", toolUseId: "t2" }, h.deps);
    expect(out.status).toBe("idle");
    expect(h.ran).toEqual(['merge_branch:{"branch":"x"}', "list_files:{}"]);
    expect(h.stored[0]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "read_file done" },
        { type: "tool_result", tool_use_id: "t2", content: "merge_branch done" },
        { type: "tool_result", tool_use_id: "t3", content: "list_files done" },
      ],
    });
  });

  it("declines: the call and the ones after it do not run, and the model is told why", async () => {
    const pending: GitChatPendingAction = {
      toolUseId: "t2",
      name: "merge_branch",
      input: {},
      done: [],
      rest: [{ toolUseId: "t3", name: "list_files", input: {} }],
    };
    const h = harness([answer([text("Understood.")])], { pending });
    await runTurn({ kind: "decline", toolUseId: "t2", reason: "Not yet" }, h.deps);
    expect(h.ran).toEqual([]);
    expect(h.stored[0]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "t2",
        content: `${DECLINED} Their reason: Not yet`,
        is_error: true,
      },
      { type: "tool_result", tool_use_id: "t3", content: NOT_RUN, is_error: true },
    ]);
  });

  it("tells the page each call a decline leaves unrun, so none is left looking as if it waits", async () => {
    const pending: GitChatPendingAction = {
      toolUseId: "t1",
      name: "merge_branch",
      input: {},
      done: [],
      rest: [
        { toolUseId: "t2", name: "merge_branch", input: {} },
        { toolUseId: "t3", name: "list_files", input: {} },
      ],
    };
    const h = harness([answer([text("Understood.")])], { pending });
    await runTurn({ kind: "decline", toolUseId: "t1", reason: null }, h.deps);
    expect(h.events.filter((event) => event.type === "tool_result")).toEqual([
      { type: "tool_result", id: "t1", state: "declined", summary: DECLINED },
      { type: "tool_result", id: "t2", state: "declined", summary: NOT_RUN },
      { type: "tool_result", id: "t3", state: "declined", summary: NOT_RUN },
    ]);
  });

  it("asks about an answer's calls that act one at a time, in the order the model made them", async () => {
    const calls = [
      call("t1", "merge_branch", { branch: "a" }),
      call("t2", "merge_branch", { branch: "b" }),
      call("t3", "merge_branch", { branch: "c" }),
    ];
    const first = harness([answer(calls, "tool_use")]);
    const asked = await runTurn({ kind: "message", text: "Merge all three" }, first.deps);
    expect(asked.status).toBe("awaiting_approval");
    expect(asked.pending?.toolUseId).toBe("t1");
    expect(asked.pending?.rest?.map((next) => next.toolUseId)).toEqual(["t2", "t3"]);
    expect(first.ran).toEqual([]);
    // What the page is shown says which call that is: it offers that one and no other.
    const waiting = (items: ReturnType<typeof chatItems>) =>
      items.flatMap((item) => (item.kind === "tool" ? [`${item.id}:${item.state}`] : []));
    expect(waiting(chatItems(first.stored, asked.pending))).toEqual([
      "t1:pending",
      "t2:queued",
      "t3:queued",
    ]);

    // Approving the last of them, as the page once offered, is refused and runs nothing.
    const wrong = harness([], { history: first.stored, pending: asked.pending });
    const refused = await runTurn({ kind: "approve", toolUseId: "t3" }, wrong.deps);
    expect(refused.status).toBe("awaiting_approval");
    expect(refused.pending).toEqual(asked.pending);
    expect(refused.note).toBe("That is not the call waiting for an answer.");
    expect(wrong.ran).toEqual([]);

    // Approving the one that waits runs it and stops at the next.
    const second = harness([], { history: first.stored, pending: asked.pending });
    const next = await runTurn({ kind: "approve", toolUseId: "t1" }, second.deps);
    expect(second.ran).toEqual(['merge_branch:{"branch":"a"}']);
    expect(next.status).toBe("awaiting_approval");
    expect(next.pending?.toolUseId).toBe("t2");
    expect(next.pending?.rest?.map((each) => each.toolUseId)).toEqual(["t3"]);
    expect(second.events.at(-1)).toMatchObject({ type: "approval", id: "t2" });
    expect(waiting(chatItems(first.stored, next.pending))).toEqual([
      "t1:ok",
      "t2:pending",
      "t3:queued",
    ]);

    const third = harness([], { history: first.stored, pending: next.pending });
    const last = await runTurn({ kind: "approve", toolUseId: "t2" }, third.deps);
    expect(last.pending?.toolUseId).toBe("t3");
    const fourth = harness([answer([text("All three are merged.")])], {
      history: first.stored,
      pending: last.pending,
    });
    const done = await runTurn({ kind: "approve", toolUseId: "t3" }, fourth.deps);
    expect(done.status).toBe("idle");
    expect(fourth.ran).toEqual(['merge_branch:{"branch":"c"}']);
    expect(
      (fourth.stored[0]?.content as Array<{ tool_use_id: string }>).map(
        (block) => block.tool_use_id,
      ),
    ).toEqual(["t1", "t2", "t3"]);
  });

  it("takes a message while a call waits as declining it, with the message after", async () => {
    const pending: GitChatPendingAction = { toolUseId: "t2", name: "merge_branch", input: {} };
    const h = harness([answer([text("Sure.")])], { pending });
    await runTurn({ kind: "message", text: "Do something else" }, h.deps);
    expect(h.stored[0]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "t2",
        content: `${DECLINED} They wrote a message instead.`,
        is_error: true,
      },
      { type: "text", text: "Do something else" },
    ]);
  });

  it("refuses an answer to a call that is not the one waiting", async () => {
    const pending: GitChatPendingAction = { toolUseId: "t2", name: "merge_branch", input: {} };
    const h = harness([], { pending });
    const out = await runTurn({ kind: "approve", toolUseId: "someone-else" }, h.deps);
    expect(out.status).toBe("awaiting_approval");
    expect(h.ran).toEqual([]);
    expect(h.stored).toEqual([]);
  });

  it("answers the calls a dead turn left without results before the next message", async () => {
    const history: StoredMessage[] = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [call("t9", "read_file")] },
    ];
    expect(repairTail(history)).toHaveLength(1);
    const h = harness([answer([text("ok")])], { history });
    await runTurn({ kind: "message", text: "again" }, h.deps);
    expect((h.stored[0]?.content[0] as { tool_use_id: string }).tool_use_id).toBe("t9");
  });

  it("stops at the turn's budget", async () => {
    const h = harness([
      answer([call("t1", "read_file")], "tool_use"),
      answer([call("t2", "read_file")], "tool_use"),
    ]);
    const out = await runTurn(
      { kind: "message", text: "go" },
      { ...h.deps, limits: { ...CHAT_LIMITS, turnBudgetMicros: 10 }, bill: async () => 10 },
    );
    expect(out.note).toMatch(/budget/);
    expect(h.asked).toHaveLength(1);
  });

  it("streams what a call prints while it runs, then its own summary of the answer", async () => {
    const h = harness([
      answer([call("t1", "run_command", { command: "pnpm i" })], "tool_use"),
      answer([text("Installed.")]),
    ]);
    const command: ChatTool = {
      ...tool("run_command", false, h.ran),
      async run(_input, cx) {
        cx.progress?.("Progress: resolved 1\n");
        cx.progress?.("Done\n");
        return "exit code 0\nmany\nlines\nDone";
      },
      summarize: (content) => `summary of ${content.split("\n").length} lines`,
    };
    await runTurn({ kind: "message", text: "Install" }, { ...h.deps, tools: [command] });
    const forCall = h.events.filter((event) => "id" in event && event.id === "t1");
    expect(forCall.map((event) => event.type)).toEqual([
      "tool",
      "tool_output",
      "tool_output",
      "tool_result",
    ]);
    expect(forCall[1]).toEqual({ type: "tool_output", id: "t1", chunk: "Progress: resolved 1\n" });
    expect(forCall[3]).toMatchObject({ state: "ok", summary: "summary of 4 lines" });
    // The model gets the whole answer, not the person's summary.
    expect(h.asked[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "exit code 0\nmany\nlines\nDone" },
      ],
    });
  });

  it("does not run a call from an answer that was cut off", async () => {
    const h = harness([answer([call("t1", "read_file")], "max_tokens")]);
    const out = await runTurn({ kind: "message", text: "go" }, h.deps);
    expect(h.ran).toEqual([]);
    expect(out.note).toMatch(/cut off/);
  });
});

// ---------------------------------------------------------------------------
// The rest
// ---------------------------------------------------------------------------

describe("parseTurnInput", () => {
  it("takes a message, an approval or a decline", () => {
    expect(parseTurnInput({ message: " hi " })).toEqual({ kind: "message", text: "hi" });
    expect(parseTurnInput({ approve: "t1" })).toEqual({ kind: "approve", toolUseId: "t1" });
    expect(parseTurnInput({ decline: "t1", reason: "no" })).toEqual({
      kind: "decline",
      toolUseId: "t1",
      reason: "no",
    });
    expect(parseTurnInput({ message: "" })).toMatch(/empty/);
    expect(parseTurnInput({ message: "x".repeat(20_001) })).toMatch(/longer/);
    expect(parseTurnInput(null)).toMatch(/object/);
    expect(parseTurnInput({})).toMatch(/message/);
  });

  it("takes the model and effort a turn asks for, defaulting each", () => {
    expect(parseTurnOptions({ message: "hi" })).toEqual({
      model: "claude-opus-5-5",
      effort: "medium",
    });
    expect(parseTurnOptions({ message: "hi", model: "claude-haiku-5-5", effort: "low" })).toEqual({
      model: "claude-haiku-5-5",
      effort: "low",
    });
    expect(parseTurnOptions({ model: "gpt-9" })).toMatch(/model/);
    expect(parseTurnOptions({ effort: "huge" })).toMatch(/effort/);
  });
});

describe("the chat turn's route", () => {
  it("is matched before the JSON API, only at its exact shape", () => {
    expect(routeOf("/api/repos/acme/infra/chats/chat_1/turn")).toEqual({
      kind: "chat-turn",
      owner: "acme",
      repo: "infra",
      chatId: "chat_1",
    });
    expect(routeOf("/api/repos/acme/infra/chats/chat_1")).toEqual({ kind: "api" });
    expect(routeOf("/api/repos/acme/infra/chats/chat_1/turn/x")).toEqual({ kind: "api" });
  });
});

describe("workspacePath", () => {
  it("keeps a path inside /workspace", () => {
    expect(workspacePath("src/a.ts")).toBe("src/a.ts");
    expect(workspacePath("/workspace/src/a.ts")).toBe("src/a.ts");
    expect(workspacePath("./a.ts")).toBe("a.ts");
    expect(workspacePath("../etc/passwd")).toBeNull();
    expect(workspacePath("a/../../b")).toBeNull();
    expect(workspacePath("/etc/passwd")).toBeNull();
    expect(workspacePath("")).toBeNull();
  });
});

describe("chatTools", () => {
  it("leaves out the tools only an agent writing code needs, and the container's without one", () => {
    const names = chatTools(false).map((t) => t.name);
    expect(names).toContain("read_file");
    expect(names).toContain("start_work");
    expect(names).not.toContain("record_trace");
    expect(names).not.toContain("upload_media");
    expect(names).not.toContain("run_command");
    expect(chatTools(true).map((t) => t.name)).toContain("run_command");
  });

  it("asks the person before anything that changes the forge", () => {
    const byName = new Map(chatTools(true).map((t) => [t.name, t]));
    expect(byName.get("start_work")?.acts).toBe(true);
    expect(byName.get("get_branch")?.acts).toBe(false);
    expect(byName.get("run_command")?.acts).toBe(false);
    for (const t of chatTools(true)) expect(t.name).toMatch(/^[a-z0-9_]+$/);
  });
});

describe("chatItems", () => {
  const twoCalls = [
    { role: "user", content: [{ type: "text", text: "Start both" }] },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "t1", name: "start_work", input: { ask: "x".repeat(3000) } },
        { type: "tool_use", id: "t2", name: "start_work", input: { ask: "second" } },
      ],
    },
  ];

  it("marks only the call the chat waits on as pending, with enough of its input to decide on", () => {
    const items = chatItems(twoCalls, {
      toolUseId: "t1",
      name: "start_work",
      input: { ask: "x".repeat(3000) },
      rest: [{ toolUseId: "t2", name: "start_work", input: { ask: "second" } }],
    });
    expect(items[1]).toMatchObject({ id: "t1", state: "pending", acts: true });
    expect(items[2]).toMatchObject({ id: "t2", state: "queued", acts: true, summary: null });
    // A row shows the start of an input; the call being approved shows it whole.
    expect((items[1] as { input: string }).input).toBe(JSON.stringify({ ask: "x".repeat(3000) }));
    expect((items[2] as { input: string }).input.length).toBeLessThan(700);
  });

  it("offers nothing for approval in a chat that is not waiting on the person", () => {
    // A turn that died left calls without results, or another window runs the approved one.
    expect(chatItems(twoCalls, null).slice(1)).toMatchObject([
      { state: "queued" },
      { state: "queued" },
    ]);
    const running = chatItems(twoCalls, { toolUseId: "t1", name: "start_work", input: {} }, false);
    expect(running.slice(1)).toMatchObject([{ state: "queued" }, { state: "queued" }]);
  });

  it("shows text and tool calls, never thinking or a tool's whole answer", () => {
    const items = chatItems(
      [
        { role: "user", content: [{ type: "text", text: "Hi" }] },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "secret plan", signature: "s" },
            { type: "text", text: "Reading." },
            { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "1\n2\n3\n4\n5\n6\n7\n8" }],
        },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "t2", name: "merge_branch", input: {} }],
        },
      ],
      { toolUseId: "t2", name: "merge_branch", input: {} },
    );
    expect(items.map((item) => item.kind)).toEqual(["user", "assistant", "tool", "tool"]);
    expect(JSON.stringify(items)).not.toContain("secret plan");
    expect(items[2]).toMatchObject({ state: "ok", summary: "1\n2\n3\n4\n5\n6" });
    expect(items[3]).toMatchObject({ state: "pending", acts: true });
  });

  it("shows a command by its exit code and the end of its output", () => {
    const output = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    const items = chatItems(
      [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "t1", name: "run_command", input: { command: "ls" } }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: `exit code 2\n(the first 900 bytes of output are left out)\n${output}`,
            },
          ],
        },
      ],
      null,
    );
    const summary = (items[0] as { summary: string }).summary.split("\n");
    expect(summary[0]).toBe("exit code 2");
    expect(summary.slice(1)).toEqual(
      Array.from({ length: COMMAND_SUMMARY_LINES }, (_, index) => `line ${index + 21}`),
    );
  });

  it("marks a declined call", () => {
    const items = chatItems(
      [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "t1", name: "merge_branch", input: {} }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: DECLINED, is_error: true }],
        },
      ],
      null,
    );
    expect(items[0]).toMatchObject({ state: "declined" });
  });

  it("titles a chat from its first line", () => {
    expect(titleFrom("How does auth work?\nMore")).toBe("How does auth work?");
    expect(titleFrom("   ")).toBe("New chat");
  });
});

describe("chatAvailability", () => {
  const repo = {
    repository: { id: "r" },
    owner: { organizationId: "org-repo", workspaceOrganizationId: null },
  } as unknown as RepositoryWithOwner;
  const person: Principal = {
    kind: "user",
    userId: "u",
    via: "session",
    scopes: null,
    credentialId: null,
  };
  const env = { CHAT_SANDBOX: {} } as unknown as Env;
  const configured = { configured: true, ownWorkspace: async () => "org-own" };

  it("bills a writer's chat to the repository's organisation and gives them a container", async () => {
    const out = await chatAvailability(env, person, repo, "write", configured);
    expect(out.chat).toEqual({ ok: true, organizationId: "org-repo" });
    expect(out.container).toEqual({ ok: true });
  });

  it("bills a reader's chat to their own organisation, never the repository's, with no container", async () => {
    const out = await chatAvailability(env, person, repo, "read", configured);
    expect(out.chat).toEqual({ ok: true, organizationId: "org-own" });
    expect(out.container).toEqual({ ok: false, reason: CONTAINER_NEEDS_WRITE });
  });

  it("gives a reader with no organisation of their own no chat", async () => {
    const out = await chatAvailability(env, person, repo, "read", {
      ...configured,
      ownWorkspace: async () => null,
    });
    expect(out.chat).toEqual({ ok: false, reason: CHAT_NEEDS_ORGANISATION });
  });

  it("gives a signed-out visitor nothing", async () => {
    const out = await chatAvailability(env, { kind: "anonymous" }, repo, "read", configured);
    expect(out.chat).toEqual({ ok: false, reason: CHAT_NEEDS_SIGN_IN });
  });

  it("has no container where the deployment has none", async () => {
    const out = await chatAvailability({} as Env, person, repo, "admin", configured);
    expect(out.container.ok).toBe(false);
  });
});
