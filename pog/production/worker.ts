// Keep the provider registry on the two servers. Only routing, the gateway
// protocol and the asset headers are needed in a Worker isolate.
import { isApiPath, routeRequest } from "../dist/infrawrench__pog-api/src/gateway_routes.ts";
import {
  canHandoff,
  gatewaySecretHeader,
  lambdaMaxRequestBytes,
  sessionHandoffHeader,
} from "../dist/infrawrench__pog-api/src/edge_gateway.ts";
import { buildSecurityHeaders } from "../dist/infrawrench__pog-api/src/security_headers.ts";

export interface Env {
  SESSION: { fetch(request: Request): Promise<Response> };
  ASSETS: { fetch(request: Request): Promise<Response> };
  LAMBDA_GATEWAY_URL: string;
  LAMBDA_GATEWAY_SECRET: string;
}

const origin = "https://pog.infrawrench.com";
const security = buildSecurityHeaders(true);
const secret = gatewaySecretHeader();
const handoff = sessionHandoffHeader();
const limit = lambdaMaxRequestBytes();
const terminalPath = "/pog-terminal.html";

function gatewayUrl(base: string, incoming: URL): URL {
  const url = new URL(base);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !/^[a-z0-9]+\.lambda-url\.[a-z0-9-]+\.on\.aws$/.test(url.hostname)
  ) {
    throw new Error("Invalid Function URL");
  }
  // Assign paths as data. A leading double slash must never change the host.
  url.pathname = incoming.pathname;
  url.search = incoming.search;
  return url;
}

function cleanHeaders(incoming: Headers) {
  const headers = new Headers(incoming);
  for (const name of [...headers.keys()]) {
    if (/^(x-iw-|x-amzn-|x-forwarded-|forwarded$|host$)/i.test(name)) headers.delete(name);
  }
  return headers;
}

async function assets(request: Request, env: Env, url: URL) {
  if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
  if (url.pathname === terminalPath) {
    // Cloudflare serves the terminal at the extensionless URL. Keep the
    // iframe on its exact asset URL, even on a miss. Never return the SPA.
    return env.ASSETS.fetch(
      new Request(origin + "/pog-terminal", { method: request.method, headers: request.headers }),
    );
  }
  const file = await env.ASSETS.fetch(request);
  if (file.status !== 404 || /\.[^/]+$/.test(url.pathname)) return file;
  // The SPA shell is safe for deep links only. An API miss must stay an API miss.
  return env.ASSETS.fetch(new Request(origin + "/", { method: request.method }));
}

type Send = (request: Request) => Promise<Response>;

async function api(request: Request, env: Env, url: URL, send: Send): Promise<Response> {
  const headers = cleanHeaders(request.headers);
  // The VPC binding fixes the destination to the dedicated tunnel and port.
  // Only the final hop from cloudflared to loopback uses plain HTTP.
  const session = (body: BodyInit | null = request.body) => {
    const target = new URL(url);
    target.protocol = "http:";
    return env.SESSION.fetch(
      new Request(target, { method: request.method, headers, body, redirect: "manual" }),
    );
  };
  const route = routeRequest(request.method, url.pathname, headers.get("upgrade") ?? "");
  const length = headers.get("content-length");
  if (
    route.text("tier") === "session" ||
    url.pathname === "/healthz" ||
    /^\/api\/(?:org\/[^/]+\/)?workflows(?:\/|$)/.test(url.pathname) ||
    (request.body && (!length || !/^\d+$/.test(length) || Number(length) > limit))
  ) {
    return session();
  }
  if (!env.LAMBDA_GATEWAY_SECRET) throw new Error("Missing gateway secret");
  const target = gatewayUrl(env.LAMBDA_GATEWAY_URL, url);
  const signed = new Headers(headers);
  signed.set(secret, env.LAMBDA_GATEWAY_SECRET);
  signed.delete("content-length");
  const body = request.body ? await request.arrayBuffer() : undefined;
  if (body && body.byteLength > limit) return new Response(null, { status: 413 });
  const init = { method: request.method, body, redirect: "manual" as const };
  const response = await send(new Request(target, { ...init, headers: signed }));
  // Only the gateway can ask for a replay. Never retry a timed-out mutation,
  // an unmarked 421 or a failure from the application.
  if (response.status === 421 && canHandoff(request.method, response.headers.get(handoff) ?? "")) {
    await response.body?.cancel();
    return session(body ?? null);
  }
  return response;
}

export async function dispatch(request: Request, env: Env, send: Send): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin) return new Response(null, { status: 404 });
  try {
    const upstream = isApiPath(url.pathname) || request.headers.has("upgrade");
    const reply = upstream ? await api(request, env, url, send) : await assets(request, env, url);
    if (reply.status === 101) return reply;
    const response = new Response(reply.body, reply);
    for (const name of security.keys()) response.headers.set(name, security.text(name));
    if (
      !upstream &&
      url.pathname === terminalPath &&
      (reply.status === 304 ||
        (reply.status === 200 && reply.headers.get("content-type")?.startsWith("text/html")))
    ) {
      // The terminal renderer is a sandboxed child document. Its own meta
      // policy pins the script hash. Only this app may embed it.
      response.headers.set("x-frame-options", "SAMEORIGIN");
      response.headers.set(
        "content-security-policy",
        `frame-ancestors ${origin}; sandbox allow-scripts; connect-src 'none'; base-uri 'none'; form-action 'none'`,
      );
    }
    for (const name of [secret, handoff, "x-iw-gateway-only"]) response.headers.delete(name);
    return response;
  } catch {
    return Response.json(
      { error: "Gateway unavailable" },
      { status: 503, headers: { "retry-after": "1" } },
    );
  }
}

export default {
  fetch(request: Request, env: Env) {
    return dispatch(request, env, (outgoing) => fetch(outgoing));
  },
};
