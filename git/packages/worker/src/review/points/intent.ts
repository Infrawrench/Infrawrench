/** The `intent` review point. Whether the change does what the branch's description asks. */
import type { ReviewPoint } from "./types";

export const intent: ReviewPoint = {
  kind: "intent",
  name: "intent",
  model: "claude-opus-5-5",
  effort: "medium",
  focus: `Your part: whether the change does what was asked. The branch's description is the ask. Read it, then read the whole change, and compare: is every part of the ask done, is anything done that was not asked for, does the change do something different from what the words say?

Something asked for and missing, or done differently than asked, is a finding that quotes the ask and the code. Unrelated changes riding along are a should_fix or a note. If the ask is too thin to check anything against, record one note saying so and stop.`,
  // Asked only when there is an ask: the branch page's description.
  applies: async ({ found }) => found.thread.body.trim() !== "",
};
