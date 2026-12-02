/**
 * The router's algorithm, pure so the Worker, the control plane and tests run
 * the same code: match a route, choose a release (pin, canary), choose a
 * weighted target, decide on fallback, and the cookie and trace helpers.
 *
 * The release cookie (`__iw_release`) holds `<releaseId>` or
 * `<releaseId>.<session>`: the release a browser is pinned to, and a random
 * per-browser session that keeps weighted target splits sticky (every
 * browser on one release would otherwise land on the same target). It is
 * `Secure; SameSite=Lax; Path=/` and deliberately not `HttpOnly`: a
 * framework's client code may read it to learn which release served the page
 * and reload when `x-iw-release-missing` says that release is gone. It is a
 * host-only cookie; another subdomain sends the header form, `x-iw-release`,
 * which takes the same value.
 */
import type { HostingCompiledRoute, HostingCompiledTarget, HostingRouterBundle } from "./types";
import { HOSTING_RELEASE_COOKIE } from "./types";

/** Specificity of an exact path, above any prefix. */
const EXACT_SPECIFICITY = 1_000_000;

/** Higher is more specific: exact paths beat prefixes, longer prefixes beat shorter. */
export function hostingPathSpecificity(path: string): number {
  if (path.endsWith("*")) return path.length - 1;
  return EXACT_SPECIFICITY + path.length;
}

/** Whether a route path (`/api/*`, `/exact`, `/*`) matches a request path. */
function pathMatches(pattern: string, path: string): boolean {
  if (!pattern.endsWith("*")) return pattern === path;
  const prefix = pattern.slice(0, -1);
  if (path.startsWith(prefix)) return true;
  // `/api/*` also answers `/api` itself.
  return prefix.endsWith("/") && prefix.length > 1 && path === prefix.slice(0, -1);
}

/** Lowercase, without a port or a trailing dot. */
function normaliseHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(0, end + 1) : h;
  }
  const colon = h.indexOf(":");
  if (colon >= 0) h = h.slice(0, colon);
  return h.endsWith(".") ? h.slice(0, -1) : h;
}

/** The most specific route for a request, host-specific routes first. */
export function matchHostingRoute(
  routes: readonly HostingCompiledRoute[],
  request: { host: string; path: string; method: string },
): HostingCompiledRoute | null {
  const host = normaliseHost(request.host);
  const method = request.method.toUpperCase();
  let best: HostingCompiledRoute | null = null;
  let bestRank: [number, number] = [-1, -1];
  for (const route of routes) {
    if (route.host !== null && normaliseHost(route.host) !== host) continue;
    if (!pathMatches(route.path, request.path)) continue;
    if (route.methods !== null && !route.methods.some((m) => m.toUpperCase() === method)) {
      continue;
    }
    const rank: [number, number] = [
      route.host !== null ? 1 : 0,
      hostingPathSpecificity(route.path),
    ];
    // Strictly greater, so the earlier of two equal routes (lower `order`) wins.
    if (rank[0] > bestRank[0] || (rank[0] === bestRank[0] && rank[1] > bestRank[1])) {
      best = route;
      bestRank = rank;
    }
  }
  return best;
}

export interface HostingReleaseChoice {
  releaseId: string;
  /** The request carried a pin that was honoured. */
  pinned: boolean;
  /** It carried a pin to a release no longer retained (fell through to current). */
  missing: boolean;
  /** Set (or refresh) the release cookie on a document response. */
  setCookie: boolean;
}

/** A pin (cookie or header value) split into its release and its session. */
export function parseHostingReleasePin(
  value: string | null,
): { releaseId: string; session: string | null } | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const dot = trimmed.indexOf(".");
  const releaseId = dot >= 0 ? trimmed.slice(0, dot) : trimmed;
  const session = dot >= 0 ? trimmed.slice(dot + 1) : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(releaseId)) return null;
  return { releaseId, session: /^[A-Za-z0-9_-]{1,64}$/.test(session) ? session : null };
}

function hasTable(bundle: HostingRouterBundle, releaseId: string): boolean {
  return bundle.tables.some((t) => t.releaseId === releaseId);
}

/**
 * Whether a pin to `releaseId` still works. The current release always does.
 * A canary release (weighted) does while it is weighted. A retained release
 * does while `retainedUntil` is in the future and its skew window began at or
 * after `pinsRevokedBefore`: the window begins when the release stops being
 * live (`retainedUntil - skewWindowSeconds`), so a security deploy that sets
 * `pinsRevokedBefore` ends every pin to a release that was already retained.
 */
function pinHonoured(bundle: HostingRouterBundle, releaseId: string, now: number): boolean {
  if (!hasTable(bundle, releaseId)) return false;
  if (releaseId === bundle.currentReleaseId) return true;
  const weight = bundle.releaseWeights[releaseId];
  if (weight !== undefined && weight > 0) return true;
  const until = bundle.retainedUntil[releaseId];
  if (until === undefined || !(until > now)) return false;
  if (bundle.pinsRevokedBefore !== null) {
    const windowStart = until - bundle.skewWindowSeconds * 1000;
    if (windowStart < bundle.pinsRevokedBefore) return false;
  }
  return true;
}

/**
 * The canary split: each weighted release with a table gets its weight; the
 * current release gets what is left of 100 unless it is weighted itself.
 * Weights over 100 in total are normalised.
 */
function canaryChoice(bundle: HostingRouterBundle, random: number): string {
  const entries: [string, number][] = [];
  let total = 0;
  for (const [releaseId, weight] of Object.entries(bundle.releaseWeights)) {
    if (!(weight > 0) || !Number.isFinite(weight) || !hasTable(bundle, releaseId)) continue;
    entries.push([releaseId, weight]);
    total += weight;
  }
  if (entries.length === 0) return bundle.currentReleaseId;
  if (!entries.some(([id]) => id === bundle.currentReleaseId) && total < 100) {
    entries.push([bundle.currentReleaseId, 100 - total]);
    total = 100;
  }
  const point = clamp01(random) * total;
  let acc = 0;
  for (const [releaseId, weight] of entries) {
    acc += weight;
    if (point < acc) return releaseId;
  }
  return entries[entries.length - 1]?.[0] ?? bundle.currentReleaseId;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return n >= 1 ? 1 - Number.EPSILON : n;
}

/**
 * Which release serves a request: a pin (cookie or header) to a retained
 * release inside its window and not revoked; otherwise a canary split by
 * `random` (0-1) over `releaseWeights`; otherwise the current release.
 *
 * The header wins over the cookie when both are present.
 */
export function chooseHostingRelease(
  bundle: HostingRouterBundle,
  request: { cookie: string | null; header: string | null; now: number; random: number },
): HostingReleaseChoice {
  const raw =
    request.header !== null && request.header.trim() !== "" ? request.header : request.cookie;
  const pin = parseHostingReleasePin(raw);
  if (pin !== null && pinHonoured(bundle, pin.releaseId, request.now)) {
    return { releaseId: pin.releaseId, pinned: true, missing: false, setCookie: false };
  }
  const releaseId = canaryChoice(bundle, request.random);
  return {
    releaseId,
    pinned: false,
    missing: raw !== null && raw.trim() !== "",
    setCookie: true,
  };
}

/** A weighted target for a request; `sticky` (0-1) keeps one session on one target. */
export function chooseHostingTarget(
  route: HostingCompiledRoute,
  sticky: number,
): HostingCompiledTarget | null {
  const weighted = route.targets.filter((t) => t.weight > 0 && Number.isFinite(t.weight));
  if (weighted.length === 0) return route.targets[0] ?? null;
  const total = weighted.reduce((sum, t) => sum + t.weight, 0);
  const point = clamp01(sticky) * total;
  let acc = 0;
  for (const target of weighted) {
    acc += target.weight;
    if (point < acc) return target;
  }
  return weighted[weighted.length - 1] ?? null;
}

/** Fallback only for safe methods (GET, HEAD, OPTIONS). */
export function hostingFallbackAllowed(method: string): boolean {
  const m = method.toUpperCase();
  return m === "GET" || m === "HEAD" || m === "OPTIONS";
}

/** Should the response to this request set the release cookie (a document navigation)? */
export function hostingIsDocumentRequest(request: {
  method: string;
  accept: string | null;
  secFetchDest: string | null;
}): boolean {
  const m = request.method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") return false;
  if (request.secFetchDest !== null && request.secFetchDest !== "") {
    const dest = request.secFetchDest.toLowerCase();
    return dest === "document" || dest === "iframe" || dest === "frame";
  }
  return request.accept !== null && request.accept.toLowerCase().includes("text/html");
}

/** The `__iw_release` value from a Cookie header. */
export function readHostingReleaseCookie(cookieHeader: string | null): string | null {
  if (cookieHeader === null) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== HOSTING_RELEASE_COOKIE) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    return value === "" ? null : value;
  }
  return null;
}

/**
 * A Set-Cookie value pinning `releaseId` for `maxAgeSeconds`. `session`, when
 * given, rides along (`<releaseId>.<session>`) so target splits stay sticky.
 */
export function hostingReleaseSetCookie(
  releaseId: string,
  maxAgeSeconds: number,
  session?: string | null,
): string {
  const value = session ? `${releaseId}.${session}` : releaseId;
  const maxAge = Math.max(0, Math.floor(maxAgeSeconds));
  return `${HOSTING_RELEASE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;

function allZero(hex: string): boolean {
  return /^0+$/.test(hex);
}

/** `randomHex(bytes)`, never all zeros (an invalid id under W3C Trace Context). */
function nonZeroHex(randomHex: (bytes: number) => string, bytes: number): string {
  const hex = randomHex(bytes)
    .toLowerCase()
    .padStart(bytes * 2, "0")
    .slice(-bytes * 2);
  return allZero(hex) ? `${hex.slice(0, -1)}1` : hex;
}

/**
 * A W3C `traceparent`, continuing `parent`'s trace when it is valid.
 * https://www.w3.org/TR/trace-context/#traceparent-header
 *
 * Valid means: lowercase hex, version not `ff`, a trace id and a parent id
 * that are not all zeros, and for version `00` nothing after the flags. A new
 * trace is sampled (`01`), so one request reads as one trace across placements.
 */
export function hostingTraceparent(
  randomHex: (bytes: number) => string,
  parent: string | null,
): string {
  const spanId = nonZeroHex(randomHex, 8);
  if (parent !== null) {
    const m = TRACEPARENT.exec(parent.trim());
    if (m) {
      const [, version, traceId, parentId, flags, rest] = m;
      const valid =
        version !== "ff" &&
        !allZero(traceId ?? "") &&
        !allZero(parentId ?? "") &&
        !(version === "00" && rest !== undefined);
      if (valid) return `00-${traceId}-${spanId}-${flags}`;
    }
  }
  return `00-${nonZeroHex(randomHex, 16)}-${spanId}-01`;
}

/** A stable 0-1 number for a session key (the release cookie, or the client address). */
export function hostingStickyValue(key: string): number {
  // FNV-1a, 32-bit: stable across isolates and runtimes, not a secret.
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
}

// ---------------------------------------------------------------------------
// User Worker script tags
// ---------------------------------------------------------------------------

/**
 * The tags a user Worker script carries in the dispatch namespace (at most
 * eight per script; no `,`, `&` or `:`, which the tag filter syntax uses), so
 * the tail Worker can say whose output a trace is. Set them on upload.
 * https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/tags/
 */
export function hostingWorkerScriptTags(input: {
  organizationId: string;
  projectId: string;
  environmentId: string;
  releaseId: string;
  serviceName: string;
}): string[] {
  return [
    `org-${input.organizationId}`,
    `project-${input.projectId}`,
    `env-${input.environmentId}`,
    `release-${input.releaseId}`,
    `service-${input.serviceName}`,
  ];
}

/** The ids back from a script's tags; null fields when a tag is missing. */
export function parseHostingWorkerScriptTags(tags: readonly string[] | undefined): {
  organizationId: string | null;
  projectId: string | null;
  environmentId: string | null;
  releaseId: string | null;
  serviceName: string | null;
} {
  const pick = (prefix: string): string | null => {
    const tag = tags?.find((t) => t.startsWith(prefix));
    return tag === undefined || tag.length === prefix.length ? null : tag.slice(prefix.length);
  };
  return {
    organizationId: pick("org-"),
    projectId: pick("project-"),
    environmentId: pick("env-"),
    releaseId: pick("release-"),
    serviceName: pick("service-"),
  };
}
