// Fakes for the router's tests: bundles, an in-memory R2 bucket, a dispatch
// namespace, a fetch and an Analytics Engine dataset. Nothing here touches
// the network.

import type {
  HostingBackend,
  HostingCompiledRoute,
  HostingCompiledTarget,
  HostingRouteTable,
  HostingRouterBundle,
} from "@infrawrench/client-core";
import type { BackendDeps } from "../backends";
import type {
  AssetBucket,
  AssetObject,
  AssetObjectBody,
  Dispatcher,
  UsageDataset,
} from "../bindings";
import type { ProxyDeps } from "../proxy";
import { RequestLogSampler } from "../usage";

export const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
export const ENV = "env1";
export const PROJECT = "proj1";
export const ORG = "org1";
export const HOST = "app.example.com";

export function target(
  backend: HostingBackend,
  extra: Partial<HostingCompiledTarget> = {},
): HostingCompiledTarget {
  return { backend, weight: 100, placementKey: "infrawrench", serviceName: "web", ...extra };
}

export function route(
  id: string,
  path: string,
  targets: HostingCompiledTarget[],
  extra: Partial<HostingCompiledRoute> = {},
): HostingCompiledRoute {
  return { id, host: null, path, methods: null, targets, fallback: null, limits: null, ...extra };
}

export function table(releaseId: string, routes: HostingCompiledRoute[]): HostingRouteTable {
  return { version: 1, environmentId: ENV, releaseId, routes };
}

/** Releases r1 (current) and r0 (retained an hour more), each a Worker script on `/*`. */
export function bundle(overrides: Partial<HostingRouterBundle> = {}): HostingRouterBundle {
  return {
    version: 1,
    environmentId: ENV,
    projectId: PROJECT,
    organizationId: ORG,
    workerLimits: { cpuMs: 50, subrequests: 25 },
    hosts: [HOST],
    currentReleaseId: "r1",
    tables: [
      table("r1", [route("all", "/*", [target({ kind: "worker", script: "s-r1" })])]),
      table("r0", [route("all", "/*", [target({ kind: "worker", script: "s-r0" })])]),
    ],
    retainedUntil: { r0: NOW + 3_600_000 },
    releaseWeights: {},
    skewWindowSeconds: 86_400,
    pinsRevokedBefore: null,
    publishedAt: 1,
    ...overrides,
  };
}

interface Stored {
  bytes: Uint8Array;
  contentType?: string;
  uploaded: Date;
}

/** An R2 bucket in memory, with `onlyIf` (If-None-Match, If-Match) and single ranges. */
export class MemoryBucket implements AssetBucket {
  readonly objects = new Map<string, Stored>();
  readonly gets: string[] = [];

  add(key: string, body: string, contentType?: string): this {
    this.objects.set(key, {
      bytes: new TextEncoder().encode(body),
      ...(contentType ? { contentType } : {}),
      uploaded: new Date(NOW),
    });
    return this;
  }

  private meta(key: string, o: Stored): AssetObject {
    return {
      key,
      size: o.bytes.length,
      httpEtag: `"etag-${key.length}-${o.bytes.length}"`,
      uploaded: o.uploaded,
      ...(o.contentType ? { httpMetadata: { contentType: o.contentType } } : {}),
    };
  }

  async head(key: string): Promise<AssetObject | null> {
    const o = this.objects.get(key);
    return o ? this.meta(key, o) : null;
  }

  async get(
    key: string,
    options?: { onlyIf?: Headers; range?: Headers },
  ): Promise<AssetObjectBody | AssetObject | null> {
    this.gets.push(key);
    const o = this.objects.get(key);
    if (!o) return null;
    const meta = this.meta(key, o);
    const inm = options?.onlyIf?.get("if-none-match");
    if (inm && (inm === meta.httpEtag || inm === "*")) return meta;
    const im = options?.onlyIf?.get("if-match");
    if (im && im !== meta.httpEtag) return meta;
    let bytes = o.bytes;
    const range = options?.range?.get("range");
    const m = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : o.bytes.length - 1;
      bytes = o.bytes.slice(start, end + 1);
      meta.range = { offset: start, length: bytes.length };
    }
    return { ...meta, body: new Response(bytes).body as ReadableStream<Uint8Array> };
  }

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | string | null,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown> {
    const bytes = new Uint8Array(await new Response(value).arrayBuffer());
    const contentType = options?.httpMetadata?.contentType;
    this.objects.set(key, {
      bytes,
      ...(contentType ? { contentType } : {}),
      uploaded: new Date(NOW),
    });
    return {};
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }

  async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(options?.prefix ?? "")).sort();
    const start = options?.cursor ? Number(options.cursor) : 0;
    const limit = options?.limit ?? 1000;
    const page = all.slice(start, start + limit);
    const truncated = start + limit < all.length;
    return {
      objects: page.map((key) => ({ key })),
      truncated,
      ...(truncated ? { cursor: String(start + limit) } : {}),
    };
  }
}

export interface DispatchCall {
  script: string;
  limits: unknown;
  outbound: unknown;
  request: Request;
}

/** A dispatch namespace holding `scripts`; each answers `worker:<script>` unless `answer` says otherwise. */
export function fakeDispatcher(
  scripts: string[],
  answer?: (script: string, request: Request) => Response | Promise<Response>,
): { dispatcher: Dispatcher; calls: DispatchCall[] } {
  const calls: DispatchCall[] = [];
  const dispatcher: Dispatcher = {
    get(name, _args, options) {
      return {
        async fetch(request: Request) {
          calls.push({
            script: name,
            limits: options?.limits,
            outbound: options?.outbound,
            request,
          });
          if (!scripts.includes(name)) throw new Error(`Worker not found: ${name}`);
          return answer ? answer(name, request) : new Response(`worker:${name}`);
        },
      };
    },
  };
  return { dispatcher, calls };
}

export interface FetchCall {
  url: string;
  init: RequestInit | undefined;
  request: Request;
}

/** A `fetch` that answers from `handler` and records every call. */
export function fakeFetch(handler: (request: Request) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push({ url: request.url, init, request });
    return handler(request);
  };
  return { fetch: f as typeof fetch, calls };
}

export type Point = { indexes?: (string | null)[]; blobs?: (string | null)[]; doubles?: number[] };

export function fakeDataset(): { dataset: UsageDataset; points: Point[] } {
  const points: Point[] = [];
  return { dataset: { writeDataPoint: (p) => points.push(p) }, points };
}

export function backendDeps(overrides: Partial<BackendDeps> = {}): BackendDeps {
  return {
    dispatcher: fakeDispatcher([]).dispatcher,
    assets: new MemoryBucket(),
    credentials: async () => null,
    fetch: fakeFetch(() => new Response("origin")).fetch,
    fleetRouterToken: "fleet-token-for-tests",
    now: () => NOW,
    ...overrides,
  };
}

/** Deps for `proxy` serving `b` on HOST. */
export function proxyDeps(
  b: HostingRouterBundle,
  overrides: Partial<ProxyDeps> = {},
): ProxyDeps & { points: Point[]; pending: Promise<unknown>[] } {
  const { dataset, points } = fakeDataset();
  const background: Promise<unknown>[] = [];
  let hex = 0;
  const deps: ProxyDeps = {
    ...backendDeps(),
    directory: { resolve: async (host) => (host === HOST ? b : null) },
    usage: dataset,
    sampler: new RequestLogSampler(),
    random: () => 0.5,
    randomHex: (bytes) => {
      hex++;
      return hex.toString(16).padStart(bytes * 2, "a");
    },
    background: (work) => background.push(work),
    fallbackTimeoutMs: 1_000,
    ...overrides,
  };
  return Object.assign(deps, { points, pending: background });
}

export function get(path: string, headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request(`https://${HOST}${path}`, { method, headers });
}
