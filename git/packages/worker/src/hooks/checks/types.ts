/**
 * What a hook check is to the push that runs it. A built-in check is one
 * module here, keyed by the contract's `HookCheck` in `index.ts`; a tool a
 * repository adds is made from its setting by `tool.ts`. Both answer the
 * same two questions: can it run here, and what is wrong with these files.
 */
import type { R2Bucket, WorkerLoader } from "@cloudflare/workers-types/index";

/** The bindings a check may use. Absent ones make the checks that need them unavailable. */
export interface HookEnv {
  /** Dynamic Workers (`worker_loaders`): every check that is not native. */
  readonly loader: WorkerLoader | undefined;
  /** The CI runners' builtin store, read-only (`CI_TOOLS`). */
  readonly ciTools: R2Bucket | undefined;
  /** The forge's own bucket: Prettier's files and repositories' modules. */
  readonly objects: R2Bucket;
}

export interface HookFile {
  /** From the repository's root, `/`-separated. */
  readonly path: string;
  readonly data: Uint8Array;
}

export interface HookProblem {
  /** A file the check was given, or null for the run as a whole. */
  readonly path: string | null;
  readonly line: number | null;
  readonly column: number | null;
  readonly message: string;
}

export type Availability =
  | { readonly available: true; readonly version: string | null }
  | { readonly available: false; readonly reason: string };

export type CheckOutcome =
  | { readonly kind: "ran"; readonly problems: readonly HookProblem[] }
  /** It could not run (its module is missing, the isolate failed): the push goes on without it. */
  | { readonly kind: "skipped"; readonly reason: string };

export interface CheckInput {
  readonly files: readonly HookFile[];
  /**
   * A file at the root of the pushed commit (`.prettierrc`), when the check
   * named it in `rootFiles`; null when the commit has none.
   */
  readonly rootFile: (name: string) => Uint8Array | null;
}

export interface HookRunner {
  /** Files at the root of the commit the check reads, such as its configuration. */
  readonly rootFiles: readonly string[];
  available(env: HookEnv): Promise<Availability>;
  run(env: HookEnv, input: CheckInput): Promise<CheckOutcome>;
}
