// `worker` backend: a user Worker in the dispatch namespace, one script per
// release, run with the organization's plan limits as custom limits.
// https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/dynamic-dispatch/
// https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/custom-limits/
//
// The request carries `x-iw-route: <route id>`, so the tail Worker (which
// sees the user Worker's request headers) can attribute CPU time to a route.
// The outbound Worker gets `iw_context` (the parameter named in
// wrangler.jsonc's `dispatch_namespaces[].outbound.parameters`):
// https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/
//
// A Worker built with static assets (Wrangler's `assets.directory`) has them
// in the shared asset store under the release's prefix, named on the backend
// (`assets`). A GET or HEAD is looked up there first, exactly as a `static`
// backend looks (release prefix, then the project's shared prefix, then the
// directory's `index.html` or `<path>.html`), and only a miss runs the
// Worker, as Cloudflare's own asset routing does by default
// (https://developers.cloudflare.com/workers/static-assets/routing/). With
// `spa`, a document request that names no file gets the release's
// `index.html` instead of the Worker; any other request still runs it, so an
// API under the same route keeps working
// (https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/).

import { isDocument, serveStatic } from "./static";
import { BackendError, isUpgrade, type BackendCall, type BackendDeps } from "./types";

export const ROUTE_HEADER = "x-iw-route";

/** What the outbound Worker reads as `env.iw_context`. */
export interface OutboundContext {
  organizationId: string;
  environmentId: string;
  releaseId: string;
  script: string;
}

/**
 * The Worker's asset for this request, or null when it has none and the
 * Worker should run. Reuses the static backend's lookup and answers (caching,
 * conditional requests, ranges); a 404 from it means "no such file", which
 * here means "ask the Worker".
 */
export async function workerAsset(call: BackendCall, deps: BackendDeps): Promise<Response | null> {
  const backend = call.target.backend;
  if (backend.kind !== "worker" || !backend.assets) return null;
  const method = call.request.method.toUpperCase();
  if ((method !== "GET" && method !== "HEAD") || isUpgrade(call.request)) return null;
  const prefix = backend.assets.prefix;
  const asStatic = (url: URL): BackendCall => ({
    ...call,
    url,
    target: { ...call.target, backend: { kind: "static", prefix, spa: false } },
  });
  const found = await serveStatic(asStatic(call.url), deps);
  if (found.status !== 404) return found;
  await found.body?.cancel();
  if (backend.assets.spa && isDocument(call.request)) {
    const shell = await serveStatic(asStatic(new URL("/", call.url)), deps);
    if (shell.status !== 404) return shell;
    await shell.body?.cancel();
  }
  return null;
}

export async function callWorker(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  if (backend.kind !== "worker") throw new Error("not a worker backend");
  const asset = await workerAsset(call, deps);
  if (asset) return asset;
  const context: OutboundContext = {
    organizationId: call.bundle.organizationId,
    environmentId: call.bundle.environmentId,
    releaseId: call.releaseId,
    script: backend.script,
  };
  let stub: { fetch(request: Request): Promise<Response> };
  try {
    stub = deps.dispatcher.get(
      backend.script,
      {},
      {
        limits: {
          cpuMs: call.bundle.workerLimits.cpuMs,
          subRequests: call.bundle.workerLimits.subrequests,
        },
        outbound: { iw_context: context },
      },
    );
  } catch (e) {
    throw notFound(e);
  }
  const headers = new Headers(call.request.headers);
  headers.set(ROUTE_HEADER, call.route.id);
  try {
    return await stub.fetch(new Request(call.request, { headers }));
  } catch (e) {
    throw notFound(e);
  }
}

function notFound(e: unknown): unknown {
  // `get` is lazy in practice: the missing script surfaces on `fetch`.
  if (e instanceof Error && e.message.startsWith("Worker not found")) {
    return new BackendError(502, "this release's Worker is not deployed");
  }
  return e;
}
