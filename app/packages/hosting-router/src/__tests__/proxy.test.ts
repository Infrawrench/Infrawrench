import { describe, expect, it } from "vitest";
import { proxy, stripRouterHeaders } from "../proxy";
import {
  HOST,
  NOW,
  bundle,
  fakeDispatcher,
  fakeFetch,
  get,
  proxyDeps,
  route,
  table,
  target,
} from "./fixtures";

const VM = {
  kind: "vm",
  origin: "https://site-1.fleet.example",
  service: "web-x",
  release: "rel-vm",
} as const;
const HTTP = { kind: "http", origin: "https://run.example", hostHeader: null } as const;

describe("unknown hosts and routes", () => {
  it("answers 404 for a host no environment claims", async () => {
    const deps = proxyDeps(bundle());
    const res = await proxy(new Request("https://nobody.example.com/"), deps);
    expect(res.status).toBe(404);
    expect(deps.points).toHaveLength(0);
  });

  it("answers 404 for a path no route matches, and counts it", async () => {
    const b = bundle({
      tables: [table("r1", [route("api", "/api/*", [target({ kind: "worker", script: "s-r1" })])])],
    });
    const deps = proxyDeps(b);
    const res = await proxy(get("/elsewhere"), deps);
    expect(res.status).toBe(404);
    expect(res.headers.get("x-iw-release")).toBe("r1");
    expect(deps.points).toHaveLength(1);
  });

  it("answers 503 when the directory fails", async () => {
    const deps = proxyDeps(bundle(), {
      directory: {
        resolve: async () => {
          throw new Error("object unavailable");
        },
      },
    });
    expect((await proxy(get("/"), deps)).status).toBe(503);
  });
});

describe("worker backend", () => {
  it("dispatches to the release's script with the plan's custom limits and the outbound context", async () => {
    const { dispatcher, calls } = fakeDispatcher(["s-r1"]);
    const deps = proxyDeps(bundle(), { dispatcher });
    const res = await proxy(get("/"), deps);
    expect(await res.text()).toBe("worker:s-r1");
    expect(calls[0]?.limits).toEqual({ cpuMs: 50, subRequests: 25 });
    expect(calls[0]?.outbound).toEqual({
      iw_context: {
        organizationId: "org1",
        environmentId: "env1",
        releaseId: "r1",
        script: "s-r1",
      },
    });
    expect(calls[0]?.request.headers.get("x-iw-route")).toBe("all");
  });

  it("answers 502 when the release's script is missing", async () => {
    const { dispatcher } = fakeDispatcher([]);
    const res = await proxy(get("/"), proxyDeps(bundle(), { dispatcher }));
    expect(res.status).toBe(502);
  });
});

describe("header stripping", () => {
  it("removes every incoming x-iw-* header before a backend sees the request", () => {
    const out = stripRouterHeaders(
      new Headers({ "X-IW-Router-Token": "forged", "x-iw-service": "other", accept: "text/html" }),
    );
    expect([...out.keys()]).toEqual(["accept"]);
  });

  it("sends the vm fleet only the router's own x-iw-* values", async () => {
    const b = bundle({ tables: [table("r1", [route("all", "/*", [target(VM)])])] });
    const { fetch, calls } = fakeFetch(() => new Response("vm"));
    const deps = proxyDeps(b, { fetch });
    await proxy(
      get("/path?q=1", {
        "x-iw-router-token": "forged",
        "x-iw-service": "someone-else",
        "x-iw-release": "r1",
        "x-iw-anything": "x",
      }),
      deps,
    );
    const sent = calls[0]?.request;
    expect(sent?.url).toBe("https://site-1.fleet.example/path?q=1");
    expect(sent?.headers.get("x-iw-router-token")).toBe("fleet-token-for-tests");
    expect(sent?.headers.get("x-iw-service")).toBe("web-x");
    expect(sent?.headers.get("x-iw-release")).toBe("rel-vm");
    expect(sent?.headers.get("x-iw-anything")).toBeNull();
    expect(sent?.headers.get("x-forwarded-host")).toBe(HOST);
  });

  it("drops x-iw-* headers a backend answers with and sets its own", async () => {
    const { dispatcher } = fakeDispatcher(
      ["s-r1"],
      () =>
        new Response("ok", {
          headers: { "x-iw-release-missing": "spoofed", "x-iw-release": "zzz" },
        }),
    );
    const res = await proxy(get("/"), proxyDeps(bundle(), { dispatcher }));
    expect(res.headers.get("x-iw-release")).toBe("r1");
    expect(res.headers.get("x-iw-release-missing")).toBeNull();
  });
});

describe("traceparent", () => {
  it("continues a valid incoming trace with a new span", async () => {
    const { dispatcher, calls } = fakeDispatcher(["s-r1"]);
    const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    await proxy(get("/", { traceparent: parent }), proxyDeps(bundle(), { dispatcher }));
    const sent = calls[0]?.request.headers.get("traceparent") ?? "";
    expect(sent.startsWith("00-0af7651916cd43dd8448eb211c80319c-")).toBe(true);
    expect(sent.endsWith("-01")).toBe(true);
    expect(sent).not.toBe(parent);
  });

  it("starts a trace when there is none", async () => {
    const { dispatcher, calls } = fakeDispatcher(["s-r1"]);
    await proxy(get("/"), proxyDeps(bundle(), { dispatcher }));
    expect(calls[0]?.request.headers.get("traceparent")).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );
  });
});

describe("release pinning across two releases", () => {
  const doc = { accept: "text/html", "sec-fetch-dest": "document" };

  it("serves the current release and sets the cookie on a document", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r0"]);
    const res = await proxy(get("/", doc), proxyDeps(bundle(), { dispatcher }));
    expect(await res.text()).toBe("worker:s-r1");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(
      /^__iw_release=r1\.[0-9a-f]+; Path=\/; Max-Age=86400; Secure; SameSite=Lax$/,
    );
  });

  it("does not set the cookie on a non-document request", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1"]);
    const res = await proxy(
      get("/api", { accept: "application/json" }),
      proxyDeps(bundle(), { dispatcher }),
    );
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("keeps a browser pinned to a retained release inside its window", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r0"]);
    const res = await proxy(
      get("/", { ...doc, cookie: "a=b; __iw_release=r0.abc123" }),
      proxyDeps(bundle(), { dispatcher }),
    );
    expect(await res.text()).toBe("worker:s-r0");
    expect(res.headers.get("x-iw-release")).toBe("r0");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-iw-release-missing")).toBeNull();
  });

  it("takes the header form over the cookie", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r0"]);
    const res = await proxy(
      get("/", { "x-iw-release": "r0", cookie: "__iw_release=r1.abc" }),
      proxyDeps(bundle(), { dispatcher }),
    );
    expect(await res.text()).toBe("worker:s-r0");
  });

  it("falls through to current with x-iw-release-missing once the pin's release is gone", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r0"]);
    const deps = proxyDeps(bundle({ retainedUntil: { r0: NOW - 1 } }), { dispatcher });
    const res = await proxy(get("/", { ...doc, cookie: "__iw_release=r0.abc" }), deps);
    expect(await res.text()).toBe("worker:s-r1");
    expect(res.headers.get("x-iw-release-missing")).toBe("r0");
    // The browser keeps its session, now on the current release.
    expect(res.headers.get("set-cookie")).toMatch(/^__iw_release=r1\.abc;/);
  });

  it("ends every pin a security deploy revoked", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r0"]);
    const b = bundle({ pinsRevokedBefore: NOW });
    const res = await proxy(
      get("/", { cookie: "__iw_release=r0.abc" }),
      proxyDeps(b, { dispatcher }),
    );
    expect(await res.text()).toBe("worker:s-r1");
    expect(res.headers.get("x-iw-release-missing")).toBe("r0");
  });
});

describe("canary", () => {
  const canary = () =>
    bundle({
      tables: [
        table("r1", [route("all", "/*", [target({ kind: "worker", script: "s-r1" })])]),
        table("r2", [route("all", "/*", [target({ kind: "worker", script: "s-r2" })])]),
      ],
      retainedUntil: {},
      releaseWeights: { r2: 10 },
    });

  it("sends the canary's share of new sessions to it and pins them there", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r2"]);
    const res = await proxy(
      get("/", { accept: "text/html" }),
      proxyDeps(canary(), { dispatcher, random: () => 0.05 }),
    );
    expect(await res.text()).toBe("worker:s-r2");
    expect(res.headers.get("set-cookie")).toMatch(/^__iw_release=r2\./);
  });

  it("sends the rest to the current release", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r2"]);
    const res = await proxy(get("/"), proxyDeps(canary(), { dispatcher, random: () => 0.5 }));
    expect(await res.text()).toBe("worker:s-r1");
  });

  it("keeps a pinned canary session on the canary whatever the dice say", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1", "s-r2"]);
    const res = await proxy(
      get("/", { cookie: "__iw_release=r2.s1" }),
      proxyDeps(canary(), { dispatcher, random: () => 0.99 }),
    );
    expect(await res.text()).toBe("worker:s-r2");
  });
});

describe("weighted targets", () => {
  it("keeps one session on one target", async () => {
    const b = bundle({
      tables: [
        table("r1", [
          route("all", "/*", [
            target({ kind: "worker", script: "a" }, { weight: 50, placementKey: "infrawrench" }),
            target(
              { kind: "worker", script: "b" },
              { weight: 50, placementKey: "account:x:lambda" },
            ),
          ]),
        ]),
      ],
      retainedUntil: {},
    });
    const { dispatcher } = fakeDispatcher(["a", "b"]);
    const deps = proxyDeps(b, { dispatcher });
    const first = await (
      await proxy(get("/", { cookie: "__iw_release=r1.session42" }), deps)
    ).text();
    for (let i = 0; i < 5; i++) {
      expect(
        await (await proxy(get("/", { cookie: "__iw_release=r1.session42" }), deps)).text(),
      ).toBe(first);
    }
  });
});

describe("fallback", () => {
  const withFallback = () =>
    bundle({
      tables: [
        table("r1", [
          route("all", "/*", [target({ kind: "worker", script: "primary" })], {
            fallback: target(HTTP, { placementKey: "account:a:run" }),
          }),
        ]),
      ],
      retainedUntil: {},
    });

  it("retries a GET on the fallback when the primary answers 5xx", async () => {
    const { dispatcher } = fakeDispatcher(["primary"], () => new Response("down", { status: 503 }));
    const { fetch, calls } = fakeFetch(() => new Response("from fallback"));
    const deps = proxyDeps(withFallback(), { dispatcher, fetch });
    const res = await proxy(get("/"), deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("from fallback");
    expect(calls).toHaveLength(1);
    expect(deps.points[0]?.blobs?.[4]).toBe("account:a:run");
  });

  it("retries a GET when the primary throws", async () => {
    const { dispatcher } = fakeDispatcher([]);
    const { fetch } = fakeFetch(() => new Response("from fallback"));
    const res = await proxy(get("/"), proxyDeps(withFallback(), { dispatcher, fetch }));
    expect(await res.text()).toBe("from fallback");
  });

  it("retries a GET when the primary takes longer than the timeout", async () => {
    const { dispatcher } = fakeDispatcher(["primary"], () => new Promise<Response>(() => {}));
    const { fetch } = fakeFetch(() => new Response("from fallback"));
    const res = await proxy(
      get("/"),
      proxyDeps(withFallback(), { dispatcher, fetch, fallbackTimeoutMs: 20 }),
    );
    expect(await res.text()).toBe("from fallback");
  });

  it("never retries a POST: its 5xx goes back as it is", async () => {
    const { dispatcher } = fakeDispatcher(["primary"], () => new Response("down", { status: 503 }));
    const { fetch, calls } = fakeFetch(() => new Response("from fallback"));
    const res = await proxy(
      new Request(`https://${HOST}/form`, { method: "POST", body: "a=1" }),
      proxyDeps(withFallback(), { dispatcher, fetch }),
    );
    expect(res.status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  it("does not retry a 4xx", async () => {
    const { dispatcher } = fakeDispatcher(["primary"], () => new Response("nope", { status: 404 }));
    const { fetch, calls } = fakeFetch(() => new Response("from fallback"));
    const res = await proxy(get("/"), proxyDeps(withFallback(), { dispatcher, fetch }));
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});

describe("limits and WebSockets", () => {
  it("answers 426 to an upgrade on a route that declares no WebSockets", async () => {
    const b = bundle({
      tables: [
        table("r1", [
          route("all", "/*", [target({ kind: "worker", script: "s-r1" })], {
            limits: {
              websockets: false,
              streaming: true,
              maxRequestBodyBytes: null,
              maxDurationSeconds: null,
            },
          }),
        ]),
      ],
    });
    const res = await proxy(get("/ws", { upgrade: "websocket" }), proxyDeps(b));
    expect(res.status).toBe(426);
  });

  it("answers 413 past the route's body limit", async () => {
    const b = bundle({
      tables: [
        table("r1", [
          route("all", "/*", [target({ kind: "worker", script: "s-r1" })], {
            limits: {
              websockets: true,
              streaming: true,
              maxRequestBodyBytes: 4,
              maxDurationSeconds: null,
            },
          }),
        ]),
      ],
    });
    const res = await proxy(
      new Request(`https://${HOST}/`, {
        method: "POST",
        body: "too long",
        headers: { "content-length": "8" },
      }),
      proxyDeps(b),
    );
    expect(res.status).toBe(413);
  });

  it("answers 426 to an upgrade on an invoke backend", async () => {
    const b = bundle({
      tables: [
        table("r1", [
          route("all", "/*", [
            target({
              kind: "invoke",
              protocol: "aws-lambda",
              endpoint: "https://lambda.eu-west-2.amazonaws.com",
              region: "eu-west-2",
              resource: "fn",
              qualifier: null,
              credentialKey: "k",
            }),
          ]),
        ]),
      ],
    });
    const res = await proxy(get("/ws", { upgrade: "websocket" }), proxyDeps(b));
    expect(res.status).toBe(426);
  });

  it("returns a WebSocket answer untouched", async () => {
    const socket = Object.assign(new Response(null, { status: 200 }), { webSocket: {} });
    const { dispatcher } = fakeDispatcher(["s-r1"], () => socket);
    const res = await proxy(
      get("/ws", { upgrade: "websocket" }),
      proxyDeps(bundle(), { dispatcher }),
    );
    expect(res).toBe(socket);
  });
});

describe("usage points", () => {
  it("writes one point per request with the bytes it sent", async () => {
    const { dispatcher } = fakeDispatcher(
      ["s-r1"],
      () => new Response("hello", { headers: { "content-length": "5" } }),
    );
    const deps = proxyDeps(bundle(), { dispatcher });
    await proxy(get("/x"), deps);
    expect(deps.points).toHaveLength(1);
    const p = deps.points[0];
    expect(p?.indexes).toEqual(["env1"]);
    expect(p?.blobs?.slice(0, 7)).toEqual([
      "request",
      "env1",
      "r1",
      "all",
      "infrawrench",
      "web",
      "1",
    ]);
    expect(p?.doubles?.[0]).toBe(200);
    expect(p?.doubles?.[2]).toBe(5);
  });

  it("counts a streamed body's bytes once it has been read", async () => {
    const { dispatcher } = fakeDispatcher(["s-r1"], () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("abc"));
          c.enqueue(new TextEncoder().encode("defg"));
          c.close();
        },
      });
      return new Response(body);
    });
    const deps = proxyDeps(bundle(), { dispatcher });
    const res = await proxy(get("/x"), deps);
    expect(await res.text()).toBe("abcdefg");
    await Promise.all(deps.pending);
    expect(deps.points.map((p) => p.blobs?.[0])).toEqual(["request", "egress"]);
    expect(deps.points[1]?.doubles?.[2]).toBe(7);
  });
});
