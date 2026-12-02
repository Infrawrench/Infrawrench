// What the Durable Objects hold, written against a synchronous key-value
// store (the SQLite backend's `ctx.storage.kv`) so tests run it on a Map.
// `durable.ts` is the thin shell that is Cloudflare about it.
//
// - `EnvironmentState`: one per environment id. Holds the bundle and the
//   hosts it last pointed at, and moves host claims when hosts change.
// - `HostState`: one per hostname. Holds which environment owns it.
// - `CredentialState`: one per credential key. Holds a sealed value (the
//   router seals it before it gets here, so the object never sees plaintext).

import type { HostingRouterBundle } from "@infrawrench/client-core";
import { bundleHosts } from "./validate";

/** The SQLite-backed Durable Object's synchronous KV API (`ctx.storage.kv`). */
export interface SyncKv {
  get<T = unknown>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
}

/** What `EnvironmentState` asks of the per-host objects. */
export interface HostClaims {
  claim(host: string, environmentId: string): Promise<void>;
  /** Clears the host only while it still names `environmentId`. */
  release(host: string, environmentId: string): Promise<void>;
}

/** An isolate's check: unchanged since `publishedAt`, gone, or a new bundle. */
export type BundleRead =
  { status: "same" } | { status: "gone" } | { status: "bundle"; bundle: HostingRouterBundle };

const BUNDLE = "bundle";
const HOSTS = "hosts";

export class EnvironmentState {
  constructor(
    private readonly kv: SyncKv,
    private readonly claims: HostClaims,
  ) {}

  get(): HostingRouterBundle | null {
    return this.kv.get<HostingRouterBundle>(BUNDLE) ?? null;
  }

  /** `same` when the caller's copy (by `publishedAt`) is current. */
  read(knownPublishedAt: number | null): BundleRead {
    const bundle = this.get();
    if (bundle === null) return { status: "gone" };
    if (knownPublishedAt !== null && bundle.publishedAt === knownPublishedAt) {
      return { status: "same" };
    }
    return { status: "bundle", bundle };
  }

  /**
   * Replaces the bundle and points its hosts here. Hosts the last bundle had
   * and this one does not are released (only while they still name this
   * environment, so a host moved to another environment stays there).
   */
  async put(bundle: HostingRouterBundle): Promise<{ added: string[]; removed: string[] }> {
    const before = new Set(this.kv.get<string[]>(HOSTS) ?? []);
    const after = bundleHosts(bundle);
    this.kv.put(BUNDLE, bundle);
    this.kv.put(HOSTS, after);
    const added = after.filter((h) => !before.has(h));
    const removed = [...before].filter((h) => !after.includes(h));
    // Every host is (re)claimed, not only new ones: a claim that failed last
    // time, or a host another environment held, comes back on the next publish.
    await Promise.all([
      ...after.map((h) => this.claims.claim(h, bundle.environmentId)),
      ...removed.map((h) => this.claims.release(h, bundle.environmentId)),
    ]);
    return { added, removed };
  }

  /** The environment stops serving: its hosts are released and the bundle dropped. */
  async remove(environmentId: string): Promise<boolean> {
    const hosts = this.kv.get<string[]>(HOSTS) ?? [];
    const had = this.kv.get(BUNDLE) !== undefined;
    this.kv.delete(BUNDLE);
    this.kv.delete(HOSTS);
    await Promise.all(hosts.map((h) => this.claims.release(h, environmentId)));
    return had;
  }
}

const OWNER = "environment";

export class HostState {
  constructor(private readonly kv: SyncKv) {}

  lookup(): string | null {
    return this.kv.get<string>(OWNER) ?? null;
  }

  claim(environmentId: string): void {
    this.kv.put(OWNER, environmentId);
  }

  release(environmentId: string): void {
    if (this.kv.get<string>(OWNER) === environmentId) this.kv.delete(OWNER);
  }
}

const SEALED = "sealed";

export class CredentialState {
  constructor(private readonly kv: SyncKv) {}

  get(): string | null {
    return this.kv.get<string>(SEALED) ?? null;
  }

  put(sealed: string): void {
    this.kv.put(SEALED, sealed);
  }

  delete(): void {
    this.kv.delete(SEALED);
  }
}

/** A Map as a `SyncKv`, for tests and local fakes. */
export class MemoryKv implements SyncKv {
  readonly map = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    return this.map.get(key) as T | undefined;
  }
  put<T>(key: string, value: T): void {
    // Durable Object storage holds a structured clone, never the caller's object.
    this.map.set(key, structuredClone(value));
  }
  delete(key: string): boolean {
    return this.map.delete(key);
  }
}
