/**
 * Wakebox (`wakebox.io`) Cloudflare Worker composition root.
 *
 * Routes:
 *  - `api.wakebox.io` & `/v1/*` -> Effect `HttpApi` Control Plane (lazy-loaded) + `/v1/openapi.json`
 *  - `proxy.wakebox.io` -> LLM Credential Proxy (sentence-buffered SSE), Remote MCP Proxy,
 *    Git Smart HTTP Proxy, and host-bound HTTP Header Proxy (lazy-loaded)
 *  - `connect.wakebox.io`, custom CF-for-SaaS hostnames, & `/api/connect/*`, `/oauth/*`, `/webhooks/github/*`
 *    -> White-Label Git Connect (lazy-loaded)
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

const OAUTH_STATE_COOKIE = "__Host-wakebox_oauth_state";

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

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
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
      return withDb(env, ctx, () => routeProxyRequest(request, env, ctx));
    }

    // White-Label Git Connect OAuth, Webhook, and Public Session API routes
    // work on connect.wakebox.io, custom CF-for-SaaS hostnames, AND wakebox.io.
    if (url.pathname === "/oauth/start/github") {
      const [{ withDb }, { handleGithubOAuthStart }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handleGithubOAuthStart(request, env));
    }
    if (url.pathname === "/oauth/callback/github") {
      const [{ withDb }, { handleGithubOAuthCallback }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handleGithubOAuthCallback(request, env));
    }
    if (url.pathname === "/oauth/start/ombud") {
      const [{ withDb }, { handleOmbudOAuthStart }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handleOmbudOAuthStart(request, env));
    }
    if (url.pathname === "/oauth/callback/ombud") {
      const [{ withDb }, { handleOmbudOAuthCallback }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handleOmbudOAuthCallback(request, env));
    }
    if (url.pathname.startsWith("/webhooks/github/")) {
      const [{ withDb }, { handleGithubWebhook }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handleGithubWebhook(request, env));
    }
    if (url.pathname.startsWith("/api/connect/")) {
      const [{ withDb }, { handlePublicConnectApi }] = await Promise.all([
        database(),
        import("./connect/github-app"),
      ]);
      return withDb(env, ctx, () => handlePublicConnectApi(request, env, (p) => ctx.waitUntil(p)));
    }

    if (isConnectHost(host, env)) {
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

    // BYO wakebox-runner heartbeat authenticated via `Bearer wbr_...` enrollment token.
    if (url.pathname === "/v1/runners/heartbeat" && request.method === "POST") {
      const [{ withDb, db }, { keyedHash }, schema, drizzle] = await Promise.all([
        database(),
        import("@infrawrench/server-core/encryption"),
        import("@infrawrench/server-core/db/wakebox-schema"),
        import("drizzle-orm"),
      ]);
      return withDb(env, ctx, async () => {
        const auth = request.headers.get("authorization");
        const token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        if (!token.startsWith("wbr_")) {
          return Response.json({ error: "Missing runner token" }, { status: 401 });
        }
        const hash = await keyedHash(token, "wakebox-runner");
        let body: {
          readonly version?: string;
          readonly status?: "online" | "draining";
          readonly capacity?: {
            readonly vcpus: number;
            readonly memoryMiB: number;
            readonly activeMicroVms: number;
            readonly maxMicroVms: number;
            readonly backend: "firecracker" | "oci";
            readonly region?: string;
          };
        } = {};
        try {
          body = (await request.json()) as typeof body;
        } catch {
          // Allow empty heartbeat body.
        }
        const [updated] = await db
          .update(schema.wakeboxRunners)
          .set({
            status: body.status === "draining" ? "draining" : "online",
            lastSeenAt: new Date(),
            ...(body.version ? { version: body.version } : {}),
            ...(body.capacity ? { capacityJson: body.capacity } : {}),
          })
          .where(
            drizzle.and(
              drizzle.eq(schema.wakeboxRunners.tokenHash, hash),
              drizzle.isNull(schema.wakeboxRunners.revokedAt),
            ),
          )
          .returning({ id: schema.wakeboxRunners.id, status: schema.wakeboxRunners.status });
        if (!updated) {
          return Response.json({ error: "Invalid or revoked runner token" }, { status: 401 });
        }
        return Response.json({ ok: true, runnerId: updated.id, status: updated.status });
      });
    }

    if (isApiHost(host, env) || url.pathname.startsWith("/v1/")) {
      if (request.method === "OPTIONS") {
        const reqOrigin = request.headers.get("origin") || "*";
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": reqOrigin,
            "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            "access-control-allow-headers": "authorization, content-type",
            "access-control-allow-credentials": "true",
            "access-control-max-age": "600",
            vary: "origin",
          },
        });
      }
      const [{ withDb }, handler] = await Promise.all([database(), api()]);
      return withDb(env, ctx, () => handler.handle(request, env, ctx));
    }

    if (url.pathname.startsWith("/auth/")) {
      const { authorizationUrl, exchangeCode, workosConfig } = await import("./auth/workos");
      const { sealSessionCookie } = await import("./auth/authenticate");
      const cfg = workosConfig(env);
      if (url.pathname === "/auth/sign-in") {
        const state = crypto.randomUUID();
        const stateCookie = `${OAUTH_STATE_COOKIE}=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`;
        return new Response(null, {
          status: 302,
          headers: {
            location: authorizationUrl(cfg, state),
            "set-cookie": stateCookie,
          },
        });
      }
      if (url.pathname === "/auth/callback") {
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const expectedState = readCookie(request.headers.get("cookie"), OAUTH_STATE_COOKIE);
        if (!code) return new Response("Missing code", { status: 400 });
        if (expectedState && state !== expectedState) {
          return new Response("Invalid OAuth state", { status: 400 });
        }
        const auth = await exchangeCode(cfg, code);
        const orgId = auth.organizationId ?? auth.user.id;
        const userDisplayName =
          [auth.user.firstName, auth.user.lastName].filter(Boolean).join(" ").trim() ||
          auth.user.email.split("@")[0] ||
          "Wakebox User";
        const orgDisplayName =
          auth.user.firstName || auth.user.email.split("@")[0] || "Wakebox Workspace";
        const [{ withDb, db }, { organizations, users }] = await Promise.all([
          database(),
          import("@infrawrench/server-core/db/core-schema"),
        ]);
        await withDb(env, ctx, async () => {
          await db
            .insert(organizations)
            .values({ id: orgId, displayName: orgDisplayName })
            .onConflictDoNothing({ target: organizations.id });
          await db
            .insert(users)
            .values({
              id: auth.user.id,
              email: auth.user.email,
              displayName: userDisplayName,
            })
            .onConflictDoNothing({ target: users.id });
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
        const headers = new Headers({ location: `${origin}/machines` });
        headers.append("set-cookie", cookie);
        headers.append(
          "set-cookie",
          `${OAUTH_STATE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
        );
        return new Response(null, { status: 302, headers });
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
      return;
    }
    if (batch.queue === "wakebox-webhooks") {
      const { handleWebhookQueueBatch } = await import("./queues/consumer");
      await handleWebhookQueueBatch(batch as MessageBatch<WebhookQueueMessage>, env);
    }
  },
};

export { AgentContainerDO } from "./durable-objects";
