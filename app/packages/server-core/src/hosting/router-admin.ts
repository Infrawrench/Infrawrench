/**
 * The router's admin API (`app/packages/hosting-router`), on
 * `HOSTING_ROUTER_URL` with `HOSTING_ROUTER_ADMIN_TOKEN`: bundles per
 * environment, short-lived credentials for `invoke` backends, and the asset
 * store. The protocol is the plan's ("Protocol: control plane to router").
 *
 * Asset keys: `p/<projectId>/r/<releaseId>/<path>` for every file of a
 * release, and `p/<projectId>/shared/<path>` for files whose names carry a
 * content hash, kept for the project's life. A prune deletes a release's
 * prefix only; the shared prefix goes with the project.
 */
import type { HostingRouterBundle } from "@infrawrench/client-core";
import type { DeployRouterCredentials } from "@infrawrench/plugin-base";
import { routerAdminConfig } from "./config.js";
import { HostingUpstreamError, upstream, upstreamJson, type Fetcher } from "./http.js";

const UPSTREAM = "The hosting router";

/** `missing` takes at most this many keys per call. */
export const MISSING_BATCH = 1000;

export interface RouterAdmin {
  putBundle(environmentId: string, bundle: HostingRouterBundle): Promise<void>;
  deleteBundle(environmentId: string): Promise<void>;
  putCredentials(key: string, credentials: DeployRouterCredentials): Promise<void>;
  deleteCredentials(key: string): Promise<void>;
  /** The keys of `keys` the store does not hold. */
  missingAssets(keys: readonly string[]): Promise<string[]>;
  putAsset(key: string, body: Uint8Array, contentType: string): Promise<void>;
  deleteAssetPrefix(prefix: string): Promise<void>;
}

/** Path segments of an asset key, each encoded, the slashes kept. */
const keyPath = (key: string): string => key.split("/").map(encodeURIComponent).join("/");

/** The admin client on the server's configuration. `fetcher` is for tests. */
export function routerAdmin(fetcher?: Fetcher): RouterAdmin {
  const call = (
    path: string,
    init: { method: string; body?: RequestInit["body"]; contentType?: string },
  ) => {
    const cfg = routerAdminConfig();
    return upstream({
      upstream: UPSTREAM,
      url: `${cfg.url}${path}`,
      token: cfg.token,
      method: init.method,
      ...(init.body !== undefined ? { body: init.body } : {}),
      ...(init.contentType ? { contentType: init.contentType } : {}),
      ...(fetcher ? { fetcher } : {}),
    });
  };
  const ignoreMissing = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      if (err instanceof HostingUpstreamError && err.status === 404) return;
      throw err;
    }
  };
  return {
    async putBundle(environmentId, bundle) {
      await call(`/__iw/admin/bundles/${encodeURIComponent(environmentId)}`, {
        method: "PUT",
        body: JSON.stringify(bundle),
        contentType: "application/json",
      });
    },
    deleteBundle: (environmentId) =>
      ignoreMissing(
        call(`/__iw/admin/bundles/${encodeURIComponent(environmentId)}`, { method: "DELETE" }),
      ),
    async putCredentials(key, credentials) {
      await call(`/__iw/admin/credentials/${encodeURIComponent(key)}`, {
        method: "PUT",
        body: JSON.stringify(credentials),
        contentType: "application/json",
      });
    },
    deleteCredentials: (key) =>
      ignoreMissing(
        call(`/__iw/admin/credentials/${encodeURIComponent(key)}`, { method: "DELETE" }),
      ),
    async missingAssets(keys) {
      const missing: string[] = [];
      for (let i = 0; i < keys.length; i += MISSING_BATCH) {
        const cfg = routerAdminConfig();
        const body = await upstreamJson<{ missing?: unknown }>({
          upstream: UPSTREAM,
          url: `${cfg.url}/__iw/admin/assets/missing`,
          token: cfg.token,
          method: "POST",
          body: JSON.stringify({ keys: keys.slice(i, i + MISSING_BATCH) }),
          contentType: "application/json",
          ...(fetcher ? { fetcher } : {}),
        });
        if (Array.isArray(body?.missing)) {
          for (const k of body.missing) if (typeof k === "string") missing.push(k);
        }
      }
      return missing;
    },
    async putAsset(key, body, contentType) {
      await call(`/__iw/admin/assets/${keyPath(key)}`, {
        method: "PUT",
        body: new Uint8Array(body).buffer,
        contentType,
      });
    },
    async deleteAssetPrefix(prefix) {
      if (!/^p\/[A-Za-z0-9_-]{1,64}\//.test(prefix)) {
        throw new Error(`hosting: refusing to delete assets under ${prefix}`);
      }
      await ignoreMissing(
        call(`/__iw/admin/assets?prefix=${encodeURIComponent(prefix)}`, { method: "DELETE" }),
      );
    },
  };
}

/** A release's own asset prefix. */
export const releaseAssetPrefix = (projectId: string, releaseId: string): string =>
  `p/${projectId}/r/${releaseId}/`;

/** The project's shared prefix, for content-hashed files. */
export const sharedAssetPrefix = (projectId: string): string => `p/${projectId}/shared/`;

/** Everything the project stored, for its teardown. */
export const projectAssetPrefix = (projectId: string): string => `p/${projectId}/`;

/**
 * Whether a file's name carries a content hash, so it can be shared across
 * releases: a run of at least 8 hex or base64url characters with a digit,
 * between `.`/`-`/`_` and the extension (`index-3f9a2c1b.js`,
 * `chunk.B7xK2mQp.css`), or a file under a build tool's immutable
 * directory (`_next/static/`, `_astro/`, `_app/immutable/`).
 */
export function contentHashed(path: string): boolean {
  if (/(^|\/)(_next\/static|_astro|_app\/immutable)\//.test(path)) return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const m = /[.\-_]([A-Za-z0-9_-]{8,})\.[A-Za-z0-9]+$/.exec(name);
  return m !== null && /\d/.test(m[1]!) && /[a-zA-Z]/.test(m[1]!);
}
