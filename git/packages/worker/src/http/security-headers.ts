/**
 * The response headers every answer from this Worker carries, whatever
 * produced it: the API, the sign-in routes, the SPA shell and its assets,
 * and (once they exist) the Git transports.
 *
 * One function, applied once at the entry (`./router.ts`), so a new route
 * cannot forget them. A response that already set one of these keeps its own:
 * the raw file route answers `Content-Security-Policy: sandbox`, which must
 * not be loosened to the page's policy. `X-Frame-Options` is the exception:
 * it is `DENY` whatever a response set, unless it set `SAMEORIGIN`.
 */
import { HTML_PREVIEW_PATH } from "@infrawrench/git-contract";
import type { Env } from "../env";

/** The origin sign-out's form posts on to, after `/auth/sign-out` redirects there. */
const workosOrigin = (env: Pick<Env, "WORKOS_API_HOSTNAME">): string =>
  `https://${env.WORKOS_API_HOSTNAME ?? "api.workos.com"}`;

/** PostHog's managed reverse proxy (`@infrawrench/analytics` `DEFAULT_HOST`). */
const POSTHOG_ORIGIN = "https://hedgehogs.infrawrench.com";
/** Revnu's browser tag and collect origin (`@infrawrench/analytics` `revnu.ts`). */
const REVNU_TAG_URL = "https://revnu.com/v1.js";
const REVNU_ORIGIN = "https://revnu.com";

/**
 * The page's policy: scripts, styles, fonts and requests from this origin,
 * plus PostHog's managed reverse proxy and Revnu's measurement tag (both
 * gated by the consent model in `@infrawrench/analytics`). The UI is a built
 * bundle with no inline script; styles allow inline because the component
 * library sets `style` attributes. Images load from this origin only: one from
 * another site comes through the image proxy (`images/proxy.ts`), so its host
 * never sees the reader, and one the UI forgot to route there does not load.
 * Nothing may frame the site, and the site frames one thing: an HTML preview
 * on a branch page, from its own route and nowhere else (`previews/store.ts`),
 * so a preview cannot send its frame to another address, on this site or off
 * it. `origin` is the origin the page is served on.
 */
export const pageContentSecurityPolicy = (
  env: Pick<Env, "WORKOS_API_HOSTNAME">,
  origin: string,
): string =>
  [
    "default-src 'self'",
    `script-src 'self' ${POSTHOG_ORIGIN} ${REVNU_TAG_URL}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${POSTHOG_ORIGIN} ${REVNU_ORIGIN}`,
    "worker-src 'self' blob:",
    `frame-src ${origin}${HTML_PREVIEW_PATH}/`,
    "object-src 'none'",
    "base-uri 'none'",
    `form-action 'self' ${workosOrigin(env)}`,
    "frame-ancestors 'none'",
  ].join("; ");

/** What a response that is data, not a page, may do if a browser renders it: nothing. */
export const DATA_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";

const isPage = (response: Response): boolean =>
  (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html");

/** `response` with the headers set. Never throws on an immutable response: it is copied. */
export const withSecurityHeaders = (
  response: Response,
  request: { readonly url: string },
  env: Pick<Env, "WORKOS_API_HOSTNAME">,
  requestId: string,
): Response => {
  // A WebSocket upgrade's response cannot be rebuilt, and has no body to protect.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  const setDefault = (name: string, value: string) => {
    if (!headers.has(name)) headers.set(name, value);
  };
  setDefault(
    "content-security-policy",
    isPage(response)
      ? pageContentSecurityPolicy(env, new URL(request.url).origin)
      : DATA_CONTENT_SECURITY_POLICY,
  );
  headers.set("x-content-type-options", "nosniff");
  // Nothing is framed, except an answer that says this site's own pages may:
  // an HTML preview (`previews/store.ts`). No answer lets another site.
  headers.set(
    "x-frame-options",
    headers.get("x-frame-options")?.toUpperCase() === "SAMEORIGIN" ? "SAMEORIGIN" : "DENY",
  );
  setDefault("referrer-policy", "strict-origin-when-cross-origin");
  setDefault("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  // A window this site opens, or that opens it, gets no handle on the other.
  setDefault("cross-origin-opener-policy", "same-origin");
  if (new URL(request.url).protocol === "https:") {
    headers.set("strict-transport-security", "max-age=63072000; includeSubDomains");
  }
  headers.set("x-request-id", requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/**
 * This request's id: Cloudflare's ray id when there is one, so an answer, a
 * log line and the dashboard's trace all name the same thing.
 */
export const requestIdOf = (request: { readonly headers: { get(name: string): string | null } }) =>
  request.headers.get("cf-ray") ?? crypto.randomUUID();
