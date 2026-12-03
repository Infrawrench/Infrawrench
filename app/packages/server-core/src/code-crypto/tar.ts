/**
 * A reader for the tar stream of a repository archive: regular files out,
 * one at a time, with nothing else of the archive kept.
 *
 * Only what GitHub's archives use is understood: ustar headers with the
 * `prefix` field, pax extended headers (`x`, for a long path; `g`, the
 * global header carrying the commit id) and GNU long names (`L`). Anything
 * that is not a regular file (directories, symbolic links, submodule
 * placeholders) is skipped. The archive is somebody else's input: every
 * length is bounded and a header that does not parse ends the read with an
 * error instead of being guessed at.
 */

const BLOCK = 512;
/** A pax header or a long name larger than this is not a path. */
const MAX_META_BYTES = 64 * 1024;

export class TarFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarFormatError";
  }
}

/** Exact-length reads over a stream of chunks. */
class ByteReader {
  private readonly iterator: AsyncIterator<Uint8Array>;
  private chunk: Uint8Array = new Uint8Array(0);
  private offset = 0;
  private ended = false;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  private async fill(): Promise<boolean> {
    if (this.ended) return false;
    const next = await this.iterator.next();
    if (next.done) {
      this.ended = true;
      return false;
    }
    this.chunk = next.value;
    this.offset = 0;
    return true;
  }

  /** Exactly `length` bytes, or null when the stream ends first. */
  async read(length: number): Promise<Uint8Array | null> {
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (this.offset >= this.chunk.length && !(await this.fill())) return null;
      const take = Math.min(length - filled, this.chunk.length - this.offset);
      out.set(this.chunk.subarray(this.offset, this.offset + take), filled);
      this.offset += take;
      filled += take;
    }
    return out;
  }

  /** Discard `length` bytes. False when the stream ends first. */
  async skip(length: number): Promise<boolean> {
    let left = length;
    while (left > 0) {
      if (this.offset >= this.chunk.length && !(await this.fill())) return false;
      const take = Math.min(left, this.chunk.length - this.offset);
      this.offset += take;
      left -= take;
    }
    return true;
  }

  async close(): Promise<void> {
    this.ended = true;
    await this.iterator.return?.();
  }
}

const decoder = new TextDecoder("utf-8", { fatal: false });

function cstring(block: Uint8Array, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && block[end] !== 0) end++;
  return decoder.decode(block.subarray(start, end));
}

/** A header's size field: octal text, or GNU base-256 when the high bit is set. */
function sizeField(block: Uint8Array): number {
  const first = block[124] ?? 0;
  if (first & 0x80) {
    let value = 0;
    for (let i = 125; i < 136; i++) {
      value = value * 256 + (block[i] ?? 0);
      if (!Number.isSafeInteger(value)) throw new TarFormatError("A file's size is not readable");
    }
    return value;
  }
  const text = cstring(block, 124, 12).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new TarFormatError("A file's size is not readable");
  return Number.parseInt(text, 8);
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < block.length; i++) if (block[i] !== 0) return false;
  return true;
}

/** The `path` record of a pax extended header (`<length> <key>=<value>\n` records). */
function paxPath(data: Uint8Array): string | undefined {
  let at = 0;
  let found: string | undefined;
  while (at < data.length) {
    let space = at;
    while (space < data.length && data[space] !== 0x20) space++;
    const length = Number.parseInt(decoder.decode(data.subarray(at, space)), 10);
    if (!Number.isInteger(length) || length <= space - at + 1 || at + length > data.length) break;
    const record = decoder.decode(data.subarray(space + 1, at + length - 1));
    const eq = record.indexOf("=");
    if (eq > 0 && record.slice(0, eq) === "path") found = record.slice(eq + 1);
    at += length;
  }
  return found;
}

export interface TarFile {
  /** The path as the archive states it, top-level directory included. */
  path: string;
  size: number;
  bytes: Uint8Array;
}

/**
 * The regular files of a tar stream that `want` accepts, in archive order.
 * A file `want` refuses is skipped without being buffered, which is how a
 * file past a size cap costs nothing.
 */
export async function* readTarFiles(
  source: AsyncIterable<Uint8Array>,
  want: (path: string, size: number) => boolean,
): AsyncGenerator<TarFile> {
  const reader = new ByteReader(source);
  let nextPath: string | undefined;
  try {
    for (;;) {
      const header = await reader.read(BLOCK);
      if (!header || isZeroBlock(header)) return;
      const size = sizeField(header);
      const padded = Math.ceil(size / BLOCK) * BLOCK;
      const type = String.fromCharCode(header[156] ?? 0);

      if (type === "x" || type === "L") {
        if (size > MAX_META_BYTES) throw new TarFormatError("A path in the archive is too long");
        const data = await reader.read(padded);
        if (!data) throw new TarFormatError("The archive ended inside a header");
        nextPath =
          type === "x" ? (paxPath(data.subarray(0, size)) ?? nextPath) : cstring(data, 0, size);
        continue;
      }
      if (type !== "0" && type !== "\0") {
        // A directory, a link, the global pax header: nothing to read.
        if (!(await reader.skip(padded))) throw new TarFormatError("The archive ended early");
        nextPath = undefined;
        continue;
      }

      const name = cstring(header, 0, 100);
      const prefix = cstring(header, 257, 5) === "ustar" ? cstring(header, 345, 155) : "";
      const path = nextPath ?? (prefix ? `${prefix}/${name}` : name);
      nextPath = undefined;
      if (!want(path, size)) {
        if (!(await reader.skip(padded))) throw new TarFormatError("The archive ended early");
        continue;
      }
      const data = await reader.read(padded);
      if (!data) throw new TarFormatError("The archive ended inside a file");
      yield { path, size, bytes: data.subarray(0, size) };
    }
  } finally {
    await reader.close().catch(() => {});
  }
}

/** A path without the archive's top-level directory (`owner-name-sha/`). */
export function stripArchiveRoot(path: string): string {
  const slash = path.indexOf("/");
  return slash < 0 ? "" : path.slice(slash + 1);
}
