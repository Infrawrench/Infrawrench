/**
 * One turn of a chat: the person's message (or their answer to a call that
 * waits on them), then the model and its tools in a loop until the model has
 * answered, a call needs the person, or a limit stops it. Whether a call
 * that changes the forge needs the person is `autonomy.ts`'s to say.
 *
 * The conversation is the model's own, stored as it was sent (thinking
 * blocks and all) and replayed whole each step, with the system prompt and
 * the history cached. Each message is written as it is made, so a turn that
 * dies leaves everything up to its last step, and the next turn carries on
 * from there (`repairTail`).
 *
 * A turn can also start with no person: the forge reports what happened to
 * the branch pages the chat watches (`events.ts`), and the model goes on
 * from that. The report is a block of the opening message that code wrote,
 * marked as the forge's. Events that were waiting when the person's own turn
 * starts go with it the same way, after what the person said.
 *
 * **A prompt and an answer are never logged.** They hold a repository's code.
 * What is kept of a failed model call is its class and status
 * (`describeModelError`).
 */
import Anthropic from "@anthropic-ai/sdk";
import { anthropicClient } from "@infrawrench/server-core/anthropic-client";
import { type TokenUsage, computeCostMicros } from "@infrawrench/server-core/billing/ai-pricing";
import type {
  GitChatMessageEvents,
  GitChatPendingAction,
  GitChatStatus,
  GitChatToolCall,
} from "@infrawrench/server-core/db/schema";
import type { ChatEffort, ChatEvent, ChatTurnEvent } from "@infrawrench/git-contract";
import { describeModelError } from "../review/model";
import type { Autonomy } from "./autonomy";
import { forgeEventsText } from "./events";
import type { ChatLimits } from "./policy";
import {
  APPROVAL_INPUT_CHARS,
  type ChatTool,
  type ChatToolContext,
  describeInput,
  modelTools,
  runChatTool,
} from "./tools";

/** The model a chat talks to. One method, so tests hand it a script. */
export interface ChatModel {
  stream(
    params: Anthropic.MessageCreateParamsNonStreaming,
    options: { readonly signal: AbortSignal; readonly onText: (delta: string) => void },
  ): Promise<Anthropic.Message>;
}

/** Claude, through the gateway, streamed so the person sees the answer as it is written. */
export const anthropicChatModel = (timeoutMs: number): ChatModel => {
  const client = anthropicClient({ timeout: timeoutMs, maxRetries: 2 });
  return {
    async stream(params, { signal, onText }) {
      const stream = client.messages.stream(params, { signal });
      stream.on("text", onText);
      return stream.finalMessage();
    },
  };
};

/** How a declined call's result starts: what the UI reads to show it declined. */
export const DECLINED = "The person declined this call.";
/** A call that never ran because an earlier one in the same answer was declined. */
export const NOT_RUN = "Not run: the person declined an earlier call in the same answer.";

export type TurnInput =
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "approve"; readonly toolUseId: string }
  | { readonly kind: "decline"; readonly toolUseId: string; readonly reason: string | null }
  /** Nobody spoke: the forge reports what happened to the pages the chat watches. */
  | { readonly kind: "event"; readonly events: readonly ChatEvent[] };

export interface StoredMessage {
  readonly role: "user" | "assistant";
  readonly content: unknown[];
  /** The ids of this message's tool results whose calls ran with nobody asked. */
  readonly autoRan?: readonly string[];
  /** Set on the message that tells the model the forge's events. */
  readonly forgeEvents?: GitChatMessageEvents;
}

export interface TurnDeps {
  readonly model: ChatModel;
  readonly modelId: string;
  /** How hard the model thinks (`output_config.effort`). */
  readonly effort: ChatEffort;
  readonly system: string;
  readonly tools: readonly ChatTool[];
  readonly toolContext: ChatToolContext;
  readonly limits: ChatLimits;
  /**
   * What decides whether a call that acts runs with nobody asked. Without
   * it every such call waits for the person.
   */
  readonly autonomy?: Autonomy;
  /** The conversation so far, oldest first. */
  readonly history: readonly StoredMessage[];
  /** What the chat waits on, when it waits on the person. */
  readonly pending: GitChatPendingAction | null;
  /**
   * What the forge has queued for the chat, which goes with a turn the
   * person starts. A turn the forge starts carries its own (`TurnInput`).
   */
  readonly events?: readonly ChatEvent[];
  /** What the chat has cost before this turn. */
  readonly spentMicros: number;
  /** Writes messages after the ones already stored. */
  append(messages: readonly StoredMessage[]): Promise<void>;
  /** Bills one model call; answers what it cost. */
  bill(usage: TokenUsage): Promise<number>;
  /** Keeps the lease and the reservation alive. False when the lease is lost. */
  heartbeat(): Promise<boolean>;
  emit(event: ChatTurnEvent): void;
  readonly signal: AbortSignal;
}

export interface TurnOutcome {
  readonly status: Exclude<GitChatStatus, "running">;
  readonly pending: GitChatPendingAction | null;
  readonly costMicros: number;
  /** Why it stopped early, for the person. */
  readonly note: string | null;
}

type ToolResult = Anthropic.ToolResultBlockParam;

const result = (id: string, content: string, isError: boolean): ToolResult => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...(isError ? { is_error: true } : {}),
});

const callsOf = (message: StoredMessage | undefined): GitChatToolCall[] =>
  message?.role === "assistant"
    ? (message.content as Anthropic.ContentBlockParam[])
        .filter((block): block is Anthropic.ToolUseBlockParam => block.type === "tool_use")
        .map((block) => ({
          toolUseId: block.id,
          name: block.name,
          input: (block.input ?? {}) as Record<string, unknown>,
        }))
    : [];

/**
 * Results owed for an assistant message's calls that have none, when a turn
 * died between the model's answer and its tools: each is answered as not run,
 * so the conversation is whole again.
 */
export const repairTail = (history: readonly StoredMessage[]): ToolResult[] =>
  callsOf(history[history.length - 1]).map((call) =>
    result(call.toolUseId, "Not run: the chat was interrupted before this call ran.", true),
  );

export const runTurn = async (input: TurnInput, deps: TurnDeps): Promise<TurnOutcome> => {
  const byName = new Map(deps.tools.map((tool) => [tool.name, tool]));
  const messages: Anthropic.MessageParam[] = deps.history.map(
    (message) => ({ role: message.role, content: message.content }) as Anthropic.MessageParam,
  );
  let spent = 0;
  const outcome = (
    status: TurnOutcome["status"],
    pending: GitChatPendingAction | null = null,
    note: string | null = null,
  ): TurnOutcome => ({ status, pending, costMicros: spent, note });

  const push = async (message: StoredMessage) => {
    messages.push({ role: message.role, content: message.content } as Anthropic.MessageParam);
    await deps.append([message]);
  };
  /** A message of tool results, with which of them ran by themselves beside it. */
  const results = (content: unknown[], auto: readonly string[]): StoredMessage => ({
    role: "user",
    content,
    ...(auto.length > 0 ? { autoRan: [...auto] } : {}),
  });

  /**
   * Runs a call, passing what it prints to the browser while it runs and
   * then how it went. Answers the result's content and whether it failed.
   */
  const runWatched = async (
    tool: ChatTool,
    call: GitChatToolCall,
    auto = false,
  ): Promise<[content: string, isError: boolean]> => {
    const answer = await runChatTool(tool, call.input, {
      ...(auto && deps.autonomy ? deps.autonomy.confine(deps.toolContext) : deps.toolContext),
      progress: (chunk) => deps.emit({ type: "tool_output", id: call.toolUseId, chunk }),
    });
    deps.emit({
      type: "tool_result",
      id: call.toolUseId,
      state: answer.isError ? "error" : "ok",
      summary: answer.isError
        ? answer.content.slice(0, 300)
        : (tool.summarize?.(answer.content) ?? answer.content.slice(0, 300)),
    });
    return [answer.content, answer.isError];
  };

  /**
   * Runs one call the model made, telling the browser as it goes. `auto` is
   * a call that acts, run with nobody asked.
   */
  const runCall = async (call: GitChatToolCall, auto = false): Promise<ToolResult> => {
    const tool = byName.get(call.name);
    if (!tool) return result(call.toolUseId, `There is no tool called ${call.name}.`, true);
    deps.emit({
      type: "tool",
      id: call.toolUseId,
      name: tool.name,
      title: tool.title,
      input: describeInput(call.input),
      acts: tool.acts,
      ...(auto ? { auto: true } : {}),
    });
    return result(call.toolUseId, ...(await runWatched(tool, call, auto)));
  };

  /**
   * Works through an answer's calls in order. A call that acts stops it,
   * unless the chat is autonomous and the call is one it may run by itself:
   * what ran so far and what is still to run are kept with the chat until
   * the person decides. `auto` collects the calls that ran by themselves.
   */
  const runCalls = async (
    calls: readonly GitChatToolCall[],
    done: ToolResult[],
    auto: string[],
  ): Promise<{ readonly results: ToolResult[] } | { readonly paused: GitChatPendingAction }> => {
    for (const [index, call] of calls.entries()) {
      const tool = byName.get(call.name);
      let alone = false;
      if (tool?.acts) {
        const decision = (await deps.autonomy?.decide(tool, call, {
          spentMicros: deps.spentMicros + spent,
          conversation: () => [...messages, { role: "user", content: done }],
        })) ?? { run: false as const, reason: null };
        if (!decision.run) {
          deps.emit({
            type: "approval",
            id: call.toolUseId,
            name: tool.name,
            title: tool.title,
            input: describeInput(call.input, APPROVAL_INPUT_CHARS),
            ...(decision.reason === null ? {} : { reason: decision.reason }),
          });
          return {
            paused: {
              ...call,
              done: [...done],
              rest: calls.slice(index + 1),
              ...(auto.length > 0 ? { auto: [...auto] } : {}),
              ...(decision.reason === null ? {} : { reason: decision.reason }),
            },
          };
        }
        alone = true;
        auto.push(call.toolUseId);
      }
      done.push(await runCall(call, alone));
    }
    return { results: done };
  };

  // ---- What the person said, or the forge reports ----------------------------
  let opening: Anthropic.ContentBlockParam[];
  const pending = deps.pending;
  // What ran by itself before the call the chat waited on, and what does after it.
  const openingAuto = [...(pending?.auto ?? [])];
  const events = input.kind === "event" ? input.events : (deps.events ?? []);
  if (input.kind === "event") {
    // The person's answer comes first: what is queued goes with it.
    if (pending) return outcome("awaiting_approval", pending);
    if (events.length === 0) return outcome("idle");
    opening = repairTail(deps.history);
  } else if (pending && input.kind !== "message" && input.toolUseId !== pending.toolUseId) {
    return outcome("awaiting_approval", pending, "That is not the call waiting for an answer.");
  } else if (pending && input.kind === "approve") {
    const tool = byName.get(pending.name);
    const done = [...((pending.done ?? []) as ToolResult[])];
    if (tool) {
      deps.emit({
        type: "tool",
        id: pending.toolUseId,
        name: tool.name,
        title: tool.title,
        input: describeInput(pending.input),
        acts: true,
      });
      done.push(result(pending.toolUseId, ...(await runWatched(tool, pending))));
    } else {
      done.push(result(pending.toolUseId, `There is no tool called ${pending.name}.`, true));
    }
    const next = await runCalls(pending.rest ?? [], done, openingAuto);
    if ("paused" in next) return outcome("awaiting_approval", next.paused);
    opening = next.results;
  } else if (pending) {
    // Declined, or the person wrote something else: the call and those after it do not run.
    const reason =
      input.kind === "decline" && input.reason
        ? ` Their reason: ${input.reason}`
        : input.kind === "message"
          ? " They wrote a message instead."
          : "";
    deps.emit({ type: "tool_result", id: pending.toolUseId, state: "declined", summary: DECLINED });
    for (const call of pending.rest ?? []) {
      deps.emit({ type: "tool_result", id: call.toolUseId, state: "declined", summary: NOT_RUN });
    }
    opening = [
      ...((pending.done ?? []) as ToolResult[]),
      result(pending.toolUseId, `${DECLINED}${reason}`, true),
      ...(pending.rest ?? []).map((call) => result(call.toolUseId, NOT_RUN, true)),
      ...(input.kind === "message" ? [{ type: "text" as const, text: input.text }] : []),
    ];
  } else if (input.kind === "message") {
    opening = [...repairTail(deps.history), { type: "text", text: input.text }];
  } else {
    return outcome("idle", null, "There is nothing waiting for an answer.");
  }
  if (events.length === 0) {
    await push(results(opening, openingAuto));
  } else {
    // Last in the message: a tool's results have to come first, and the person's words do.
    await push({
      ...results([...opening, { type: "text", text: forgeEventsText(events) }], openingAuto),
      forgeEvents: { woke: input.kind === "event", block: opening.length, events },
    });
    deps.emit({ type: "events", events });
  }

  // ---- The model and its tools ----------------------------------------------
  const tools = modelTools(deps.tools, deps.autonomy?.atStart === "full");
  for (let step = 0; ; step++) {
    if (deps.signal.aborted) return outcome("idle", null, "The turn was stopped.");
    if (step >= deps.limits.maxStepsPerTurn) {
      return outcome(
        "idle",
        null,
        "It reached its limit of steps for one message. Say how to go on.",
      );
    }
    if (spent >= deps.limits.turnBudgetMicros) {
      return outcome("idle", null, "It reached its budget for one message. Say how to go on.");
    }
    if (deps.spentMicros + spent >= deps.limits.chatBudgetMicros) {
      return outcome("idle", null, "This chat has reached its budget. Start a new chat to go on.");
    }
    if (!(await deps.heartbeat()))
      return outcome("idle", null, "Another turn took over this chat.");

    let response: Anthropic.Message;
    try {
      response = await deps.model.stream(
        {
          model: deps.modelId,
          max_tokens: deps.limits.maxOutputTokensPerStep,
          output_config: { effort: deps.effort },
          system: [{ type: "text", text: deps.system, cache_control: { type: "ephemeral" } }],
          tools,
          cache_control: { type: "ephemeral" },
          messages,
        },
        {
          signal: AbortSignal.any([deps.signal, AbortSignal.timeout(deps.limits.stepTimeoutMs)]),
          onText: (delta) => deps.emit({ type: "text", delta }),
        },
      );
    } catch (error) {
      if (deps.signal.aborted) return outcome("idle", null, "The turn was stopped.");
      return outcome("idle", null, `The model call failed: ${describeModelError(error)}.`);
    }
    spent += await deps.bill({
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
    });

    if (response.stop_reason === "refusal") {
      await push({
        role: "assistant",
        content: [{ type: "text", text: "I can't help with that." }],
      });
      return outcome("idle", null, null);
    }
    const content = response.content as unknown[];
    if (content.length === 0) return outcome("idle");
    await push({ role: "assistant", content });
    const calls = callsOf({ role: "assistant", content });
    if (response.stop_reason === "max_tokens") {
      // A call cut off mid-input is not one to run.
      if (calls.length > 0) {
        await push({
          role: "user",
          content: calls.map((call) =>
            result(call.toolUseId, "Not run: the answer was cut off.", true),
          ),
        });
      }
      return outcome("idle", null, "Its answer was cut off. Ask it to go on.");
    }
    if (calls.length === 0) return outcome("idle");
    const auto: string[] = [];
    const next = await runCalls(calls, [], auto);
    if ("paused" in next) return outcome("awaiting_approval", next.paused);
    await push(results(next.results, auto));
  }
};

export { describeModelError };
export type { Anthropic };
