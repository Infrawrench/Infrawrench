/**
 * Prettier's check, inside the tool's isolate: is each file what Prettier
 * would write? It takes Prettier's standalone build and its plugins as
 * arguments (the isolate's entry imports them), so the tests run it on the
 * real package in Node.
 *
 * A file Prettier has no parser for is left alone, as `prettier --check`
 * with `--ignore-unknown` does. A file it cannot parse is a problem at the
 * place the parser names.
 */
import type { ToolProblem, ToolRequest } from "./protocol";

/** As much of `prettier/standalone` as is used. */
export interface PrettierApi {
  check(source: string, options: Record<string, unknown>): Promise<boolean>;
}

const decoder = new TextDecoder();

interface ParseError {
  readonly name?: string;
  readonly message?: string;
  readonly loc?: { readonly start?: { readonly line?: number; readonly column?: number } };
}

/** Problems with the files the request names, by path. */
export async function checkFormatting(
  prettier: PrettierApi,
  plugins: readonly unknown[],
  request: Pick<ToolRequest, "files" | "prettier">,
): Promise<ToolProblem[]> {
  const files = new Map(request.files.map((file) => [file.path, file.data]));
  const problems: ToolProblem[] = [];
  for (const entry of request.prettier ?? []) {
    const data = files.get(entry.path);
    if (data === undefined) continue;
    const source = decoder.decode(data);
    try {
      const formatted = await prettier.check(source, {
        ...entry.options,
        filepath: entry.path,
        plugins,
      });
      if (!formatted) {
        problems.push({
          path: entry.path,
          line: null,
          column: null,
          message: "is not formatted as Prettier would write it",
        });
      }
    } catch (error) {
      const failure = error as ParseError;
      if (failure.name === "UndefinedParserError") continue;
      const line = failure.loc?.start?.line ?? null;
      const column = failure.loc?.start?.column ?? null;
      // A parser's message repeats the code frame after the first line.
      const message = (failure.message ?? String(error)).split("\n")[0]!.trim();
      problems.push({ path: entry.path, line, column, message });
    }
  }
  return problems;
}
