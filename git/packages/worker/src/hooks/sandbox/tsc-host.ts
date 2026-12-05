/**
 * The host side of ts-rust's wasm ABI (`crates/ts_wasm`), the CI runners'
 * TypeScript builtin (`abi: tsc-host`), over {@link MemFs}. A port of the
 * runner's `ci-runner/crates/iwci-runtime/src/tsc.rs`, which says where each
 * rule comes from:
 *
 * - The module is a `wasm32-wasip1` cdylib: write a request into the buffer
 *   `ts_input(len)` returns, call `ts_run()`. `_initialize` first, when it
 *   is exported.
 * - The request is NUL-separated UTF-8: cwd, the decimal flags, the
 *   arguments. Flags are 0 here: diagnostics come as tsc's text on stdout.
 * - Every file operation is `ts_host.fs(op, ptr, len)`, which answers the
 *   result's length (kept for `ts_host.fs_take(ptr)`), -1 on failure, or
 *   `-2 - n` for an error text of `n` bytes.
 * - Only a small WASI shim: no arguments, the environment, clocks, random
 *   bytes, fds 1 and 2, `proc_exit`. Everything else answers ENOSYS.
 */
import { type MemFs, parentOf, resolve } from "./memfs";
import { type Output, ProcExit } from "./wasi";

const OP_READ = 0;
const OP_STAT = 1;
const OP_READ_DIR = 2;
const OP_REALPATH = 3;
const OP_WRITE = 4;
const OP_APPEND = 5;
const OP_REMOVE = 6;
const OP_CHTIMES = 7;

const SUCCESS = 0;
const EBADF = 8;
const ENOSYS = 52;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface TscOptions {
  readonly fs: MemFs;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdout: Output;
  readonly stderr: Output;
}

type Reply = { readonly ok: Uint8Array } | { readonly error: string } | null;

/** One file operation, as `fs_call` answers it. */
export function fsCall(fs: MemFs, op: number, request: Uint8Array): Reply {
  const text = decoder.decode(request);
  switch (op) {
    case OP_READ: {
      const path = resolve("/", text);
      const node = path === null ? undefined : fs.get(path);
      return node?.kind === "file" ? { ok: node.data } : null;
    }
    case OP_STAT: {
      const path = resolve("/", text);
      const node = path === null ? undefined : fs.get(path);
      if (!node) return null;
      const line = node.kind === "dir" ? "d 0 0" : `f ${node.data.length} ${node.mtime.toString()}`;
      return { ok: encoder.encode(line) };
    }
    case OP_READ_DIR: {
      const path = resolve("/", text);
      const node = path === null ? undefined : fs.get(path);
      if (path === null || node?.kind !== "dir") return null;
      const parts: string[] = [];
      for (const name of fs.list(path)) {
        const child = fs.get(`${path === "/" ? "" : path}/${name}`);
        parts.push(`${child?.kind === "dir" ? "d" : "f"}${name}\0`);
      }
      return { ok: encoder.encode(parts.join("")) };
    }
    case OP_REALPATH: {
      const path = resolve("/", text);
      return path !== null && fs.get(path) ? { ok: encoder.encode(path) } : null;
    }
    case OP_WRITE:
    case OP_APPEND: {
      const nul = request.indexOf(0);
      const name = decoder.decode(nul < 0 ? request : request.subarray(0, nul));
      const data = nul < 0 ? new Uint8Array(0) : request.slice(nul + 1);
      const path = resolve("/", name);
      if (path === null) return { error: `open ${name}: invalid argument` };
      const existing = fs.get(path);
      if (existing?.kind === "dir") return { error: `open ${path}: is a directory` };
      let bytes = data;
      if (op === OP_APPEND && existing?.kind === "file") {
        bytes = new Uint8Array(existing.data.length + data.length);
        bytes.set(existing.data);
        bytes.set(data, existing.data.length);
      }
      if (!fs.mkdirs(parentOf(path))) return { error: `mkdir ${parentOf(path)}: not a directory` };
      return fs.write(path, bytes) ? { ok: new Uint8Array(0) } : { error: `open ${path}: failed` };
    }
    case OP_REMOVE: {
      const path = resolve("/", text);
      if (path === null) return null;
      fs.removeAll(path);
      return { ok: new Uint8Array(0) };
    }
    case OP_CHTIMES: {
      const path = resolve("/", text.split("\0")[0] ?? "");
      if (path === null || !fs.get(path))
        return { error: `chtimes ${text}: no such file or directory` };
      fs.touch(path);
      return { ok: new Uint8Array(0) };
    }
    default:
      return null;
  }
}

/** Runs the compiler once. Its exit status; a {@link ProcExit} is turned into one. */
export function runTsc(module: WebAssembly.Module, options: TscOptions): number {
  let memory: WebAssembly.Memory | null = null;
  let staged: Uint8Array = new Uint8Array(0);
  const started = BigInt(Date.now()) * 1_000_000n;
  let monotonic = 0n;
  const environ = Object.entries(options.env).map(([k, v]) => encoder.encode(`${k}=${v}\0`));

  const mem = () => {
    if (!memory) throw new Error("the tsc module's memory is not bound");
    return memory;
  };
  const view = () => new DataView(mem().buffer);
  const bytes = (ptr: number, len: number) => new Uint8Array(mem().buffer, ptr, len);

  const wasi: Record<string, (...args: never[]) => number> = {
    args_sizes_get: (count: number, size: number) => {
      view().setUint32(count, 0, true);
      view().setUint32(size, 0, true);
      return SUCCESS;
    },
    args_get: () => SUCCESS,
    environ_sizes_get: (count: number, size: number) => {
      view().setUint32(count, environ.length, true);
      view().setUint32(
        size,
        environ.reduce((sum, entry) => sum + entry.length, 0),
        true,
      );
      return SUCCESS;
    },
    environ_get: (ptrs: number, buf: number) => {
      let at = buf;
      environ.forEach((entry, i) => {
        view().setUint32(ptrs + i * 4, at, true);
        bytes(at, entry.length).set(entry);
        at += entry.length;
      });
      return SUCCESS;
    },
    clock_time_get: (id: number, _precision: bigint, ptr: number) => {
      monotonic += 1_000n;
      view().setBigUint64(ptr, id === 0 ? started + monotonic : monotonic, true);
      return SUCCESS;
    },
    clock_res_get: (_id: number, ptr: number) => {
      view().setBigUint64(ptr, 1_000n, true);
      return SUCCESS;
    },
    random_get: (ptr: number, len: number) => {
      for (let at = 0; at < len; at += 65536) {
        crypto.getRandomValues(
          bytes(ptr + at, Math.min(65536, len - at)) as Uint8Array<ArrayBuffer>,
        );
      }
      return SUCCESS;
    },
    fd_write: (fd: number, iovs: number, count: number, nwritten: number) => {
      if (fd !== 1 && fd !== 2) return EBADF;
      const out = fd === 1 ? options.stdout : options.stderr;
      let total = 0;
      for (let i = 0; i < count; i++) {
        const ptr = view().getUint32(iovs + i * 8, true);
        const len = view().getUint32(iovs + i * 8 + 4, true);
        out.push(bytes(ptr, len));
        total += len;
      }
      view().setUint32(nwritten, total, true);
      return SUCCESS;
    },
    fd_fdstat_get: (fd: number, ptr: number) => {
      if (fd > 2) return EBADF;
      bytes(ptr, 24).fill(0);
      return SUCCESS;
    },
    fd_prestat_get: () => EBADF,
    proc_exit: (code: number) => {
      throw new ProcExit(code);
    },
    sched_yield: () => SUCCESS,
    poll_oneoff: (_in: number, _out: number, _count: number, nevents: number) => {
      view().setUint32(nevents, 0, true);
      return SUCCESS;
    },
  };

  const imports: Record<string, Record<string, unknown>> = {
    ts_host: {
      fs: (op: number, ptr: number, len: number): number => {
        const reply = fsCall(options.fs, op, bytes(ptr, len).slice());
        if (reply === null) return -1;
        if ("error" in reply) {
          staged = encoder.encode(reply.error);
          return -2 - staged.length;
        }
        staged = reply.ok;
        return staged.length;
      },
      fs_take: (ptr: number): void => {
        bytes(ptr, staged.length).set(staged);
        staged = new Uint8Array(0);
      },
    },
  };
  for (const entry of WebAssembly.Module.imports(module)) {
    if (entry.kind !== "function" || entry.module === "ts_host") continue;
    const fn = entry.module === "wasi_snapshot_preview1" ? wasi[entry.name] : undefined;
    (imports[entry.module] ??= {})[entry.name] = fn ?? (() => ENOSYS);
  }

  const instance = new WebAssembly.Instance(module, imports as WebAssembly.Imports);
  const exported = instance.exports as Record<string, unknown>;
  if (!(exported.memory instanceof WebAssembly.Memory)) {
    throw new Error("the tsc module exports no memory");
  }
  memory = exported.memory;
  const call = (name: string, ...args: number[]): number => {
    const fn = exported[name];
    if (typeof fn !== "function") throw new Error(`the tsc module lacks ${name}`);
    return (fn as (...a: number[]) => number)(...args);
  };

  const request = encoder.encode([options.cwd, "0", ...options.args].join("\0"));
  try {
    if (typeof exported._initialize === "function") call("_initialize");
    const ptr = call("ts_input", request.length);
    bytes(ptr, request.length).set(request);
    return call("ts_run");
  } catch (error) {
    if (error instanceof ProcExit) return error.code;
    throw error;
  }
}
