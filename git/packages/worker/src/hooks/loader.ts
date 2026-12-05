/**
 * Runs a hook tool in an isolate of its own: a Dynamic Worker
 * (`worker_loaders`, binding `LOADER`). A Worker cannot compile wasm from
 * bytes, but a Dynamic Worker takes a module as `{ wasm }` and compiles it
 * when it loads; and a repository's own module, or Prettier, never runs in
 * the forge's isolate, beside its secrets.
 *
 * - **No way out.** `globalOutbound: null` (no `fetch`, no `connect`), no
 *   bindings, and a CPU limit per call.
 * - **One warm isolate per code.** The isolate's name is the sandbox's
 *   digest and the tool's (its module's sha256, or Prettier's version), so
 *   every rule, ref and push that runs the same thing reuses one isolate
 *   while it stays warm, and the module is read from the bucket only when
 *   it is not.
 * - **The isolate's code** is `sandbox.gen.ts` (the sandbox as JavaScript)
 *   plus an entry written here per kind of tool.
 */
import type { WorkerLoader, WorkerLoaderModule } from "@cloudflare/workers-types/index";
import { HOST_MODULES, HOST_SOURCE_DIGEST } from "./sandbox.gen";
import type { ToolRequest, ToolResult } from "./sandbox/protocol";
import type { PrettierFiles } from "./sources";

/** What runs, by how the isolate drives it. */
export type ToolCode =
  | {
      readonly kind: "wasi";
      /** argv[0]. */
      readonly name: string;
      /** The module's sha256: the isolate's name. */
      readonly digest: string;
      readonly module: () => Promise<ArrayBuffer | null>;
    }
  | {
      readonly kind: "tsc";
      readonly digest: string;
      readonly module: () => Promise<ArrayBuffer | null>;
    }
  | {
      readonly kind: "prettier";
      readonly version: string;
      readonly files: () => Promise<PrettierFiles>;
    };

/** The runtime the isolates are written for. */
const COMPATIBILITY_DATE = "2026-11-01";
/** CPU a call may use. tsc-rs on a few hundred files is the heavy one. */
export const TOOL_CPU_MS = 30_000;
/** Wall time a call may take before the push gives up on it. */
export const TOOL_WALL_MS = 60_000;

const ENTRY = "entry.js";

export const isolateName = (code: ToolCode): string =>
  `hooks:${HOST_SOURCE_DIGEST.slice(0, 16)}:${code.kind}:${
    code.kind === "prettier" ? code.version : code.digest
  }`;

/** The entry module for a kind of tool. Exported for the tests. */
export function entrySource(code: ToolCode, plugins: readonly string[] = []): string {
  const head = 'import { WorkerEntrypoint } from "cloudflare:workers";\n';
  switch (code.kind) {
    case "wasi":
      return `${head}import { runWasiTool } from "./run.js";
import tool from "./tool.wasm";
export default class Tool extends WorkerEntrypoint {
  run(request) { return runWasiTool(tool, ${JSON.stringify(code.name)}, request); }
}
`;
    case "tsc":
      return `${head}import { runTscTool } from "./run.js";
import tool from "./tool.wasm";
export default class Tool extends WorkerEntrypoint {
  run(request) { return runTscTool(tool, request); }
}
`;
    case "prettier":
      return `${head}import { runPrettierTool } from "./run.js";
import * as prettier from "./prettier/standalone.mjs";
${plugins.map((path, i) => `import * as p${i} from ${JSON.stringify(`./prettier/${path}`)};`).join("\n")}
const plugins = [${plugins.map((_, i) => `p${i}`).join(", ")}];
export default class Tool extends WorkerEntrypoint {
  run(request) { return runPrettierTool(prettier, plugins, request); }
}
`;
  }
}

/** The isolate's modules, or null when the tool's code cannot be had. */
async function workerCode(code: ToolCode) {
  const modules: Record<string, WorkerLoaderModule | string> = {};
  for (const [name, source] of Object.entries(HOST_MODULES)) modules[name] = { js: source };
  if (code.kind === "prettier") {
    const files = await code.files();
    const plugins = Object.keys(files)
      .filter((path) => path.startsWith("plugins/"))
      .sort();
    for (const [path, source] of Object.entries(files))
      modules[`prettier/${path}`] = { js: source };
    modules[ENTRY] = { js: entrySource(code, plugins) };
  } else {
    const wasm = await code.module();
    if (!wasm)
      throw new ToolUnavailable("its module is not in the store, or does not match its digest");
    modules["tool.wasm"] = { wasm };
    modules[ENTRY] = { js: entrySource(code) };
  }
  return {
    compatibilityDate: COMPATIBILITY_DATE,
    mainModule: ENTRY,
    modules,
    globalOutbound: null,
    env: {},
    limits: { cpuMs: TOOL_CPU_MS, subRequests: 0 },
  };
}

/** The tool's code could not be had: the push goes on without it. */
export class ToolUnavailable extends Error {}

interface ToolEntrypoint {
  run(request: ToolRequest): Promise<ToolResult>;
}

/** Runs `request` in the tool's isolate. Throws {@link ToolUnavailable}, or when the isolate fails. */
export async function runInIsolate(
  loader: WorkerLoader,
  code: ToolCode,
  request: ToolRequest,
): Promise<ToolResult> {
  const stub = loader.get(isolateName(code), () => workerCode(code));
  const entry = stub.getEntrypoint(undefined, {
    limits: { cpuMs: TOOL_CPU_MS, subRequests: 0 },
  }) as unknown as ToolEntrypoint;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      entry.run(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`it took longer than ${TOOL_WALL_MS / 1000} seconds`)),
          TOOL_WALL_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
