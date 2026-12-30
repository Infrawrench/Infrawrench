import { afterEach, describe, expect, it, vi } from "vitest";

import worker from "../dist/worker.mjs";

/**
 * The proxy is the only thing between a workflow's `fetch` and the internet, so
 * what it refuses matters more than what it forwards. Most of these are the
 * refusals.
 */

const env = { PROXY_TOKEN: "test-token" };

/** Base64 helpers, so the test needs no Node types (this builds for Workers). */
const toBase64 = (text) => btoa(text);
const fromBase64 = (base64) => atob(base64);

/** Unwrap a success envelope, failing loudly if the Worker returned an error. */
async function proxied(res) {
  const body = await res.json();
  if (!body.response) throw new Error(`expected a response, got ${JSON.stringify(body)}`);
  return body.response;
}

/** Unwrap an error envelope. */
async function proxyError(res) {
  const body = await res.json();
  if (!body.error) throw new Error("expected an error envelope");
  return body.error;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

function post(body, token = "test-token") {
  return new Request("https://egress.infrawrench.com/fetch", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Stub the upstream call the Worker makes. */
function stubUpstream(...responses) {
  const stub = vi.fn();
  for (const response of responses) stub.mockResolvedValueOnce(response);
  globalThis.fetch = stub;
  return stub;
}

describe("outbound URL validation", () => {
  it("allows ordinary public URLs", async () => {
    const sent = stubUpstream(new Response("ok"), new Response("ok"));
    await worker.fetch(post({ url: "https://api.github.com/repos/a/b" }), env);
    await worker.fetch(post({ url: "http://example.com:8080/x" }), env);
    expect(sent.mock.calls[0][0].hostname).toBe("api.github.com");
    expect(sent.mock.calls[1][0].port).toBe("8080");
  });

  const blocked = [
    "http://localhost./",
    "https://metadata.google.internal./",
    // The one that matters most: cloud metadata, which hands out node creds.
    "http://169.254.169.254/computeMetadata/v1/",
    "http://metadata.google.internal/",
    "http://127.0.0.1:8080/",
    "http://localhost/",
    "http://10.1.2.3/",
    "http://172.16.5.5/",
    "http://192.168.0.1/",
    "http://100.64.0.1/", // CGNAT
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[fd00::1]/", // unique-local
    "http://[::ffff:10.0.0.1]/", // IPv4-mapped private
    // Cluster-internal names: the reason the proxy is outside the cluster.
    "http://web.default.svc.cluster.local/",
    "http://poller.default.svc/",
    "http://kubernetes.default/",
    "http://printer.local/",
    "http://web/", // resolvable only through a search domain
  ];
  for (const url of blocked) {
    it("refuses " + url, async () => {
      const sent = stubUpstream();
      const response = await worker.fetch(post({ url }), env);
      expect(response.status).toBe(400);
      expect((await proxyError(response)).code).toBe("blocked_host");
      expect(sent).not.toHaveBeenCalled();
    });
  }

  it("refuses non-HTTP schemes and garbage", async () => {
    const sent = stubUpstream();
    for (const url of ["file:///etc/passwd", "ftp://example.com/x", "not a url"]) {
      const response = await worker.fetch(post({ url }), env);
      expect(response.status).toBe(400);
      expect((await proxyError(response)).message).toMatch(
        /Only http and https|Not an absolute URL/,
      );
    }
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("worker", () => {
  it("requires a bearer token", async () => {
    const res = await worker.fetch(post({ url: "https://example.com/" }, null), env);
    expect(res.status).toBe(401);
    expect((await proxyError(res)).code).toBe("unauthorized");
  });

  it("rejects a wrong token", async () => {
    const res = await worker.fetch(post({ url: "https://example.com/" }, "nope-nope-nope"), env);
    expect(res.status).toBe(401);
  });

  it("answers /health without a token", async () => {
    const res = await worker.fetch(new Request("https://egress.infrawrench.com/health"), env);
    expect(res.status).toBe(200);
  });

  it("forwards a request and returns the body base64-encoded", async () => {
    const stub = stubUpstream(
      new Response(JSON.stringify({ hello: "world" }), {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json", "set-cookie": "a=b" },
      }),
    );

    const res = await worker.fetch(
      post({
        url: "https://api.example.com/v1/thing",
        method: "POST",
        headers: { authorization: "Bearer upstream-token", host: "spoofed" },
        bodyBase64: toBase64('{"q":1}'),
      }),
      env,
    );

    expect(res.status).toBe(200);
    const response = await proxied(res);
    expect(response).toMatchObject({ status: 200, redirected: false });
    expect(fromBase64(response.bodyBase64)).toBe('{"hello":"world"}');
    // set-cookie never comes back; content-type does.
    expect(response.headers).toEqual({ "content-type": "application/json" });

    const [, init] = stub.mock.calls[0];
    const sent = new Headers(init.headers);
    expect(sent.get("authorization")).toBe("Bearer upstream-token");
    // The caller doesn't get to forge Host.
    expect(sent.get("host")).toBeNull();
  });

  it("re-validates every redirect hop", async () => {
    // The classic SSRF: a public host that bounces you at the metadata server.
    stubUpstream(
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/token" } }),
    );

    const res = await worker.fetch(post({ url: "https://redirector.example.com/" }), env);
    expect(res.status).toBe(400);
    const error = await proxyError(res);
    expect(error.code).toBe("blocked_host");
    expect(error.message).toMatch(/169\.254\.169\.254/);
  });

  it("follows a redirect to another public host", async () => {
    stubUpstream(
      new Response(null, { status: 301, headers: { location: "https://b.example.com/final" } }),
      new Response("done", { status: 200 }),
    );

    const response = await proxied(
      await worker.fetch(post({ url: "https://a.example.com/" }), env),
    );
    expect(response.url).toBe("https://b.example.com/final");
    expect(response.redirected).toBe(true);
    expect(fromBase64(response.bodyBase64)).toBe("done");
  });

  it("returns the 3xx itself when redirect is manual", async () => {
    stubUpstream(
      new Response(null, { status: 302, headers: { location: "https://b.example.com/" } }),
    );
    const response = await proxied(
      await worker.fetch(post({ url: "https://a.example.com/", redirect: "manual" }), env),
    );
    expect(response.status).toBe(302);
    expect(response.headers["location"]).toBe("https://b.example.com/");
  });

  it("fails rather than truncating an over-large body", async () => {
    stubUpstream(new Response("x".repeat(5000), { status: 200 }));
    const res = await worker.fetch(
      post({ url: "https://api.example.com/big", maxBytes: 1000 }),
      env,
    );
    expect(res.status).toBe(502);
    expect((await proxyError(res)).code).toBe("body_too_large");
  });

  it("reports an upstream connection failure as request_failed", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
    const res = await worker.fetch(post({ url: "https://nope.example.com/" }), env);
    expect(res.status).toBe(502);
    const error = await proxyError(res);
    expect(error.code).toBe("request_failed");
    expect(error.message).toMatch(/ENOTFOUND/);
  });

  it("404s anything that isn't /fetch or /probe", async () => {
    const res = await worker.fetch(new Request("https://egress.infrawrench.com/"), env);
    expect(res.status).toBe(404);
  });
});

/** POST /probe helper mirroring `post`. */
function probe(body, token = "test-token") {
  return new Request("https://egress.infrawrench.com/probe", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Unwrap a probe envelope, failing loudly on an error envelope. */
async function probed(res) {
  const body = await res.json();
  if (!body.result) throw new Error(`expected a probe result, got ${JSON.stringify(body)}`);
  return body.result;
}

describe("worker /probe", () => {
  it("requires a bearer token", async () => {
    const res = await worker.fetch(probe({ url: "https://example.com/" }, null), env);
    expect(res.status).toBe(401);
    expect((await proxyError(res)).code).toBe("unauthorized");
  });

  it("refuses a private host outright", async () => {
    const res = await worker.fetch(probe({ url: "http://169.254.169.254/" }), env);
    expect(res.status).toBe(400);
    expect((await proxyError(res)).code).toBe("blocked_host");
  });

  it("reports a healthy endpoint with status and latency, discarding the body", async () => {
    stubUpstream(new Response("a body nobody reads", { status: 200 }));
    const res = await worker.fetch(probe({ url: "https://api.example.com/health" }), env);
    expect(res.status).toBe(200);
    const result = await probed(res);
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(typeof result.latencyMs).toBe("number");
    expect(result).not.toHaveProperty("error");
    // The body never comes back: the envelope carries only the verdict.
    expect(JSON.stringify(result)).not.toContain("nobody reads");
  });

  it("treats a 4xx as up (answering) and a 5xx as down", async () => {
    stubUpstream(new Response(null, { status: 401 }));
    const authWalled = await probed(
      await worker.fetch(probe({ url: "https://api.example.com/" }), env),
    );
    expect(authWalled).toMatchObject({ ok: true, status: 401 });

    stubUpstream(new Response(null, { status: 503 }));
    const failing = await probed(
      await worker.fetch(probe({ url: "https://api.example.com/" }), env),
    );
    expect(failing).toMatchObject({ ok: false, status: 503 });
  });

  it("reports a network failure as data, not a proxy error", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
    const res = await worker.fetch(probe({ url: "https://nope.example.com/" }), env);
    expect(res.status).toBe(200); // the probe ran; the endpoint failed
    const result = await probed(res);
    expect(result).toMatchObject({ ok: false, error: "request_failed" });
  });

  it("follows redirects, re-validating each hop", async () => {
    stubUpstream(
      new Response(null, { status: 301, headers: { location: "https://b.example.com/final" } }),
      new Response(null, { status: 200 }),
    );
    const result = await probed(await worker.fetch(probe({ url: "https://a.example.com/" }), env));
    expect(result).toMatchObject({ ok: true, status: 200 });
  });

  it("reports a redirect to a private host as a failed probe", async () => {
    stubUpstream(
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/token" } }),
    );
    const res = await worker.fetch(probe({ url: "https://redirector.example.com/" }), env);
    expect(res.status).toBe(200);
    expect(await probed(res)).toMatchObject({ ok: false, error: "blocked_redirect" });
  });

  it("clamps the timeout to the probe ceiling", async () => {
    let seenSignal;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    globalThis.fetch = vi.fn().mockImplementation((_url, init) => {
      seenSignal = init.signal ?? undefined;
      return Promise.resolve(new Response(null, { status: 200 }));
    });

    await worker.fetch(probe({ url: "https://api.example.com/", timeoutMs: 999_999 }), env);
    expect(seenSignal).toBeDefined();
    expect(timeoutSpy).toHaveBeenCalledWith(60_000);
  });
});

describe("slow upstream logging", () => {
  it("logs host and timings when the upstream misses the deadline, never the URL", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // An upstream that never answers: the request ends only when the
    // deadline (already expired here) aborts it.
    globalThis.fetch = vi.fn((_url, init) =>
      Promise.reject(
        init?.signal?.aborted ? new DOMException("aborted", "AbortError") : new Error("unexpected"),
      ),
    );
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort());

    const res = await worker.fetch(
      post({ url: "https://status.example.com/feed.json?token=secret", method: "GET" }),
      env,
    );
    expect(res.status).toBe(504);
    expect((await proxyError(res)).code).toBe("timeout");
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "upstream_slow",
        host: "status.example.com",
        phase: "headers",
        outcome: "timeout",
        headersMs: null,
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("stays quiet for a fast upstream", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    globalThis.fetch = stubUpstream(new Response("ok"));
    const res = await worker.fetch(
      post({ url: "https://status.example.com/", method: "GET" }),
      env,
    );
    expect(res.status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("Worker boundaries", () => {
  it("strips upstream credentials when the redirect changes origin", async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (url, options) => {
      seen.push([url.host, options.headers.get("authorization"), options.headers.get("cookie")]);
      if (seen.length === 1)
        return new Response(null, { status: 302, headers: { location: "/next" } });
      if (seen.length === 2)
        return new Response(null, {
          status: 307,
          headers: { location: "https://other.example.com/path" },
        });
      return new Response("ok");
    });
    const res = await worker.fetch(
      post({
        url: "https://one.example.com",
        headers: { Authorization: "Bearer one", Cookie: "sid=1" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(seen).toEqual([
      ["one.example.com", "Bearer one", "sid=1"],
      ["one.example.com", "Bearer one", "sid=1"],
      ["other.example.com", null, null],
    ]);
  });

  it("round-trips binary bodies across chunk boundaries", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0, 255]));
        controller.enqueue(new Uint8Array([1, 254]));
        controller.close();
      },
    });
    const stub = stubUpstream(new Response(stream));
    const res = await worker.fetch(
      post({ url: "https://one.example.com", method: "POST", bodyBase64: "AP8B/g==", maxBytes: 4 }),
      env,
    );
    expect((await proxied(res)).bodyBase64).toBe("AP8B/g==");
    expect([...stub.mock.calls[0][1].body]).toEqual([0, 255, 1, 254]);
  });

  it("declines invalid bodies and fails closed when unconfigured", async () => {
    const sent = stubUpstream();
    const url = "https://one.example.com";
    expect((await worker.fetch(post({ url }), {})).status).toBe(503);
    expect((await worker.fetch(post(null), env)).status).toBe(400);
    const invalid = await worker.fetch(post({ url, method: "POST", bodyBase64: "!@#$" }), env);
    expect((await proxyError(invalid)).code).toBe("invalid_body");
    const large = await worker.fetch(
      post({ url, method: "POST", bodyBase64: "A".repeat(5592412) }),
      env,
    );
    expect((await proxyError(large)).code).toBe("body_too_large");
    expect(sent).not.toHaveBeenCalled();
  });

  it("stops redirect loops and cancels every unused stream", async () => {
    let cancelled = 0;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
          { status: 302, headers: { location: "/loop" } },
        ),
    );
    const url = "https://one.example.com";
    expect((await proxyError(await worker.fetch(post({ url }), env))).code).toBe(
      "too_many_redirects",
    );
    expect((await probed(await worker.fetch(probe({ url }), env))).error).toBe(
      "too_many_redirects",
    );
    expect(cancelled).toBe(12);
  });
});
