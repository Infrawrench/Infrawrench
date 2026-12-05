/**
 * gofmt, the CI runners' builtin (`ci-runner/builtins/gofmt`, Go's own
 * cmd/gofmt for wasip1), run as `gofmt -l <files>`: the files it lists are
 * not formatted, and what it prints on stderr are files that do not parse.
 */
import { readBlob, resolveBuiltin } from "../sources";
import { runTool } from "./isolate";
import { problemsIn } from "./output";
import type { HookProblem, HookRunner } from "./types";

/** The builtin and the versions a push follows: the newest Go 1 gofmt published. */
const BUILTIN = { name: "gofmt", version: "1" } as const;

export const gofmt: HookRunner = {
  rootFiles: [],
  available: async (env) => {
    if (!env.loader) return { available: false, reason: "this server cannot start isolates" };
    const builtin = await resolveBuiltin(env.ciTools, BUILTIN.name, BUILTIN.version);
    return builtin
      ? { available: true, version: builtin.version }
      : {
          available: false,
          reason: "the gofmt builtin is not published to this server's CI store",
        };
  },
  run: async (env, { files }) => {
    const builtin = await resolveBuiltin(env.ciTools, BUILTIN.name, BUILTIN.version);
    if (!builtin) return { kind: "skipped", reason: "the gofmt builtin is not published" };
    const run = await runTool(
      env,
      {
        kind: "wasi",
        name: "gofmt",
        digest: builtin.sha256,
        module: () => readBlob(env.ciTools, builtin.sha256),
      },
      [...builtin.args, "-l", ...files.map((file) => file.path)],
      files,
    );
    if (run.kind === "skipped") return run;
    const paths = new Set(files.map((file) => file.path));
    const problems: HookProblem[] = problemsIn(run.result.stderr, paths);
    const broken = new Set(problems.map((problem) => problem.path));
    for (const line of run.result.stdout.split("\n")) {
      const path = line.trim();
      if (paths.has(path) && !broken.has(path)) {
        problems.push({
          path,
          line: null,
          column: null,
          message: "is not formatted (run gofmt -w)",
        });
      }
    }
    if (run.result.exitCode !== 0 && problems.length === 0) {
      return {
        kind: "skipped",
        reason: `gofmt exited ${run.result.exitCode}: ${run.result.stderr.trim().split("\n")[0] ?? ""}`,
      };
    }
    return { kind: "ran", problems };
  },
};
