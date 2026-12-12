/**
 * Wakebox (`wakebox.io`) Cloudflare Worker composition root.
 *
 * Routes:
 *  - `api.wakebox.io` & `/v1/*` -> Effect `HttpApi` Control Plane (lazy-loaded)
 *  - `proxy.wakebox.io` -> LLM Credential Proxy (sentence-buffered SSE), Remote MCP Proxy,
 *    Git Smart HTTP Proxy, and host-bound HTTP Header Proxy (lazy-loaded)
 *  - `connect.wakebox.io` & custom CF-for-SaaS hostnames -> White-Label Git Connect (lazy-loaded)
 *  - `wakebox.io` -> WorkOS `/auth/*` + SPA static assets via `ASSETS`
 *
 * All heavy modules load lazily on first request so isolate startup stays well
 * under Cloudflare's startup CPU budget (enforced in `import-graph.test.ts`).
 */
import type { ExecutionContext, MessageBatch } from "@cloudflare/workers-types/index";
import type { AlertQueueMessage, Env, StripeMeterQueueMessage, WebhookQueueMessage } from "./env";

const lazy = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let loaded: Promise<T> | undefined;
  return () => (loaded ??= load());
};

const api = lazy(async () => (await import("./api/server")).makeWakeboxApi());
const database = lazy(() => import("./db/client"));

function isProxyHost(host: string, env: Env): boolean {
  const configured = new URL(env.PROXY_ORIGIN || "https://proxy.wakebox.io").hostname.toLowerCase();
  return host === configured || host.startsWith("proxy.");
}

function isApiHost(host: string, env: Env): boolean {
  const configured = new URL(env.API_ORIGIN || "https://api.wakebox.io").hostname.toLowerCase();
  return host === configured || host.startsWith("api.");
}

function isConnectHost(host: string, env: Env): boolean {
  const siteHost = new URL(env.SITE_ORIGIN || "https://wakebox.io").hostname.toLowerCase();
  const connectHost = new URL(
    env.CONNECT_ORIGIN || "https://connect.wakebox.io",
  ).hostname.toLowerCase();
  return (
    host === connectHost ||
    (host !== siteHost &&
      host !== `www.${siteHost}` &&
      !isApiHost(host, env) &&
      !isProxyHost(host, env))
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();

    if (host === "www.wakebox.io") {
      url.hostname = "wakebox.io";
      return Response.redirect(url.toString(), 301);
    }

    if (isProxyHost(host, env)) {
      const { routeProxyRequest } = await import("./proxy/router");
      const { withDb } = await database();
      return withDb(env, ctx, () => routeProxyRequest(request, env));
    }

    if (isConnectHost(host, env)) {
      if (url.pathname === "/oauth/start/github") {
        const { handleGithubOAuthStart } = await import("./connect/github-app");
        return handleGithubOAuthStart(request, env);
      }
      if (url.pathname === "/oauth/callback/github") {
        const [{ withDb }, { handleGithubOAuthCallback }] = await Promise.all([
          database(),
          import("./connect/github-app"),
        ]);
        return withDb(env, ctx, () => handleGithubOAuthCallback(request, env));
      }
      if (url.pathname.startsWith("/webhooks/github/")) {
        const [{ withDb }, { handleGithubWebhook }] = await Promise.all([
          database(),
          import("./connect/github-app"),
        ]);
        return withDb(env, ctx, () => handleGithubWebhook(request, env));
      }
      const { CONNECT_PAGE_SECURITY_HEADERS, serveBrandingAsset } =
        await import("./connect/connect");
      if (url.pathname.startsWith("/assets/logo/")) {
        const key = `logos/${url.pathname.slice("/assets/logo/".length)}`;
        return serveBrandingAsset(env.STATE_BUCKET, key);
      }
      const res = await env.ASSETS.fetch(
        request as unknown as Parameters<typeof env.ASSETS.fetch>[0],
      );
      const headers = new Headers(res.headers as unknown as HeadersInit);
      for (const [k, v] of Object.entries(CONNECT_PAGE_SECURITY_HEADERS)) {
        headers.set(k, v);
      }
      return new Response(res.body as unknown as BodyInit, { status: res.status, headers });
    }

    if (url.pathname === "/v1/billing/stripe-webhook") {
      const [{ withDb }, { handlePlatformStripeWebhook }] = await Promise.all([
        database(),
        import("./billing/platform-stripe"),
      ]);
      return withDb(env, ctx, () => handlePlatformStripeWebhook(request, env));
    }

    if (
      url.pathname === "/v1/openapi.json" ||
      (isApiHost(host, env) && url.pathname === "/openapi.json")
    ) {
      const { serveOpenApiResponse } = await import("./api/openapi");
      return serveOpenApiResponse(request);
    }

    if (isApiHost(host, env) || url.pathname.startsWith("/v1/")) {
      const [{ withDb }, handler] = await Promise.all([database(), api()]);
      return withDb(env, ctx, () => handler.handle(request, env, ctx));
    }

    if (url.pathname.startsWith("/auth/")) {
      const { authorizationUrl, exchangeCode, workosConfig } = await import("./auth/workos");
      const { sealSessionCookie } = await import("./auth/authenticate");
      const cfg = workosConfig(env);
      if (url.pathname === "/auth/sign-in") {
        const state = crypto.randomUUID();
        return Response.redirect(authorizationUrl(cfg, state), 302);
      }
      if (url.pathname === "/auth/callback") {
        const code = url.searchParams.get("code");
        if (!code) return new Response("Missing code", { status: 400 });
        const auth = await exchangeCode(cfg, code);
        const orgId = auth.organizationId ?? auth.user.id;
        const displayName =
          auth.user.firstName || auth.user.email.split("@")[0] || "Wakebox Workspace";
        const [{ withDb, db }, { organizations }] = await Promise.all([
          database(),
          import("@infrawrench/server-core/db/core-schema"),
        ]);
        await withDb(env, ctx, async () => {
          await db
            .insert(organizations)
            .values({ id: orgId, displayName })
            .onConflictDoNothing({ target: organizations.id });
        });
        const cookie = await sealSessionCookie(
          {
            userId: auth.user.id,
            orgId,
            email: auth.user.email,
            exp: Math.floor(Date.now() / 1000) + 86400,
          },
          env.WORKOS_COOKIE_PASSWORD,
        );
        const origin = env.SITE_ORIGIN || "https://wakebox.io";
        return new Response(null, {
          status: 302,
          headers: { location: `${origin}/agents`, "set-cookie": cookie },
        });
      }
    }

    const assetRes = await env.ASSETS.fetch(
      request as unknown as Parameters<typeof env.ASSETS.fetch>[0],
    );
    const headers = new Headers(assetRes.headers as unknown as HeadersInit);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    return new Response(assetRes.body as unknown as BodyInit, {
      status: assetRes.status,
      headers,
    });
  },

  async queue(
    batch: MessageBatch<StripeMeterQueueMessage | AlertQueueMessage | WebhookQueueMessage>,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (batch.queue === "wakebox-stripe-meters") {
      const { handleStripeMeterQueueBatch } = await import("./queues/consumer");
      const { withDb } = await database();
      await withDb(env, ctx, () =>
        handleStripeMeterQueueBatch(batch as MessageBatch<StripeMeterQueueMessage>, env),
      );
      return;
    }
    if (batch.queue === "wakebox-alerts") {
      const { handleAlertsQueueBatch } = await import("./queues/consumer");
      const { withDb } = await database();
      await withDb(env, ctx, () =>
        handleAlertsQueueBatch(batch as MessageBatch<AlertQueueMessage>, env),
      );
    }
  },
};

export { AgentContainerDO } from "./durable-objects";
