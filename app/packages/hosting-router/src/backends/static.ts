// `static` backend: a release's files from the shared asset store (R2,
// bound as `ASSETS`). https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
//
// Lookup order for `/a/b.js` (COMMON.md "Asset store layout"):
//
// 1. `<release prefix>a/b.js`
// 2. `p/<projectId>/shared/a/b.js` (content-hashed files, kept for the
//    project's life, so a page from an older release still loads its assets)
// 3. for a path with no extension: `<release prefix>a/b/index.html`, then
//    `<release prefix>a/b.html`
// 4. with `spa: true`, for a GET or HEAD that is a document or has no
//    extension: `<release prefix>index.html` (200)
// 5. `<release prefix>404.html` (404), or the router's own 404 page.
//
// A path ending in `/` reads its `index.html`. Conditional requests go to R2
// as `onlyIf` (304, or 412 for If-Match / If-Unmodified-Since) and ranges as
// `range` (206).
//
// Caching: a file from the shared prefix, or one whose name carries a hash
// (`index-3f9a2c1b.js`: a run of 8+ letters and digits with at least one of
// each before the extension), is `immutable` for a year. Everything else,
// HTML included, is `max-age=0, must-revalidate` with its ETag, so a flip is
// seen on the next load. A hash with no digit in it (rare) is only
// revalidated, never wrongly cached.

import { hostingIsDocumentRequest } from "@infrawrench/client-core";
import type { AssetObject, AssetObjectBody } from "../bindings";
import { routerPage } from "../pages";
import { sharedPrefix, validAssetKey } from "../validate";
import { BackendError, isUpgrade, type BackendCall, type BackendDeps } from "./types";

/** `hostingIsDocumentRequest` for a Request. */
export function isDocument(request: Request): boolean {
  return hostingIsDocumentRequest({
    method: request.method,
    accept: request.headers.get("accept"),
    secFetchDest: request.headers.get("sec-fetch-dest"),
  });
}

export const IMMUTABLE = "public, max-age=31536000, immutable";
export const REVALIDATE = "public, max-age=0, must-revalidate";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  cjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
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
};

function extension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
}

/** A content hash in a file name, conservatively (a false "no" only costs a revalidation). */
export function looksHashed(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const m = /[.-]([A-Za-z0-9_-]{8,64})\.[A-Za-z0-9]+$/.exec(name);
  if (!m) return false;
  const token = m[1] ?? "";
  return /[0-9]/.test(token) && /[A-Za-z]/.test(token);
}

/**
 * The request path as the relative path of a file (`a/b.js`, `a/` for a
 * directory, `""` for the root), or null when it cannot name one.
 */
export function assetPath(pathname: string): string | null {
  const segments: string[] = [];
  const raw = pathname.split("/").slice(1);
  for (let i = 0; i < raw.length; i++) {
    const segment = raw[i] ?? "";
    if (segment === "") {
      if (i === raw.length - 1) segments.push("");
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    // eslint-disable-next-line no-control-regex
    if (decoded === "." || decoded === ".." || /[/\\\u0000-\u001f\u007f]/.test(decoded)) {
      return null;
    }
    segments.push(decoded);
  }
  return segments.join("/");
}

interface Found {
  object: AssetObject | AssetObjectBody;
  key: string;
  shared: boolean;
}

export async function serveStatic(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  if (backend.kind !== "static") throw new Error("not a static backend");
  const request = call.request;
  if (isUpgrade(request)) throw new BackendError(426, "static files do not take WebSockets");
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { allow: "GET, HEAD, OPTIONS" } });
  }
  if (method !== "GET" && method !== "HEAD") {
    return routerPage(405, "Static files are read with GET or HEAD.", request, {
      allow: "GET, HEAD, OPTIONS",
    });
  }

  const release = backend.prefix;
  const shared = sharedPrefix(call.bundle.projectId);
  const path = assetPath(call.url.pathname);
  if (path === null) return notFound(call, deps, release);
  const file = path === "" || path.endsWith("/") ? `${path}index.html` : path;
  const name = file.slice(file.lastIndexOf("/") + 1);

  const candidates: { key: string; shared: boolean }[] = [
    { key: release + file, shared: false },
    { key: shared + file, shared: true },
  ];
  if (extension(name) === null) {
    candidates.push({ key: `${release}${file}/index.html`, shared: false });
    candidates.push({ key: `${release}${file}.html`, shared: false });
  }

  const conditional =
    method === "GET"
      ? { onlyIf: request.headers, range: request.headers }
      : { onlyIf: request.headers };
  for (const candidate of candidates) {
    if (!validAssetKey(candidate.key)) continue;
    const object = await deps.assets.get(candidate.key, conditional);
    if (object) return answer(request, { object, ...candidate }, 200);
  }

  const spaEligible = backend.spa && (isDocument(request) || extension(name) === null);
  if (spaEligible) {
    const key = `${release}index.html`;
    const object = await deps.assets.get(key, conditional);
    if (object) return answer(request, { object, key, shared: false }, 200);
  }
  return notFound(call, deps, release);
}

async function notFound(call: BackendCall, deps: BackendDeps, release: string): Promise<Response> {
  const key = `${release}404.html`;
  const object = await deps.assets.get(key);
  if (object && "body" in object) {
    return answer(call.request, { object, key, shared: false }, 404);
  }
  return routerPage(404, "There is nothing at this address.", call.request);
}

function answer(request: Request, found: Found, status: number): Response {
  const { object, key, shared } = found;
  const headers = new Headers();
  const type =
    object.httpMetadata?.contentType ?? TYPES[extension(key) ?? ""] ?? "application/octet-stream";
  headers.set("content-type", type);
  headers.set("etag", object.httpEtag);
  headers.set("last-modified", object.uploaded.toUTCString());
  headers.set("x-content-type-options", "nosniff");
  if (status === 200) {
    headers.set("accept-ranges", "bytes");
    headers.set("cache-control", shared || looksHashed(key) ? IMMUTABLE : REVALIDATE);
  } else {
    headers.set("cache-control", "no-store");
  }
  const method = request.method.toUpperCase();

  if (!("body" in object)) {
    // A precondition failed: R2 answers the object's metadata without its body.
    const weak = request.headers.has("if-none-match") || request.headers.has("if-modified-since");
    headers.delete("content-type");
    return new Response(null, { status: weak ? 304 : 412, headers });
  }

  let finalStatus = status;
  const range = object.range;
  if (status === 200 && range && request.headers.has("range")) {
    const size = object.size;
    let offset: number;
    let length: number;
    if (range.suffix !== undefined) {
      length = Math.min(range.suffix, size);
      offset = size - length;
    } else {
      offset = range.offset ?? 0;
      length = range.length ?? size - offset;
    }
    if (offset > 0 || length < size) {
      finalStatus = 206;
      headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${size}`);
      headers.set("content-length", String(length));
    } else {
      headers.set("content-length", String(size));
    }
  } else {
    headers.set("content-length", String(object.size));
  }
  if (method === "HEAD") {
    void object.body.cancel();
    return new Response(null, { status: finalStatus, headers });
  }
  return new Response(object.body, { status: finalStatus, headers });
}
