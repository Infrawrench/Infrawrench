// The router's own answers: plain pages for a browser, JSON for anything
// that asked for JSON. They never name an environment, a project or a
// backend, so an unknown host and a known one look the same from outside.

const TITLES: Record<number, string> = {
  404: "Not found",
  405: "Method not allowed",
  413: "Request too large",
  426: "Upgrade not supported",
  429: "Too many requests",
  502: "Bad gateway",
  503: "Service unavailable",
  504: "Gateway timeout",
};

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A small page (or JSON body) for a status the router itself answers. */
export function routerPage(
  status: number,
  detail: string,
  request?: Request,
  extra?: Record<string, string>,
): Response {
  const title = TITLES[status] ?? "Error";
  const accept = request?.headers.get("accept") ?? "";
  const headers = new Headers({
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  if (request?.method === "HEAD") return new Response(null, { status, headers });
  if (accept.includes("application/json") && !accept.includes("text/html")) {
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ error: title, detail }), { status, headers });
  }
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
  const body =
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${status} ${escape(title)}</title>` +
    `<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;` +
    `min-height:100vh;color:#222;background:#fafafa}@media(prefers-color-scheme:dark){body{` +
    `color:#ddd;background:#111}}main{max-width:32rem;padding:1rem}h1{font-size:1.25rem}` +
    `p{opacity:.75}</style></head><body><main><h1>${status} ${escape(title)}</h1>` +
    `<p>${escape(detail)}</p></main></body></html>`;
  return new Response(body, { status, headers });
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
