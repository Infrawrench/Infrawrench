/**
 * The router's algorithm, pure so the Worker, the control plane and tests run
 * the same code: match a route, choose a release (pin, canary), choose a
 * weighted target, decide on fallback, and the cookie and trace helpers.
 */
import type { HostingCompiledRoute, HostingCompiledTarget, HostingRouterBundle } from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** Higher is more specific: exact paths beat prefixes, longer prefixes beat shorter. */
export function hostingPathSpecificity(path: string): number {
  return TODO();
}

/** The most specific route for a request, host-specific routes first. */
export function matchHostingRoute(
  routes: readonly HostingCompiledRoute[],
  request: { host: string; path: string; method: string },
): HostingCompiledRoute | null {
  return TODO();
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

/**
 * Which release serves a request: a pin (cookie or header) to a retained
 * release inside its window and not revoked; otherwise a canary split by
 * `random` (0-1) over `releaseWeights`; otherwise the current release.
 */
export function chooseHostingRelease(
  bundle: HostingRouterBundle,
  request: { cookie: string | null; header: string | null; now: number; random: number },
): HostingReleaseChoice {
  return TODO();
}

/** A weighted target for a request; `sticky` (0-1) keeps one session on one target. */
export function chooseHostingTarget(
  route: HostingCompiledRoute,
  sticky: number,
): HostingCompiledTarget | null {
  return TODO();
}

/** Fallback only for safe methods (GET, HEAD, OPTIONS). */
export function hostingFallbackAllowed(method: string): boolean {
  return TODO();
}

/** Should the response to this request set the release cookie (a document navigation)? */
export function hostingIsDocumentRequest(request: {
  method: string;
  accept: string | null;
  secFetchDest: string | null;
}): boolean {
  return TODO();
}

/** The `__iw_release` value from a Cookie header. */
export function readHostingReleaseCookie(cookieHeader: string | null): string | null {
  return TODO();
}

/** A Set-Cookie value pinning `releaseId` for `maxAgeSeconds`. */
export function hostingReleaseSetCookie(releaseId: string, maxAgeSeconds: number): string {
  return TODO();
}

/** A W3C `traceparent`, continuing `parent`'s trace when it is valid. */
export function hostingTraceparent(
  randomHex: (bytes: number) => string,
  parent: string | null,
): string {
  return TODO();
}

/** A stable 0-1 number for a session key (the release cookie, or the client address). */
export function hostingStickyValue(key: string): number {
  return TODO();
}
