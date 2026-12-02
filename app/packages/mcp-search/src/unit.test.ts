import type { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mentionedOwners } from "./ingest";
import { decodeEvent, decodeProbe } from "./mcpnow/types";
import { base64UrlDecode, parseSignatureHeader, verifyDelivery, type Jwk } from "./mcpnow/verify";
import { ownerOf } from "./owner";
import { extractParams } from "./params";
import { checkServer, checkable, looksLikeJsonRpc } from "./probe";
import { hasFilters, parseQuery } from "./query";
import { nameWords } from "./index-sync";
import { isNew, newCutoff, order, ownerAuthority, quality, score } from "./rank";
import { advancedQuery } from "./routes";
import { probeData, updatedEvent } from "./test/fixtures";
import { highlight, html } from "./web/html";

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function signer() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as webcrypto.CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const pub: Jwk = { kid: "test-key", kty: "OKP", crv: "Ed25519", x: jwk.x ?? "" };
  const sign = async (timestamp: string, body: string) =>
    b64url(
      await crypto.subtle.sign(
        { name: "Ed25519" },
        pair.privateKey,
        new TextEncoder().encode(`${timestamp}.${body}`),
      ),
    );
  return { pub, sign };
}

describe("MCPNow signatures", () => {
  it("accepts a delivery signed by the published key and refuses tampering", async () => {
    const { pub, sign } = await signer();
    const body = JSON.stringify(updatedEvent(1));
    const now = 1_764_000_000;
    const sig = await sign(String(now), body);
    const headers = new Headers({
      "MCPNow-Timestamp": String(now),
      "MCPNow-Signature": `keyid=test-key,ed25519=${sig}`,
    });
    const keys = async (kid: string) => (kid === "test-key" ? pub : null);
    expect(await verifyDelivery(headers, body, keys, now)).toEqual({ ok: true });
    expect(await verifyDelivery(headers, body.replace("weather", "w3ather"), keys, now)).toEqual({
      ok: false,
      reason: "bad signature",
    });
    expect((await verifyDelivery(headers, body, keys, now + 6 * 60)).ok).toBe(false);
    expect((await verifyDelivery(headers, body, keys, now - 120)).ok).toBe(false);
  });

  it("refetches keys once for an unknown kid, then refuses", async () => {
    const { pub, sign } = await signer();
    const body = "{}";
    const sig = await sign("100", body);
    const headers = new Headers({
      "MCPNow-Timestamp": "100",
      "MCPNow-Signature": `ed25519=${sig},keyid=rotated`,
    });
    const calls: boolean[] = [];
    const rotated = async (_kid: string, refresh: boolean) => {
      calls.push(refresh);
      return refresh ? { ...pub, kid: "rotated" } : null;
    };
    expect(await verifyDelivery(headers, body, rotated, 100)).toEqual({ ok: true });
    expect(calls).toEqual([false, true]);
    expect(await verifyDelivery(headers, body, async () => null, 100)).toEqual({
      ok: false,
      reason: "unknown key id",
    });
  });

  it("parses headers and base64url strictly", () => {
    expect(parseSignatureHeader("keyid=a,ed25519=b")).toEqual({ kid: "a", sig: "b" });
    expect(parseSignatureHeader("ed25519=b")).toBeNull();
    expect(base64UrlDecode("not base64!")).toBeNull();
    expect(base64UrlDecode("AQID")?.length).toBe(3);
  });
});

describe("decoding", () => {
  it("decodes an updated event and bounds what a server sends", () => {
    const hostile = probeData({
      tools: [
        { name: "x".repeat(500), description: "y".repeat(10_000) },
        { name: 42 },
        { name: "ok\u0000tool" },
      ],
      provider: {
        website_url: "javascript:alert(1)",
        documentation_url: "http://plain.example.com",
      },
    });
    const event = decodeEvent(updatedEvent(7, hostile));
    expect(event?.kind).toBe("updated");
    if (event?.kind !== "updated") return;
    expect(event.seq).toBe(7);
    expect(event.data.tools).toHaveLength(2);
    expect(event.data.tools?.[0]?.name.length).toBeLessThanOrEqual(128);
    expect(event.data.tools?.[0]?.description?.length).toBeLessThanOrEqual(4000);
    expect(event.data.tools?.[1]?.name).toBe("oktool");
    expect(event.data.provider.websiteUrl).toBeNull();
    expect(event.data.provider.documentationUrl).toBeNull();
  });

  it("keeps null lists null and treats pings and unknown types apart", () => {
    expect(decodeProbe(probeData({ tools: null }))?.tools).toBeNull();
    expect(decodeProbe(probeData({ status: "weird" }))).toBeNull();
    expect(decodeEvent({ version: "1", id: "evt_p", type: "mcpnow.ping", data: {} })).toEqual({
      kind: "ping",
      id: "evt_p",
    });
    expect(decodeEvent({ version: "2", id: "evt", type: "mcpnow.ping" })).toBeNull();
    expect(decodeEvent({ version: "1", id: "e", type: "mcp.server.renamed", seq: 3 })?.kind).toBe(
      "other",
    );
  });
});

describe("parameters", () => {
  it("flattens nested properties with types and required flags", () => {
    const params = extractParams(probeData().tools[0]?.inputSchema);
    expect(params.map((p) => p.path)).toEqual([
      "city",
      "days",
      "units",
      "filter",
      "filter.severity",
    ]);
    expect(params.find((p) => p.path === "city")).toMatchObject({ required: true, type: "string" });
    expect(params.find((p) => p.path === "units")?.type).toBe("string");
    expect(
      extractParams({
        type: "object",
        properties: { items: { type: "array", items: { type: "object", properties: { id: {} } } } },
      }).map((p) => p.path),
    ).toEqual(["items", "items[].id"]);
  });

  it("stops at a bounded depth and count", () => {
    let deep: Record<string, unknown> = { type: "string" };
    for (let i = 0; i < 20; i++) deep = { type: "object", properties: { a: deep } };
    expect(extractParams(deep).length).toBeLessThanOrEqual(4);
    const wide = {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`p${i}`, {}])),
    };
    expect(extractParams(wide)).toHaveLength(100);
  });
});

describe("owners", () => {
  it("groups subdomains, splits shared hosting and knows two-level suffixes", () => {
    expect(ownerOf("docs.mcp.cloudflare.com")).toBe("cloudflare.com");
    expect(ownerOf("a.b.example.co.uk")).toBe("example.co.uk");
    expect(ownerOf("alice.workers.dev")).toBe("alice.workers.dev");
    expect(ownerOf("api.alice.workers.dev")).toBe("alice.workers.dev");
    expect(ownerOf("x.web.val.run")).toBe("x.web.val.run");
    expect(ownerOf("localhost")).toBe("localhost");
  });

  it("finds other owners named in prose, not the server's own sites or file names", () => {
    const probe = decodeProbe(
      probeData({
        instructions:
          "See maps.example.net, weather.example.org/docs and config.json. Try https://other.example.com.",
      }),
    );
    if (!probe) throw new Error("fixture");
    expect(mentionedOwners(probe, "example.org")).toEqual(["example.com", "example.net"]);
  });
});

describe("FairRank", () => {
  it("counts one vote per owner, ignores self-votes and starts everyone equal", () => {
    const none = ownerAuthority(["a.com", "b.com"], []);
    expect(none.get("a.com")).toBe(none.get("b.com"));
    // Ten servers of spam.com all naming target.com count as one vote, the
    // same as one server of fair.com naming rival.com.
    const owners = ["spam.com", "target.com", "fair.com", "rival.com"];
    const edges = [
      ...Array.from({ length: 10 }, () => ["spam.com", "target.com"] as const),
      ["fair.com", "rival.com"] as const,
      ["target.com", "target.com"] as const,
    ];
    const rank = ownerAuthority(owners, edges);
    expect(rank.get("target.com")).toBeCloseTo(rank.get("rival.com") ?? -1, 6);
    expect(rank.get("target.com") ?? 0).toBeGreaterThan(rank.get("spam.com") ?? 1);
  });

  it("keeps quality bounded and sign-in neutral", () => {
    const base = { uptime: 1, providerFields: 5, card: "same-origin" as const, authority: 1 };
    expect(
      quality({ ...base, tools: { count: 2, described: 2, params: 4, describedParams: 4 } }),
    ).toBe(1);
    const signIn = quality({ ...base, tools: null });
    const empty = quality({
      ...base,
      tools: { count: 0, described: 0, params: 0, describedParams: 0 },
    });
    expect(signIn).toBeGreaterThan(empty);
    expect(
      quality({ uptime: null, tools: null, providerFields: 0, card: "none", authority: 0 }),
    ).toBeCloseTo(0.3, 3);
  });

  it("puts relevance first and lets quality only nudge", () => {
    const strongMatch = {
      id: "a",
      owner: "a.com",
      relevance: 1,
      quality: 0,
      isNew: false,
      down: false,
    };
    const famousWeakMatch = {
      id: "b",
      owner: "b.com",
      relevance: 0.6,
      quality: 1,
      isNew: false,
      down: false,
    };
    expect(score(strongMatch)).toBeGreaterThan(score(famousWeakMatch));
  });

  it("spells out the words inside hosts and reverse-DNS names", () => {
    expect(nameWords(["app.infrawrench.com", "com.infrawrench.app/infrawrench", ""])).toBe(
      "infrawrench",
    );
    expect(nameWords(["mcp.weather-service.example.org"])).toBe("weather service example org");
  });

  it("counts nobody from the catalogue's first two weeks as new", () => {
    const day = 86_400_000;
    const now = 10 ** 13;
    // MCPNow eight days old: everything it has is where it started.
    const young = newCutoff(now, now - 8 * day);
    expect(isNew(now - day, young)).toBe(false);
    // Thirty days old: the last fortnight's arrivals are new, older ones not.
    const settled = newCutoff(now, now - 30 * day);
    expect(isNew(now - day, settled)).toBe(true);
    expect(isNew(now - 15 * day, settled)).toBe(false);
  });

  it("limits an owner to two places a page", () => {
    const items = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `big${i}`,
        owner: "big.com",
        relevance: 1 - i * 0.01,
        quality: 1,
        isNew: false,
        down: false,
      })),
      {
        id: "small",
        owner: "small.com",
        relevance: 0.5,
        quality: 0.5,
        isNew: false,
        down: false,
      },
    ];
    const ordered = order(items, 3).map((i) => i.id);
    expect(ordered.slice(0, 3)).toEqual(["big0", "big1", "small"]);
    expect(ordered).toHaveLength(7);
  });
});

describe("query language", () => {
  it("parses operators, phrases and exclusions", () => {
    const q = parseQuery(
      'weather "ten days" tool:get_forecast param:city site:example.org transport:http auth:no is:new is:up -snow',
    );
    expect(q.text).toBe('weather "ten days"');
    expect(q.tools).toEqual(["get_forecast"]);
    expect(q.params).toEqual(["city"]);
    expect(q.sites).toEqual(["example.org"]);
    expect(q.transport).toBe("streamable-http");
    expect(q.auth).toBe(false);
    expect(q.isNew && q.isUp).toBe(true);
    expect(q.exclude).toEqual(["snow"]);
    expect(hasFilters(parseQuery("plain words"))).toBe(false);
  });

  it("strips anything odd from operator values", () => {
    expect(parseQuery('tool:"a\'; DROP TABLE tools;--"').tools).toEqual(["a DROP TABLE tools--"]);
    expect(parseQuery("site:https://Example.ORG/path").sites).toEqual(["example.org"]);
  });

  it("turns the advanced form into a query", () => {
    const params = new URLSearchParams({
      as_q: "weather",
      as_tool: "get forecast",
      as_not: "snow hail",
      as_auth: "no",
      as_new: "1",
    });
    expect(advancedQuery(params)).toBe('weather tool:"get forecast" -snow -hail auth:no is:new');
    expect(advancedQuery(new URLSearchParams({ q: "x" }))).toBeNull();
  });
});

describe("html", () => {
  it("escapes everything interpolated and highlights terms safely", () => {
    expect(html`<p>${"<script>alert(1)</script>"}</p>`.value).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>",
    );
    expect(highlight("Get <b>the</b> forecast", ["forecast"]).value).toBe(
      "Get &lt;b&gt;the&lt;/b&gt; <b>forecast</b>",
    );
    expect(highlight("a.b", [".*"]).value).toBe("a.b");
  });
});

describe("liveness check", () => {
  it("only checks public https names", () => {
    expect(checkable("https://mcp.example.com/mcp")).not.toBeNull();
    for (const bad of [
      "http://mcp.example.com",
      "https://127.0.0.1/mcp",
      "https://[::1]/",
      "https://localhost/mcp",
      "https://x.internal/",
      "https://u:p@a.example.com/",
      "https://a.example.com:8443/",
    ]) {
      expect(checkable(bad)).toBeNull();
    }
  });

  it("reads an MCP answer as up, 401 as sign-in, 404 as gone and errors as down", async () => {
    const reply = (status: number, body: string, headers: Record<string, string> = {}) =>
      (async () => new Response(body, { status, headers })) as unknown as typeof fetch;
    const ok = await checkServer(
      "https://a.example.com/mcp",
      reply(200, JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} })),
    );
    expect(ok.status).toBe("up");
    const sse = await checkServer(
      "https://a.example.com/mcp",
      reply(200, 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'),
    );
    expect(sse.status).toBe("up");
    expect((await checkServer("https://a.example.com/mcp", reply(401, ""))).status).toBe("auth");
    expect((await checkServer("https://a.example.com/mcp", reply(404, ""))).status).toBe("gone");
    expect(
      (
        await checkServer(
          "https://a.example.com/mcp",
          reply(302, "", { location: "https://evil.example/" }),
        )
      ).status,
    ).toBe("down");
    expect(
      (await checkServer("https://a.example.com/mcp", reply(200, "<html>hi</html>"))).status,
    ).toBe("down");
    const fails = (async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect((await checkServer("https://a.example.com/mcp", fails)).status).toBe("down");
    expect(looksLikeJsonRpc('[{"jsonrpc":"2.0","id":1}]')).toBe(true);
  });

  it("closes a session it opened", async () => {
    const methods: string[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      methods.push(init.method ?? "GET");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        headers: { "mcp-session-id": "s1" },
      });
    }) as unknown as typeof fetch;
    await checkServer("https://a.example.com/mcp", fetcher);
    await new Promise((r) => setTimeout(r, 0));
    expect(methods).toEqual(["POST", "DELETE"]);
  });
});
