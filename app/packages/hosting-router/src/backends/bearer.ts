// `invoke` backend, protocol `bearer-http`: an HTTPS origin that wants a
// short-lived bearer token on every request (Cloud Run with its invoker IAM
// check on). The control plane publishes the token under the backend's
// `credentialKey` and replaces it before it expires; the router sends
// `${endpoint}${path}${search}` with `Bearer <token>` in `tokenHeader`
// (`authorization` when the backend names none) and the backend's constant
// `headers`, and otherwise behaves like an `http` backend: the body streams
// both ways and a WebSocket upgrade passes through.
//
// Cloud Run reads the token from `X-Serverless-Authorization` when it is
// present and passes the app's own `Authorization` header through, so a Cloud
// Run backend names that header and the app keeps its own auth.
// https://docs.cloud.google.com/run/docs/authenticating/service-to-service
//
// Whatever the user sent in the token header is replaced, never forwarded.

import { isBearerCredentials } from "../credentials";
import { BackendError, type BackendCall, type BackendDeps } from "./types";

export const DEFAULT_TOKEN_HEADER = "authorization";

function base(origin: string): string {
  return origin.endsWith("/") ? origin.slice(0, -1) : origin;
}

export async function callBearer(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  if (backend.kind !== "invoke" || backend.protocol !== "bearer-http") {
    throw new Error("not a bearer-http backend");
  }
  const credentials = await deps.credentials(backend.credentialKey);
  if (credentials === null || !isBearerCredentials(credentials)) {
    throw new BackendError(503, "the service's credentials are not available");
  }
  const headers = new Headers(call.request.headers);
  // The URL decides the Host header and SNI; never forward the user's.
  headers.delete("host");
  for (const [name, value] of Object.entries(backend.headers ?? {})) headers.set(name, value);
  headers.set(backend.tokenHeader ?? DEFAULT_TOKEN_HEADER, `Bearer ${credentials.bearerToken}`);
  const init: RequestInit = {
    method: call.request.method,
    headers,
    body: call.request.body,
    redirect: "manual",
  };
  if (call.request.body !== null) (init as { duplex?: string }).duplex = "half";
  // A refusal of the token (401 or 403) is passed on as it is: the app may
  // answer either itself, and nothing tells the two apart reliably.
  return deps.fetch(`${base(backend.endpoint)}${call.url.pathname}${call.url.search}`, init);
}
