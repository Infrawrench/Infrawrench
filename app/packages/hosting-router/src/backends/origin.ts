// `vm` and `http` backends: an HTTPS origin, reached with `fetch`.
//
// `vm`: our fleet, at `${origin}${path}${search}` with `x-iw-service`,
// `x-iw-release` and `x-iw-router-token` (COMMON.md "Router to VM fleet").
// The incoming `x-iw-*` headers were stripped before this, so only the
// router can set them.
//
// `http`: a plugin's target (Cloud Run, Fly, a Worker in their account). With
// a `hostHeader`, the request goes to `https://<hostHeader><path>` with
// `cf.resolveOverride` naming the origin's hostname. A Worker cannot send a
// Host header other than its URL's host, and TLS SNI follows the URL, so this
// is the only form that presents the right name; Cloudflare honours
// `resolveOverride` only for hostnames in the router's own zone, so outside
// it the `hostHeader` name's own DNS decides where the request lands.
// https://developers.cloudflare.com/workers/runtime-apis/request/#the-cf-property-requestinitcfproperties
//
// WebSockets pass through: `fetch` with `Upgrade: websocket` answers 101
// with the socket, which the router returns as it is.
// https://developers.cloudflare.com/workers/examples/websockets/

import { type BackendCall, type BackendDeps } from "./types";

export const SERVICE_HEADER = "x-iw-service";
export const RELEASE_HEADER = "x-iw-release";
export const ROUTER_TOKEN_HEADER = "x-iw-router-token";

function base(origin: string): string {
  return origin.endsWith("/") ? origin.slice(0, -1) : origin;
}

export async function callOrigin(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  const headers = new Headers(call.request.headers);
  // The URL decides the Host header and SNI; never forward the user's.
  headers.delete("host");
  const path = `${call.url.pathname}${call.url.search}`;
  let url: string;
  let cf: Record<string, unknown> | undefined;
  if (backend.kind === "vm") {
    url = `${base(backend.origin)}${path}`;
    headers.set(SERVICE_HEADER, backend.service);
    headers.set(RELEASE_HEADER, backend.release);
    headers.set(ROUTER_TOKEN_HEADER, deps.fleetRouterToken);
  } else if (backend.kind === "http") {
    if (backend.hostHeader) {
      url = `https://${backend.hostHeader}${path}`;
      cf = { resolveOverride: new URL(backend.origin).hostname };
    } else {
      url = `${base(backend.origin)}${path}`;
    }
  } else {
    throw new Error("not an origin backend");
  }
  const init: RequestInit & { cf?: Record<string, unknown> } = {
    method: call.request.method,
    headers,
    body: call.request.body,
    redirect: "manual",
  };
  if (call.request.body !== null) (init as { duplex?: string }).duplex = "half";
  if (cf) init.cf = cf;
  return deps.fetch(url, init);
}
