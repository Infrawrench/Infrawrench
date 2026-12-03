// Every route the Worker answers.

import type { ExecutionContext } from "@cloudflare/workers-types/index";
import { counts, getServer, newSince } from "./details";
import { mcpnowOrigin, type Env } from "./env";
import { aiCatalog, handleMcp, serverCard } from "./mcp/server";
import { decodeEvent } from "./mcpnow/types";
import { mcpnowKeys, verifyDelivery, type KeySource } from "./mcpnow/verify";
import { isEmpty, parseQuery } from "./query";
import { MAX_RESULTS, PAGE_SIZE, lucky, newest, search } from "./search";
import { mcpnowClient } from "./mcpnow/client";
import { drainInbox, firstSeenFrom, getState, storeDelivery } from "./scheduled";
import { homeImagePath, searchImagePath, serverImagePath } from "./og/paths";
import { favicon } from "./web/clipart";
import {
  aboutPage,
  advancedPage,
  homePage,
  notFoundPage,
  resultsPage,
  serverPage,
  type Share,
} from "./web/pages";

/** Bigger than any delivery MCPNow sends (its results are trimmed near 400 KB). */
const MAX_WEBHOOK_BODY = 2 * 1024 * 1024;

let keys: KeySource | null = null;

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

function page(body: string, status = 200, cache = "public, max-age=60"): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": cache,
      ...SECURITY_HEADERS,
    },
  });
}

const json = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", ...extra },
  });

/** Builds a query from the advanced form's fields, so its URL reads like any other search. */
export function advancedQuery(params: URLSearchParams): string | null {
  if (![...params.keys()].some((k) => k.startsWith("as_"))) return null;
  const quote = (v: string) => (/\s/.test(v) ? `"${v.replace(/"/g, "")}"` : v);
  const parts: string[] = [];
  const text = params.get("as_q")?.trim();
  if (text) parts.push(text);
  for (const [field, op] of [
    ["as_tool", "tool"],
    ["as_param", "param"],
    ["as_site", "site"],
  ] as const) {
    const v = params.get(field)?.trim();
    if (v) parts.push(`${op}:${quote(v)}`);
  }
  for (const word of (params.get("as_not") ?? "").split(/\s+/).filter(Boolean))
    parts.push(`-${word}`);
  const transport = params.get("as_transport");
  if (transport === "sse" || transport === "streamable-http") parts.push(`transport:${transport}`);
  const auth = params.get("as_auth");
  if (auth === "yes" || auth === "no") parts.push(`auth:${auth}`);
  if (params.get("as_new")) parts.push("is:new");
  if (params.get("as_up")) parts.push("is:up");
  return parts.join(" ");
}

async function webhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "POST") return json({ error: "POST only" }, 405, { allow: "POST" });
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_WEBHOOK_BODY) return json({ error: "too large" }, 413);
  const body = await request.text();
  if (body.length > MAX_WEBHOOK_BODY) return json({ error: "too large" }, 413);
  keys ??= mcpnowKeys(mcpnowOrigin(env));
  const verdict = await verifyDelivery(request.headers, body, keys);
  // A 4xx is not retried by MCPNow, which is right for a forgery; a failure
  // to fetch MCPNow's keys answers 503 so it retries.
  if (!verdict.ok) {
    return json({ error: verdict.reason }, verdict.reason === "unknown key id" ? 503 : 401);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json({ error: "not JSON" }, 400);
  }
  const event = decodeEvent(parsed);
  if (!event) return json({ error: "not an MCPNow v1 event" }, 400);
  if (event.kind === "ping") return json({ ok: true, index: "MCP Search" });
  const now = Date.now();
  const stored = await storeDelivery(env.DB, event, body, now);
  // Apply it now rather than at the next tick, after answering: MCPNow wants
  // its 2xx within 10 seconds.
  if (stored) {
    const firstSeen = firstSeenFrom(mcpnowClient(mcpnowOrigin(env)));
    ctx.waitUntil(drainInbox(env.DB, now, 5, firstSeen).catch(() => 0));
  }
  return json({ ok: true, duplicate: !stored }, 202);
}

export async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const base = env.PUBLIC_URL.replace(/\/$/, "");
  const path = url.pathname.replace(/\/+$/, "") || "/";

  const share = (pagePath: string, image: string, imageAlt: string): Share => ({
    url: `${base}${pagePath}`,
    image: `${base}${image}`,
    imageAlt,
  });
  const homeShare = (stats: { servers: number; tools: number }) =>
    share("/", homeImagePath(stats), "MCP Search, the search engine for MCP servers");

  if (path === "/mcpnow-webhook") return await webhook(request, env, ctx);
  if (path === "/mcp") return await handleMcp(request, env);
  if (request.method !== "GET" && request.method !== "HEAD")
    return json({ error: "method not allowed" }, 405);

  switch (path) {
    case "/": {
      const [stats, fresh, cutoff] = await Promise.all([
        counts(env.DB),
        newest(env.DB),
        newSince(env.DB, Date.now()),
      ]);
      return page(homePage({ ...stats, newest: fresh, newSince: cutoff, share: homeShare(stats) }));
    }
    case "/search": {
      const fromForm = advancedQuery(url.searchParams);
      if (fromForm !== null) {
        return Response.redirect(`${base}/search?q=${encodeURIComponent(fromForm)}`, 302);
      }
      const q = parseQuery(url.searchParams.get("q") ?? "");
      if (isEmpty(q)) return Response.redirect(`${base}/`, 302);
      if (url.searchParams.has("lucky")) {
        const top = await lucky(env, q);
        return Response.redirect(
          top ? `${base}/server/${top.id}` : `${base}/search?q=${encodeURIComponent(q.raw)}`,
          302,
        );
      }
      const start = Math.max(
        0,
        Math.min(Number(url.searchParams.get("start")) || 0, MAX_RESULTS - PAGE_SIZE),
      );
      const pageNo = Math.floor(start / PAGE_SIZE);
      const started = Date.now();
      const results = await search(env, q, { page: pageNo });
      return page(
        resultsPage(
          q,
          results,
          pageNo,
          Date.now() - started,
          share(
            `/search?q=${encodeURIComponent(q.raw)}`,
            searchImagePath(q.raw),
            `MCP Search results for ${q.raw}`,
          ),
        ),
      );
    }
    case "/api/search": {
      const q = parseQuery(url.searchParams.get("q") ?? "");
      if (isEmpty(q)) return json({ error: "give ?q=" }, 400);
      const start = Math.max(
        0,
        Math.min(Number(url.searchParams.get("start")) || 0, MAX_RESULTS - PAGE_SIZE),
      );
      const results = await search(env, q, { page: Math.floor(start / PAGE_SIZE) });
      return json(
        {
          query: q.raw,
          total: results.total,
          engine: results.engine,
          results: results.hits.map((h) => ({ ...h, page: `${base}/server/${h.id}` })),
        },
        200,
        { "cache-control": "public, max-age=60" },
      );
    }
    case "/advanced": {
      const stats = await counts(env.DB);
      return page(
        advancedPage({ ...homeShare(stats), url: `${base}/advanced` }),
        200,
        "public, max-age=3600",
      );
    }
    case "/about": {
      const raw = await getState(env.DB, "registration");
      let registration: string | null = null;
      if (raw) {
        try {
          registration = (JSON.parse(raw) as { active?: boolean }).active
            ? "subscribed to MCPNow's announcements"
            : "not subscribed right now; reading MCPNow's event log instead";
        } catch {
          registration = null;
        }
      }
      const stats = await counts(env.DB);
      return page(
        aboutPage({
          registration,
          mcpUrl: `${base}/mcp`,
          share: { ...homeShare(stats), url: `${base}/about` },
        }),
        200,
        "public, max-age=300",
      );
    }
    case "/mcp/server-card":
      return json(serverCard(base), 200, { "cache-control": "public, max-age=3600" });
    case "/.well-known/ai-catalog.json":
      return json(aiCatalog(base), 200, { "cache-control": "public, max-age=3600" });
    case "/favicon.svg":
    case "/favicon.ico":
      return new Response(favicon, {
        headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" },
      });
    case "/robots.txt":
      return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /search\n`, {
        headers: { "content-type": "text/plain" },
      });
    default:
      break;
  }
  if (path.startsWith("/og/")) {
    const { ogImage } = await import("./og/route");
    return await ogImage(request, env, ctx);
  }
  const server = /^\/server\/([0-9a-f]{16})$/.exec(path);
  if (server?.[1]) {
    const details = await getServer(env.DB, server[1]);
    return details
      ? page(
          serverPage(
            details,
            await newSince(env.DB, Date.now()),
            share(
              `/server/${details.id}`,
              serverImagePath(details),
              `${details.name}, an MCP server at ${details.host}`,
            ),
          ),
          200,
          "public, max-age=300",
        )
      : page(notFoundPage(), 404);
  }
  return page(notFoundPage(), 404);
}
