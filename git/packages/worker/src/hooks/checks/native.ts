/** Checks simple enough to run in the push itself, without an isolate. */
import { isBinary } from "@infrawrench/git-ops";
import type { HookProblem, HookRunner } from "./types";

const decoder = new TextDecoder();

/** Lines a merge conflict left: only in a file that has an opening marker, so a `=======` heading is fine. */
export const conflictMarkers: HookRunner = {
  rootFiles: [],
  available: async () => ({ available: true, version: null }),
  run: async (_env, { files }) => {
    const problems: HookProblem[] = [];
    for (const file of files) {
      if (isBinary(file.data)) continue;
      const lines = decoder.decode(file.data).split(/\r?\n/);
      if (!lines.some((line) => line.startsWith("<<<<<<< ") || line === "<<<<<<<")) continue;
      lines.forEach((line, i) => {
        if (/^(<{7}|>{7})( |$)/.test(line) || line === "=======" || /^\|{7}( |$)/.test(line)) {
          problems.push({
            path: file.path,
            line: i + 1,
            column: 1,
            message: `conflict marker ${line.slice(0, 7)}`,
          });
        }
      });
    }
    return { kind: "ran", problems };
  },
};

/** Files that allow comments and trailing commas (JSONC) although they are named `.json`. */
const JSONC =
  /(^|\/)(tsconfig[^/]*|jsconfig[^/]*|devcontainer|\.devcontainer)\.json$|(^|\/)\.vscode\//;

/** JSON with its comments and trailing commas blanked out (same length, so positions hold). */
export const blankJsonc = (text: string): string => {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      out += text[j] === "}" || text[j] === "]" ? " " : ",";
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
};

const position = (text: string, message: string): { line: number; column: number } | null => {
  const found = /line (\d+) column (\d+)/.exec(message);
  if (found) return { line: Number(found[1]), column: Number(found[2]) };
  const at = /position (\d+)/.exec(message);
  if (!at) return null;
  const before = text.slice(0, Number(at[1]));
  const line = before.split("\n").length;
  return { line, column: Number(at[1]) - before.lastIndexOf("\n") };
};

/** JSON files that do not parse. */
export const json: HookRunner = {
  rootFiles: [],
  available: async () => ({ available: true, version: null }),
  run: async (_env, { files }) => {
    const problems: HookProblem[] = [];
    for (const file of files) {
      let text = decoder.decode(file.data).replace(/^﻿/, "");
      if (JSONC.test(file.path)) text = blankJsonc(text);
      if (text.trim() === "") continue;
      try {
        JSON.parse(text);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const at = position(text, message);
        problems.push({
          path: file.path,
          line: at?.line ?? null,
          column: at?.column ?? null,
          message: message.replace(/^JSON\.parse: /, ""),
        });
      }
    }
    return { kind: "ran", problems };
  },
};
