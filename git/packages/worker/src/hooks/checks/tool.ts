/**
 * A tool a repository adds (`HookTool`): a WASI module, either a CI
 * builtin it names or one from an address, kept when the setting was saved.
 * It is run as `<name> <args...> <files...>` in `/work`, the files laid out
 * as in the repository. Exit status 0 passes; output lines that name a file
 * (`path:line: message`) are shown against it, and a failure that names
 * none is shown as the run's.
 */
import type { HookTool } from "@infrawrench/git-contract";
import { readBlob, readUrlModule, resolveBuiltin } from "../sources";
import type { ToolCode } from "../loader";
import { runTool } from "./isolate";
import { firstLines, problemsIn } from "./output";
import type { Availability, HookEnv, HookRunner } from "./types";

/** ABIs of CI builtins a repository may name. */
export const RUNNABLE_BUILTIN_ABIS = new Set(["wasi", "wasix"]);

const code = async (
  env: HookEnv,
  tool: HookTool,
): Promise<{ code: ToolCode; args: readonly string[]; version: string | null } | string> => {
  if (tool.source.kind === "url") {
    const digest = tool.source.sha256;
    return {
      code: {
        kind: "wasi",
        name: tool.id,
        digest,
        module: () => readUrlModule(env.objects, digest),
      },
      args: [],
      version: null,
    };
  }
  const builtin = await resolveBuiltin(env.ciTools, tool.source.name, tool.source.version);
  if (!builtin) return `builtin ${tool.source.name}@${tool.source.version} is not published`;
  if (!RUNNABLE_BUILTIN_ABIS.has(builtin.abi)) {
    return `builtin ${tool.source.name} is ${builtin.abi}, not WASI`;
  }
  return {
    code: {
      kind: "wasi",
      name: tool.source.name,
      digest: builtin.sha256,
      module: () => readBlob(env.ciTools, builtin.sha256),
    },
    args: builtin.args,
    version: builtin.version,
  };
};

export const toolRunner = (tool: HookTool): HookRunner => ({
  rootFiles: [],
  available: async (env): Promise<Availability> => {
    if (!env.loader) return { available: false, reason: "this server cannot start isolates" };
    const resolved = await code(env, tool);
    return typeof resolved === "string"
      ? { available: false, reason: resolved }
      : { available: true, version: resolved.version };
  },
  run: async (env, { files }) => {
    const resolved = await code(env, tool);
    if (typeof resolved === "string") return { kind: "skipped", reason: resolved };
    const run = await runTool(
      env,
      resolved.code,
      [...resolved.args, ...tool.args, ...files.map((file) => file.path)],
      files,
    );
    if (run.kind === "skipped") return run;
    const { result } = run;
    if (result.exitCode === 0) return { kind: "ran", problems: [] };
    const paths = new Set(files.map((file) => file.path));
    const problems = problemsIn(`${result.stdout}\n${result.stderr}`, paths);
    if (problems.length === 0) {
      const said = firstLines(`${result.stderr}\n${result.stdout}`);
      problems.push({
        path: null,
        line: null,
        column: null,
        message: `exited ${result.exitCode}${said ? `: ${said}` : ""}`,
      });
    }
    return { kind: "ran", problems };
  },
});
