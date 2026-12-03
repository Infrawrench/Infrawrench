/**
 * One conversation with the model: ask, run the tools it calls, hand back
 * what they answered, until it has nothing more to do or a limit stops it.
 * A reviewer's review of a version (`./reviewer.ts`) and an assessment of a
 * repository's cryptography inventory (`./crypto-assessment.ts`) are both
 * one of these, with their own prompt and their own tools.
 *
 * It ends one of three ways. `complete`: the model finished. `stopped`: a
 * limit ended it (turns, the budget, the deadline, an answer cut off); what
 * its tools had recorded by then stands. `failed`: the model could not be
 * asked, or declined. Whatever was spent is in `usage` however it ended.
 *
 * The conversation is append-only and replayed whole each turn, thinking
 * blocks included, with the system prompt and the growing history cached.
 * Nothing of it is logged or kept: a failed call is its class and its
 * status (`describeModelError`).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { type TokenUsage, computeCostMicros } from "@infrawrench/server-core/billing/ai-pricing";
import { type ReviewModel, describeModelError } from "./model";
import type { ReviewLimits } from "./policy";

export interface ConversationInput {
  readonly model: ReviewModel;
  readonly modelId: string;
  /** `output_config.effort`: thinking is adaptive on these models, and effort is the control. */
  readonly effort: "medium" | "high";
  /** The same bytes for every run of the same job, so it is cached. */
  readonly system: string;
  /** Built once: the definitions are cached with the system prompt, turn after turn. */
  readonly tools: Anthropic.Tool[];
  /** The first user message: what differs per run. */
  readonly brief: string;
  readonly limits: Pick<
    ReviewLimits,
    "maxTurns" | "reviewerBudgetMicros" | "turnTimeoutMs" | "maxOutputTokensPerTurn"
  >;
  /** The model is not asked again after this. */
  readonly deadline: number;
  readonly now?: (() => number) | undefined;
  readonly runTool: (
    name: string,
    input: unknown,
  ) => Promise<{ readonly content: string; readonly isError: boolean }>;
  /** What is said when the model declines. */
  readonly declined: string;
}

export interface ConversationResult {
  readonly outcome: "complete" | "stopped" | "failed";
  /** Why it stopped or failed, for the run's readers. Null when complete. */
  readonly reason: string | null;
  readonly model: string;
  readonly usage: TokenUsage;
  /** As billed (`ai-pricing.ts`), in millionths of a dollar. */
  readonly costMicros: number;
  readonly turns: number;
}

const noUsage = (): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

export const converse = async (input: ConversationInput): Promise<ConversationResult> => {
  const now = input.now ?? Date.now;
  const { modelId, limits } = input;
  const usage = noUsage();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: input.brief }];
  let turns = 0;
  const result = (
    outcome: ConversationResult["outcome"],
    reason: string | null,
  ): ConversationResult => ({
    outcome,
    reason,
    model: modelId,
    usage,
    costMicros: computeCostMicros(modelId, usage),
    turns,
  });

  while (true) {
    if (turns >= limits.maxTurns) return result("stopped", "it reached its limit of steps");
    if (computeCostMicros(modelId, usage) >= limits.reviewerBudgetMicros) {
      return result("stopped", "it reached its budget");
    }
    const left = input.deadline - now();
    if (left <= 5_000) return result("stopped", "the run ran out of time");

    let response: Anthropic.Message;
    try {
      response = await input.model.create(
        {
          model: modelId,
          max_tokens: limits.maxOutputTokensPerTurn,
          // Thinking is adaptive on this model and cannot be turned off; effort is the control.
          output_config: { effort: input.effort },
          system: [{ type: "text", text: input.system, cache_control: { type: "ephemeral" } }],
          tools: input.tools,
          // The history so far, cached up to its last block.
          cache_control: { type: "ephemeral" },
          messages,
        },
        { signal: AbortSignal.timeout(Math.min(limits.turnTimeoutMs, left)) },
      );
    } catch (error) {
      return result("failed", describeModelError(error));
    }
    turns++;
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;

    // Before anything is read from the answer: a decline has no content to act on.
    if (response.stop_reason === "refusal") return result("failed", input.declined);
    const calls = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );
    if (response.stop_reason === "max_tokens") {
      // A tool call cut off mid-input is not one to run.
      return result("stopped", "one of its answers was cut off");
    }
    if (calls.length === 0) return result("complete", null);

    // The answer goes back whole and unchanged: its thinking blocks belong to this conversation.
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ContentBlockParam[] = [];
    for (const call of calls) {
      const answer = await input.runTool(call.name, call.input);
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: answer.content,
        ...(answer.isError ? { is_error: true } : {}),
      });
    }
    if (turns === limits.maxTurns - 1) {
      results.push({
        type: "text",
        text: "You have one step left. Record anything you have not recorded yet, then stop.",
      });
    }
    // Every result of a turn in one message.
    messages.push({ role: "user", content: results });
  }
};
