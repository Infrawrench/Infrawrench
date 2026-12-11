import { describe, expect, it } from "vitest";
import {
  DEFAULT_SKEW_PROTECTION,
  PREVIEW_AUTH_COOKIE,
  hashPreviewPassword,
  signPreviewAuthToken,
} from "@infrawrench/git-hosting";
import {
  handleHostingRouterRequest,
  type HostingRouterDeps,
  type ResolvedHostingTarget,
} from "../src/router";

function makeTarget(overrides: Partial<ResolvedHostingTarget> = {}): ResolvedHostingTarget {
  const now = Date.now();
  const v1 = {
    id: "dep-1",
    shortId: "aaaa1111",
    cfWorkerScript: "shop-acme--d-aaaa1111",
    awsLambdaVersion: "1",
    awsLambdaAlias: "d-aaaa1111",
    awsLambdaUrl: "https://v1.lambda-url.us-east-2.on.aws/",
    nativeRoutes: ["/api/images/*"],
    createdAtMs: now - 3_600_000,
    skewExpiresAtMs: now + 3_600_000,
  };
  const v2 = {
    id: "dep-2",
    shortId: "bbbb2222",
    cfWorkerScript: "shop-acme--d-bbbb2222",
    awsLambdaVersion: "2",
    awsLambdaAlias: "d-bbbb2222",
    awsLambdaUrl: "https://v2.lambda-url.us-east-2.on.aws/",
    nativeRoutes: ["/api/images/*"],
    createdAtMs: now,
    skewExpiresAtMs: now + 86_400_000,
  };
  return {
    projectId: "proj-1",
    projectSlug: "shop-acme",
    organizationId: "org-1",
    repoOwner: "acme",
    repoName: "shop",
    repoVisibility: "public",
    previewProtection: "auto",
    previewPasswordHash: null,
    skewConfig: DEFAULT_SKEW_PROTECTION,
    active: v2,
    retained: [v2, v1],
    ...overrides,
  };
}

describe("hosting edge router (*.ombudpreviews.com + custom domains)", () => {
  it("serves public repo previews openly and enforces skew protection across Workers and Lambda SnapStart", async () => {
    const dispatched: string[] = [];
    const lambdaCalls: string[] = [];
    const target = makeTarget();
    const deps: HostingRouterDeps = {
      ombudOrigin: "https://ombud.io",
      previewSigningSecret: "router-secret",
      async lookupTarget() {
        return target;
      },
      async dispatchWorker(scriptName) {
        dispatched.push(scriptName);
        return new Response(`worker:${scriptName}`, {
          headers: { "content-type": "text/html" },
        });
      },
      async invokeLambda(dep) {
        lambdaCalls.push(dep.awsLambdaAlias ?? "");
        return new Response(`lambda:${dep.awsLambdaAlias}`);
      },
    };

    // 1. Fresh HTML navigation hits latest (v2) and sets skew cookie
    const htmlRes = await handleHostingRouterRequest(
      new Request("https://feat-nav--shop-acme.ombudpreviews.com/", {
        headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
      }),
      deps,
    );
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toBe("worker:shop-acme--d-bbbb2222");
    expect(htmlRes.headers.get("x-ombud-deployment-id")).toBe("bbbb2222");
    expect(htmlRes.headers.get("set-cookie")).toContain("__ombud_dpl=bbbb2222");

    // 2. Old tab API call to native route with __ombud_dpl=aaaa1111 pins AWS Lambda SnapStart alias d-aaaa1111!
    const lambdaRes = await handleHostingRouterRequest(
      new Request("https://feat-nav--shop-acme.ombudpreviews.com/api/images/thumb.png", {
        headers: { cookie: "__ombud_dpl=aaaa1111", "sec-fetch-mode": "cors" },
      }),
      deps,
    );
    expect(lambdaRes.status).toBe(200);
    expect(await lambdaRes.text()).toBe("lambda:d-aaaa1111");
    expect(lambdaRes.headers.get("x-ombud-runtime")).toBe("aws-lambda-snapstart");
    expect(lambdaCalls).toEqual(["d-aaaa1111"]);

    // 3. Old tab JS chunk request pins Cloudflare Worker script shop-acme--d-aaaa1111!
    const chunkRes = await handleHostingRouterRequest(
      new Request("https://feat-nav--shop-acme.ombudpreviews.com/assets/chunk.js", {
        headers: { cookie: "__ombud_dpl=aaaa1111", "sec-fetch-mode": "no-cors" },
      }),
      deps,
    );
    expect(await chunkRes.text()).toBe("worker:shop-acme--d-aaaa1111");
    expect(dispatched).toEqual(["shop-acme--d-bbbb2222", "shop-acme--d-aaaa1111"]);
  });

  it("redirects private repo previews to Ombud auth and admits valid signed cookies", async () => {
    const target = makeTarget({ repoVisibility: "private", previewProtection: "auto" });
    const deps: HostingRouterDeps = {
      ombudOrigin: "https://ombud.io",
      previewSigningSecret: "router-secret",
      async lookupTarget() {
        return target;
      },
      async dispatchWorker() {
        return new Response("secret-preview-ok");
      },
      async invokeLambda() {
        return new Response("lambda-ok");
      },
    };

    const unauth = await handleHostingRouterRequest(
      new Request("https://feat-secret--shop-acme.ombudpreviews.com/dashboard"),
      deps,
    );
    expect(unauth.status).toBe(302);
    expect(unauth.headers.get("location")).toContain("https://ombud.io/auth/preview");

    const token = await signPreviewAuthToken(
      {
        pid: "proj-1",
        mode: "repo_members",
        uid: "u-1",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      "router-secret",
    );
    const authed = await handleHostingRouterRequest(
      new Request("https://feat-secret--shop-acme.ombudpreviews.com/dashboard", {
        headers: { cookie: `${PREVIEW_AUTH_COOKIE}=${token}` },
      }),
      deps,
    );
    expect(authed.status).toBe(200);
    expect(await authed.text()).toBe("secret-preview-ok");
  });

  it("supports password protection gate on public repos", async () => {
    const pwHash = await hashPreviewPassword("top-secret-42");
    const target = makeTarget({
      repoVisibility: "public",
      previewProtection: "password",
      previewPasswordHash: pwHash,
    });
    const deps: HostingRouterDeps = {
      ombudOrigin: "https://ombud.io",
      previewSigningSecret: "router-secret",
      async lookupTarget() {
        return target;
      },
      async dispatchWorker() {
        return new Response("unlocked-app");
      },
      async invokeLambda() {
        return new Response("lambda-ok");
      },
    };

    const gated = await handleHostingRouterRequest(
      new Request("https://shop-acme.ombudpreviews.com/"),
      deps,
    );
    expect(gated.status).toBe(401);
    expect(await gated.text()).toContain("Protected Preview");

    const form = new FormData();
    form.set("password", "top-secret-42");
    form.set("next", "/app");
    const unlock = await handleHostingRouterRequest(
      new Request("https://shop-acme.ombudpreviews.com/.ombud-preview-password", {
        method: "POST",
        body: form,
      }),
      deps,
    );
    expect(unlock.status).toBe(302);
    expect(unlock.headers.get("location")).toBe("/app");
    expect(unlock.headers.get("set-cookie")).toContain(PREVIEW_AUTH_COOKIE);
  });

  it("falls back dynamically from Cloudflare Worker to Lambda SnapStart on X-Ombud-Fallback: lambda", async () => {
    const target = makeTarget();
    const deps: HostingRouterDeps = {
      ombudOrigin: "https://ombud.io",
      previewSigningSecret: "router-secret",
      async lookupTarget() {
        return target;
      },
      async dispatchWorker() {
        return new Response("fallback", { status: 501, headers: { "x-ombud-fallback": "lambda" } });
      },
      async invokeLambda(dep) {
        return new Response(`fallback-handled-by-${dep.awsLambdaAlias}`);
      },
    };
    const res = await handleHostingRouterRequest(
      new Request("https://shop-acme.ombudpreviews.com/render-pdf"),
      deps,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("fallback-handled-by-d-bbbb2222");
    expect(res.headers.get("x-ombud-runtime")).toBe("aws-lambda-snapstart");
  });

  it("passes WebSocket upgrade responses (e.g. from Durable Objects) through without re-wrapping", async () => {
    const fakeWebSocket = { accept() {} };
    const wsUpstream = {
      status: 101,
      statusText: "Switching Protocols",
      headers: new Headers({ upgrade: "websocket" }),
      body: null,
      webSocket: fakeWebSocket,
    } as unknown as Response;

    const target = makeTarget();
    const deps: HostingRouterDeps = {
      ombudOrigin: "https://ombud.io",
      previewSigningSecret: "router-secret",
      async lookupTarget() {
        return target;
      },
      async dispatchWorker() {
        return wsUpstream;
      },
      async invokeLambda() {
        return new Response("lambda-ok");
      },
    };

    const res = await handleHostingRouterRequest(
      new Request("https://shop-acme.ombudpreviews.com/ws/room-1", {
        headers: { upgrade: "websocket", connection: "Upgrade" },
      }),
      deps,
    );
    expect(res).toBe(wsUpstream);
    expect((res as unknown as { webSocket?: unknown }).webSocket).toBe(fakeWebSocket);
  });
});
