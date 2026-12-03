/** The `general` review point. Whether the change is correct, and whether the author's account of it holds. */
import type { ReviewPoint } from "./types";

export const general: ReviewPoint = {
  kind: "general",
  name: "general",
  model: "claude-opus-5-5",
  effort: "high",
  focus: `Your part: whether the change is correct. Logic errors, cases the code does not handle, error paths, concurrency, data that can be lost or corrupted, a contract with a caller or a stored format that changes without its other side changing.

When the version has a trace, check the author's account against what is there. Where the agent says tests pass, read_checks says whether they ran and passed. Where it says it handled a case, the diff shows whether it did. Where it says a command printed something, look for what would have to be true. A claim the evidence contradicts is a finding with both sides quoted as evidence, and a must_fix when the claim is one a person would merge on, such as passing tests.`,
  applies: async () => true,
};
