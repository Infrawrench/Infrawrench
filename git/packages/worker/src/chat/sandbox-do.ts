/**
 * One chat's container: a Durable Object of class `ChatSandboxDO`
 * (`idFromName(chatId)`) that owns a Cloudflare Container under the
 * `durable_object` scheduling policy (`wrangler.jsonc` `containers`), on
 * Cloudflare's managed image {@link IMAGE}: Node.js 24 on Debian Trixie
 * slim. Anything else a command needs it installs with `apt-get`.
 *
 * It knows nothing of people, repositories or access: the front Worker
 * (`./sandbox.ts`) decides who may have one and hands it the code as a tar
 * stream. What it enforces itself is time: every container has a hard end
 * (`deadline`, an alarm that destroys it, whatever it is doing) and stops
 * sooner when nothing asks it anything (`setInactivityTimeout`). Each command
 * runs under `timeout`, which kills what it started. Its output is read as it
 * is printed: the end of it is kept for the answer, and what arrives is
 * passed on in bounded pieces for the person to watch, so a command that
 * prints gigabytes fills neither the object's memory nor the page.
 *
 * Nothing secret goes in: no token, no credential, no environment of the
 * Worker's. The code arrives as the archive the person could download, so a
 * secret file is in it as its pointer, never its contents.
 */
import { DurableObject } from "cloudflare:workers";
import type {
  Container,
  DurableObjectState,
  ExecOutput,
  ReadableStream as WorkerReadableStream,
} from "@cloudflare/workers-types/index";
import type { Env } from "../env";
import { type OutputListener, readOutput } from "./output";
import { READ_AHEAD_BYTES, readAhead } from "./read-ahead";

/** Where the code is, and where commands start. */
export const WORKSPACE = "/workspace";

/** `start()`'s options under the `durable_object` policy, which the installed types predate. */
interface StartOptions {
  readonly image: string;
  readonly instance: string;
  readonly enableInternet: boolean;
  readonly entrypoint?: readonly string[];
}

/** Cloudflare's managed image: Node.js 24 on Debian Trixie slim, no Dockerfile to build. */
export const IMAGE = "cloudflare/debian-trixie";

export interface PrepareOptions {
  /** Milliseconds since the epoch: the container is destroyed then, whatever it is doing. */
  readonly deadline: number;
  readonly idleMs: number;
  readonly instance: string;
}

export type { OutputListener };

export interface CommandResult {
  readonly exitCode: number;
  /** Standard output and error together, the end of it. */
  readonly output: string;
  /** Bytes the command printed in all. */
  readonly bytes: number;
  /** `exitCode` 124 or 137: `timeout` stopped it. */
  readonly timedOut: boolean;
}

/**
 * Runs `$1` under `timeout`, standard error into standard output. The
 * command travels as an argument, never spliced into the script; its exit
 * code is the process's.
 */
const RUN_SCRIPT = 'timeout --kill-after=5 "$2" bash -lc "$1" 2>&1 </dev/null';

const decoder = new TextDecoder();

export class ChatSandboxDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A restarted object starts without the timeout the running container was given.
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(async () => {
        const idle = await ctx.storage.get<number>("idleMs");
        if (idle) await container.setInactivityTimeout(idle);
      });
    }
  }

  private get container(): Container {
    const container = this.ctx.container;
    if (!container) throw new Error("This Worker has no container configured");
    return container;
  }

  /** Whether the container runs, and until when it may. */
  async status(): Promise<{ readonly running: boolean; readonly deadline: number | null }> {
    const deadline = (await this.ctx.storage.get<number>("deadline")) ?? null;
    return { running: this.ctx.container?.running ?? false, deadline };
  }

  /**
   * Starts a fresh container and unpacks `archive` (a gzipped tar with one
   * top-level directory) into {@link WORKSPACE}. A container already running
   * is destroyed first: a chat has one, filled from one commit.
   */
  async prepare(
    archive: WorkerReadableStream<Uint8Array>,
    options: PrepareOptions,
  ): Promise<{ readonly ok: boolean; readonly message: string }> {
    const container = this.container;
    if (container.running) await container.destroy();
    const start: StartOptions = {
      image: IMAGE,
      instance: options.instance,
      // Installing a project's dependencies needs the registry. The container
      // holds no credential, and the code it holds is what the person can read.
      enableInternet: true,
      entrypoint: ["sleep", "infinity"],
    };
    container.start(start as unknown as Parameters<Container["start"]>[0]);
    // From here the archive is built while the container starts.
    const code = readAhead(archive as unknown as ReadableStream<Uint8Array>, READ_AHEAD_BYTES);
    await container.setInactivityTimeout(options.idleMs);
    await this.ctx.storage.put({ deadline: options.deadline, idleMs: options.idleMs });
    await this.ctx.storage.setAlarm(options.deadline);
    let result: ExecOutput;
    try {
      const unpack = await container.exec(
        [
          "sh",
          "-c",
          `mkdir -p ${WORKSPACE} && tar -xzf - -C ${WORKSPACE} --strip-components=1 --no-same-owner`,
        ],
        { stdin: code as never, stdout: "ignore", stderr: "pipe" },
      );
      result = await unpack.output();
    } finally {
      // When the exec never took the stream, what is read ahead is let go. (Taken, it is
      // the exec's: locked, `cancel` refuses, and the exec ends its input with it.)
      await code.cancel().catch(() => undefined);
    }
    if (result.exitCode !== 0) {
      return {
        ok: false,
        message: `unpacking the code failed: ${decoder.decode(result.stderr).slice(-500)}`,
      };
    }
    return { ok: true, message: "ready" };
  }

  /**
   * One command, in {@link WORKSPACE}, with `bash -lc`. Its output goes to
   * `onOutput` as it is printed (an RPC stub of the caller's function), and
   * the end of it comes back with the exit code.
   */
  async run(
    command: string,
    seconds: number,
    outputChars: number,
    onOutput?: OutputListener,
    env?: Readonly<Record<string, string>>,
  ): Promise<CommandResult> {
    const container = this.container;
    if (!container.running) {
      return { exitCode: -1, output: "", bytes: 0, timedOut: false };
    }
    const process = await container.exec(
      ["bash", "-c", RUN_SCRIPT, "iw", command, String(seconds)],
      {
        cwd: WORKSPACE,
        stdout: "pipe",
        stderr: "ignore",
        ...(env ? { env: { ...env } } : {}),
        // `timeout` ends it first; this is for a container that stopped answering.
        signal: AbortSignal.timeout((seconds + 30) * 1000) as never,
      },
    );
    const { output, bytes } = process.stdout
      ? await readOutput(
          process.stdout as unknown as ReadableStream<Uint8Array>,
          outputChars,
          onOutput,
        )
      : { output: "", bytes: 0 };
    const exitCode = await process.exitCode;
    return {
      exitCode: Number.isFinite(exitCode) ? exitCode : -1,
      output,
      bytes,
      timedOut: exitCode === 124 || exitCode === 137,
    };
  }

  /** Writes a file under {@link WORKSPACE}. `path` is relative, and checked by the caller. */
  async writeFile(
    path: string,
    content: string,
  ): Promise<{ readonly ok: boolean; readonly message: string }> {
    const container = this.container;
    if (!container.running) return { ok: false, message: "the container is not running" };
    const process = await container.exec(
      ["bash", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "iw", path],
      {
        cwd: WORKSPACE,
        stdin: new Response(content).body as never,
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const result = await process.output();
    return result.exitCode === 0
      ? { ok: true, message: "written" }
      : { ok: false, message: decoder.decode(result.stderr).slice(-500) };
  }

  /** Reads a UTF-8 file from the container up to `maxBytes` (default 32 MiB). */
  async readFile(
    path: string,
    maxBytes = 32 * 1024 * 1024,
  ): Promise<{ readonly ok: boolean; readonly text?: string; readonly message?: string }> {
    const container = this.container;
    if (!container.running) return { ok: false, message: "the container is not running" };
    const process = await container.exec(["cat", "--", path], {
      cwd: WORKSPACE,
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.timeout(60_000) as never,
    });
    const result = await process.output();
    if (result.exitCode !== 0) {
      return {
        ok: false,
        message: decoder.decode(result.stderr).slice(-500) || `cat exited with ${result.exitCode}`,
      };
    }
    if (result.stdout.byteLength > maxBytes) {
      return {
        ok: false,
        message: `artifact ${path} exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB limit (${result.stdout.byteLength} bytes)`,
      };
    }
    return { ok: true, text: decoder.decode(result.stdout) };
  }

  /** Destroys the container and everything in it. */
  async stop(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.delete(["deadline", "idleMs"]);
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }

  /** The hard end of a container's life. */
  override async alarm(): Promise<void> {
    const deadline = await this.ctx.storage.get<number>("deadline");
    if (deadline !== undefined && Date.now() < deadline) {
      await this.ctx.storage.setAlarm(deadline);
      return;
    }
    await this.stop();
  }
}
