// The request flow for a user host (README.md "Request flow"):
//
// 1. Read the pin (`x-iw-release` header, else the `__iw_release` cookie),
//    then strip every incoming `x-iw-*` header.
// 2. Host to bundle (`directory.ts`); an unknown host is the 404 page.
// 3. Choose the release (pin, canary split, current), match the route in its
//    table, choose a target sticky to the browser's session.
// 4. Continue or start the W3C trace (`traceparent`), add the forwarding
//    headers, call the backend.
// 5. For GET, HEAD and OPTIONS with a fallback: a throw, a timeout or a 5xx
//    is retried once on `route.fallback`. Never for anything else, since a
//    POST may already have done its work.
// 6. Answer with `x-iw-release`, `x-iw-release-missing` when a pin fell
//    through, and the release cookie on document responses.
// 7. Write the request's usage point (`usage.ts`).

import {
  HOSTING_RELEASE_HEADER,
  HOSTING_RELEASE_MISSING_HEADER,
  chooseHostingRelease,
  chooseHostingTarget,
  hostingFallbackAllowed,
  hostingReleaseSetCookie,
  hostingStickyValue,
  hostingTraceparent,
  matchHostingRoute,
  parseHostingReleasePin,
  readHostingReleaseCookie,
  type HostingCompiledTarget,
  type HostingRouterBundle,
} from "@infrawrench/client-core";
import {
  BackendError,
  callBackend,
  isSwitchingProtocols,
  isUpgrade,
  type BackendCall,
  type BackendDeps,
} from "./backends";
import { isDocument } from "./backends/static";
import type { Background, UsageDataset } from "./bindings";
import { routerPage } from "./pages";
import { RequestLogSampler, writeEgressPoint, writeRequestPoint } from "./usage";

/** How long the first target has before a safe request moves to the fallback. */
export const DEFAULT_FALLBACK_TIMEOUT_MS = 30_000;
/** The release cookie lives at least this long, even with a shorter skew window. */
const MIN_COOKIE_SECONDS = 300;

export interface ProxyDeps extends BackendDeps {
  directory: { resolve(host: string): Promise<HostingRouterBundle | null> };
  usage: UsageDataset | null;
  sampler: RequestLogSampler;
  /** 0-1, for the canary split. */
  random(): number;
  /** `bytes` random bytes as lowercase hex. */
  randomHex(bytes: number): string;
  background: Background;
  fallbackTimeoutMs: number;
}

/** Every `x-iw-*` header removed: only the router sets them past this point. */
export function stripRouterHeaders(headers: Headers): Headers {
  const out = new Headers(headers);
  const names: string[] = [];
  out.forEach((_, name) => {
    if (name.toLowerCase().startsWith("x-iw-")) names.push(name);
  });
  for (const name of names) out.delete(name);
  return out;
}

function failure(e: unknown, request: Request): Response {
  if (e instanceof BackendError) return routerPage(e.status, e.message, request);
  console.error(
    JSON.stringify({ event: "backend-error", message: e instanceof Error ? e.message : String(e) }),
  );
  return routerPage(502, "The service did not answer.", request);
}

function timeout<T extends Response>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // A response that arrives after the fallback took over is dropped.
      work.then((r) => r.body?.cancel()).catch(() => {});
      reject(new BackendError(504, "the service took too long"));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export async function proxy(incoming: Request, deps: ProxyDeps): Promise<Response> {
  const started = deps.now();
  const url = new URL(incoming.url);
  const host = url.hostname;
  const method = incoming.method.toUpperCase();
  const pinHeader = incoming.headers.get(HOSTING_RELEASE_HEADER);
  const pinCookie = readHostingReleaseCookie(incoming.headers.get("cookie"));
  const headers = stripRouterHeaders(incoming.headers);

  let bundle: HostingRouterBundle | null;
  try {
    bundle = await deps.directory.resolve(host);
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "directory-error",
        message: e instanceof Error ? e.message : String(e),
      }),
    );
    return routerPage(503, "This site is unavailable for a moment.", incoming);
  }
  if (bundle === null) return routerPage(404, "There is no site at this address.", incoming);

  const choice = chooseHostingRelease(bundle, {
    cookie: pinCookie,
    header: pinHeader,
    now: started,
    random: deps.random(),
  });
  const table = bundle.tables.find((t) => t.releaseId === choice.releaseId);
  const route = table
    ? matchHostingRoute(table.routes, { host, path: url.pathname, method })
    : null;

  const pin = parseHostingReleasePin(pinHeader?.trim() ? pinHeader : pinCookie);
  const session = pin?.session ?? deps.randomHex(8);
  const traceparent = hostingTraceparent(deps.randomHex, incoming.headers.get("traceparent"));
  const traceId = traceparent.split("-")[1] ?? "";

  const finish = (response: Response, target: HostingCompiledTarget | null, routeId: string) =>
    decorate(response, {
      incoming,
      bundle: bundle as HostingRouterBundle,
      releaseId: choice.releaseId,
      setCookie: choice.setCookie,
      missing: choice.missing ? (pin?.releaseId ?? "invalid") : null,
      session,
      target,
      routeId,
      traceId,
      started,
      deps,
    });

  if (route === null) {
    return finish(routerPage(404, "There is nothing at this address.", incoming), null, "");
  }
  const target = chooseHostingTarget(route, hostingStickyValue(`${session}:${route.id}`));
  if (target === null) {
    return finish(routerPage(502, "This route has nowhere to go.", incoming), null, route.id);
  }

  const upgrade = isUpgrade(incoming);
  const limits = route.limits;
  if (upgrade && limits && !limits.websockets) {
    return finish(
      routerPage(426, "This route does not take WebSockets.", incoming),
      target,
      route.id,
    );
  }
  const declared = Number(incoming.headers.get("content-length") ?? "0");
  if (limits?.maxRequestBodyBytes != null && declared > limits.maxRequestBodyBytes) {
    return finish(routerPage(413, "The request body is too large.", incoming), target, route.id);
  }

  headers.set("traceparent", traceparent);
  headers.set("x-forwarded-host", host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  const request = new Request(incoming, { headers });
  const call: BackendCall = {
    request,
    url,
    bundle,
    releaseId: choice.releaseId,
    route,
    target,
    traceId,
  };

  const fallback =
    route.fallback && hostingFallbackAllowed(method) && !upgrade ? route.fallback : null;
  let used: HostingCompiledTarget = target;
  let response: Response;
  if (fallback === null) {
    try {
      response = await callBackend(call, deps);
    } catch (e) {
      response = failure(e, incoming);
    }
  } else {
    let first: Response | null = null;
    try {
      first = await timeout(
        callBackend({ ...call, request: request.clone() }, deps),
        deps.fallbackTimeoutMs,
      );
    } catch {
      first = null;
    }
    if (first !== null && (first.status < 500 || isSwitchingProtocols(first))) {
      response = first;
    } else {
      await first?.body?.cancel();
      used = fallback;
      try {
        response = await callBackend({ ...call, target: fallback }, deps);
      } catch (e) {
        response = failure(e, incoming);
      }
    }
  }
  return finish(response, used, route.id);
}

interface Decoration {
  incoming: Request;
  bundle: HostingRouterBundle;
  releaseId: string;
  setCookie: boolean;
  missing: string | null;
  session: string;
  target: HostingCompiledTarget | null;
  routeId: string;
  traceId: string;
  started: number;
  deps: ProxyDeps;
}

function decorate(response: Response, d: Decoration): Response {
  const { deps } = d;
  const now = deps.now();
  const point = {
    environmentId: d.bundle.environmentId,
    releaseId: d.releaseId,
    routeId: d.routeId,
    placementKey: d.target?.placementKey ?? "infrawrench",
    serviceName: d.target?.serviceName ?? "",
    method: d.incoming.method.toUpperCase(),
    path: new URL(d.incoming.url).pathname,
    status: response.status,
    durationMs: Math.max(0, now - d.started),
    traceId: d.traceId,
  };
  const record = (egressBytes: number) => {
    if (!deps.usage) return;
    try {
      writeRequestPoint(deps.usage, {
        ...point,
        egressBytes,
        logged: deps.sampler.take(point.environmentId, point.status, now),
      });
    } catch {
      // Analytics Engine refuses past its per-invocation limit; never fail a request for it.
    }
  };

  if (isSwitchingProtocols(response)) {
    // A WebSocket goes back exactly as the backend answered it.
    record(0);
    return response;
  }

  const out = new Response(response.body, response);
  const names: string[] = [];
  out.headers.forEach((_, name) => {
    if (name.toLowerCase().startsWith("x-iw-")) names.push(name);
  });
  for (const name of names) out.headers.delete(name);
  out.headers.set(HOSTING_RELEASE_HEADER, d.releaseId);
  if (d.missing !== null) out.headers.set(HOSTING_RELEASE_MISSING_HEADER, d.missing);
  if (d.setCookie && isDocument(d.incoming) && response.status < 400) {
    const maxAge = Math.max(d.bundle.skewWindowSeconds, MIN_COOKIE_SECONDS);
    out.headers.append("set-cookie", hostingReleaseSetCookie(d.releaseId, maxAge, d.session));
  }

  const length = Number(out.headers.get("content-length") ?? "NaN");
  if (out.body === null || d.incoming.method.toUpperCase() === "HEAD") {
    record(0);
    return out;
  }
  if (Number.isFinite(length)) {
    record(length);
    return out;
  }
  // A streamed body: the request is counted now, its bytes as they finish.
  record(0);
  let bytes = 0;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() {
      if (deps.usage) {
        try {
          writeEgressPoint(deps.usage, { ...point, egressBytes: bytes });
        } catch {
          // As above.
        }
      }
      resolveDone();
    },
  });
  deps.background(done);
  return new Response(out.body.pipeThrough(counter), out);
}
