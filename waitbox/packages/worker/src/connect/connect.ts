/**
 * White-Label Git Connect (`connect.waitbox.io` & Cloudflare for SaaS custom
 * customer domains like `connect.acme.dev`).
 *
 * Security & privacy invariants:
 *  - `frame-ancestors 'none'` on every Connect & OAuth consent page (popup only, never iframe)
 *  - Zero Waitbox PostHog or Revnu analytics scripts on customer Connect pages
 *  - Branding logos served from R2 with `X-Content-Type-Options: nosniff` and strict CSP
 *  - 1-click GitHub App Manifest generator + Ombud OAuth 2.1 PKCE helper
 */
import type { R2Bucket } from "@cloudflare/workers-types/index";

export interface GithubAppManifestOptions {
  readonly displayName: string;
  readonly connectOrigin: string;
  readonly brandingId: string;
  readonly supportUrl?: string;
}

/**
 * Generates a 1-click GitHub App Manifest JSON payload so customers can spin up
 * their own white-labeled GitHub App whose consent screen displays their brand
 * and redirects back to `https://<connect.customer.com>/oauth/callback/github`.
 */
export function buildGithubAppManifest(opts: GithubAppManifestOptions): Record<string, unknown> {
  const origin = opts.connectOrigin.replace(/\/+$/, "");
  return {
    name: `${opts.displayName} Agents`,
    url: opts.supportUrl || origin,
    hook_attributes: {
      url: `${origin}/webhooks/github/${opts.brandingId}`,
      active: true,
    },
    redirect_url: `${origin}/oauth/manifest/github/${opts.brandingId}`,
    callback_urls: [`${origin}/oauth/callback/github`],
    setup_url: `${origin}/oauth/callback/github`,
    public: false,
    default_permissions: {
      contents: "write",
      metadata: "read",
      pull_requests: "write",
    },
    default_events: ["installation", "installation_repositories"],
  };
}

/** Generates a cryptographically random PKCE code_verifier & S256 code_challenge for Ombud OAuth 2.1. */
export async function createPkcePair(): Promise<{
  readonly verifier: string;
  readonly challenge: string;
}> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

/** Security headers enforced on every White-Label Git Connect page. */
export const CONNECT_PAGE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://github.com https://ombud.io",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

/**
 * Serves a branding logo stored in R2 (`logos/<brandingId>/<variant>`) with
 * `nosniff`, strict sandbox CSP, and zero inline SVG script execution.
 */
export async function serveBrandingAsset(bucket: R2Bucket, r2Key: string): Promise<Response> {
  const obj = await bucket.get(r2Key);
  if (!obj) return new Response("Not Found", { status: 404 });

  const contentType = obj.httpMetadata?.contentType ?? "application/octet-stream";
  // Never serve raw SVG with scripts; PNG/WebP/ICO only or sandboxed SVG image
  const safeType =
    contentType.startsWith("image/png") ||
    contentType.startsWith("image/webp") ||
    contentType.startsWith("image/jpeg") ||
    contentType.startsWith("image/x-icon")
      ? contentType
      : "application/octet-stream";

  return new Response(obj.body as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": safeType,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "public, max-age=3600",
    },
  });
}
