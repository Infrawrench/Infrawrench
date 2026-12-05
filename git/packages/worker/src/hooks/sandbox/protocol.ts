/**
 * What the repository's Durable Object and a hook tool's isolate say to each
 * other: one RPC, `run(request)`, answered with a result. Types only, so
 * both sides import it and nothing of either crosses.
 */

/** One file a tool is run on: its path from the repository's root and its bytes. */
export interface ToolFile {
  readonly path: string;
  readonly data: Uint8Array;
}

/** What one run of a tool is asked to do. */
export interface ToolRequest {
  /** Arguments after the program's name. Files are named relative to the working directory. */
  readonly args: readonly string[];
  /** The files, written under the working directory (`/work`) before the run. */
  readonly files: readonly ToolFile[];
  /** Environment variables, beside `PWD=/work`. */
  readonly env?: Readonly<Record<string, string>>;
  /** Bytes of stdout and of stderr kept; past it the rest is dropped and `truncated` is set. */
  readonly maxOutputBytes: number;
  /** For Prettier: its options per file (the repository's configuration with overrides applied). */
  readonly prettier?: ReadonlyArray<{
    readonly path: string;
    readonly options: Readonly<Record<string, unknown>>;
  }>;
}

/** One problem a tool found, against a file when it said which. */
export interface ToolProblem {
  readonly path: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly message: string;
}

export interface ToolResult {
  /** The program's exit status: 0 passed. */
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  /** Problems the runtime itself found (Prettier's), when it reports them by file. */
  readonly problems: readonly ToolProblem[];
  /**
   * Why the tool could not run to the end: a trap, a missing import, a
   * stack overflow. Then nothing it said is a verdict on the files.
   */
  readonly error: string | null;
}

/** The working directory a tool runs in, which holds the repository's files. */
export const WORK_DIR = "/work";
