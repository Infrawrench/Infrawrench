/**
 * Reading the build's `.tar.gz` artifacts (Workers bundles and static
 * sites): regular files only, by their path relative to the archive's root.
 * ustar, GNU long names (`L`) and pax `path` records are understood; links,
 * devices and anything outside the root are skipped. Gateway-only (`node:zlib`).
 */
import { gunzipSync } from "node:zlib";

export interface TarFile {
  path: string;
  data: Uint8Array;
}

/** The most a whole archive may unpack to, and the most files it may hold. */
export const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;
export const MAX_FILES = 20_000;

const decoder = new TextDecoder();

function field(block: Uint8Array, offset: number, length: number): string {
  const bytes = block.subarray(offset, offset + length);
  const end = bytes.indexOf(0);
  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
}

function octal(block: Uint8Array, offset: number, length: number): number {
  const text = field(block, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}

/** A path as the archive holds it, made relative and refused when it climbs out. */
export function cleanTarPath(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

function paxPath(data: Uint8Array): string | null {
  const text = decoder.decode(data);
  for (const record of text.split("\n")) {
    const m = /^\d+ path=(.*)$/.exec(record);
    if (m) return m[1]!;
  }
  return null;
}

/** Every regular file of an uncompressed tar. */
export function readTar(tar: Uint8Array): TarFile[] {
  const files: TarFile[] = [];
  let offset = 0;
  let total = 0;
  let longName: string | null = null;
  let pax: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = field(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      pax = paxPath(data);
      continue;
    }
    if (type === "g") continue;
    const prefix = field(header, 345, 155);
    const name =
      pax ?? longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    longName = null;
    pax = null;
    if (type !== "0" && type !== "\0" && type !== "7") continue;
    const path = cleanTarPath(name);
    if (path === null) continue;
    total += size;
    if (total > MAX_UNPACKED_BYTES) throw new Error("The artifact unpacks to more than 512 MiB");
    if (files.length >= MAX_FILES)
      throw new Error(`The artifact holds more than ${MAX_FILES} files`);
    files.push({ path, data: new Uint8Array(data) });
  }
  return files;
}

/** Every regular file of a `.tar.gz`. */
export function readTarGz(archive: Uint8Array): TarFile[] {
  return readTar(
    new Uint8Array(gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES + 1024 * 1024 })),
  );
}

/** A content type by extension, for assets the router serves. */
export function contentTypeOf(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  webmanifest: "application/manifest+json",
};
