import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dispatch } from "./worker.mjs";

const host = "https://app.infrawrench.com";
const lambda = "https://example.lambda-url.us-east-2.on.aws";
const session = "http://app.infrawrench.com";
const env = {
  SESSION: {
    fetch: () => {
      throw new Error("unexpected session request");
    },
  },
  ASSETS: {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/") return new Response("app");
      if (path === "/main.js") return new Response("script");
      return new Response(null, { status: 404 });
    },
  },
  LAMBDA_GATEWAY_SECRET: "test-key",
  LAMBDA_GATEWAY_URL: lambda + "/",
};
const secret = "x-iw-gateway-secret";
const handoff = "x-iw-session-handoff";
const request = (path, init) => new Request(host + path, init);
const never = () => {
  throw new Error("unexpected upstream request");
};

test("the only route and bindings are those of the production app", () => {
  const config = Bun.JSONC.parse(readFileSync(new URL("wrangler.jsonc", import.meta.url), "utf8"));
  expect(config.name).toBe("infrawrench-pog-web");
  expect(config.routes).toEqual([
    { pattern: "app.infrawrench.com/*", zone_name: "infrawrench.com" },
  ]);
  expect(config.vpc_services).toEqual([
    { binding: "SESSION", service_id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
  ]);
  expect(config.observability.redact_query_string).toBe(true);
  expect(config.workers_dev).toBe(false);
  expect(config.preview_urls).toBe(false);
  expect(config.assets.binding).toBe("ASSETS");
  expect(config.assets.run_worker_first).toBe(true);
  expect(config.triggers).toBeUndefined();
  const source = readFileSync(new URL("../apps/api/src/edge.pog", import.meta.url), "utf8");
  const bindings = [
    ...new Set(Array.from(source.matchAll(/\benv\.(?:text|get)\("([A-Z_]+)"\)/g), (m) => m[1])),
  ];
  expect(
    [config.assets.binding, config.vpc_services[0].binding, ...config.secrets.required].sort(),
  ).toEqual(bindings.sort());
  expect(config.secrets.required.sort()).toEqual(["LAMBDA_GATEWAY_SECRET", "LAMBDA_GATEWAY_URL"]);
});

test("deep links get a secured shell, missing assets and API paths do not", async () => {
  for (const path of ["/", "/org/abc/accounts"]) {
    const res = await dispatch(request(path), env, never);
    expect(await res.text()).toBe("app");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("includeSubDomains");
  }
  expect(await (await dispatch(request("/main.js"), env, never)).text()).toBe("script");
  expect((await dispatch(request("/missing.js"), env, never)).status).toBe(404);
  expect((await dispatch(request("/missing", { method: "POST" }), env, never)).status).toBe(405);
  expect((await dispatch(new Request("https://other.infrawrench.com/"), env, never)).status).toBe(
    404,
  );
  for (const path of [
    "/api/missing",
    "/callback",
    "/.well-known/openid-configuration",
    "/openapi.json",
  ]) {
    const res = await dispatch(request(path), env, async () => new Response(null, { status: 404 }));
    expect(res.status).toBe(404);
  }
});

test("only the sandboxed terminal document can be embedded by the Pog app", async () => {
  const terminalEnv = {
    ...env,
    ASSETS: {
      async fetch(req) {
        if (new URL(req.url).pathname !== "/pog-terminal") return env.ASSETS.fetch(req);
        if (req.headers.has("if-none-match")) return new Response(null, { status: 304 });
        return new Response("terminal", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  };
  const path = "/pog-terminal.html";
  const result = await dispatch(request(path), terminalEnv, never);
  expect(result.status).toBe(200);
  expect(await result.text()).toBe("terminal");
  expect(result.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  const policy = result.headers.get("content-security-policy");
  expect(policy).toContain(`frame-ancestors ${host};`);
  expect(policy).toContain("sandbox allow-scripts;");
  expect(policy).toContain("connect-src 'none'");
  expect(policy).not.toContain("allow-same-origin");
  const cached = await dispatch(
    request(path, { headers: { "if-none-match": '"terminal"' } }),
    terminalEnv,
    never,
  );
  expect(cached.status).toBe(304);
  expect(cached.headers.get("content-security-policy")).toBe(policy);

  const missing = await dispatch(request(path), env, never);
  expect(missing.status).toBe(404);
  const upgrade = await dispatch(
    request(path, { headers: { upgrade: "websocket" } }),
    {
      ...terminalEnv,
      SESSION: {
        fetch: async () => new Response("upstream", { headers: { "content-type": "text/html" } }),
      },
    },
    never,
  );
  for (const reply of [
    missing,
    upgrade,
    await dispatch(request("/pog-terminal"), terminalEnv, never),
    await dispatch(request("/org/alpha/pog-terminal.html"), terminalEnv, never),
    await dispatch(request("/org/alpha/home"), terminalEnv, never),
  ]) {
    expect(reply.headers.get("x-frame-options")).toBe("DENY");
    expect(reply.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  }
});

test("stateless requests preserve the public path and never follow an upstream redirect with credentials", async () => {
  let sent;
  const path = "/api/health?key=x%2Fy";
  const res = await dispatch(
    request(path, {
      headers: {
        cookie: "c=1",
        [secret]: "spoof",
        [handoff]: "spoof",
        "x-amzn-lambda-context": "spoof",
      },
    }),
    env,
    async (r) => {
      sent = r;
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://example.org/",
          [secret]: "leak",
          "set-cookie": "c=2; Secure",
        },
      });
    },
  );
  expect(sent.url).toBe(lambda + path);
  expect(sent.redirect).toBe("manual");
  expect(sent.headers.get(secret)).toBe("test-key");
  expect(sent.headers.has(handoff)).toBe(false);
  expect(sent.headers.has("x-amzn-lambda-context")).toBe(false);
  expect(sent.headers.get("cookie")).toBe("c=1");
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("https://example.org/");
  expect(res.headers.get("set-cookie")).toContain("c=2");
  expect(res.headers.has(secret)).toBe(false);
});

test("session, websocket, workflow, health and streaming requests go directly to the tunnel", async () => {
  const cases = [
    ["/api/ws"],
    ["/api/other", { headers: { upgrade: "websocket" } }],
    ["/api/org/a/chat"],
    ["/api/org/a/workflows/run"],
    ["/healthz"],
    ["/api/upload", { method: "POST", body: "data", headers: { "content-length": "4194305" } }],
    [
      "/api/upload",
      {
        method: "POST",
        body: new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
      },
    ],
  ];
  for (const [path, init] of cases) {
    let sent;
    const req = request(path, init);
    req.headers.set(secret, "spoof");
    req.headers.set("x-forwarded-host", "elsewhere");
    await dispatch(
      req,
      {
        ...env,
        SESSION: {
          fetch: async (r) => {
            sent = r;
            return new Response("ok");
          },
        },
      },
      never,
    );
    expect(sent.url).toBe(session + path);
    expect(sent.headers.has(secret)).toBe(false);
    expect(sent.headers.has("x-forwarded-host")).toBe(false);
    expect(sent.redirect).toBe("manual");
  }
});

test("graph code and documents that can render graphs use the workflow runner", async () => {
  for (const [method, route] of [
    ["GET", "custom-graphs/typings"],
    ["POST", "custom-graphs/check"],
    ["POST", "custom-graphs/g1/render?view=details"],
    ["POST", "cost-canvases/preview"],
    ["POST", "cost-canvases/c1/run"],
    ["GET", "cost-canvases/c1/pdf"],
    ["POST", "cost-canvases/c1/notifications/n1/send"],
    ["GET", "dashboards/d1/pdf"],
    ["POST", "dashboards/d1/notifications/n1/send"],
  ]) {
    const path = "/api/org/a/" + route;
    const body = method === "POST" ? '{"trigger":"manual"}' : undefined;
    const headers = new Headers({ cookie: "wos-session=test" });
    // Small, known-length POSTs normally go to Lambda. They must also
    // reach the runner when the upload-size fallback doesn't apply.
    if (body) headers.set("content-length", String(body.length));
    const req = request(path, { method, headers, body });
    const calls = [];
    const res = await dispatch(
      req,
      {
        ...env,
        SESSION: {
          async fetch(r) {
            calls.push([r.method, r.url, r.headers.get("cookie"), await r.text()]);
            return Response.json({ ok: true });
          },
        },
      },
      never,
    );
    expect(calls).toEqual([[method, session + path, "wos-session=test", body ?? ""]]);
    expect(res.status).toBe(200);
  }
});

test("reading a dashboard, canvas or graph definition still uses Lambda", async () => {
  for (const route of ["dashboards/d1", "cost-canvases/c1", "custom-graphs", "custom-graphs/g1"]) {
    const path = "/api/org/a/" + route;
    const res = await dispatch(request(path), env, async (r) => new Response(r.url));
    expect(await res.text()).toBe(lambda + path);
  }
});

function mutation() {
  return request("/api/org/o/accounts/abc", {
    method: "PUT",
    body: new Uint8Array([1, 0, 255]),
    headers: { "content-length": "3", authorization: "Bearer test", [handoff]: "forged" },
  });
}

test("only an explicit handoff replays the original binary body, once and without internal headers", async () => {
  const seen = [];
  const observe = async (r) => {
    seen.push([
      r.url,
      r.method,
      r.headers.get(secret),
      r.headers.get(handoff),
      r.headers.get("authorization"),
      [...new Uint8Array(await r.arrayBuffer())],
    ]);
    if (seen.length === 1)
      return new Response(null, { status: 421, headers: { [handoff]: "bastion-bound account" } });
    return new Response("ok");
  };
  const res = await dispatch(mutation(), { ...env, SESSION: { fetch: observe } }, observe);
  expect(res.status).toBe(200);
  expect(seen).toEqual(
    [
      [lambda, "test-key"],
      [session, null],
    ].map(([base, key]) => [
      base + "/api/org/o/accounts/abc",
      "PUT",
      key,
      null,
      "Bearer test",
      [1, 0, 255],
    ]),
  );
});

test("a failed mutation is never retried and a bad gateway setting never receives credentials", async () => {
  for (const marker of ["", "forged", "process-local state"]) {
    let calls = 0;
    const res = await dispatch(mutation(), env, async () => {
      calls++;
      return new Response(null, { status: 421, headers: { [handoff]: marker } });
    });
    expect(calls).toBe(1);
    expect(res.status).toBe(421);
    expect(res.headers.has(handoff)).toBe(false);
  }
  for (const status of [421, 500, 0]) {
    let calls = 0;
    const res = await dispatch(mutation(), env, async () => {
      calls++;
      if (!status) throw new Error("timeout");
      return new Response(null, { status });
    });
    expect(calls).toBe(1);
    expect(res.status).toBe(status || 503);
  }
  for (const url of [
    "https://example.org",
    lambda + "/secret",
    "http://unsafe.lambda-url.us-east-2.on.aws",
    lambda + "@example.org",
  ]) {
    let sent = false;
    const res = await dispatch(mutation(), { ...env, LAMBDA_GATEWAY_URL: url }, async () => {
      sent = true;
      return new Response();
    });
    expect(sent).toBe(false);
    expect(res.status).toBe(503);
  }
});
