// Serves the compiler builds under /download/<file> from R2. Everything
// else is a static asset, which Cloudflare answers before this runs.

export interface DownloadObject {
  readonly body: ReadableStream;
  readonly size: number;
  readonly httpEtag: string;
}

export interface Env {
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
  readonly DOWNLOADS: { get(key: string): Promise<DownloadObject | null> };
}

// Plain file names only: no folders, no dot files.
const FILE = /^\/download\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;

const TYPES: Record<string, string> = {
  ".tar.gz": "application/gzip",
  ".zip": "application/zip",
  ".sha256": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
};

export function contentType(name: string): string {
  for (const [suffix, type] of Object.entries(TYPES)) {
    if (name.endsWith(suffix)) return type;
  }
  return "application/octet-stream";
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/download/")) return env.ASSETS.fetch(request);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const name = FILE.exec(url.pathname)?.[1];
  const object = name ? await env.DOWNLOADS.get(name) : null;
  if (!name || !object) return new Response("Not found", { status: 404 });
  const type = contentType(name);
  const headers = new Headers({
    "content-type": type,
    "content-length": String(object.size),
    etag: object.httpEtag,
    // The stable names (pog-macos-arm64.tar.gz) move with each release.
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
  if (!type.startsWith("text/") && type !== "application/json") {
    headers.set("content-disposition", `attachment; filename="${name}"`);
  }
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

export default { fetch: handle };
