/** Running a check's tool in its isolate, as `loader.ts` does, with the failure cases made outcomes. */
import { runInIsolate, type ToolCode, ToolUnavailable } from "../loader";
import type { ToolRequest, ToolResult } from "../sandbox/protocol";
import type { HookEnv, HookFile } from "./types";

/** Output kept per stream. */
export const MAX_OUTPUT_BYTES = 256 * 1024;

export type IsolateRun =
  | { readonly kind: "ran"; readonly result: ToolResult }
  | { readonly kind: "skipped"; readonly reason: string };

export async function runTool(
  env: HookEnv,
  code: ToolCode,
  args: readonly string[],
  files: readonly HookFile[],
  extra: Partial<Pick<ToolRequest, "prettier" | "env">> = {},
): Promise<IsolateRun> {
  if (!env.loader) return { kind: "skipped", reason: "this server cannot start isolates" };
  try {
    const result = await runInIsolate(env.loader, code, {
      args,
      files: files.map((file) => ({ path: file.path, data: file.data })),
      maxOutputBytes: MAX_OUTPUT_BYTES,
      ...extra,
    });
    if (result.error !== null) return { kind: "skipped", reason: `it failed: ${result.error}` };
    return { kind: "ran", result };
  } catch (error) {
    if (error instanceof ToolUnavailable) return { kind: "skipped", reason: error.message };
    // The isolate's own failure (over its CPU limit, out of memory): never the push's.
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "skipped", reason: `it failed: ${message.split("\n")[0]}` };
  }
}
