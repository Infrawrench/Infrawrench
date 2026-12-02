// `/og/*.png`: the link preview images the pages name in their OpenGraph
// tags (`ogImagePath`). Each is drawn once and kept in the edge cache under
// its full URL, which carries a version, so a card is redrawn only when what
// it shows changes. Loaded by `../routes.ts` on first use, so the renderer
// is no start-up work.

import type { ExecutionContext, Cache } from "@cloudflare/workers-types/index";
import { counts, getServer, newSince } from "../details";
import type { Env } from "../env";
import { isNew } from "../rank";
import { workerAssets } from "./assets";
import { homeCard, searchCard, serverCard, type Node } from "./card";
import { serverState } from "./paths";
import { renderCard } from "./render";

const DAY = 86_400;

const openCache = async (): Promise<Cache | null> => {
  const storage = (globalThis as { caches?: { open(name: string): Promise<Cache> } }).caches;
  try {
    return storage ? await storage.open("og") : null;
  } catch {
    return null;
  }
};

async function cardFor(path: string, url: URL, env: Env): Promise<Node | null> {
  if (path === "/og/home.png") return homeCard(await counts(env.DB));
  if (path === "/og/search.png") {
    const q = (url.searchParams.get("q") ?? "").trim();
    return q ? searchCard(q) : null;
  }
  const server = /^\/og\/server\/([0-9a-f]{16})\.png$/.exec(path);
  if (server?.[1]) {
    const s = await getServer(env.DB, server[1]);
    if (!s) return null;
    return serverCard({
      name: s.name,
      host: s.host,
      url: s.url,
      description: s.description,
      state: serverState(s),
      transport: s.transport,
      uptime: s.uptime,
      isNew: isNew(s.firstSeenAt, await newSince(env.DB, Date.now())),
      tools: s.tools.map((t) => t.name),
    });
  }
  return null;
}

export async function ogImage(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const cache = await openCache();
  const key = new Request(url.toString(), { method: "GET" });
  const hit = await cache?.match(key as never).catch(() => undefined);
  if (hit) return hit as unknown as Response;

  const card = await cardFor(path, url, env);
  if (!card) {
    return new Response("not found", {
      status: 404,
      headers: { "content-type": "text/plain", "cache-control": "public, max-age=300" },
    });
  }
  const png = await renderCard(card, workerAssets);
  // A versioned URL is drawn from the data it was named for, so it may be
  // kept a long time; the home card's counts move, so a day at most.
  const keep = url.searchParams.has("v") || path === "/og/search.png" ? 7 * DAY : DAY;
  const headers = {
    "content-type": "image/png",
    "cache-control": `public, max-age=${keep}`,
    "x-content-type-options": "nosniff",
  };
  if (cache) {
    const entry = new Response(png, { headers });
    ctx.waitUntil(cache.put(key as never, entry as never).catch(() => undefined));
  }
  return new Response(png, { headers });
}
