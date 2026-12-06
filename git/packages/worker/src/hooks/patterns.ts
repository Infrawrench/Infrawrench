/**
 * Which files a hook rule runs on. Pure: the settings endpoint checks a
 * pattern with it and the repository's Durable Object matches a push's
 * files with it.
 *
 * A pattern reads as a line of `.gitattributes` does (git-ops
 * `wildmatchRegExp`): `*` and `?` stay within a path segment, `**` crosses
 * them, `[...]` is a class, and a pattern with no `/` matches a file's name
 * in any directory. On top of that, `{a,b}` is either, as most tools' globs
 * have it (`src/*.{ts,tsx}`); braces do not nest.
 */
import { wildmatchRegExp } from "@infrawrench/git-ops";
import { HOOK_LIMITS } from "@infrawrench/git-contract/schemas/hooks";

/** Most alternatives one pattern's braces may expand to. */
const MAX_ALTERNATIVES = 64;

/** `a{b,c}d{e,f}` as `abde`, `abdf`, `acde`, `acdf`. Null when a brace is not closed or nests. */
const expand = (pattern: string): string[] | null => {
  const open = pattern.indexOf("{");
  if (open < 0) return pattern.includes("}") ? null : [pattern];
  const close = pattern.indexOf("}", open);
  if (close < 0) return null;
  const inner = pattern.slice(open + 1, close);
  if (inner.includes("{")) return null;
  const rest = expand(pattern.slice(close + 1));
  if (rest === null) return null;
  const out: string[] = [];
  for (const choice of inner.split(",")) {
    for (const tail of rest) out.push(pattern.slice(0, open) + choice + tail);
  }
  return out.length > MAX_ALTERNATIVES ? null : out;
};

/** Why a pattern cannot be used, or null. */
export const pathPatternProblem = (pattern: string): string | null => {
  if (pattern.trim() === "") return "A pattern cannot be empty";
  if (pattern.length > HOOK_LIMITS.maxPatternLength) return "A pattern is too long";
  if (/[\u0000-\u001f\u007f]/.test(pattern)) return "A pattern cannot have control characters";
  if (pattern.startsWith("!")) return "A pattern cannot start with ! (use the exclude list)";
  if (pattern.endsWith("/")) return "A pattern names files, so it cannot end with /";
  if (expand(pattern) === null) return "A pattern's braces must be closed and cannot nest";
  if (pattern.split("[").length !== pattern.split("]").length) {
    return "A pattern's brackets must be closed";
  }
  return null;
};

const matcherOf = (pattern: string): ((path: string) => boolean) => {
  const anchored = pattern.includes("/");
  const body = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  const re = wildmatchRegExp(body);
  return anchored
    ? (path) => re.test(path)
    : (path) => re.test(path.slice(path.lastIndexOf("/") + 1));
};

/** A test for the paths any of `patterns` matches. A pattern with a problem matches nothing. */
export const pathMatcher = (patterns: readonly string[]): ((path: string) => boolean) => {
  const tests: Array<(path: string) => boolean> = [];
  for (const pattern of patterns) {
    if (pathPatternProblem(pattern) !== null) continue;
    for (const one of expand(pattern) ?? []) tests.push(matcherOf(one));
  }
  return (path) => tests.some((test) => test(path));
};

/** A rule's files: what `paths` matches and `exclude` does not. */
export const ruleMatcher = (
  paths: readonly string[],
  exclude: readonly string[],
): ((path: string) => boolean) => {
  const included = pathMatcher(paths);
  const excluded = pathMatcher(exclude);
  return (path) => included(path) && !excluded(path);
};

/**
 * A `.gitignore`-style list (`.prettierignore`): a line with no `/` (but a
 * trailing one) matches a file or directory of that name at any depth, one
 * with a `/` matches from the root, and a match on a directory takes
 * everything under it. `!` lines and comments are skipped.
 */
export const ignoreMatcher = (text: string): ((path: string) => boolean) => {
  const tests: Array<(path: string) => boolean> = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    if (line.endsWith("/")) line = line.slice(0, -1);
    if (line === "" || pathPatternProblem(line) !== null) continue;
    for (const one of expand(line) ?? []) tests.push(matcherOf(one));
  }
  return (path) => {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      if (tests.some((test) => test(prefix))) return true;
    }
    return false;
  };
};
