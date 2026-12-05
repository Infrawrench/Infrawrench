/**
 * TypeScript, the CI runners' builtin (ts-rust's compiler, `abi: tsc-host`),
 * on the changed files alone: no `node_modules`, no other files and no
 * standard library, so only what can be known from a file by itself is
 * reported, its syntax (TS1xxx, and TS17xxx for JSX). Types need the whole
 * project and its dependencies, which is CI's job.
 */
import { readBlob, resolveBuiltin } from "../sources";
import { runTool } from "./isolate";
import { problemsIn } from "./output";
import type { HookRunner } from "./types";

const BUILTIN = { name: "typescript", version: "7" } as const;

/** Arguments that make one file at a time checkable on its own. */
export const TSC_ARGS = [
  "--noEmit",
  "--pretty",
  "false",
  "--noResolve",
  "--noLib",
  "--allowJs",
  "--jsx",
  "preserve",
  "--target",
  "esnext",
  "--module",
  "esnext",
] as const;

/** tsc's error codes that a file's syntax alone decides. */
export const isSyntaxCode = (code: number): boolean =>
  (code >= 1000 && code < 2000) || (code >= 17000 && code < 18000);

export const typescript: HookRunner = {
  rootFiles: [],
  available: async (env) => {
    if (!env.loader) return { available: false, reason: "this server cannot start isolates" };
    const builtin = await resolveBuiltin(env.ciTools, BUILTIN.name, BUILTIN.version);
    return builtin?.abi === "tsc-host"
      ? { available: true, version: builtin.version }
      : {
          available: false,
          reason: "the typescript builtin is not published to this server's CI store",
        };
  },
  run: async (env, { files }) => {
    const builtin = await resolveBuiltin(env.ciTools, BUILTIN.name, BUILTIN.version);
    if (builtin?.abi !== "tsc-host")
      return { kind: "skipped", reason: "the typescript builtin is not published" };
    const run = await runTool(
      env,
      { kind: "tsc", digest: builtin.sha256, module: () => readBlob(env.ciTools, builtin.sha256) },
      [...TSC_ARGS, ...files.map((file) => file.path)],
      files,
    );
    if (run.kind === "skipped") return run;
    const paths = new Set(files.map((file) => file.path));
    const problems = problemsIn(run.result.stdout, paths).filter((problem) => {
      const code = /^error TS(\d+):/.exec(problem.message);
      return code !== null && isSyntaxCode(Number(code[1]));
    });
    return { kind: "ran", problems };
  },
};
