/**
 * Skew protection across Cloudflare Workers and AWS Lambda SnapStart.
 *
 * When a new deployment ships while a browser still has an older tab open,
 * lazy-loaded JS chunks, server actions, and API calls from that tab must hit
 * the exact immutable deployment version the page was served from.
 *
 * Mechanism:
 * 1. Top-level HTML navigations always route to the active (latest) deployment
 *    and receive `Set-Cookie: __ombud_dpl=<activeShortId>` plus
 *    `X-Ombud-Deployment-Id: <activeShortId>`.
 * 2. Subresource, fetch/XHR, RPC, and API requests carrying a valid, retained
 *    deployment id (via header `X-Ombud-Deployment-Id` / `X-Deployment-Id`,
 *    query `?__dpl=`, or cookie `__ombud_dpl`) are pinned to BOTH:
 *    - that deployment's immutable Cloudflare Worker script (`<slug>--<shortId>`)
 *    - that deployment's immutable AWS Lambda SnapStart alias (`d-<shortId>`)
 * 3. Versions older than `maxAgeSeconds` or outside the newest `retainedVersions`
 *    are selected for pruning so stale Worker scripts and Lambda aliases/versions
 *    are cleaned up automatically.
 */
import { hostingBranchSlug } from "@infrawrench/client-core";
import type { DeploySkewProtectionConfig } from "./config";

export const SKEW_QUERY_PARAM = "__dpl";
export const SKEW_ALT_HEADER = "x-deployment-id";

export interface SkewDeploymentVersion {
  readonly id: string;
  readonly shortId: string;
  readonly cfWorkerScript: string | null;
  readonly awsLambdaVersion: string | null;
  readonly awsLambdaAlias: string | null;
  readonly awsLambdaUrl: string | null;
  readonly nativeRoutes: readonly string[];
  readonly createdAtMs: number;
  readonly skewExpiresAtMs: number | null;
}

export interface SkewResolution {
  /** Which deployment should serve this request. */
  readonly target: SkewDeploymentVersion;
  /** Whether the request was pinned to a historical deployment via skew protection. */
  readonly pinned: boolean;
  /** Where the deployment pin came from, if any. */
  readonly source: "active" | "header" | "query" | "cookie";
  /** Whether the response should stamp/refresh the skew cookie for subsequent requests. */
  readonly stampCookie: boolean;
}

function shortStableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(6, "0").slice(0, 6);
}

/** Deterministic Cloudflare Dispatch Namespace script name for an immutable deployment. */
export function workerScriptForDeployment(projectSlug: string, shortId: string): string {
  const clean =
    shortId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 12) || "0";
  return `${projectSlug}--d-${clean}`;
}

/**
 * Deterministic Cloudflare Worker script name for a stateful environment
 * (e.g. Workers that define Durable Objects).
 *
 * Keeps a stable script name per environment so Durable Object namespaces and
 * their SQLite/KV state persist across deployments, while isolating preview
 * branches so each branch gets its own Durable Object state and tears down
 * cleanly when the branch is deleted.
 */
export function workerScriptForStatefulEnvironment(params: {
  readonly projectSlug: string;
  readonly branchName: string;
  readonly isProduction: boolean;
}): string {
  const slug = params.projectSlug.toLowerCase();
  if (params.isProduction) {
    return slug;
  }
  const bSlug = hostingBranchSlug(params.branchName);
  const combined = `${slug}--b-${bSlug}`;
  if (combined.length <= 63) {
    return combined;
  }
  const hash = shortStableHash(`${params.branchName}:${slug}`);
  const maxBranch = Math.max(4, 63 - slug.length - 4 - 7);
  const trimmed = bSlug.slice(0, maxBranch).replace(/-+$/g, "") || "br";
  return `${slug}--b-${trimmed}-${hash}`;
}

/** Deterministic AWS Lambda SnapStart alias name for an immutable deployment. */
export function lambdaAliasForDeployment(shortId: string): string {
  const clean =
    shortId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 12) || "0";
  return `d-${clean}`;
}

/** True when a request is a top-level browser HTML document navigation. */
export function isNavigationRequest(request: Pick<Request, "method" | "headers">): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const fetchMode = request.headers.get("sec-fetch-mode")?.toLowerCase();
  const fetchDest = request.headers.get("sec-fetch-dest")?.toLowerCase();
  if (fetchMode === "navigate" || fetchDest === "document") return true;
  if (fetchMode && fetchMode !== "navigate") return false;
  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  return accept.includes("text/html") && !accept.includes("application/json");
}

/** Parse a single named cookie from a Cookie header without throwing on malformed input. */
export function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

/** Extract the requested deployment short ID and its source from a request. */
export function extractRequestedDeploymentId(
  request: Pick<Request, "url" | "headers">,
  config: Pick<DeploySkewProtectionConfig, "cookieName" | "headerName">,
): { readonly shortId: string; readonly source: "header" | "query" | "cookie" } | null {
  const headerVal = request.headers.get(config.headerName) ?? request.headers.get(SKEW_ALT_HEADER);
  if (headerVal && /^[a-z0-9]{4,24}$/i.test(headerVal.trim())) {
    return { shortId: headerVal.trim().toLowerCase(), source: "header" };
  }
  try {
    const url = new URL(request.url);
    const queryVal = url.searchParams.get(SKEW_QUERY_PARAM);
    if (queryVal && /^[a-z0-9]{4,24}$/i.test(queryVal.trim())) {
      return { shortId: queryVal.trim().toLowerCase(), source: "query" };
    }
  } catch {
    // Ignore malformed URLs
  }
  const cookieVal = readCookie(request.headers.get("cookie"), config.cookieName);
  if (cookieVal && /^[a-z0-9]{4,24}$/i.test(cookieVal.trim())) {
    return { shortId: cookieVal.trim().toLowerCase(), source: "cookie" };
  }
  return null;
}

/**
 * Resolve which deployment version should serve an incoming request.
 *
 * - Explicit header or `?__dpl=` always pins (even on navigations, e.g. testing
 *   a specific version or server-action redirect).
 * - Cookie pins subresources, assets, and API/RPC calls, while fresh top-level
 *   HTML navigations advance to `active` and refresh the cookie.
 * - Expired or unknown pins safely fall back to `active`.
 */
export function resolveSkewTarget(params: {
  readonly request: Pick<Request, "method" | "url" | "headers">;
  readonly active: SkewDeploymentVersion;
  readonly retained: ReadonlyArray<SkewDeploymentVersion>;
  readonly config: DeploySkewProtectionConfig;
  readonly nowMs?: number;
}): SkewResolution {
  const { request, active, retained, config } = params;
  const nowMs = params.nowMs ?? Date.now();
  const isNav = isNavigationRequest(request);

  if (!config.enabled) {
    return { target: active, pinned: false, source: "active", stampCookie: false };
  }

  const requested = extractRequestedDeploymentId(request, config);
  if (!requested) {
    return { target: active, pinned: false, source: "active", stampCookie: isNav };
  }

  // Fresh document navigations advance to the latest deployment unless an explicit
  // header or query parameter asked for a specific version.
  if (isNav && requested.source === "cookie") {
    return { target: active, pinned: false, source: "active", stampCookie: true };
  }

  if (requested.shortId === active.shortId.toLowerCase()) {
    return { target: active, pinned: false, source: requested.source, stampCookie: isNav };
  }

  const candidate = retained.find(
    (v) =>
      v.shortId.toLowerCase() === requested.shortId &&
      (v.skewExpiresAtMs === null || v.skewExpiresAtMs > nowMs),
  );
  if (candidate) {
    return { target: candidate, pinned: true, source: requested.source, stampCookie: false };
  }

  return { target: active, pinned: false, source: "active", stampCookie: isNav };
}

/** Build the `Set-Cookie` header value that stamps the active deployment ID on HTML responses. */
export function buildSkewCookieHeader(
  shortId: string,
  config: Pick<DeploySkewProtectionConfig, "cookieName" | "maxAgeSeconds">,
  secure = true,
): string {
  const parts = [
    `${config.cookieName}=${encodeURIComponent(shortId)}`,
    "Path=/",
    `Max-Age=${Math.max(60, Math.round(config.maxAgeSeconds))}`,
    "SameSite=Lax",
    "HttpOnly",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** True when a request pathname matches any configured native-module Lambda route pattern. */
export function matchesNativeRoute(pathname: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern === "*" || pattern === "/*") return true;
    if (pattern.endsWith("/*")) {
      const prefix = pattern.slice(0, -1); // keep trailing `/`
      if (pathname.startsWith(prefix) || pathname === prefix.slice(0, -1)) return true;
    } else if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1);
      if (pathname.startsWith(prefix)) return true;
    } else if (pathname === pattern) {
      return true;
    }
  }
  return false;
}

/**
 * Partition non-active historical deployments into those to retain for skew
 * protection and those safe to prune (expired or beyond `retainedVersions`).
 */
export function partitionSkewVersions<
  T extends {
    readonly id: string;
    readonly createdAtMs: number;
    readonly skewExpiresAtMs: number | null;
  },
>(
  versions: ReadonlyArray<T>,
  activeDeploymentId: string | null,
  maxRetainedVersions: number,
  nowMs: number = Date.now(),
): { readonly keep: readonly T[]; readonly prune: readonly T[] } {
  const sorted = [...versions].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const keep: T[] = [];
  const prune: T[] = [];

  for (const version of sorted) {
    if (version.id === activeDeploymentId) {
      keep.push(version);
      continue;
    }
    const expired = version.skewExpiresAtMs !== null && version.skewExpiresAtMs <= nowMs;
    if (!expired && keep.length < maxRetainedVersions) {
      keep.push(version);
    } else {
      prune.push(version);
    }
  }
  return { keep, prune };
}
