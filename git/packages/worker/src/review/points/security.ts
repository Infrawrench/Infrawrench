/** The `security` review point. Whether the change is safe. */
import type { ReviewPoint } from "./types";

export const security: ReviewPoint = {
  kind: "security",
  name: "security",
  model: "claude-opus-5-5",
  effort: "high",
  focus: `Your part: whether the change is safe. Injection, missing or wrong authentication and authorisation, secrets in code or logs, requests to addresses a caller chooses, unsafe deserialisation, misuse of cryptography, input trusted across a boundary it should not be, defaults that are open when they should be closed, and dependencies the diff adds.

Report what can be reached and exploited in this code as it is used, and say how: who sends what, and what they get. A pattern that looks dangerous and cannot be reached from untrusted input is at most a note.`,
  applies: async () => true,
};
