// The parts of Cloudflare's bindings the router uses, as small interfaces so
// tests drive every module with fakes and nothing here needs the runtime's
// own types. `index.ts` casts the real bindings to these (they are
// structurally the same, the casts only reconcile Cloudflare's Request and
// Response types with the global ones, as ci-proxy does).

/** The dispatch namespace binding (Workers for Platforms). */
export interface Dispatcher {
  /**
   * https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/dynamic-dispatch/
   * https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/custom-limits/
   * Throws `Worker not found` when the script is not in the namespace.
   */
  get(
    name: string,
    args?: Record<string, unknown>,
    options?: {
      limits?: { cpuMs?: number; subRequests?: number };
      outbound?: Record<string, unknown>;
    },
  ): { fetch(request: Request): Promise<Response> };
}

/** R2 object metadata, as `head` and a failed conditional `get` return it. */
export interface AssetObject {
  key: string;
  size: number;
  httpEtag: string;
  uploaded: Date;
  httpMetadata?: { contentType?: string; cacheControl?: string };
  /** Present on a ranged `get`. */
  range?: { offset?: number; length?: number; suffix?: number };
}

export interface AssetObjectBody extends AssetObject {
  body: ReadableStream<Uint8Array>;
}

/** The R2 bucket binding (`ASSETS`). https://developers.cloudflare.com/r2/api/workers/workers-api-reference/ */
export interface AssetBucket {
  head(key: string): Promise<AssetObject | null>;
  /** With `onlyIf`, a failed precondition answers the object without `body`. */
  get(
    key: string,
    options?: { onlyIf?: Headers; range?: Headers },
  ): Promise<AssetObjectBody | AssetObject | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | string | null,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}

/** A Workers Analytics Engine dataset. https://developers.cloudflare.com/analytics/analytics-engine/ */
export interface UsageDataset {
  writeDataPoint(point: {
    indexes?: (string | null)[];
    blobs?: (string | null)[];
    doubles?: number[];
  }): void;
}

/** The Workers Rate Limiting binding. https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ */
export interface RateLimiter {
  limit(options: { key: string; delta?: number }): Promise<{ success: boolean }>;
}

/** Keeps work going after the response is sent (`ctx.waitUntil`). */
export type Background = (work: Promise<unknown>) => void;
