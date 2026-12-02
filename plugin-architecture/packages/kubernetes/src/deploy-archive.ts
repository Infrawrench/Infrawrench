/**
 * Byte-level helpers for hosting deploys: reading a tar archive, gunzip and
 * SHA-256. Built on the platform's `DecompressionStream` and WebCrypto, so the
 * plugin takes no archive dependency and runs the same in Node, a Worker and
 * the desktop.
 *
 * A copy of the reading half of the AWS plugin's `deploy-archive.ts`: a
 * plugin never imports another plugin, and plugin-base has no archive helpers
 * yet.
 */

const BLOCK = 512;
const decoder = new TextDecoder();

/** Lowercase hex SHA-256 of `bytes`. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 of a string's UTF-8 bytes. */
export const sha256Text = (text: string) => sha256Hex(new TextEncoder().encode(text));

async function through(bytes: Uint8Array, transform: GenericTransformStream): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const gunzip = (bytes: Uint8Array) => through(bytes, new DecompressionStream("gzip"));

/** Whether `bytes` starts with gzip's magic number. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1f && bytes[1] === 0x8b;
}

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

/** The files of a `.tar.gz` (or a plain tar). */
export async function readTarGz(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  return readTar(isGzip(bytes) ? await gunzip(bytes) : bytes);
}
