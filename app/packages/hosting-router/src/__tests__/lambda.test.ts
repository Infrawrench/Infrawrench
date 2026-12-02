import { describe, expect, it } from "vitest";
import type { BackendCall } from "../backends";
import { callLambda, lambdaEvent, lambdaInvokeUrl, lambdaResponse } from "../backends/lambda";
import type { RouterCredentials } from "../credentials";
import { HOST, NOW, backendDeps, bundle, fakeFetch, route, target } from "./fixtures";

const BACKEND = {
  kind: "invoke",
  protocol: "aws-lambda",
  endpoint: "https://lambda.eu-west-2.amazonaws.com",
  region: "eu-west-2",
  resource: "arn:aws:lambda:eu-west-2:123456789012:function:web",
  qualifier: "7",
  credentialKey: "aws-acct-1",
} as const;

const CREDS: RouterCredentials = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "not-a-real-secret-key-for-tests",
  sessionToken: "session-token-for-tests",
  expiresAt: new Date(NOW + 3_600_000).toISOString(),
};

function call(request: Request): BackendCall {
  const t = target(BACKEND);
  return {
    request,
    url: new URL(request.url),
    bundle: bundle(),
    releaseId: "r1",
    route: route("api", "/api/*", [t]),
    target: t,
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  };
}

describe("payload 2.0 event", () => {
  it("shapes headers, cookies, the query and a text body", () => {
    const request = new Request(`https://${HOST}/api/items?a=1&a=2&b=x`, {
      method: "POST",
      headers: {
        cookie: "s=1; theme=dark",
        "content-type": "application/json",
        "user-agent": "tests",
        "cf-connecting-ip": "203.0.113.9",
      },
    });
    const event = lambdaEvent(
      request,
      new URL(request.url),
      new TextEncoder().encode('{"x":1}'),
      "req-1",
      NOW,
    );
    expect(event.version).toBe("2.0");
    expect(event.rawPath).toBe("/api/items");
    expect(event.rawQueryString).toBe("a=1&a=2&b=x");
    expect(event.queryStringParameters).toEqual({ a: "1,2", b: "x" });
    expect(event.cookies).toEqual(["s=1", "theme=dark"]);
    expect(event.headers.cookie).toBeUndefined();
    expect(event.headers["content-type"]).toBe("application/json");
    expect(event.body).toBe('{"x":1}');
    expect(event.isBase64Encoded).toBe(false);
    expect(event.requestContext.http).toEqual({
      method: "POST",
      path: "/api/items",
      protocol: "HTTP/1.1",
      sourceIp: "203.0.113.9",
      userAgent: "tests",
    });
    expect(event.requestContext.time).toBe("02/Dec/2026:12:00:00 +0000");
    expect(event.requestContext.timeEpoch).toBe(NOW);
  });

  it("base64-encodes a binary body", () => {
    const request = new Request(`https://${HOST}/upload`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
    });
    const event = lambdaEvent(request, new URL(request.url), new Uint8Array([0, 255, 1]), "r", NOW);
    expect(event.isBase64Encoded).toBe(true);
    expect(event.body).toBe("AP8B");
  });
});

describe("payload 2.0 response", () => {
  it("maps statusCode, headers, cookies and a base64 body", async () => {
    const res = lambdaResponse(
      JSON.stringify({
        statusCode: 201,
        headers: { "content-type": "image/png", "x-n": 5 },
        cookies: ["a=1; Path=/", "b=2"],
        body: "AP8B",
        isBase64Encoded: true,
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("x-n")).toBe("5");
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2"]);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 255, 1]);
  });

  it("treats an answer without statusCode as a 200 JSON body", async () => {
    const res = lambdaResponse('{"hello":"world"}');
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe('{"hello":"world"}');
  });

  it("refuses an answer that is not JSON", () => {
    expect(() => lambdaResponse("<html>")).toThrow();
  });
});

describe("invoke", () => {
  it("builds the Invoke URL with the function and qualifier encoded", () => {
    expect(
      lambdaInvokeUrl(
        "https://lambda.eu-west-2.amazonaws.com",
        "arn:aws:lambda:x:1:function:f",
        "live",
      ),
    ).toBe(
      "https://lambda.eu-west-2.amazonaws.com/2015-03-31/functions/arn%3Aaws%3Alambda%3Ax%3A1%3Afunction%3Af/invocations?Qualifier=live",
    );
  });

  it("signs and sends the event, and maps the answer back", async () => {
    const { fetch, calls } = fakeFetch(
      () => new Response(JSON.stringify({ statusCode: 200, body: "hi" })),
    );
    const res = await callLambda(
      call(new Request(`https://${HOST}/api/x`)),
      backendDeps({ fetch, credentials: async (key) => (key === "aws-acct-1" ? CREDS : null) }),
    );
    expect(await res.text()).toBe("hi");
    const sent = calls[0]?.request;
    expect(sent?.method).toBe("POST");
    expect(sent?.url).toContain("/2015-03-31/functions/arn%3Aaws%3Alambda%3Aeu-west-2");
    expect(sent?.url).toContain("?Qualifier=7");
    const auth = sent?.headers.get("authorization") ?? "";
    expect(auth).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261202\/eu-west-2\/lambda\/aws4_request, /,
    );
    expect(sent?.headers.get("x-amz-security-token")).toBe("session-token-for-tests");
    const event = JSON.parse((await sent?.text()) ?? "{}") as {
      rawPath: string;
      requestContext: { requestId: string };
    };
    expect(event.rawPath).toBe("/api/x");
    expect(event.requestContext.requestId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
  });

  it("answers 502 when the function itself failed", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response('{"errorMessage":"boom"}', {
          headers: { "x-amz-function-error": "Unhandled" },
        }),
    );
    await expect(
      callLambda(
        call(new Request(`https://${HOST}/api/x`)),
        backendDeps({ fetch, credentials: async () => CREDS }),
      ),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("answers 503 when throttled and when there are no credentials", async () => {
    const { fetch } = fakeFetch(() => new Response("", { status: 429 }));
    await expect(
      callLambda(
        call(new Request(`https://${HOST}/api/x`)),
        backendDeps({ fetch, credentials: async () => CREDS }),
      ),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      callLambda(call(new Request(`https://${HOST}/api/x`)), backendDeps()),
    ).rejects.toMatchObject({
      status: 503,
    });
  });

  it("answers 413 before calling for a body past Invoke's payload limit", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("{}"));
    const request = new Request(`https://${HOST}/api/x`, {
      method: "POST",
      body: "x",
      headers: { "content-length": "5000000" },
    });
    await expect(
      callLambda(call(request), backendDeps({ fetch, credentials: async () => CREDS })),
    ).rejects.toMatchObject({
      status: 413,
    });
    expect(calls).toHaveLength(0);
  });
});
