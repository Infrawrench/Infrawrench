/**
 * WASI preview 1 over {@link MemFs}, for the hook tools a push runs: the
 * CI runners' builtins (gofmt is Go's `GOOS=wasip1`) and a repository's own
 * `wasi` or `wasix` modules. It runs inside the tool's isolate.
 *
 * - **Files**: one preopened directory, `/` (fd 3), holding the working
 *   directory `/work`. Reads, writes, directories, renames and removals are
 *   all real, in memory. No links: `path_readlink` says a path is not one,
 *   and making one is refused.
 * - **Streams**: stdin is empty, stdout and stderr are kept up to a cap.
 * - **Time never stands still.** A Worker's clock does not move while code
 *   runs, so the monotonic clock is the host's own: it ticks a microsecond
 *   at every read, and `poll_oneoff` moves it to the earliest deadline it
 *   was asked to wait for and answers at once. A tool that sleeps finishes;
 *   one that waits on a file descriptor is told it is ready.
 * - **Everything else answers ENOSYS**, as the runner's tsc host does:
 *   sockets, `proc_raise`, and every `wasix_32v1`/`wasix_64v1` import. A
 *   WASIX module that only uses what preview 1 has runs; one that needs
 *   threads, processes or sockets gets ENOSYS where it asks, which an
 *   isolate could not give it anyway.
 * - **`proc_exit`** ends the run with its code, as a thrown {@link ProcExit}.
 */
import { type MemFs, parentOf, resolve } from "./memfs";

const SUCCESS = 0;
const EACCES = 2;
const EBADF = 8;
const EEXIST = 20;
const EINVAL = 28;
const EISDIR = 31;
const ENOENT = 44;
const ENOSYS = 52;
const ENOTDIR = 54;
const ENOTEMPTY = 55;
const ENOTSUP = 58;
const EPERM = 63;
const ESPIPE = 70;

const FILETYPE_CHARACTER_DEVICE = 2;
const FILETYPE_DIRECTORY = 3;
const FILETYPE_REGULAR_FILE = 4;

const OFLAGS_CREAT = 1;
const OFLAGS_DIRECTORY = 2;
const OFLAGS_EXCL = 4;
const OFLAGS_TRUNC = 8;
const FDFLAGS_APPEND = 1;

const ALL_RIGHTS = 0xffff_ffff_ffff_ffffn;

/** `proc_exit`, carried out of the guest as an exception. */
export class ProcExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

type Fd =
  | { readonly kind: "stdin" }
  | { readonly kind: "out"; readonly stream: Output }
  | { readonly kind: "dir"; readonly path: string; readonly preopen: string | null }
  | { readonly kind: "file"; readonly path: string; pos: number; readonly append: boolean };

/** stdout or stderr: kept up to a cap. */
export class Output {
  private readonly chunks: Uint8Array[] = [];
  private kept = 0;
  truncated = false;
  private readonly cap: number;

  constructor(cap: number) {
    this.cap = cap;
  }

  push(bytes: Uint8Array): void {
    const room = this.cap - this.kept;
    if (room <= 0) {
      if (bytes.length > 0) this.truncated = true;
      return;
    }
    const piece = bytes.length > room ? bytes.slice(0, room) : bytes.slice();
    if (piece.length < bytes.length) this.truncated = true;
    this.chunks.push(piece);
    this.kept += piece.length;
  }

  text(): string {
    const all = new Uint8Array(this.kept);
    let at = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    return new TextDecoder().decode(all);
  }
}

export interface WasiOptions {
  readonly fs: MemFs;
  /** argv, the program's name first. */
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdout: Output;
  readonly stderr: Output;
  /** Directories offered to the guest as preopens, in order from fd 3. */
  readonly preopens: readonly string[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The namespaces WASI and WASIX import from. */
const WASI_MODULES = new Set(["wasi_snapshot_preview1", "wasi_unstable"]);
const WASIX_MODULES = new Set(["wasix_32v1", "wasix_64v1"]);

export class Wasi {
  private memory: WebAssembly.Memory | null = null;
  private readonly fds = new Map<number, Fd>();
  private nextFd: number;
  /** The monotonic clock, in nanoseconds since the run began. */
  private monotonic = 0n;
  private readonly started = BigInt(Date.now()) * 1_000_000n;
  private readonly argv: Uint8Array[];
  private readonly environ: Uint8Array[];
  private readonly options: WasiOptions;

  constructor(options: WasiOptions) {
    this.options = options;
    this.fds.set(0, { kind: "stdin" });
    this.fds.set(1, { kind: "out", stream: options.stdout });
    this.fds.set(2, { kind: "out", stream: options.stderr });
    let fd = 3;
    for (const dir of options.preopens) {
      this.fds.set(fd++, { kind: "dir", path: dir, preopen: dir });
    }
    this.nextFd = fd;
    this.argv = options.args.map((arg) => encoder.encode(`${arg}\0`));
    this.environ = Object.entries(options.env).map(([key, value]) =>
      encoder.encode(`${key}=${value}\0`),
    );
  }

  /** The guest's memory, once it is instantiated. */
  bind(memory: WebAssembly.Memory): void {
    this.memory = memory;
  }

  /**
   * Import objects for every WASI and WASIX function `module` imports. An
   * import from any other namespace is left out; `extra` supplies those.
   */
  imports(module: WebAssembly.Module): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    const calls = this.calls();
    for (const entry of WebAssembly.Module.imports(module)) {
      if (entry.kind !== "function") continue;
      const wasi = WASI_MODULES.has(entry.module);
      if (!wasi && !WASIX_MODULES.has(entry.module)) continue;
      const fn = wasi ? calls[entry.name] : undefined;
      (out[entry.module] ??= {})[entry.name] = fn ?? (() => ENOSYS);
    }
    return out;
  }

  private view(): DataView {
    if (!this.memory) throw new Error("the guest's memory is not bound");
    return new DataView(this.memory.buffer);
  }

  private bytes(ptr: number, len: number): Uint8Array {
    if (!this.memory) throw new Error("the guest's memory is not bound");
    return new Uint8Array(this.memory.buffer, ptr, len);
  }

  private string(ptr: number, len: number): string {
    return decoder.decode(this.bytes(ptr, len));
  }

  private tick(): bigint {
    this.monotonic += 1_000n;
    return this.monotonic;
  }

  private now(id: number): bigint {
    const mono = this.tick();
    // Clock 0 is wall time: the run's start, moved on by what the monotonic clock counted.
    return id === 0 ? this.started + mono : mono;
  }

  /** The directory a path is looked up from, and the absolute path. */
  private at(fd: number, ptr: number, len: number): { path: string } | { errno: number } {
    const dir = this.fds.get(fd);
    if (!dir) return { errno: EBADF };
    if (dir.kind !== "dir") return { errno: ENOTDIR };
    const path = resolve(dir.path, this.string(ptr, len));
    if (path === null) return { errno: EINVAL };
    // Nothing above a preopen is reachable from it.
    const root = dir.preopen ?? dir.path;
    if (root !== "/" && path !== root && !path.startsWith(`${root}/`)) return { errno: EPERM };
    return { path };
  }

  private writeFilestat(ptr: number, path: string): number {
    const node = this.options.fs.get(path);
    if (!node) return ENOENT;
    const view = this.view();
    for (let i = 0; i < 64; i += 8) view.setBigUint64(ptr + i, 0n, true);
    view.setBigUint64(ptr + 8, BigInt(inodeOf(path)), true);
    view.setUint8(ptr + 16, node.kind === "dir" ? FILETYPE_DIRECTORY : FILETYPE_REGULAR_FILE);
    view.setBigUint64(ptr + 24, 1n, true);
    view.setBigUint64(ptr + 32, BigInt(node.kind === "file" ? node.data.length : 0), true);
    const time = this.started + (node.kind === "file" ? node.mtime * 1_000n : 0n);
    view.setBigUint64(ptr + 40, time, true);
    view.setBigUint64(ptr + 48, time, true);
    view.setBigUint64(ptr + 56, time, true);
    return SUCCESS;
  }

  /** Gathers the iovecs at `iovs` into one copy. */
  private gather(iovs: number, count: number): Uint8Array {
    const view = this.view();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (let i = 0; i < count; i++) {
      const ptr = view.getUint32(iovs + i * 8, true);
      const len = view.getUint32(iovs + i * 8 + 4, true);
      parts.push(this.bytes(ptr, len).slice());
      total += len;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  /** Scatters `data` into the iovecs at `iovs`; the bytes placed. */
  private scatter(iovs: number, count: number, data: Uint8Array): number {
    const view = this.view();
    let at = 0;
    for (let i = 0; i < count && at < data.length; i++) {
      const ptr = view.getUint32(iovs + i * 8, true);
      const len = view.getUint32(iovs + i * 8 + 4, true);
      const piece = data.subarray(at, at + len);
      this.bytes(ptr, piece.length).set(piece);
      at += piece.length;
    }
    return at;
  }

  private fileOf(fd: number): Extract<Fd, { kind: "file" }> | number {
    const entry = this.fds.get(fd);
    if (!entry) return EBADF;
    if (entry.kind === "dir") return EISDIR;
    if (entry.kind !== "file") return ESPIPE;
    return entry;
  }

  private writeAt(path: string, offset: number, data: Uint8Array): void {
    const node = this.options.fs.get(path);
    if (node?.kind !== "file") return;
    const end = offset + data.length;
    if (end > node.data.length) {
      const grown = new Uint8Array(end);
      grown.set(node.data);
      node.data = grown;
    }
    node.data.set(data, offset);
    this.options.fs.touch(path);
  }

  private calls(): Record<string, (...args: never[]) => number> {
    const fs = this.options.fs;
    const u32 = (ptr: number, value: number) => this.view().setUint32(ptr, value, true);
    const u64 = (ptr: number, value: bigint) => this.view().setBigUint64(ptr, value, true);
    const strings = (list: Uint8Array[], ptrs: number, buf: number) => {
      let at = buf;
      list.forEach((entry, i) => {
        u32(ptrs + i * 4, at);
        this.bytes(at, entry.length).set(entry);
        at += entry.length;
      });
      return SUCCESS;
    };
    const sizes = (list: Uint8Array[], count: number, size: number) => {
      u32(count, list.length);
      u32(
        size,
        list.reduce((sum, entry) => sum + entry.length, 0),
      );
      return SUCCESS;
    };

    return {
      args_get: (ptrs: number, buf: number) => strings(this.argv, ptrs, buf),
      args_sizes_get: (count: number, size: number) => sizes(this.argv, count, size),
      environ_get: (ptrs: number, buf: number) => strings(this.environ, ptrs, buf),
      environ_sizes_get: (count: number, size: number) => sizes(this.environ, count, size),

      clock_res_get: (_id: number, ptr: number) => {
        u64(ptr, 1_000n);
        return SUCCESS;
      },
      clock_time_get: (id: number, _precision: bigint, ptr: number) => {
        u64(ptr, this.now(id));
        return SUCCESS;
      },

      fd_advise: () => SUCCESS,
      fd_allocate: () => SUCCESS,
      fd_datasync: () => SUCCESS,
      fd_sync: () => SUCCESS,
      fd_fdstat_set_flags: () => SUCCESS,
      fd_fdstat_set_rights: () => SUCCESS,
      fd_filestat_set_times: () => SUCCESS,

      fd_close: (fd: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        if (entry.kind === "dir" && entry.preopen !== null) return ENOTSUP;
        this.fds.delete(fd);
        return SUCCESS;
      },

      fd_fdstat_get: (fd: number, ptr: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        const view = this.view();
        const type =
          entry.kind === "dir"
            ? FILETYPE_DIRECTORY
            : entry.kind === "file"
              ? FILETYPE_REGULAR_FILE
              : FILETYPE_CHARACTER_DEVICE;
        view.setUint8(ptr, type);
        view.setUint8(ptr + 1, 0);
        view.setUint16(ptr + 2, entry.kind === "file" && entry.append ? FDFLAGS_APPEND : 0, true);
        view.setUint32(ptr + 4, 0, true);
        view.setBigUint64(ptr + 8, ALL_RIGHTS, true);
        view.setBigUint64(ptr + 16, ALL_RIGHTS, true);
        return SUCCESS;
      },

      fd_filestat_get: (fd: number, ptr: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        if (entry.kind === "dir" || entry.kind === "file")
          return this.writeFilestat(ptr, entry.path);
        const view = this.view();
        for (let i = 0; i < 64; i += 8) view.setBigUint64(ptr + i, 0n, true);
        view.setUint8(ptr + 16, FILETYPE_CHARACTER_DEVICE);
        return SUCCESS;
      },

      fd_filestat_set_size: (fd: number, size: bigint) => {
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const node = fs.get(file.path);
        if (node?.kind !== "file") return EBADF;
        const length = Number(size);
        const next = new Uint8Array(length);
        next.set(node.data.subarray(0, Math.min(length, node.data.length)));
        node.data = next;
        fs.touch(file.path);
        return SUCCESS;
      },

      fd_prestat_get: (fd: number, ptr: number) => {
        const entry = this.fds.get(fd);
        if (!entry || entry.kind !== "dir" || entry.preopen === null) return EBADF;
        this.view().setUint8(ptr, 0);
        u32(ptr + 4, encoder.encode(entry.preopen).length);
        return SUCCESS;
      },
      fd_prestat_dir_name: (fd: number, ptr: number, len: number) => {
        const entry = this.fds.get(fd);
        if (!entry || entry.kind !== "dir" || entry.preopen === null) return EBADF;
        const name = encoder.encode(entry.preopen);
        this.bytes(ptr, Math.min(len, name.length)).set(name.subarray(0, len));
        return SUCCESS;
      },

      fd_read: (fd: number, iovs: number, count: number, nread: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        if (entry.kind === "stdin") {
          u32(nread, 0);
          return SUCCESS;
        }
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const node = fs.get(file.path);
        if (node?.kind !== "file") return EBADF;
        const placed = this.scatter(iovs, count, node.data.subarray(file.pos));
        file.pos += placed;
        u32(nread, placed);
        return SUCCESS;
      },
      fd_pread: (fd: number, iovs: number, count: number, offset: bigint, nread: number) => {
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const node = fs.get(file.path);
        if (node?.kind !== "file") return EBADF;
        u32(nread, this.scatter(iovs, count, node.data.subarray(Number(offset))));
        return SUCCESS;
      },

      fd_write: (fd: number, iovs: number, count: number, nwritten: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        const data = this.gather(iovs, count);
        if (entry.kind === "out") {
          entry.stream.push(data);
          u32(nwritten, data.length);
          return SUCCESS;
        }
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const node = fs.get(file.path);
        if (node?.kind !== "file") return EBADF;
        const at = file.append ? node.data.length : file.pos;
        this.writeAt(file.path, at, data);
        file.pos = at + data.length;
        u32(nwritten, data.length);
        return SUCCESS;
      },
      fd_pwrite: (fd: number, iovs: number, count: number, offset: bigint, nwritten: number) => {
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const data = this.gather(iovs, count);
        this.writeAt(file.path, Number(offset), data);
        u32(nwritten, data.length);
        return SUCCESS;
      },

      fd_seek: (fd: number, offset: bigint, whence: number, ptr: number) => {
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        const node = fs.get(file.path);
        if (node?.kind !== "file") return EBADF;
        const base = whence === 0 ? 0 : whence === 1 ? file.pos : node.data.length;
        const next = base + Number(offset);
        if (next < 0) return EINVAL;
        file.pos = next;
        u64(ptr, BigInt(next));
        return SUCCESS;
      },
      fd_tell: (fd: number, ptr: number) => {
        const file = this.fileOf(fd);
        if (typeof file === "number") return file;
        u64(ptr, BigInt(file.pos));
        return SUCCESS;
      },

      fd_readdir: (fd: number, buf: number, len: number, cookie: bigint, used: number) => {
        const entry = this.fds.get(fd);
        if (!entry) return EBADF;
        if (entry.kind !== "dir") return ENOTDIR;
        const names = [".", "..", ...fs.list(entry.path)];
        const view = this.view();
        let at = 0;
        for (let i = Number(cookie); i < names.length; i++) {
          const name = encoder.encode(names[i]!);
          const path =
            names[i] === "."
              ? entry.path
              : names[i] === ".."
                ? parentOf(entry.path)
                : `${entry.path === "/" ? "" : entry.path}/${names[i]!}`;
          const node = fs.get(path);
          const header = new Uint8Array(24);
          const headerView = new DataView(header.buffer);
          headerView.setBigUint64(0, BigInt(i + 1), true);
          headerView.setBigUint64(8, BigInt(inodeOf(path)), true);
          headerView.setUint32(16, name.length, true);
          headerView.setUint8(
            20,
            node?.kind === "file" ? FILETYPE_REGULAR_FILE : FILETYPE_DIRECTORY,
          );
          const record = new Uint8Array(24 + name.length);
          record.set(header);
          record.set(name, 24);
          // A record that does not fit is cut off: the guest sees `used == len` and asks again.
          const room = len - at;
          const piece = record.subarray(0, Math.min(room, record.length));
          this.bytes(buf + at, piece.length).set(piece);
          at += piece.length;
          if (at >= len) break;
        }
        view.setUint32(used, at, true);
        return SUCCESS;
      },

      fd_renumber: (from: number, to: number) => {
        const entry = this.fds.get(from);
        if (!entry || !this.fds.has(to)) return EBADF;
        this.fds.set(to, entry);
        this.fds.delete(from);
        return SUCCESS;
      },

      path_create_directory: (fd: number, ptr: number, len: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        if (fs.get(at.path)) return EEXIST;
        const parent = fs.get(parentOf(at.path));
        if (!parent) return ENOENT;
        if (parent.kind !== "dir") return ENOTDIR;
        return fs.mkdirs(at.path) ? SUCCESS : ENOTDIR;
      },

      path_filestat_get: (fd: number, _flags: number, ptr: number, len: number, buf: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        return this.writeFilestat(buf, at.path);
      },
      path_filestat_set_times: (fd: number, _flags: number, ptr: number, len: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        return fs.get(at.path) ? SUCCESS : ENOENT;
      },

      path_open: (
        fd: number,
        _dirflags: number,
        ptr: number,
        len: number,
        oflags: number,
        _rightsBase: bigint,
        _rightsInheriting: bigint,
        fdflags: number,
        out: number,
      ) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        let node = fs.get(at.path);
        if (node && oflags & OFLAGS_CREAT && oflags & OFLAGS_EXCL) return EEXIST;
        if (!node) {
          if (!(oflags & OFLAGS_CREAT)) return ENOENT;
          if (oflags & OFLAGS_DIRECTORY) return ENOENT;
          const parent = fs.get(parentOf(at.path));
          if (!parent) return ENOENT;
          if (parent.kind !== "dir") return ENOTDIR;
          if (!fs.write(at.path, new Uint8Array(0))) return EACCES;
          node = fs.get(at.path)!;
        }
        if (oflags & OFLAGS_DIRECTORY && node.kind !== "dir") return ENOTDIR;
        const next = this.nextFd++;
        if (node.kind === "dir") {
          this.fds.set(next, { kind: "dir", path: at.path, preopen: null });
        } else {
          if (oflags & OFLAGS_TRUNC) node.data = new Uint8Array(0);
          this.fds.set(next, {
            kind: "file",
            path: at.path,
            pos: 0,
            append: (fdflags & FDFLAGS_APPEND) !== 0,
          });
        }
        u32(out, next);
        return SUCCESS;
      },

      path_readlink: (fd: number, ptr: number, len: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        return fs.get(at.path) ? EINVAL : ENOENT;
      },
      path_link: () => ENOTSUP,
      path_symlink: () => ENOTSUP,

      path_remove_directory: (fd: number, ptr: number, len: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        const node = fs.get(at.path);
        if (!node) return ENOENT;
        if (node.kind !== "dir") return ENOTDIR;
        if (fs.list(at.path).length > 0) return ENOTEMPTY;
        return fs.remove(at.path) ? SUCCESS : EACCES;
      },
      path_unlink_file: (fd: number, ptr: number, len: number) => {
        const at = this.at(fd, ptr, len);
        if ("errno" in at) return at.errno;
        const node = fs.get(at.path);
        if (!node) return ENOENT;
        if (node.kind === "dir") return EISDIR;
        return fs.remove(at.path) ? SUCCESS : EACCES;
      },
      path_rename: (
        fd: number,
        oldPtr: number,
        oldLen: number,
        newFd: number,
        newPtr: number,
        newLen: number,
      ) => {
        const from = this.at(fd, oldPtr, oldLen);
        if ("errno" in from) return from.errno;
        const to = this.at(newFd, newPtr, newLen);
        if ("errno" in to) return to.errno;
        if (!fs.get(from.path)) return ENOENT;
        const target = fs.get(to.path);
        if (target?.kind === "dir" && fs.list(to.path).length > 0) return ENOTEMPTY;
        return fs.rename(from.path, to.path) ? SUCCESS : EINVAL;
      },

      poll_oneoff: (input: number, output: number, count: number, nevents: number) => {
        const view = this.view();
        // The earliest deadline among the clock subscriptions: the clock moves there.
        let earliest: bigint | null = null;
        const subs: Array<{ userdata: bigint; tag: number; deadline: bigint | null }> = [];
        for (let i = 0; i < count; i++) {
          const at = input + i * 48;
          const userdata = view.getBigUint64(at, true);
          const tag = view.getUint8(at + 8);
          let deadline: bigint | null = null;
          if (tag === 0) {
            const timeout = view.getBigUint64(at + 24, true);
            const absolute = (view.getUint16(at + 40, true) & 1) === 1;
            const id = view.getUint32(at + 16, true);
            const now = id === 0 ? this.started + this.monotonic : this.monotonic;
            deadline = (absolute ? timeout : now + timeout) - (id === 0 ? this.started : 0n);
            if (earliest === null || deadline < earliest) earliest = deadline;
          }
          subs.push({ userdata, tag, deadline });
        }
        const ready = subs.some((sub) => sub.tag !== 0);
        if (!ready && earliest !== null && earliest > this.monotonic) this.monotonic = earliest;
        let events = 0;
        for (const sub of subs) {
          if (sub.tag === 0 && (ready || sub.deadline === null || sub.deadline > this.monotonic)) {
            continue;
          }
          const at = output + events * 32;
          for (let i = 0; i < 32; i += 8) view.setBigUint64(at + i, 0n, true);
          view.setBigUint64(at, sub.userdata, true);
          view.setUint16(at + 8, SUCCESS, true);
          view.setUint8(at + 10, sub.tag);
          events++;
        }
        u32(nevents, events);
        return SUCCESS;
      },

      proc_exit: (code: number) => {
        throw new ProcExit(code);
      },
      proc_raise: () => ENOSYS,
      sched_yield: () => SUCCESS,
      random_get: (ptr: number, len: number) => {
        for (let at = 0; at < len; at += 65536) {
          crypto.getRandomValues(
            this.bytes(ptr + at, Math.min(65536, len - at)) as Uint8Array<ArrayBuffer>,
          );
        }
        return SUCCESS;
      },
    };
  }
}

/** A stable number per path, for `ino`: tools that compare files by inode see different files differ. */
const inodeOf = (path: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) + 1;
};

/** Runs a WASI command module (`_start`) to its end. The exit status: 0 when it returned. */
export function runCommand(instance: WebAssembly.Instance): number {
  const start = instance.exports["_start"];
  if (typeof start !== "function") throw new Error("the module has no _start: it is not a command");
  try {
    (start as () => void)();
    return 0;
  } catch (error) {
    if (error instanceof ProcExit) return error.code;
    throw error;
  }
}
