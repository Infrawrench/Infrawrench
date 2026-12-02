import { describe, expect, it } from "vitest";
import type { HostingBackend } from "@infrawrench/client-core";
import { handleAdmin, type AdminDeps } from "../admin";
import { callBackend, type BackendCall } from "../backends";
import { callBearer } from "../backends/bearer";
import { callLambda } from "../backends/lambda";
import {
  credentialsKey,
  credentialsProblem,
  openCredentials,
  type RouterCredentials,
} from "../credentials";
import { backendProblem } from "../validate";
import { HOST, NOW, backendDeps, bundle, fakeFetch, route, target } from "./fixtures";

const BACKEND = {
  kind: "invoke",
  protocol: "bearer-http",
  endpoint: "https://r-1a2b3c4d---iw-shop-main-web-abc123-nw.a.run.app",
  region: "",
  resource: "",
  qualifier: null,
  credentialKey: "hosting-dep-1",
  tokenHeader: "x-serverless-authorization",
  headers: { "x-extra": "1" },
} as const satisfies HostingBackend;

const TOKEN: RouterCredentials = {
  bearerToken: "eyJ.test-id-token.sig",
  expiresAt: new Date(NOW + 3_600_000).toISOString(),
};

const KEYS: RouterCredentials = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "not-a-real-secret-key-for-tests",
  sessionToken: null,
  expiresAt: new Date(NOW + 3_600_000).toISOString(),
};

function call(request: Request, backend: HostingBackend = BACKEND): BackendCall {
  const t = target(backend);
  return {
    request,
    url: new URL(request.url),
    bundle: bundle(),
    releaseId: "r1",
    route: route("all", "/*", [t]),
    target: t,
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  };
}

const creds = (value: RouterCredentials | null) => async (key: string) =>
  key === "hosting-dep-1" ? value : null;

describe("bearer-http backend", () => {
  it("sends the request to the origin with the token in the named header", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("from run"));
    const res = await callBearer(
      call(
        new Request(`https://${HOST}/api/items?a=1`, {
          method: "POST",
          body: "payload",
          headers: {
            authorization: "Bearer the-apps-own-token",
            "x-serverless-authorization": "Bearer forged-by-the-user",
            "content-type": "text/plain",
          },
        }),
      ),
      backendDeps({ fetch, credentials: creds(TOKEN) }),
    );
    expect(await res.text()).toBe("from run");
    const sent = calls[0]!.request;
    expect(sent.url).toBe(`${BACKEND.endpoint}/api/items?a=1`);
    expect(sent.method).toBe("POST");
    expect(await sent.text()).toBe("payload");
    // Ours replaces whatever the user put in the token header; the app keeps its own.
    expect(sent.headers.get("x-serverless-authorization")).toBe(`Bearer ${TOKEN.bearerToken}`);
    expect(sent.headers.get("authorization")).toBe("Bearer the-apps-own-token");
    expect(sent.headers.get("x-extra")).toBe("1");
    expect(calls[0]!.init?.redirect).toBe("manual");
  });

  it("puts the token in Authorization when the backend names no header", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    const { tokenHeader: _none, headers: _h, ...plain } = BACKEND;
    await callBearer(
      call(
        new Request(`https://${HOST}/`, { headers: { authorization: "Basic dXNlcg==" } }),
        plain,
      ),
      backendDeps({ fetch, credentials: creds(TOKEN) }),
    );
    expect(calls[0]!.request.headers.get("authorization")).toBe(`Bearer ${TOKEN.bearerToken}`);
  });

  it("passes the app's answer through as it is, a 403 included", async () => {
    const { fetch } = fakeFetch(() => new Response("nope", { status: 403 }));
    const res = await callBearer(
      call(new Request(`https://${HOST}/admin`)),
      backendDeps({ fetch, credentials: creds(TOKEN) }),
    );
    expect(res.status).toBe(403);
  });

  it("passes a WebSocket upgrade through", async () => {
    const socket = Object.assign(new Response(null, { status: 200 }), { webSocket: {} });
    const { fetch, calls } = fakeFetch(() => socket);
    const res = await callBearer(
      call(new Request(`https://${HOST}/ws`, { headers: { upgrade: "websocket" } })),
      backendDeps({ fetch, credentials: creds(TOKEN) }),
    );
    expect(res).toBe(socket);
    expect(calls[0]!.request.headers.get("upgrade")).toBe("websocket");
  });

  it("answers 503 without a token, and with keys instead of one", async () => {
    await expect(
      callBearer(call(new Request(`https://${HOST}/`)), backendDeps({ credentials: creds(null) })),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      callBearer(call(new Request(`https://${HOST}/`)), backendDeps({ credentials: creds(KEYS) })),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("is what callBackend runs for the protocol", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("ok"));
    await callBackend(
      call(new Request(`https://${HOST}/x`)),
      backendDeps({ fetch, credentials: creds(TOKEN) }),
    );
    expect(calls).toHaveLength(1);
  });

  it("keeps a Lambda backend from signing with a bearer token", async () => {
    const lambda: HostingBackend = {
      kind: "invoke",
      protocol: "aws-lambda",
      endpoint: "https://lambda.eu-west-2.amazonaws.com",
      region: "eu-west-2",
      resource: "fn",
      qualifier: "1",
      credentialKey: "hosting-dep-1",
    };
    await expect(
      callLambda(
        call(new Request(`https://${HOST}/`), lambda),
        backendDeps({ credentials: creds(TOKEN) }),
      ),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe("bearer-http validation", () => {
  it("accepts the backend the engine sends", () => {
    expect(backendProblem(BACKEND, "proj1")).toBeNull();
  });

  it("refuses an origin that is not https, and headers it may not set", () => {
    expect(backendProblem({ ...BACKEND, endpoint: "http://x.run.app" }, "proj1")).toMatch(
      /https endpoint/,
    );
    expect(backendProblem({ ...BACKEND, tokenHeader: "host" }, "proj1")).toMatch(/tokenHeader/);
    expect(backendProblem({ ...BACKEND, tokenHeader: "x-iw-release" }, "proj1")).toMatch(
      /tokenHeader/,
    );
    expect(backendProblem({ ...BACKEND, headers: { cookie: "a=b" } }, "proj1")).toMatch(/cookie/);
    expect(backendProblem({ ...BACKEND, headers: { "x-a": "1\r\nx-b: 2" } }, "proj1")).toMatch(
      /x-a/,
    );
    expect(backendProblem({ ...BACKEND, credentialKey: "" }, "proj1")).toMatch(/credential key/);
  });
});

describe("bearer credentials at rest", () => {
  /** 32 bytes of 7, base64; a fixed test key, not a real secret. */
  const KEY = btoa(String.fromCharCode(...new Array<number>(32).fill(7)));

  it("accepts a token or keys, never both", () => {
    expect(credentialsProblem(TOKEN)).toBeNull();
    expect(credentialsProblem(KEYS)).toBeNull();
    expect(credentialsProblem({ ...TOKEN, accessKeyId: "x", secretAccessKey: "y" })).toMatch(
      /not both/,
    );
    expect(credentialsProblem({ bearerToken: "", expiresAt: TOKEN.expiresAt })).toMatch(/empty/);
  });

  it("stores a token sealed through the admin API and opens it again", async () => {
    const sealed = new Map<string, string>();
    const key = await credentialsKey(KEY);
    const deps: AdminDeps = {
      token: "admin-token-for-tests-only",
      bundles: { get: async () => null, put: async () => {}, delete: async () => false },
      vault: {
        get: async (k) => sealed.get(k) ?? null,
        put: async (k, v) => {
          sealed.set(k, v);
        },
        delete: async (k) => {
          sealed.delete(k);
        },
      },
      credentialsKey: key,
      assets: backendDeps().assets,
      invalidate: () => {},
      forgetCredentials: () => {},
    };
    const res = await handleAdmin(
      new Request("https://router-admin.example/__iw/admin/credentials/hosting-dep-1", {
        method: "PUT",
        headers: { authorization: "Bearer admin-token-for-tests-only" },
        body: JSON.stringify({ ...TOKEN, extra: "dropped" }),
      }),
      deps,
    );
    expect(res.status).toBe(204);
    const value = sealed.get("hosting-dep-1")!;
    expect(value).not.toContain("test-id-token");
    expect(await openCredentials(key!, "hosting-dep-1", value)).toEqual(TOKEN);
  });
});
