/**
 * Regular files out of a POSIX tar (an npm package, once gunzipped). Only
 * what npm writes is read: ustar headers, the `prefix` field, and pax
 * extended headers for a long `path`. Links, devices and directories are
 * skipped, and so is any path with `..` in it.
 */

const decoder = new TextDecoder();

const field = (block: Uint8Array, at: number, length: number): string => {
  const raw = block.subarray(at, at + length);
  const end = raw.indexOf(0);
  return decoder.decode(end < 0 ? raw : raw.subarray(0, end));
};

const octal = (block: Uint8Array, at: number, length: number): number => {
  const text = field(block, at, length).trim();
  return text === "" ? 0 : Number.parseInt(text, 8);
};

/** pax records (`<len> key=value\n`) as a map. */
const pax = (data: Uint8Array): Map<string, string> => {
  const out = new Map<string, string>();
  const text = decoder.decode(data);
  let at = 0;
  while (at < text.length) {
    const space = text.indexOf(" ", at);
    if (space < 0) break;
    const length = Number.parseInt(text.slice(at, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = text.slice(space + 1, at + length - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return out;
};

export function untar(tar: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let at = 0;
  let nextPath: string | null = null;
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const body = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      nextPath = pax(body).get("path") ?? null;
      continue;
    }
    if (type === "g") continue;
    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    const path = nextPath ?? (prefix ? `${prefix}/${name}` : name);
    nextPath = null;
    if ((type !== "0" && type !== "\0") || path.split("/").includes("..")) continue;
    files.set(path, body.slice());
  }
  return files;
}
