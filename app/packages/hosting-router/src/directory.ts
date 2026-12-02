// Host to bundle, with a per-isolate cache in front of the Durable Objects.
//
// - A host's environment is cached 60 s (10 s when the host is unknown).
// - A bundle is used as is for 3 s, then revalidated with one cheap call
//   that answers `same` (by `publishedAt`), `gone` or the new bundle.
//
// So a flip reaches every isolate within about 3 s of the admin write, and
// a host dropped from a bundle stops serving within the same 3 s (the
// bundle's own host list is checked on every request), while a host added
// to an environment can take up to 10 s to stop answering 404 where an
// isolate cached it as unknown.

import type { HostingRouterBundle } from "@infrawrench/client-core";
import type { BundleRead } from "./state";
import { normaliseHostname } from "./validate";

export const HOST_TTL_MS = 60_000;
export const HOST_NEGATIVE_TTL_MS = 10_000;
export const BUNDLE_FRESH_MS = 3_000;
/** Entries an isolate keeps per map before it drops the oldest. */
const MAX_ENTRIES = 5_000;

/** What the cache asks of the Durable Objects. */
export interface DirectoryBackend {
  lookupHost(host: string): Promise<string | null>;
  readBundle(environmentId: string, knownPublishedAt: number | null): Promise<BundleRead>;
}

interface HostEntry {
  environmentId: string | null;
  until: number;
}

interface BundleEntry {
  bundle: HostingRouterBundle;
  checkedAt: number;
}

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

export class Directory {
  private readonly hosts = new Map<string, HostEntry>();
  private readonly bundles = new Map<string, BundleEntry>();
  private readonly inflight = new Map<string, Promise<HostingRouterBundle | null>>();

  constructor(
    private readonly backend: DirectoryBackend,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The bundle serving `host`, or null (an unknown host, or one its environment no longer lists). */
  async resolve(rawHost: string): Promise<HostingRouterBundle | null> {
    const host = normaliseHostname(rawHost);
    const environmentId = await this.environmentFor(host);
    if (environmentId === null) return null;
    const bundle = await this.bundle(environmentId);
    if (bundle === null) return null;
    if (!bundle.hosts.some((h) => normaliseHostname(h) === host)) {
      // The host moved or was dropped; look it up again next time.
      this.hosts.delete(host);
      return null;
    }
    return bundle;
  }

  /** Forget an environment in this isolate (after an admin write here). */
  invalidate(environmentId: string): void {
    this.bundles.delete(environmentId);
    for (const [host, entry] of this.hosts) {
      if (entry.environmentId === environmentId || entry.environmentId === null) {
        this.hosts.delete(host);
      }
    }
  }

  private async environmentFor(host: string): Promise<string | null> {
    const cached = this.hosts.get(host);
    const now = this.now();
    if (cached && cached.until > now) return cached.environmentId;
    const environmentId = await this.backend.lookupHost(host);
    remember(this.hosts, host, {
      environmentId,
      until: now + (environmentId === null ? HOST_NEGATIVE_TTL_MS : HOST_TTL_MS),
    });
    return environmentId;
  }

  private bundle(environmentId: string): Promise<HostingRouterBundle | null> {
    const cached = this.bundles.get(environmentId);
    if (cached && this.now() - cached.checkedAt < BUNDLE_FRESH_MS) {
      return Promise.resolve(cached.bundle);
    }
    // One revalidation per environment at a time in an isolate.
    const pending = this.inflight.get(environmentId);
    if (pending) return pending;
    const work = this.revalidate(environmentId, cached).finally(() => {
      this.inflight.delete(environmentId);
    });
    this.inflight.set(environmentId, work);
    return work;
  }

  private async revalidate(
    environmentId: string,
    cached: BundleEntry | undefined,
  ): Promise<HostingRouterBundle | null> {
    let read: BundleRead;
    try {
      read = await this.backend.readBundle(environmentId, cached?.bundle.publishedAt ?? null);
    } catch (e) {
      // A Durable Object that does not answer must not take a site down:
      // keep serving what this isolate last saw.
      if (cached) return cached.bundle;
      throw e;
    }
    const now = this.now();
    if (read.status === "gone") {
      this.bundles.delete(environmentId);
      return null;
    }
    const bundle = read.status === "same" && cached ? cached.bundle : null;
    const fresh = read.status === "bundle" ? read.bundle : bundle;
    if (fresh === null) {
      // `same` without a copy cannot happen (no copy sends `null`); read again.
      const again = await this.backend.readBundle(environmentId, null);
      if (again.status !== "bundle") return null;
      remember(this.bundles, environmentId, { bundle: again.bundle, checkedAt: now });
      return again.bundle;
    }
    remember(this.bundles, environmentId, { bundle: fresh, checkedAt: now });
    return fresh;
  }
}
