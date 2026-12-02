// The outbound Worker (`wrangler.outbound.jsonc`, script
// `infrawrench-hosting-outbound`): every `fetch` a user Worker makes passes
// through here first, because the router's dispatch namespace binding names
// it as `outbound`.
// https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/
//
// It:
// - refuses private, loopback, link-local and metadata addresses and our own
//   hostnames (`egress-policy.ts`), on the first request and on every
//   redirect it follows (redirects are followed here, hop by hop, so a public
//   address cannot bounce a request somewhere refused);
// - rate-limits per script with the Workers rate limiting binding
//   (https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/);
// - counts each request's bytes in and out (an `outbound` Analytics Engine
//   point, `usage.ts` has the layout);
// - adds nothing: no credential, no header of ours.
//
// The cost of having an outbound Worker at all: user Workers cannot open raw
// TCP with `connect()` except through Hyperdrive bindings. Databases are
// reached through Hyperdrive; nothing else gets a socket. Requests made
// through bindings (R2, KV, service bindings) do not pass through here.

import type {
  AnalyticsEngineDataset,
  ExecutionContext,
  Request as WorkerRequest,
} from "@cloudflare/workers-types/index";
import type { RateLimiter, UsageDataset } from "./bindings";
import { egressRefusal, parseOwnHostnames } from "./egress-policy";
import type { OutboundContext } from "./backends/worker";

const MAX_REDIRECTS = 10;

export interface OutboundEnv {
  /** Set per request by the router's `DISPATCHER.get(..., { outbound: { iw_context } })`. */
  iw_context?: OutboundContext;
  OWN_HOSTNAMES?: string;
  EGRESS_LIMIT?: RateLimiter;
  USAGE?: AnalyticsEngineDataset;
}

export interface OutboundDeps {
  context: OutboundContext | null;
  ownHostnames: string[];
  limiter: RateLimiter | null;
  usage: UsageDataset | null;
  fetch: typeof fetch;
  now(): number;
}

function refuse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
  });
}

function bytesOf(headers: Headers): number {
  const n = Number(headers.get("content-length") ?? "0");
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export async function handleOutbound(request: Request, deps: OutboundDeps): Promise<Response> {
  const started = deps.now();
  const script = deps.context?.script ?? "unknown";
  const record = (host: string, status: number, bytes: number, refused: boolean) => {
    const c = deps.context;
    if (!deps.usage || !c) return;
    try {
      deps.usage.writeDataPoint({
        indexes: [c.environmentId],
        blobs: ["outbound", c.environmentId, c.releaseId, "", "infrawrench", c.script, "", host],
        doubles: [status, Math.max(0, deps.now() - started), bytes, 0, refused ? 1 : 0],
      });
    } catch {
      // Over Analytics Engine's per-invocation limit: the count is lost, never the request.
    }
  };

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return refuse(400, "outbound request refused: the URL does not parse");
  }
  const first = egressRefusal(url, deps.ownHostnames);
  if (first !== null) {
    record(url.hostname, 403, 0, true);
    return refuse(403, `outbound request refused: ${first}`);
  }
  if (deps.limiter) {
    const { success } = await deps.limiter.limit({ key: script });
    if (!success) {
      record(url.hostname, 429, 0, true);
      return refuse(429, "outbound request refused: this site is making requests too fast");
    }
  }

  const sentBytes = bytesOf(request.headers);
  let current = new Request(request, { redirect: "manual" });
  for (let hop = 0; ; hop++) {
    const response = await deps.fetch(current);
    const location = response.headers.get("location");
    const redirect = [301, 302, 303, 307, 308].includes(response.status) && location !== null;
    if (!redirect || request.redirect === "manual") {
      record(
        new URL(current.url).hostname,
        response.status,
        sentBytes + bytesOf(response.headers),
        false,
      );
      return response;
    }
    if (request.redirect === "error") {
      await response.body?.cancel();
      return refuse(502, "outbound request refused: redirected");
    }
    if (hop >= MAX_REDIRECTS) return refuse(502, "outbound request refused: too many redirects");
    const next = new URL(location, current.url);
    const why = egressRefusal(next, deps.ownHostnames);
    if (why !== null) {
      await response.body?.cancel();
      record(next.hostname, 403, sentBytes, true);
      return refuse(403, `outbound request refused: redirected to ${why}`);
    }
    const method = current.method.toUpperCase();
    const toGet =
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST");
    if (!toGet && current.body !== null) {
      // A streamed body cannot be sent twice: hand the 307/308 to the caller.
      record(new URL(current.url).hostname, response.status, sentBytes, false);
      return response;
    }
    await response.body?.cancel();
    const headers = new Headers(current.headers);
    if (new URL(current.url).origin !== next.origin) {
      // As browsers do: credentials are not carried to another origin.
      headers.delete("authorization");
      headers.delete("cookie");
    }
    if (toGet) {
      headers.delete("content-type");
      headers.delete("content-length");
    }
    current = new Request(next.toString(), {
      method: toGet ? (method === "HEAD" ? "HEAD" : "GET") : method,
      headers,
      redirect: "manual",
    });
  }
}

export default {
  async fetch(
    incoming: WorkerRequest,
    env: OutboundEnv,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    return handleOutbound(incoming as unknown as Request, {
      context: env.iw_context ?? null,
      ownHostnames: parseOwnHostnames(env.OWN_HOSTNAMES),
      limiter: env.EGRESS_LIMIT ?? null,
      usage: (env.USAGE as unknown as UsageDataset | undefined) ?? null,
      fetch: (input, init) => fetch(input, init),
      now: () => Date.now(),
    });
  },
};
