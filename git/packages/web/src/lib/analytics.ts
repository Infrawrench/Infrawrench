import { bindRevnuToAnalyticsConsent, initAnalytics } from "@infrawrench/analytics";

/**
 * What a URL looks like by the time it reaches PostHog, on events and in
 * replays. The query string and fragment go entirely: queries can carry OAuth
 * codes, archive job tokens, checkout return tokens, or search text from
 * private repositories.
 */
export function redactGitUrl(url: string): string {
  return url.replace(/[?#].*$/, "");
}

/**
 * Paths the Revnu tag must not run on, because it sends the current path to a
 * third party: auth and OAuth routes, and any path that redaction changes.
 */
export function revnuHeldPath(pathname: string): boolean {
  return (
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/oauth/") ||
    redactGitUrl(pathname) !== pathname
  );
}

/**
 * Starts PostHog (sensitive mode: masks every text node and input in replays,
 * drops element text and attributes from autocapture, records no network
 * headers or bodies) and binds the Revnu tag to the same analytics consent.
 */
export function startAnalytics(): void {
  initAnalytics({
    key: import.meta.env.VITE_POSTHOG_KEY,
    host: import.meta.env.VITE_POSTHOG_HOST,
    sensitive: true,
    redactUrl: redactGitUrl,
  });
  bindRevnuToAnalyticsConsent({
    holdPath: revnuHeldPath,
  });
}
