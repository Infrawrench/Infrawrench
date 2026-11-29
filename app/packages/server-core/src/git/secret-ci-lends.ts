/**
 * The rules of "Lend secret files to CI" (`git_secret_ci_lends`) that need no
 * database: what a branch pattern may be and which pattern covers a branch.
 * Pure, so the app's dispatcher (`ci/secret-files.ts`) and the forge's Worker
 * (its settings and its internal CI route) read the same answers.
 */
import { matchesBranchPattern } from "./branch-rules.js";

/** Patterns one repository may list. */
export const MAX_SECRET_CI_LENDS = 50;
/** The longest a pattern may be. */
export const MAX_SECRET_CI_LEND_PATTERN = 200;

/**
 * Why `pattern` cannot be a lending pattern, or null when it can: a branch
 * name or glob (`main`, `release/*`, `deploy/**`), as protected branches take
 * them. No spaces, no control characters, no leading `refs/`.
 */
export function secretCiLendPatternProblem(pattern: string): string | null {
  if (pattern.length === 0) return "A branch pattern cannot be empty.";
  if (pattern.length > MAX_SECRET_CI_LEND_PATTERN) {
    return `A branch pattern is at most ${MAX_SECRET_CI_LEND_PATTERN} characters.`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(pattern)) {
    return "A branch pattern has no spaces or control characters.";
  }
  if (pattern.startsWith("refs/")) {
    return "Write the branch's name (`main`), not its ref (`refs/heads/main`).";
  }
  if (pattern.startsWith("/") || pattern.endsWith("/") || pattern.includes("//")) {
    return "A branch pattern has no empty path segments.";
  }
  return null;
}

/**
 * The first of `lends` whose pattern covers `branch`, or null: a run on that
 * branch may be lent the repository's secret files only when there is one.
 * A pattern that is not a valid one (a row written before a rule changed)
 * covers nothing.
 */
export function secretCiLendFor<T extends { readonly pattern: string }>(
  lends: readonly T[],
  branch: string,
): T | null {
  if (branch.length === 0) return null;
  return (
    lends.find(
      (lend) =>
        secretCiLendPatternProblem(lend.pattern) === null &&
        matchesBranchPattern(lend.pattern, branch),
    ) ?? null
  );
}
