/**
 * Byte-level helpers for hosting deploys: reading and writing tar archives,
 * reading a zip's entries and appending one file to it, gzip, and digests.
 * Built on the platform's `CompressionStream`, `DecompressionStream` and
 * WebCrypto, so the plugin takes no archive dependency and runs the same in
 * Node, a Worker and the desktop.
 */

const BLOCK = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Lowercase hex SHA-256 of `bytes`. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function through(bytes: Uint8Array, transform: GenericTransformStream): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const gzip = (bytes: Uint8Array) => through(bytes, new CompressionStream("gzip"));
export const gunzip = (bytes: Uint8Array) => through(bytes, new DecompressionStream("gzip"));
const inflateRaw = (bytes: Uint8Array) => through(bytes, new DecompressionStream("deflate-raw"));

/** Whether `bytes` starts with gzip's magic number. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1f && bytes[1] === 0x8b;
}

// ---------------------------------------------------------------------------
// tar
// ---------------------------------------------------------------------------

function cString(bytes: Uint8Array, at: number, length: number): string {
  const field = bytes.subarray(at, at + length);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
}

function octalField(bytes: Uint8Array, at: number, length: number): number {
  const text = cString(bytes, at, length).trim();
  return text ? parseInt(text, 8) : 0;
}

/** `./a/b` and `a/b` name the same entry. */
function normalizeName(name: string): string {
  return name.replace(/^\.\//, "").replace(/^\/+/, "");
}

/**
 * The regular files of a tar archive (ustar, with GNU long names and pax
 * `path` records), by name without a leading `./`. Directories, links and
 * other entries are skipped: a deploy only reads files out of an archive.
 */
export function readTar(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  let longName: string | null = null;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break;
    const size = octalField(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + BLOCK;
    const data = bytes.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") {
      longName = cString(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      // pax: "<len> path=<value>\n" records; only the path matters here.
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(data))?.[1];
      if (path) longName = path;
      continue;
    }
    const prefix = cString(header, 345, 155);
    const name =
      longName ?? (prefix ? `${prefix}/${cString(header, 0, 100)}` : cString(header, 0, 100));
    longName = null;
    if (type === "0" || type === "\0" || type === "7") files.set(normalizeName(name), data);
  }
  return files;
}

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function tarHeader(name: string, size: number, mode: number, type: "0" | "5"): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const put = (text: string, at: number) => block.set(encoder.encode(text), at);
  if (encoder.encode(name).length > 100) throw new Error(`tar name too long: ${name}`);
  put(name, 0);
  put(octal(mode, 8), 100);
  put(octal(0, 8), 108);
  put(octal(0, 8), 116);
  put(octal(size, 12), 124);
  // The epoch, so the same input gives the same layer digest every time.
  put(octal(0, 12), 136);
  put("        ", 148);
  put(type, 156);
  put("ustar\u000000", 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return block;
}

/** An uncompressed ustar archive: directories (names ending in `/`) and files, in order. */
export function writeTar(
  entries: readonly { name: string; mode: number; data?: Uint8Array }[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    if (!entry.data) {
      parts.push(tarHeader(entry.name, 0, entry.mode, "5"));
      continue;
    }
    parts.push(tarHeader(entry.name, entry.data.length, entry.mode, "0"));
    const padded = new Uint8Array(Math.ceil(entry.data.length / BLOCK) * BLOCK);
    padded.set(entry.data);
    parts.push(padded);
  }
  parts.push(new Uint8Array(BLOCK * 2));
  return concat(parts);
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// zip
// ---------------------------------------------------------------------------

export interface ZipEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

interface ZipDirectory {
  entries: ZipEntry[];
  directoryOffset: number;
  directorySize: number;
}

const u16 = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u32 = (b: Uint8Array, at: number) => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

function readZipDirectory(bytes: Uint8Array): ZipDirectory {
  // The end-of-central-directory record is in the last 22 bytes plus a comment of up to 64 KiB.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("The artifact is not a zip archive");
  const count = u16(bytes, eocd + 10);
  const directorySize = u32(bytes, eocd + 12);
  const directoryOffset = u32(bytes, eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new Error("Zip64 archives are not supported for Lambda zip deploys");
  }
  const entries: ZipEntry[] = [];
  let at = directoryOffset;
  for (let i = 0; i < count; i++) {
    if (u32(bytes, at) !== 0x02014b50) throw new Error("The zip's central directory is damaged");
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    entries.push({
      method: u16(bytes, at + 10),
      crc32: u32(bytes, at + 16),
      compressedSize: u32(bytes, at + 20),
      size: u32(bytes, at + 24),
      localOffset: u32(bytes, at + 42),
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, directoryOffset, directorySize };
}

/** The entries of a zip archive (no Zip64). */
export function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  return readZipDirectory(bytes).entries;
}

/** One entry's content, inflated when it is deflated. */
export async function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const at = entry.localOffset;
  if (u32(bytes, at) !== 0x04034b50) throw new Error(`The zip entry ${entry.name} is damaged`);
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error(`The zip entry ${entry.name} uses compression method ${entry.method}`);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 in MS-DOS date form, the earliest a zip can say; time 00:00. */
const DOS_EPOCH = (1 << 5) | 1;

/**
 * `bytes` with one more file, stored (not compressed), with Unix `mode`. The
 * original entries keep their bytes and offsets; only the central directory
 * moves to make room. Refuses a name the archive already has.
 */
export function appendZipFile(
  bytes: Uint8Array,
  name: string,
  data: Uint8Array,
  mode: number,
): Uint8Array {
  const { entries, directoryOffset, directorySize } = readZipDirectory(bytes);
  if (entries.some((e) => e.name === name)) throw new Error(`The zip already has ${name}`);
  const nameBytes = encoder.encode(name);
  const crc = crc32(data);
  const local = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true); // version needed
  lv.setUint16(8, 0, true); // stored
  lv.setUint16(12, DOS_EPOCH, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, data.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);

  const central = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, (3 << 8) | 20, true); // made by Unix, so the external attributes carry the mode
  cv.setUint16(6, 20, true);
  cv.setUint16(10, 0, true);
  cv.setUint16(14, DOS_EPOCH, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, data.length, true);
  cv.setUint32(24, data.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(38, ((0o100000 | mode) << 16) >>> 0, true);
  cv.setUint32(42, directoryOffset, true);
  central.set(nameBytes, 46);

  const newDirectoryOffset = directoryOffset + local.length + data.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length + 1, true);
  ev.setUint16(10, entries.length + 1, true);
  ev.setUint32(12, directorySize + central.length, true);
  ev.setUint32(16, newDirectoryOffset, true);
  return concat([
    bytes.subarray(0, directoryOffset),
    local,
    data,
    bytes.subarray(directoryOffset, directoryOffset + directorySize),
    central,
    eocd,
  ]);
}
