/**
 * Server-side type checking for a workflow's source against its generated
 * `infra.d.ts`.
 *
 * The Monaco editor already type-checks interactively in the browser, but
 * non-interactive authors (the MCP / chat `write_workflow` tool, scripts, the
 * HTTP API) have no editor. This runs the same check headlessly so a workflow
 * can be rejected (with real diagnostics) before it is ever saved.
 *
 * The compiler options mirror {@link file://../../ui/src/workflows/WorkflowEditorView.tsx}
 * exactly (target ESNext, `lib: ["es2020"]`, non-strict) so the diagnostics an
 * agent sees are the diagnostics a human would see in the editor.
 */
import ts from "@typescript/typescript6";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkVirtualWorkflow,
  ROOT_LIB,
  type TypecheckWorkflowOptions,
  type TypecheckResult,
} from "./typecheck-core.js";
export type {
  TypecheckWorkflowOptions,
  TypecheckResult,
  WorkflowDiagnostic,
} from "./typecheck-core.js";

/** Only ever read files matching this out of the resolved lib directory. */
const LIB_FILE_RE = /^lib\..*\.d\.ts$/;

let cachedLibDir: string | null | undefined;

/**
 * Where to look for `lib.*.d.ts`, in order. Bundled services (esbuild) lose the
 * ability to resolve the TypeScript package at runtime (lib files are data,
 * not code) so `scripts/copy-ts-libs.mjs` drops them next to the bundle and
 * candidate #2 (sibling `ts-libs/`) finds them there.
 *
 * Note: `@typescript/typescript6` re-exports `typescript@^6` via
 * `@typescript/old`; its package-root `lib/` only has JS stubs. Always use
 * `getDefaultLibFilePath` (not `dirname(require.resolve(...))`) for the real
 * `lib.*.d.ts` directory.
 */
function libDirCandidates(): string[] {
  const out: string[] = [];
  const override = process.env["INFRAWRENCH_TS_LIB_DIR"];
  if (override) out.push(override);
  try {
    out.push(join(dirname(fileURLToPath(import.meta.url)), "ts-libs"));
  } catch {
    /* import.meta.url unavailable (CJS interop): skip */
  }
  try {
    out.push(dirname(ts.getDefaultLibFilePath({})));
  } catch {
    /* ts.sys unavailable: skip */
  }
  return out;
}

/** True when `dir` actually holds the standard library we check against. */
function hasStandardLib(dir: string): boolean {
  return !!dir && existsSync(join(dir, ROOT_LIB));
}

/** The directory holding `lib.*.d.ts`, or null when none could be found. */
export function resolveTsLibDir(): string | null {
  if (cachedLibDir !== undefined) return cachedLibDir;
  cachedLibDir = libDirCandidates().find(hasStandardLib) ?? null;
  return cachedLibDir;
}

/**
 * Type-check a workflow body. Returns editor-equivalent diagnostics positioned
 * against the *original* source (1-based line/column).
 */
export function typecheckWorkflow(opts: TypecheckWorkflowOptions): TypecheckResult {
  // An override that doesn't actually hold the libs degrades the same way a
  // missing install does, never silently pass off a lib-less check as a real one.
  const override = opts.libDir;
  const libDir = override ? (hasStandardLib(override) ? override : null) : resolveTsLibDir();
  const readLib = (fileName: string): string | undefined => {
    if (!libDir) return undefined;
    if (dirname(fileName) !== libDir || !LIB_FILE_RE.test(basename(fileName))) return undefined;
    try {
      return readFileSync(fileName, "utf8");
    } catch {
      return undefined;
    }
  };

  return checkVirtualWorkflow(opts, libDir, readLib, libDir ? join(libDir, ROOT_LIB) : ROOT_LIB);
}
