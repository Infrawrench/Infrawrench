/**
 * Problems out of what a command printed: `path:line: message` and
 * `path:line:column: message` (gofmt, most linters), and tsc's
 * `path(line,column): message`. Only lines that name one of the files run
 * count; the rest is the command talking.
 */
import type { HookProblem } from "./types";

const COLON = /^(.+?):(\d+)(?::(\d+))?:\s*(.*)$/;
const PAREN = /^(.+?)\((\d+),(\d+)\):\s*(.*)$/;

export function problemsIn(text: string, files: ReadonlySet<string>): HookProblem[] {
  const problems: HookProblem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const match = PAREN.exec(line) ?? COLON.exec(line);
    if (!match) continue;
    const path = match[1]!.replace(/^\.\//, "");
    if (!files.has(path)) continue;
    problems.push({
      path,
      line: Number(match[2]),
      column: match[3] === undefined ? null : Number(match[3]),
      message: match[4]!.trim(),
    });
  }
  return problems;
}

/** The first lines of output, for a run that failed without naming a file. */
export const firstLines = (text: string, count = 5): string =>
  text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(0, count)
    .join("\n");
