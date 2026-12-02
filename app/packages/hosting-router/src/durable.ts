// The Durable Objects, thin shells over `state.ts` (which tests run on a
// Map). All three use the SQLite storage backend's synchronous KV API.
// https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#synchronous-kv-api
// Their methods are called over RPC from the router's isolates.
// https://developers.cloudflare.com/durable-objects/best-practices/create-durable-object-stubs-and-send-requests/
//
// - `EnvironmentRouter` (`idFromName(environmentId)`): the bundle.
// - `HostDirectory` (`idFromName(hostname)`): which environment a host is.
//   One object per host rather than one directory for everything, so no
//   single object sits on every request's cold path.
// - `CredentialStore` (`idFromName(credentialKey)`): one sealed credential.

import type { HostingRouterBundle } from "@infrawrench/client-core";
import type { DurableObjectState } from "@cloudflare/workers-types/index";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import {
  CredentialState,
  EnvironmentState,
  HostState,
  type BundleRead,
  type HostClaims,
  type SyncKv,
} from "./state";

/** What a router isolate calls on each kind of object. */
export interface EnvironmentRpc {
  read(knownPublishedAt: number | null): Promise<BundleRead>;
  get(): Promise<HostingRouterBundle | null>;
  put(bundle: HostingRouterBundle): Promise<{ added: string[]; removed: string[] }>;
  remove(environmentId: string): Promise<boolean>;
}
export interface HostRpc {
  lookup(): Promise<string | null>;
  claim(environmentId: string): Promise<void>;
  release(environmentId: string): Promise<void>;
}
export interface CredentialRpc {
  get(): Promise<string | null>;
  put(sealed: string): Promise<void>;
  delete(): Promise<void>;
}

/** A Durable Object namespace by name, typed to the object's RPC methods. */
export function stub<T>(namespace: unknown, name: string): T {
  const ns = namespace as { idFromName(name: string): unknown; get(id: unknown): T };
  return ns.get(ns.idFromName(name));
}

function kv(ctx: DurableObjectState): SyncKv {
  return (ctx.storage as unknown as { kv: SyncKv }).kv;
}

function hostClaims(env: Env): HostClaims {
  return {
    claim: (host, environmentId) => stub<HostRpc>(env.HOSTS, host).claim(environmentId),
    release: (host, environmentId) => stub<HostRpc>(env.HOSTS, host).release(environmentId),
  };
}

export class EnvironmentRouter extends DurableObject<Env> {
  private readonly state: EnvironmentState;
  private readonly ctxRef: DurableObjectState;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctxRef = ctx;
    this.state = new EnvironmentState(kv(ctx), hostClaims(env));
  }

  read(knownPublishedAt: number | null): BundleRead {
    return this.state.read(knownPublishedAt);
  }

  get(): HostingRouterBundle | null {
    return this.state.get();
  }

  /** Serialised, so two publishes never interleave their host claims. */
  put(bundle: HostingRouterBundle): Promise<{ added: string[]; removed: string[] }> {
    return this.ctxRef.blockConcurrencyWhile(() => this.state.put(bundle));
  }

  remove(environmentId: string): Promise<boolean> {
    return this.ctxRef.blockConcurrencyWhile(() => this.state.remove(environmentId));
  }
}

export class HostDirectory extends DurableObject<Env> {
  private readonly state: HostState;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.state = new HostState(kv(ctx));
  }

  lookup(): string | null {
    return this.state.lookup();
  }

  claim(environmentId: string): void {
    this.state.claim(environmentId);
  }

  release(environmentId: string): void {
    this.state.release(environmentId);
  }
}

export class CredentialStore extends DurableObject<Env> {
  private readonly state: CredentialState;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.state = new CredentialState(kv(ctx));
  }

  get(): string | null {
    return this.state.get();
  }

  put(sealed: string): void {
    this.state.put(sealed);
  }

  delete(): void {
    this.state.delete();
  }
}
