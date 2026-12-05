/**
 * One run of a hook tool, inside its isolate: lay the files out under
 * `/work`, run the module by its ABI, and say what happened. The isolate's
 * entry (`hooks/loader.ts` writes it) calls one of these per RPC; nothing
 * here touches the Workers runtime, so the tests run it in Node.
 */
import { MemFs } from "./memfs";
import { checkFormatting, type PrettierApi } from "./prettier";
import { type ToolRequest, type ToolResult, WORK_DIR } from "./protocol";
import { runTsc } from "./tsc-host";
import { Output, runCommand, Wasi } from "./wasi";

const filesystem = (request: ToolRequest): MemFs => {
  const fs = new MemFs();
  fs.mkdirs(WORK_DIR);
  for (const file of request.files) {
    if (file.path.startsWith("/") || file.path.split("/").includes("..")) continue;
    fs.write(`${WORK_DIR}/${file.path}`, file.data);
  }
  return fs;
};

const failure = (error: unknown): string => {
  if (error instanceof RangeError) return `the tool ran out of stack: ${error.message}`;
  if (error instanceof WebAssembly.RuntimeError) return `the tool trapped: ${error.message}`;
  if (error instanceof WebAssembly.LinkError) return `the tool cannot be linked: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
};

const result = (
  exitCode: number,
  stdout: Output,
  stderr: Output,
  error: string | null,
): ToolResult => ({
  exitCode,
  stdout: stdout.text(),
  stderr: stderr.text(),
  truncated: stdout.truncated || stderr.truncated,
  problems: [],
  error,
});

/** A WASI (or WASIX) command: `_start` with the arguments. */
export function runWasiTool(
  module: WebAssembly.Module,
  name: string,
  request: ToolRequest,
): ToolResult {
  const stdout = new Output(request.maxOutputBytes);
  const stderr = new Output(request.maxOutputBytes);
  try {
    const wasi = new Wasi({
      fs: filesystem(request),
      args: [name, ...request.args],
      env: { ...request.env, PWD: WORK_DIR, HOME: WORK_DIR },
      stdout,
      stderr,
      preopens: ["/"],
    });
    const instance = new WebAssembly.Instance(module, wasi.imports(module) as WebAssembly.Imports);
    const memory = instance.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) throw new Error("the module exports no memory");
    wasi.bind(memory);
    return result(runCommand(instance), stdout, stderr, null);
  } catch (error) {
    return result(-1, stdout, stderr, failure(error));
  }
}

/** ts-rust's compiler, by its own ABI (`tsc-host.ts`). */
export function runTscTool(module: WebAssembly.Module, request: ToolRequest): ToolResult {
  const stdout = new Output(request.maxOutputBytes);
  const stderr = new Output(request.maxOutputBytes);
  try {
    const code = runTsc(module, {
      fs: filesystem(request),
      cwd: WORK_DIR,
      args: request.args,
      env: { ...request.env, PWD: WORK_DIR },
      stdout,
      stderr,
    });
    return result(code, stdout, stderr, null);
  } catch (error) {
    return result(-1, stdout, stderr, failure(error));
  }
}

/** Prettier's check on the files `request.prettier` names. */
export async function runPrettierTool(
  prettier: PrettierApi,
  plugins: readonly unknown[],
  request: ToolRequest,
): Promise<ToolResult> {
  try {
    const problems = await checkFormatting(prettier, plugins, request);
    return {
      exitCode: problems.length > 0 ? 1 : 0,
      stdout: "",
      stderr: "",
      truncated: false,
      problems,
      error: null,
    };
  } catch (error) {
    return {
      exitCode: -1,
      stdout: "",
      stderr: "",
      truncated: false,
      problems: [],
      error: failure(error),
    };
  }
}
