/** The `tests` review point. Whether the tests say what people will take them to say. */
import type { ReviewPoint } from "./types";

export const tests: ReviewPoint = {
  kind: "tests",
  name: "tests",
  model: "claude-opus-5-5",
  effort: "medium",
  focus: `Your part: whether the tests say what people will take them to say. Whether the changed behaviour is exercised at all, including its error paths; tests that cannot fail; tests weakened, skipped or deleted so that something passes; expected values changed to match what the code now does when the code is what changed.

read_checks shows what ran on this commit. A test file that CI never ran proves nothing, and a claim in the trace that tests pass is only as good as the check that ran them.`,
  applies: async () => true,
};
