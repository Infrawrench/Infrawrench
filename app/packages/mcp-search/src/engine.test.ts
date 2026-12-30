import type { AiSearchNamespace, ExecutionContext } from "@cloudflare/workers-types/index";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "./env";
import { ensureServer, serverId } from "./ingest";
import { syncIndex } from "./index-sync";
import { handleMcp } from "./mcp/server";
import type { McpNowClient } from "./mcpnow/client";
import { decodeEvent, decodeProbe, type McpNowEvent } from "./mcpnow/types";
import { parseQuery } from "./query";
import { handle } from "./routes";
import {
  applyEvent,
  catchUpEvents,
  checkServers,
  drainInbox,
  getState,
  maybeRank,
  refreshServers,
  resubmit,
  storeDelivery,
  tick,
  walkServers,
  type Deps,
} from "./scheduled";
import { newest, search } from "./search";
import { testD1 } from "./test/d1";
import { mapsProbe, probeData, statusEvent, updatedEvent } from "./test/fixtures";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const WEATHER = "https://mcp.weather.example.org/mcp";
const MAPS = "https://mcp.maps.example.net/mcp";

function env(extra: Partial<Env> = {}): Env {
  return { DB: testD1(), PUBLIC_URL: "https://mcp-search.example.com", ...extra };
}

const ev = (raw: unknown) => {
  const e = decodeEvent(raw);
  if (!e) throw new Error("bad fixture");
  return e;
};

function fakeClient(over: Partial<McpNowClient> = {}): McpNowClient & { submitted: string[][] } {
  const submitted: string[][] = [];
  return {
    submitted,
    events: async (after) => ({ events: [], nextAfter: after, hasMore: false }),
    servers: async () => ({ servers: [], nextAfter: null, hasMore: false }),
    server: async () => null,
    submit: async (urls) => {
      submitted.push(urls);
    },
    indexStatus: async () => ({ active: true, detail: "{}" }),
    register: async () => ({ ok: true, detail: "{}" }),
    ...over,
  };
}

const deps = (client: McpNowClient, extra: Partial<Deps> = {}): Deps => ({
  now: NOW,
  client,
  check: async () => ({ status: "up", latencyMs: 42, detail: "HTTP 200" }),
  ...extra,
});

/** A stand-in for AI Search: keeps uploads and scores them by word overlap. */
function fakeAiSearch() {
  const items = new Map<string, { id: string; text: string; metadata: Record<string, unknown> }>();
  const deleted: string[] = [];
  let next = 1;
  const instance = {
    info: async () => ({ id: "mcp-search" }),
    items: {
      upload: async (
        key: string,
        text: string,
        options?: { metadata?: Record<string, unknown> },
      ) => {
        const id = items.get(key)?.id ?? `item-${next++}`;
        items.set(key, { id, text, metadata: options?.metadata ?? {} });
        return { id, key, status: "queued" };
      },
      delete: async (id: string) => {
        deleted.push(id);
        for (const [k, v] of items) if (v.id === id) items.delete(k);
      },
    },
    search: async ({ query }: { query: string }) => {
      const words = query.toLowerCase().split(/\W+/).filter(Boolean);
      const chunks = [...items.entries()]
        .map(([key, item]) => ({
          id: key,
          type: "text",
          score: words.filter((w) => item.text.toLowerCase().includes(w)).length / words.length,
          text: item.text,
          item: { key, metadata: item.metadata },
        }))
        .filter((c) => c.score > 0);
      return { search_query: query, chunks };
    },
  };
  const ns = { get: () => instance, create: async () => instance } as unknown as AiSearchNamespace;
  return { ns, items, deleted };
}

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("ingest", () => {
  it("applies an updated event: server, tools, parameters, prompts and mentions", async () => {
    const e = env();
    expect(await applyEvent(e.DB, ev(updatedEvent(5)), NOW)).toBe(true);
    const id = await serverId(WEATHER);
    const server = await e.DB.prepare("SELECT * FROM servers WHERE id = ?")
      .bind(id)
      .first<Record<string, unknown>>();
    expect(server).toMatchObject({
      title: "Example Weather",
      owner: "example.org",
      status: "ok",
      tool_count: 2,
      prompt_count: 1,
      last_seq: 5,
      has_card: 1,
    });
    const { results: params } = await e.DB.prepare(
      "SELECT path FROM params WHERE server_id = ? ORDER BY tool, position",
    )
      .bind(id)
      .all<{ path: string }>();
    expect(params.map((p) => p.path)).toEqual([
      "city",
      "days",
      "units",
      "filter",
      "filter.severity",
      "region",
    ]);
    const { results: mentions } = await e.DB.prepare(
      "SELECT owner FROM mentions WHERE server_id = ?",
    )
      .bind(id)
      .all<{ owner: string }>();
    expect(mentions.map((m) => m.owner)).toEqual(["example.net"]);
  });

  it("dates a server first met in an event by MCPNow's first sighting, not the probe", async () => {
    const e = env();
    const firstSeen = Date.parse("2026-11-30T03:00:00Z");
    const looked: string[] = [];
    const lookup = async (url: string) => {
      looked.push(url);
      return firstSeen;
    };
    await applyEvent(e.DB, ev(updatedEvent(5)), NOW, lookup);
    const read = () =>
      e.DB.prepare("SELECT first_seen_at FROM servers WHERE url = ?")
        .bind(WEATHER)
        .first<{ first_seen_at: number }>();
    expect((await read())?.first_seen_at).toBe(firstSeen);
    // A server we already have is not looked up again.
    await applyEvent(e.DB, ev(updatedEvent(6)), NOW, lookup);
    expect(looked).toEqual([WEATHER]);

    // Without an answer the event's time stands, and the /servers walk
    // later moves it back to MCPNow's earlier sighting.
    const f = env();
    await applyEvent(f.DB, ev(updatedEvent(5)), NOW, async () => null);
    const eventTime = Date.parse("2026-11-30T10:00:01.000Z");
    const readF = async () =>
      (
        await f.DB.prepare("SELECT first_seen_at FROM servers WHERE url = ?")
          .bind(WEATHER)
          .first<{ first_seen_at: number }>()
      )?.first_seen_at;
    expect(await readF()).toBe(eventTime);
    expect((await ensureServer(f.DB, WEATHER, firstSeen)).created).toBe(false);
    expect(await readF()).toBe(firstSeen);
    await ensureServer(f.DB, WEATHER, eventTime + 1000);
    expect(await readF()).toBe(firstSeen);
  });

  it("ignores an older seq, applies a newer one, and keeps tools a sign-in now hides", async () => {
    const e = env();
    await applyEvent(e.DB, ev(updatedEvent(5)), NOW);
    expect(await applyEvent(e.DB, ev(updatedEvent(4, probeData({ tools: [] }))), NOW)).toBe(false);
    expect(
      await applyEvent(
        e.DB,
        ev(updatedEvent(6, probeData({ status: "auth_required", tools: null }))),
        NOW,
      ),
    ).toBe(true);
    const row = await e.DB.prepare("SELECT status, tool_count, auth_required FROM servers").first<
      Record<string, unknown>
    >();
    expect(row).toEqual({ status: "auth_required", tool_count: 2, auth_required: 1 });
    expect(await applyEvent(e.DB, ev(statusEvent(7, "mcp.server.unreachable", WEATHER)), NOW)).toBe(
      true,
    );
    expect(await applyEvent(e.DB, ev(statusEvent(3, "mcp.server.removed", WEATHER)), NOW)).toBe(
      false,
    );
    expect(await e.DB.prepare("SELECT status FROM servers").first("status")).toBe("unreachable");
  });

  it("deduplicates deliveries and applies them in seq order", async () => {
    const e = env();
    const second = updatedEvent(2, probeData({ instructions: "second" }));
    const first = updatedEvent(1, probeData({ instructions: "first" }));
    expect(await storeDelivery(e.DB, ev(second), JSON.stringify(second), NOW)).toBe(true);
    expect(await storeDelivery(e.DB, ev(second), JSON.stringify(second), NOW)).toBe(false);
    expect(await getState(e.DB, "events_gap")).toBe("1");
    await storeDelivery(e.DB, ev(first), JSON.stringify(first), NOW);
    expect(await drainInbox(e.DB, NOW)).toBe(2);
    expect(await e.DB.prepare("SELECT instructions FROM servers").first("instructions")).toBe(
      "second",
    );
  });
});

describe("keeping current with MCPNow", () => {
  it("lists the newest servers one per owner", async () => {
    const e = env();
    const second = "https://second.weather.example.org/mcp";
    await applyEvent(e.DB, ev(updatedEvent(1, mapsProbe())), NOW);
    await applyEvent(e.DB, ev(updatedEvent(2)), NOW);
    await applyEvent(e.DB, ev(updatedEvent(3, probeData({ url: second }))), NOW);
    await e.DB.prepare("UPDATE servers SET first_seen_at = ? WHERE url = ?")
      .bind(NOW - 3000, MAPS)
      .run();
    await e.DB.prepare("UPDATE servers SET first_seen_at = ? WHERE url = ?")
      .bind(NOW - 2000, WEATHER)
      .run();
    await e.DB.prepare("UPDATE servers SET first_seen_at = ? WHERE url = ?")
      .bind(NOW - 1000, second)
      .run();
    expect((await newest(e.DB)).map((s) => s.host)).toEqual([
      "second.weather.example.org",
      "mcp.maps.example.net",
    ]);
  });

  it("leaves events the inbox holds to the inbox, and applies each server's in order", async () => {
    const e = env();
    const weather1 = updatedEvent(1, probeData({ instructions: "first" }));
    const maps = updatedEvent(2, mapsProbe());
    const weather3 = updatedEvent(3, probeData({ instructions: "third" }));
    for (const raw of [weather3, maps, weather1]) {
      await storeDelivery(e.DB, ev(raw), JSON.stringify(raw), NOW);
    }
    const client = fakeClient({
      events: async () => ({
        events: [ev(weather1), ev(maps), ev(weather3)],
        nextAfter: 3,
        hasMore: false,
      }),
    });
    expect(await catchUpEvents(e.DB, deps(client))).toBe(0);
    expect(await getState(e.DB, "events_after")).toBe("3");
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM servers").first("n")).toBe(0);
    expect(await drainInbox(e.DB, NOW)).toBe(3);
    expect(
      await e.DB.prepare("SELECT instructions FROM servers WHERE url = ?")
        .bind(WEATHER)
        .first("instructions"),
    ).toBe("third");
    expect(
      await e.DB.prepare("SELECT COUNT(*) AS n FROM inbox WHERE applied_at IS NULL").first("n"),
    ).toBe(0);
  });

  it("catches up on the event log from the cursor and remembers it", async () => {
    const e = env();
    const asked: number[] = [];
    const client = fakeClient({
      events: async (after) => {
        asked.push(after);
        const all: McpNowEvent[] = [ev(updatedEvent(1)), ev(updatedEvent(2, mapsProbe()))];
        const events = all.filter((x) => "seq" in x && (x.seq ?? 0) > after);
        return { events, nextAfter: 2, hasMore: false };
      },
    });
    expect(await catchUpEvents(e.DB, deps(client))).toBe(2);
    expect(await getState(e.DB, "events_after")).toBe("2");
    // Within ten minutes and with no gap reported, it does not ask again.
    expect(await catchUpEvents(e.DB, deps(client, { now: NOW + 60_000 }))).toBe(0);
    expect(asked).toEqual([0]);
  });

  it("walks /servers once a day and refreshes each server from /server", async () => {
    const e = env();
    const client = fakeClient({
      servers: async () => ({
        servers: [
          { url: WEATHER, firstSeenAt: NOW - 40 * 86_400_000, lastStatus: "ok" },
          { url: MAPS, firstSeenAt: NOW - 1000, lastStatus: "unreachable" },
        ],
        nextAfter: "2",
        hasMore: false,
      }),
      server: async (url) =>
        url === WEATHER
          ? { status: "ok", firstSeenAt: NOW - 40 * 86_400_000, probe: decodeProbe(probeData()) }
          : { status: "unreachable", firstSeenAt: NOW - 1000, probe: decodeProbe(mapsProbe()) },
    });
    expect(await walkServers(e.DB, deps(client))).toBe(2);
    expect(await walkServers(e.DB, deps(client, { now: NOW + 1000 }))).toBe(0);
    expect(await refreshServers(e.DB, deps(client))).toBe(2);
    const { results } = await e.DB.prepare(
      "SELECT url, status, first_seen_at FROM servers ORDER BY url",
    ).all<Record<string, unknown>>();
    expect(results).toEqual([
      { url: MAPS, status: "unreachable", first_seen_at: NOW - 1000 },
      { url: WEATHER, status: "ok", first_seen_at: NOW - 40 * 86_400_000 },
    ]);
  });

  it("checks servers one per owner, backs off when down, and resubmits disagreements", async () => {
    const e = env();
    await applyEvent(e.DB, ev(updatedEvent(1)), NOW);
    await applyEvent(e.DB, ev(updatedEvent(2, mapsProbe())), NOW);
    await applyEvent(e.DB, ev(statusEvent(3, "mcp.server.unreachable", MAPS)), NOW);
    const checked = await checkServers(e.DB, deps(fakeClient()));
    expect(checked).toBe(2);
    const row = await e.DB.prepare(
      "SELECT check_status, uptime, next_check_at FROM servers WHERE url = ?",
    )
      .bind(WEATHER)
      .first<Record<string, number>>();
    expect(row?.check_status).toBe("up");
    expect(row?.uptime).toBe(1);
    expect(row?.next_check_at).toBeGreaterThanOrEqual(NOW + 6 * 3_600_000);
    // MAPS is unreachable to MCPNow but answered us: ask MCPNow to look again, once.
    const client = fakeClient();
    expect(await resubmit(e.DB, deps(client))).toBe(1);
    expect(client.submitted).toEqual([[MAPS]]);
    expect(await resubmit(e.DB, deps(client, { now: NOW + 60_000 }))).toBe(0);

    const down = deps(fakeClient(), {
      now: NOW + 7 * 3_600_000,
      check: async () => ({ status: "down", latencyMs: null, detail: "timed out" }),
    });
    await checkServers(e.DB, down);
    const after = await e.DB.prepare(
      "SELECT check_failures, uptime, next_check_at FROM servers WHERE url = ?",
    )
      .bind(WEATHER)
      .first<Record<string, number>>();
    expect(after?.check_failures).toBe(1);
    expect(after?.uptime).toBe(0.9);
    expect(after?.next_check_at).toBeGreaterThanOrEqual(NOW + 7 * 3_600_000 + 12 * 3_600_000);
  });

  it("registers with MCPNow when the index is not active, at most hourly", async () => {
    const e = env({
      MCPNOW_INDEX_DOMAIN: "mcp-search.example.com",
      MCPNOW_INDEX_KEY: "test-key-1",
    });
    let registered = 0;
    const client = fakeClient({
      indexStatus: async () => ({ active: false, detail: "{}" }),
      register: async () => {
        registered++;
        return { ok: true, detail: "{}" };
      },
    });
    await tick(e, deps(client));
    await tick(e, deps(client, { now: NOW + 60_000 }));
    expect(registered).toBe(1);
    expect(await getState(e.DB, "tick_lease")).toBe("0");
  });
});

describe("index and search", () => {
  async function seeded() {
    const ai = fakeAiSearch();
    const e = env({ AI_SEARCH: ai.ns });
    await applyEvent(e.DB, ev(updatedEvent(1)), NOW);
    await applyEvent(e.DB, ev(updatedEvent(2, mapsProbe())), NOW);
    await maybeRank(e.DB, NOW);
    return { e, ai };
  }

  it("uploads a document per server and per tool, only when they change", async () => {
    const { e, ai } = await seeded();
    expect(await syncIndex(e)).toBe(5);
    expect([...ai.items.keys()].filter((k) => k.startsWith("servers/"))).toHaveLength(2);
    expect(await syncIndex(e)).toBe(0);
    // Dropping a tool rewrites the server's document and deletes the tool's.
    await applyEvent(
      e.DB,
      ev(updatedEvent(3, probeData({ tools: probeData().tools.slice(0, 1) }))),
      NOW,
    );
    expect(await syncIndex(e)).toBe(1);
    expect(ai.deleted).toHaveLength(1);
  });

  it("finds servers by words, by tool and by parameter, through AI Search", async () => {
    const { e } = await seeded();
    await syncIndex(e);
    const words = await search(e, parseQuery("forecast city"), { now: NOW });
    expect(words.engine).toBe("ai-search");
    expect(words.hits[0]?.url).toBe(WEATHER);
    expect(words.hits[0]?.tools.map((t) => t.name)).toContain("get_forecast");
    // Both servers came with the catalogue itself, so neither is new.
    expect(words.hits[0]?.isNew).toBe(false);

    const byTool = await search(e, parseQuery("tool:geocode"), { now: NOW });
    expect(byTool.engine).toBe("filters");
    expect(byTool.hits.map((h) => h.url)).toEqual([MAPS]);

    const byParam = await search(e, parseQuery("param:filter.severity"), { now: NOW });
    expect(byParam.hits.map((h) => h.url)).toEqual([WEATHER]);
    expect(byParam.hits[0]?.tools[0]?.params).toContain("filter.severity");

    expect((await search(e, parseQuery("forecast -picnic"), { now: NOW })).hits).toHaveLength(0);
    expect(
      (await search(e, parseQuery("site:example.net"), { now: NOW })).hits.map((h) => h.url),
    ).toEqual([MAPS]);
  });

  it("puts a server named for the query above AI Search's vaguer matches", async () => {
    const { e } = await seeded();
    const chunk = async (url: string, score: number) => ({
      id: url,
      type: "text",
      score,
      text: "",
      item: { key: url, metadata: { server: await serverId(url), kind: "server", tool: "" } },
    });
    // AI Search scores the maps server a little higher for "weather"; the
    // other one has the word in its own address.
    const chunks = [await chunk(MAPS, 0.95), await chunk(WEATHER, 0.9)];
    const instance = {
      info: async () => ({ id: "mcp-search" }),
      search: async () => ({ chunks }),
    };
    const e2 = {
      ...e,
      AI_SEARCH: {
        get: () => instance,
        create: async () => instance,
      } as unknown as AiSearchNamespace,
    };
    const results = await search(e2, parseQuery("weather"), { now: NOW });
    expect(results.engine).toBe("ai-search");
    expect(results.hits.map((h) => h.url)).toEqual([WEATHER, MAPS]);
  });

  it("falls back to D1 when AI Search is missing or fails", async () => {
    const e = env();
    await applyEvent(e.DB, ev(updatedEvent(1)), NOW);
    const results = await search(e, parseQuery("Weather alerts"), { now: NOW });
    expect(results.engine).toBe("d1");
    expect(results.hits.map((h) => h.url)).toEqual([WEATHER]);
    const broken = {
      get: () => ({
        info: async () => {
          throw new Error("down");
        },
      }),
      create: async () => {
        throw new Error("down");
      },
    };
    const e2 = { ...e, AI_SEARCH: broken as unknown as AiSearchNamespace };
    expect((await search(e2, parseQuery("weather"), { now: NOW })).engine).toBe("d1");
  });

  it("drops removed servers from results", async () => {
    const { e } = await seeded();
    await applyEvent(e.DB, ev(statusEvent(9, "mcp.server.removed", MAPS)), NOW);
    expect((await search(e, parseQuery("tool:geocode"), { now: NOW })).hits).toHaveLength(0);
  });
});

describe("the site", () => {
  async function site() {
    const e = env();
    await applyEvent(
      e.DB,
      ev(
        updatedEvent(
          1,
          probeData({
            provider: {
              title: '<img src=x onerror="alert(1)">Evil',
              description: "<script>x</script>",
            },
          }),
        ),
      ),
      NOW,
    );
    // A server from the catalogue's first days, so the one above is a newcomer.
    await ensureServer(e.DB, MAPS, NOW - 40 * 86_400_000);
    return e;
  }
  const get = (e: Env, path: string) =>
    handle(new Request(`https://mcp-search.example.com${path}`), e, ctx);

  it("renders the home page with the NEW badge and Feeling Lucky", async ({ onTestFinished }) => {
    // The probe's timestamp sets first_seen_at. Render at the fixture date.
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(NOW);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const e = await site();
    const res = await get(e, "/");
    const body = await res.text();
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(body).toContain("I'm Feeling Lucky");
    expect(body).toContain("What's New!");
    expect(body).toContain('aria-label="New"');
    expect(body).not.toContain("visitor");
    expect(body).not.toContain("<script");
  });

  it("escapes what servers send, on results and server pages", async () => {
    const e = await site();
    const results = await (await get(e, "/search?q=evil")).text();
    expect(results).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(results).not.toMatch(/<img|<script/);
    const page = await (await get(e, `/server/${await serverId(WEATHER)}`)).text();
    expect(page).toContain("get_forecast");
    expect(page).toContain("filter.severity");
    expect(page).not.toMatch(/<img|<script/);
  });

  it("sends I'm Feeling Lucky straight to the top result, and the advanced form to a query", async () => {
    const e = await site();
    const lucky = await get(e, "/search?q=forecast&lucky=I%27m+Feeling+Lucky");
    expect(lucky.status).toBe(302);
    expect(lucky.headers.get("location")).toBe(
      `https://mcp-search.example.com/server/${await serverId(WEATHER)}`,
    );
    const advanced = await get(e, "/search?as_tool=get_forecast&as_q=");
    expect(advanced.headers.get("location")).toBe(
      "https://mcp-search.example.com/search?q=tool%3Aget_forecast",
    );
  });

  it("gives every page OpenGraph tags and a versioned preview card", async () => {
    const e = await site();
    const meta = (body: string, name: string) =>
      new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(body)?.[1];
    const home = await (await get(e, "/")).text();
    expect(meta(home, "og:title")).toBe("MCP Search");
    expect(meta(home, "og:url")).toBe("https://mcp-search.example.com/");
    expect(meta(home, "og:image")).toMatch(
      /^https:\/\/mcp-search\.example\.com\/og\/home\.png\?v=/,
    );
    expect(meta(home, "twitter:card")).toBe("summary_large_image");
    expect(meta(home, "og:image:width")).toBe("1200");

    const id = await serverId(WEATHER);
    const server = await (await get(e, `/server/${id}`)).text();
    expect(meta(server, "og:url")).toBe(`https://mcp-search.example.com/server/${id}`);
    expect(meta(server, "og:image")).toMatch(
      new RegExp(`^https://mcp-search\\.example\\.com/og/server/${id}\\.png\\?v=[0-9a-z-]+$`),
    );

    const results = await (await get(e, "/search?q=%3Cb%3E%20weather")).text();
    expect(meta(results, "og:image")).toBe(
      "https://mcp-search.example.com/og/search.png?q=%3Cb%3E%20weather",
    );
    expect(meta(results, "og:title")).toBe("MCP Search: &lt;b&gt; weather");

    const about = await (await get(e, "/about")).text();
    expect(meta(about, "og:url")).toBe("https://mcp-search.example.com/about");
    expect(await (await get(e, "/404-nowhere")).text()).not.toContain("og:image");
  });

  it("refuses unsigned webhook deliveries", async () => {
    const e = await site();
    const res = await handle(
      new Request("https://mcp-search.example.com/mcpnow-webhook", {
        method: "POST",
        body: JSON.stringify(updatedEvent(2)),
      }),
      e,
      ctx,
    );
    expect(res.status).toBe(401);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM inbox").first("n")).toBe(0);
  });
});

describe("the MCP endpoint", () => {
  const rpc = (e: Env, body: unknown) =>
    handleMcp(
      new Request("https://mcp-search.example.com/mcp", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      e,
    );

  it("initializes, lists its tools and answers notifications with 202", async () => {
    const e = env();
    const init = (await (
      await rpc(e, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      })
    ).json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("mcp-search");
    expect((await rpc(e, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(
      202,
    );
    const list = (await (await rpc(e, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((t) => t.name)).toEqual([
      "search_mcp_servers",
      "search_tools",
      "get_mcp_server",
      "im_feeling_lucky",
    ]);
    const missing = (await (
      await rpc(e, { jsonrpc: "2.0", id: 3, method: "resources/list" })
    ).json()) as { error: { code: number } };
    expect(missing.error.code).toBe(-32601);
  });

  it("searches servers and tools, and describes one server", async () => {
    const e = env();
    await applyEvent(e.DB, ev(updatedEvent(1)), NOW);
    await applyEvent(e.DB, ev(updatedEvent(2, mapsProbe())), NOW);
    const call = async (name: string, args: Record<string, unknown>) =>
      (
        (await (
          await rpc(e, {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name, arguments: args },
          })
        ).json()) as {
          result: { structuredContent: Record<string, unknown>; isError?: boolean };
        }
      ).result;
    const servers = await call("search_mcp_servers", { query: "weather" });
    expect((servers.structuredContent.results as { endpoint: string }[])[0]?.endpoint).toBe(
      WEATHER,
    );
    const tools = await call("search_tools", { query: "forecast", parameter: "city" });
    expect((tools.structuredContent.tools as { tool: string }[]).map((t) => t.tool)).toEqual([
      "get_forecast",
    ]);
    const one = await call("get_mcp_server", { server: MAPS });
    expect((one.structuredContent.tools as { name: string }[])[0]?.name).toBe("geocode");
    const lucky = await call("im_feeling_lucky", { query: "tool:geocode" });
    expect((lucky.structuredContent.server as { endpoint: string }).endpoint).toBe(MAPS);
    expect((await call("get_mcp_server", { server: "https://nope.example.com/mcp" })).isError).toBe(
      true,
    );
    expect((await call("search_mcp_servers", {})).isError).toBe(true);
  });
});
