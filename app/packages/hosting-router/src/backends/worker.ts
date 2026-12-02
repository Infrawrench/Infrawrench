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

import { BackendError, type BackendCall, type BackendDeps } from "./types";

export const ROUTE_HEADER = "x-iw-route";

/** What the outbound Worker reads as `env.iw_context`. */
export interface OutboundContext {
  organizationId: string;
  environmentId: string;
  releaseId: string;
  script: string;
}

export async function callWorker(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  if (backend.kind !== "worker") throw new Error("not a worker backend");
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
