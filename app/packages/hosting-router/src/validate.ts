// Checks on what the control plane sends. The control plane is trusted, so
// these are about never acting on a malformed or misdirected value: a bundle
// for another environment, a static prefix outside its project, an asset key
// outside `p/`, an origin that is not HTTPS.

import type { HostingBackend, HostingRouterBundle } from "@infrawrench/client-core";

/** Environment, project and release ids: UUIDs in practice, opaque here. */
export const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `PUT /__iw/admin/credentials/:credentialKey`. */
export const CREDENTIAL_KEY = /^[A-Za-z0-9._:-]{1,200}$/;

/** The most a bundle may weigh: Durable Object values are capped at 2 MiB. */
export const MAX_BUNDLE_BYTES = 1_500_000;

/** Invoke protocols the router implements. */
export const INVOKE_PROTOCOLS = new Set(["aws-lambda", "bearer-http"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function httpsOrigin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** Why a backend is unusable, or null. */
export function backendProblem(backend: unknown, projectId: string): string | null {
  if (!isRecord(backend)) return "a backend is not an object";
  switch (backend.kind) {
    case "worker": {
      if (typeof backend.script !== "string" || !/^[A-Za-z0-9_-]{1,63}$/.test(backend.script)) {
        return "a worker backend's script is not a script name";
      }
      // Its assets, when it has any, are read like a static backend's: only
      // from under this project's releases.
      const assets = backend.assets;
      if (assets === undefined || assets === null) return null;
      return isRecord(assets) &&
        typeof assets.prefix === "string" &&
        assets.prefix.startsWith(`p/${projectId}/r/`) &&
        assets.prefix.endsWith("/") &&
        !assets.prefix.includes("..") &&
        (assets.spa === undefined || typeof assets.spa === "boolean")
        ? null
        : `a worker backend's assets are not under p/${projectId}/r/`;
    }
    case "static":
      return typeof backend.prefix === "string" &&
        backend.prefix.startsWith(`p/${projectId}/r/`) &&
        backend.prefix.endsWith("/") &&
        !backend.prefix.includes("..") &&
        typeof backend.spa === "boolean"
        ? null
        : `a static backend's prefix is not under p/${projectId}/r/`;
    case "vm":
      return httpsOrigin(backend.origin) &&
        typeof backend.service === "string" &&
        typeof backend.release === "string"
        ? null
        : "a vm backend needs an https origin, a service and a release";
    case "http":
      return httpsOrigin(backend.origin) &&
        (backend.hostHeader === null || typeof backend.hostHeader === "string")
        ? null
        : "an http backend needs an https origin";
    case "invoke":
      if (typeof backend.protocol !== "string" || !INVOKE_PROTOCOLS.has(backend.protocol)) {
        return `the router does not implement invoke protocol ${String(backend.protocol)}`;
      }
      if (backend.protocol === "bearer-http") return bearerProblem(backend);
      return httpsOrigin(backend.endpoint) &&
        typeof backend.region === "string" &&
        typeof backend.resource === "string" &&
        (backend.qualifier === null || typeof backend.qualifier === "string") &&
        typeof backend.credentialKey === "string" &&
        CREDENTIAL_KEY.test(backend.credentialKey)
        ? null
        : "an invoke backend needs an https endpoint, a region, a resource and a credential key";
    default:
      return `unknown backend kind ${String(backend.kind)}`;
  }
}

/** Header names a backend may set: a token, never a forwarding or router header. */
const HEADER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const RESERVED_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "cookie",
  "traceparent",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
]);

function settableHeader(name: unknown): boolean {
  return (
    typeof name === "string" &&
    HEADER_NAME.test(name) &&
    !RESERVED_HEADERS.has(name) &&
    !name.startsWith("x-iw-") &&
    !name.startsWith("cf-")
  );
}

/** A `bearer-http` backend: an https origin, a credential key, and headers it may set. */
function bearerProblem(backend: Record<string, unknown>): string | null {
  if (!httpsOrigin(backend.endpoint)) return "a bearer-http backend needs an https endpoint";
  if (typeof backend.credentialKey !== "string" || !CREDENTIAL_KEY.test(backend.credentialKey)) {
    return "a bearer-http backend needs a credential key";
  }
  if (backend.tokenHeader !== undefined && !settableHeader(backend.tokenHeader)) {
    return "a bearer-http backend's tokenHeader is not a header it may set";
  }
  if (backend.headers !== undefined) {
    if (!isRecord(backend.headers)) return "a bearer-http backend's headers are not an object";
    for (const [name, value] of Object.entries(backend.headers)) {
      if (!settableHeader(name) || typeof value !== "string" || /[\r\n]/.test(value)) {
        return `a bearer-http backend may not set the header ${name.slice(0, 64)}`;
      }
    }
  }
  return null;
}

function targetProblem(target: unknown, projectId: string): string | null {
  if (!isRecord(target)) return "a target is not an object";
  if (typeof target.weight !== "number" || !Number.isFinite(target.weight) || target.weight < 0) {
    return "a target's weight is not a number";
  }
  if (typeof target.placementKey !== "string" || typeof target.serviceName !== "string") {
    return "a target needs a placementKey and a serviceName";
  }
  return backendProblem(target.backend, projectId);
}

/** Why a bundle cannot be stored for `environmentId`, or null. */
export function bundleProblem(bundle: unknown, environmentId: string): string | null {
  if (!isRecord(bundle)) return "the bundle is not an object";
  if (bundle.version !== 1) return "the bundle's version is not 1";
  if (bundle.environmentId !== environmentId) return "the bundle is for another environment";
  for (const field of ["projectId", "organizationId", "currentReleaseId"] as const) {
    if (typeof bundle[field] !== "string" || !ID.test(bundle[field]))
      return `${field} is not an id`;
  }
  const projectId = bundle.projectId as string;
  if (!Array.isArray(bundle.hosts) || !bundle.hosts.every((h) => typeof h === "string")) {
    return "hosts is not a list of hostnames";
  }
  if (!isRecord(bundle.workerLimits)) return "workerLimits is missing";
  if (!Array.isArray(bundle.tables) || bundle.tables.length === 0) return "tables is empty";
  const releases = new Set<string>();
  for (const table of bundle.tables) {
    if (!isRecord(table) || table.version !== 1 || typeof table.releaseId !== "string") {
      return "a table is malformed";
    }
    if (table.environmentId !== environmentId) return "a table is for another environment";
    if (!Array.isArray(table.routes)) return "a table's routes are not a list";
    for (const route of table.routes) {
      if (!isRecord(route) || typeof route.id !== "string" || typeof route.path !== "string") {
        return "a route is malformed";
      }
      if (!route.path.startsWith("/")) return `route ${route.id}'s path does not start with /`;
      if (!Array.isArray(route.targets)) return `route ${route.id} has no targets`;
      for (const target of route.targets) {
        const problem = targetProblem(target, projectId);
        if (problem) return `route ${route.id}: ${problem}`;
      }
      if (route.fallback !== null && route.fallback !== undefined) {
        const problem = targetProblem(route.fallback, projectId);
        if (problem) return `route ${route.id}'s fallback: ${problem}`;
      }
    }
    releases.add(table.releaseId);
  }
  if (!releases.has(bundle.currentReleaseId as string)) {
    return "no table for the current release";
  }
  if (!isRecord(bundle.retainedUntil) || !isRecord(bundle.releaseWeights)) {
    return "retainedUntil and releaseWeights must be objects";
  }
  if (typeof bundle.skewWindowSeconds !== "number" || typeof bundle.publishedAt !== "number") {
    return "skewWindowSeconds and publishedAt must be numbers";
  }
  if (bundle.pinsRevokedBefore !== null && typeof bundle.pinsRevokedBefore !== "number") {
    return "pinsRevokedBefore must be a number or null";
  }
  return null;
}

/** Lowercase hostnames without a trailing dot, the form the router looks hosts up in. */
export function normaliseHostname(host: string): string {
  const h = host.trim().toLowerCase();
  return h.endsWith(".") ? h.slice(0, -1) : h;
}

/** The hosts of a bundle, normalised and deduplicated. */
export function bundleHosts(bundle: HostingRouterBundle): string[] {
  return [...new Set(bundle.hosts.map(normaliseHostname).filter((h) => h !== ""))];
}

/**
 * A key in the asset store: `p/<projectId>/r/<releaseId>/<path>` or
 * `p/<projectId>/shared/<path>`, no `.`/`..` or empty segment, no control
 * characters, at most 1024 bytes (R2's own limit).
 */
export function validAssetKey(key: string): boolean {
  if (new TextEncoder().encode(key).length > 1024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(key)) return false;
  const m = /^p\/([A-Za-z0-9_-]{1,64})\/(?:r\/([A-Za-z0-9_-]{1,64})|shared)\/(.+)$/.exec(key);
  if (!m) return false;
  return (m[3] ?? "").split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** A prefix the admin API may delete under: at least a whole project, `p/<projectId>/`. */
export function validDeletePrefix(prefix: string): boolean {
  if (!/^p\/[A-Za-z0-9_-]{1,64}\//.test(prefix)) return false;
  return !prefix.split("/").some((s) => s === "." || s === "..");
}

/** The prefix a static backend reads `shared` files from. */
export function sharedPrefix(projectId: string): string {
  return `p/${projectId}/shared/`;
}

export type { HostingBackend };
