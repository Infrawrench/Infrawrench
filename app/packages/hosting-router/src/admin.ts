// The control plane's API (COMMON.md "Protocol: control plane to router"),
// served only on `ADMIN_HOSTNAME` and only with `Authorization: Bearer
// <ADMIN_TOKEN>` (compared in constant time, `auth.ts`). A user host never
// reaches this module: `index.ts` decides by hostname before anything else.
//
// | Method and path                                  | Answer                    |
// |--------------------------------------------------|---------------------------|
// | PUT    /__iw/admin/bundles/:environmentId        | 204 (bundle JSON body)    |
// | GET    /__iw/admin/bundles/:environmentId        | 200 bundle, or 404        |
// | DELETE /__iw/admin/bundles/:environmentId        | 204                       |
// | PUT    /__iw/admin/credentials/:credentialKey    | 204 (DeployRouterCredentials body) |
// | DELETE /__iw/admin/credentials/:credentialKey    | 204                       |
// | POST   /__iw/admin/assets/missing                | { missing: string[] }     |
// | PUT    /__iw/admin/assets/<key...>               | 204 (the file's bytes)    |
// | DELETE /__iw/admin/assets?prefix=<prefix>        | 204                       |

import type { HostingRouterBundle } from "@infrawrench/client-core";
import { authorised } from "./auth";
import type { AssetBucket } from "./bindings";
import {
  credentialsProblem,
  sealCredentials,
  type CredentialVault,
  type SecretKey,
} from "./credentials";
import { json } from "./pages";
import {
  CREDENTIAL_KEY,
  ID,
  MAX_BUNDLE_BYTES,
  bundleProblem,
  validAssetKey,
  validDeletePrefix,
} from "./validate";

export const ADMIN_PREFIX = "/__iw/admin/";
/** Keys `POST /assets/missing` takes at once. */
export const MAX_MISSING_KEYS = 1000;
/** R2 `head` calls in flight at once for `/assets/missing`. */
const HEAD_CONCURRENCY = 50;

/** Where bundles live (the environments' Durable Objects). */
export interface BundleStore {
  get(environmentId: string): Promise<HostingRouterBundle | null>;
  put(environmentId: string, bundle: HostingRouterBundle): Promise<void>;
  delete(environmentId: string): Promise<boolean>;
}

export interface AdminDeps {
  token: string;
  bundles: BundleStore;
  vault: CredentialVault;
  credentialsKey: SecretKey | null;
  assets: AssetBucket;
  /** Drop this isolate's cached copy after a write here. */
  invalidate(environmentId: string): void;
  forgetCredentials(credentialKey: string): void;
}

function problem(status: number, error: string): Response {
  return json(status, { error });
}

async function readLimited(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).length > max ? null : text;
}

function decodeKey(raw: string): string | null {
  try {
    return raw.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
}

export async function handleAdmin(request: Request, deps: AdminDeps): Promise<Response> {
  if (!(await authorised(request, deps.token))) {
    const res = problem(401, "unauthorized");
    res.headers.set("www-authenticate", 'Bearer realm="infrawrench-hosting-router"');
    return res;
  }
  const url = new URL(request.url);
  if (!url.pathname.startsWith(ADMIN_PREFIX)) return problem(404, "not found");
  const rest = url.pathname.slice(ADMIN_PREFIX.length);
  const method = request.method.toUpperCase();

  const bundleMatch = /^bundles\/([^/]+)$/.exec(rest);
  if (bundleMatch) {
    const environmentId = decodeURIComponent(bundleMatch[1] ?? "");
    if (!ID.test(environmentId)) return problem(400, "the environment id is not an id");
    return bundles(method, request, environmentId, deps);
  }
  const credentialMatch = /^credentials\/([^/]+)$/.exec(rest);
  if (credentialMatch) {
    const credentialKey = decodeURIComponent(credentialMatch[1] ?? "");
    if (!CREDENTIAL_KEY.test(credentialKey)) return problem(400, "the credential key is malformed");
    return credentials(method, request, credentialKey, deps);
  }
  if (rest === "assets/missing") {
    if (method !== "POST") return problem(405, "use POST");
    return missingAssets(request, deps);
  }
  if (rest === "assets") {
    if (method !== "DELETE") return problem(405, "use DELETE");
    return deleteAssets(url, deps);
  }
  if (rest.startsWith("assets/")) {
    if (method !== "PUT") return problem(405, "use PUT");
    return putAsset(request, rest.slice("assets/".length), deps);
  }
  return problem(404, "not found");
}

async function bundles(
  method: string,
  request: Request,
  environmentId: string,
  deps: AdminDeps,
): Promise<Response> {
  switch (method) {
    case "GET": {
      const bundle = await deps.bundles.get(environmentId);
      return bundle ? json(200, bundle) : problem(404, "no bundle for this environment");
    }
    case "DELETE":
      await deps.bundles.delete(environmentId);
      deps.invalidate(environmentId);
      return new Response(null, { status: 204 });
    case "PUT": {
      const text = await readLimited(request, MAX_BUNDLE_BYTES);
      if (text === null) return problem(413, `a bundle is at most ${MAX_BUNDLE_BYTES} bytes`);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return problem(400, "the body is not JSON");
      }
      const why = bundleProblem(body, environmentId);
      if (why !== null) return problem(400, why);
      await deps.bundles.put(environmentId, body as HostingRouterBundle);
      deps.invalidate(environmentId);
      return new Response(null, { status: 204 });
    }
    default:
      return problem(405, "use GET, PUT or DELETE");
  }
}

async function credentials(
  method: string,
  request: Request,
  credentialKey: string,
  deps: AdminDeps,
): Promise<Response> {
  if (method === "DELETE") {
    await deps.vault.delete(credentialKey);
    deps.forgetCredentials(credentialKey);
    return new Response(null, { status: 204 });
  }
  if (method !== "PUT") return problem(405, "use PUT or DELETE");
  if (deps.credentialsKey === null) {
    return problem(503, "CREDENTIALS_KEY is not set on the router; nothing can be stored");
  }
  const text = await readLimited(request, 16_384);
  if (text === null) return problem(413, "credentials are at most 16 KiB");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return problem(400, "the body is not JSON");
  }
  const why = credentialsProblem(body);
  if (why !== null) return problem(400, why);
  const v = body as Record<string, unknown>;
  const sealed = await sealCredentials(deps.credentialsKey, credentialKey, {
    accessKeyId: v.accessKeyId as string,
    secretAccessKey: v.secretAccessKey as string,
    sessionToken: (v.sessionToken as string | null) ?? null,
    expiresAt: v.expiresAt as string,
  });
  await deps.vault.put(credentialKey, sealed);
  deps.forgetCredentials(credentialKey);
  return new Response(null, { status: 204 });
}

async function missingAssets(request: Request, deps: AdminDeps): Promise<Response> {
  const text = await readLimited(request, 2_000_000);
  if (text === null) return problem(413, "the body is too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return problem(400, "the body is not JSON");
  }
  const keys = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) {
    return problem(400, "keys must be a list of strings");
  }
  if (keys.length > MAX_MISSING_KEYS) return problem(400, `at most ${MAX_MISSING_KEYS} keys`);
  const bad = keys.find((k) => !validAssetKey(k));
  if (bad !== undefined) return problem(400, `not an asset key: ${bad.slice(0, 200)}`);
  const unique = [...new Set(keys)];
  const missing: string[] = [];
  for (let i = 0; i < unique.length; i += HEAD_CONCURRENCY) {
    const chunk = unique.slice(i, i + HEAD_CONCURRENCY);
    const heads = await Promise.all(chunk.map((k) => deps.assets.head(k)));
    chunk.forEach((k, j) => {
      if (heads[j] === null) missing.push(k);
    });
  }
  return json(200, { missing });
}

async function putAsset(request: Request, rawKey: string, deps: AdminDeps): Promise<Response> {
  const key = decodeKey(rawKey);
  if (key === null || !validAssetKey(key)) return problem(400, "not an asset key");
  if (!request.headers.has("content-length")) {
    // R2 needs the length of a streamed body up front.
    return problem(411, "content-length is required");
  }
  const contentType = request.headers.get("content-type") ?? undefined;
  await deps.assets.put(key, request.body, contentType ? { httpMetadata: { contentType } } : {});
  return new Response(null, { status: 204 });
}

async function deleteAssets(url: URL, deps: AdminDeps): Promise<Response> {
  const prefix = url.searchParams.get("prefix") ?? "";
  if (!validDeletePrefix(prefix)) {
    return problem(400, "prefix must be p/<projectId>/ or longer");
  }
  let cursor: string | undefined;
  do {
    const page = await deps.assets.list(
      cursor === undefined ? { prefix, limit: 1000 } : { prefix, cursor, limit: 1000 },
    );
    if (page.objects.length > 0) await deps.assets.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return new Response(null, { status: 204 });
}
