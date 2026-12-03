/**
 * One reviewer's conversation with the model over one version: ask, run the
 * tools it calls, hand back what they answered, until it has nothing more to
 * do or a limit stops it.
 *
 * It ends one of three ways. `complete`: the model finished. `stopped`: a
 * limit ended it (turns, the reviewer's budget, the run's deadline, an
 * answer cut off); what it had recorded by then stands. `failed`: the model
 * could not be asked, or declined. Findings are written as the model reports
 * them, so nothing is lost with the conversation, and whatever was spent is
 * in `usage` however it ended.
 *
 * The conversation itself (the turns, the limits, the caching) is
 * `./loop.ts`; what is a reviewer's is its point's model and prompt, the
 * brief of the version, and its tools.
 */
import type { TokenUsage } from "@infrawrench/server-core/billing/ai-pricing";
import { converse } from "./loop";
import type { ReviewModel } from "./model";
import { REVIEW_POINTS } from "./points";
import { type ReviewBriefInput, reviewBrief, systemPrompt } from "./prompts";
import { type ReviewerContext, type ReviewerState, runTool, toolDefinitions } from "./tools";

export interface ReviewerResult {
  readonly outcome: "complete" | "stopped" | "failed";
  /** Why it stopped or failed, for the run's readers. Null when complete. */
  readonly reason: string | null;
  readonly model: string;
  readonly usage: TokenUsage;
  /** As billed (`ai-pricing.ts`), in millionths of a dollar. */
  readonly costMicros: number;
  readonly turns: number;
  readonly state: ReviewerState;
}

export const runReviewer = async (
  cx: ReviewerContext,
  model: ReviewModel,
  brief: Omit<ReviewBriefInput, "kind">,
  options: { readonly deadline: number; readonly now?: () => number },
): Promise<ReviewerResult> => {
  const point = REVIEW_POINTS[cx.kind];
  const state: ReviewerState = { raised: 0, written: [] };
  const result = await converse({
    model,
    modelId: point.model,
    effort: point.effort,
    system: systemPrompt(cx.kind),
    tools: toolDefinitions(cx.tools),
    brief: reviewBrief({ ...brief, kind: cx.kind }),
    limits: cx.limits,
    deadline: options.deadline,
    now: options.now,
    runTool: (name, input) => runTool(cx, state, name, input),
    declined: "the model declined to review this change",
  });
  return { ...result, state };
};
