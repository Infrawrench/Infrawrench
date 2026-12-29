import { VERSION } from "../platform";
import { UserFacingError } from "../main-utils";
import { CliError } from "./context";
import { setColorEnabled, printErr, c } from "./output";
import { runEffectCli } from "./effect/run";

import { markPhase, reportTiming } from "../startup-timing";

function installTerminalGuards(): void {
  process.on("SIGHUP", () => process.exit(129));

  const onStreamError = (err: NodeJS.ErrnoException): void => {
    // An `error` listener also stops the stream error from re-throwing as an
    // uncaught exception, which would try to write to the same dead stream.
    process.exit(err.code === "EPIPE" || err.code === "EIO" ? 0 : 1);
  };
  process.stdout.on("error", onStreamError);
  process.stderr.on("error", onStreamError);

  process.on("uncaughtException", (err) => {
    try {
      printErr(c.red(err instanceof Error ? (err.stack ?? err.message) : String(err)));
    } catch {
      // stderr itself is what broke: nothing left to say it with.
    }
    process.exit(1);
  });
}

/**
 * `--no-color` anywhere among the flags (not past `--`, where it belongs to
 * a remote command). Read before parsing so help and parse errors are
 * already uncoloured; the session applies the parsed value again.
 */
function noColorRequested(argv: ReadonlyArray<string>): boolean {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).includes("--no-color");
}

// A remote command can also set the process exit code.
function cliExitStatus(commandStatus: number): number {
  if (commandStatus !== 0) return commandStatus;
  const pending = Number(process.exitCode ?? 0);
  return Number.isInteger(pending) ? pending : 1;
}

/**
 * Resolves once everything written to `stream` has left the process.
 * `process.exit` ends the process at once, without the flush Node does on its
 * own way out, and writes to a pipe are asynchronous on macOS: output past
 * the pipe's 64 KiB buffer that a slower reader had not taken yet was lost.
 * An empty write's callback runs after every write queued before it.
 */
function drained(stream: NodeJS.WriteStream): Promise<void> {
  if (stream.writableLength === 0 || stream.destroyed) return Promise.resolve();
  return new Promise((resolve) => stream.write("", () => resolve()));
}

export async function runCli(argv: ReadonlyArray<string> = process.argv.slice(2)): Promise<void> {
  markPhase("cli modules loaded");
  installTerminalGuards();
  setColorEnabled(
    !noColorRequested(argv) && process.stdout.isTTY === true && !process.env.NO_COLOR,
  );

  let exitCode: number;
  try {
    exitCode = await runEffectCli(argv, { version: VERSION });
  } catch (e) {
    if (e instanceof CliError || e instanceof UserFacingError) {
      printErr(c.red(e.message));
      exitCode = e instanceof CliError ? e.exitCode : 1;
    } else {
      printErr(c.red(e instanceof Error ? (e.stack ?? e.message) : String(e)));
      exitCode = 1;
    }
  }
  markPhase("command done");
  reportTiming();
  await Promise.all([drained(process.stdout), drained(process.stderr)]);
  process.exit(cliExitStatus(exitCode));
}
