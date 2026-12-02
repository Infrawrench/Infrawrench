// What every backend gets: the request as it leaves the router (incoming
// `x-iw-*` headers already gone, `traceparent` and the forwarding headers
// set), and the bundle, release and route it was matched to.

import type {
  HostingCompiledRoute,
  HostingCompiledTarget,
  HostingRouterBundle,
} from "@infrawrench/client-core";
import type { AssetBucket, Dispatcher } from "../bindings";
import type { RouterCredentials } from "../credentials";

export interface BackendCall {
  request: Request;
  url: URL;
  bundle: HostingRouterBundle;
  releaseId: string;
  route: HostingCompiledRoute;
  target: HostingCompiledTarget;
  /** The trace id of the request's `traceparent`. */
  traceId: string;
}

export interface BackendDeps {
  dispatcher: Dispatcher;
  assets: AssetBucket;
  /** Opened credentials for an `invoke` backend's `credentialKey`, or null. */
  credentials(credentialKey: string): Promise<RouterCredentials | null>;
  fetch: typeof fetch;
  /** Sent to the VM fleet as `x-iw-router-token`. */
  fleetRouterToken: string;
  now(): number;
}

/** A backend's answer, or the reason it had none (the router turns it into a page). */
export class BackendError extends Error {
  constructor(
    readonly status: 426 | 413 | 502 | 503 | 504,
    message: string,
  ) {
    super(message);
    this.name = "BackendError";
  }
}

export function isUpgrade(request: Request): boolean {
  return (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
}

/** A 101 (or a response carrying a WebSocket) passes through untouched. */
export function isSwitchingProtocols(response: Response): boolean {
  return response.status === 101 || (response as { webSocket?: unknown }).webSocket != null;
}
