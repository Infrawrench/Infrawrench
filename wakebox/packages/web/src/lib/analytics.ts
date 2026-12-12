import { bindRevnuToAnalyticsConsent, initAnalytics } from "@infrawrench/analytics";

/**
 * Strips query strings, fragments, and session/secret path segments before
 * any URL reaches PostHog.
 */
export function redactWakeboxUrl(url: string): string {
  return url
    .replace(/[?#].*$/, "")
    .replace(/\/s\/[^/]+/g, "/s/[session]")
    .replace(/\/secrets\/[^/]+/g, "/secrets/[secret]");
}

/**
 * White-label Connect pages (`/s/*`) and auth routes never load Wakebox's
 * PostHog or Revnu scripts.
 */
export function isWhiteLabelOrAuthPath(pathname: string): boolean {
  return (
    pathname.startsWith("/s/") || pathname.startsWith("/auth/") || pathname.startsWith("/oauth/")
  );
}

let started = false;

/**
 * Lazily starts PostHog (via `https://hedgehogs.infrawrench.com`) and Revnu
 * attribution after first render, strictly skipping white-label Connect pages.
 */
export function startWakeboxAnalytics(pathname: string): void {
  if (started || isWhiteLabelOrAuthPath(pathname)) return;
  started = true;
  const isDashboard = pathname.startsWith("/agents") || pathname.startsWith("/settings");
  initAnalytics({
    key: import.meta.env["VITE_POSTHOG_KEY"] as string | undefined,
    host:
      (import.meta.env["VITE_POSTHOG_HOST"] as string | undefined) ??
      "https://hedgehogs.infrawrench.com",
    sensitive: isDashboard,
    redactUrl: redactWakeboxUrl,
  });
  bindRevnuToAnalyticsConsent({
    holdPath: isWhiteLabelOrAuthPath,
  });
}
