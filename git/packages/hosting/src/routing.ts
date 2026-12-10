/**
 * Preview hostname parsing (`*.ombudpreviews.com` & custom domains), preview
 * protection access decisions, HMAC-SHA256 preview session cookies, and
 * constant-time PBKDF2-SHA256 password verification.
 *
 * Pure WebCrypto implementation so it runs identically in Cloudflare Workers
 * and Node 22+.
 */
import {
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  type HostingPreviewProtection,
} from "@infrawrench/client-core";

export type ParsedHostingHost =
  | { readonly kind: "production"; readonly projectSlug: string }
  | { readonly kind: "branch"; readonly projectSlug: string; readonly branchSlug: string }
  | { readonly kind: "deployment"; readonly projectSlug: string; readonly shortId: string }
  | { readonly kind: "custom"; readonly hostname: string };

/**
 * Parse an incoming Host header into either a `*.ombudpreviews.com` target
 * (production, branch preview, or immutable deployment preview) or a custom
 * domain attached via Cloudflare for SaaS.
 */
export function parseHostingHost(
  rawHost: string,
  previewDomain: string = DEFAULT_HOSTING_PREVIEW_DOMAIN,
): ParsedHostingHost {
  const host = rawHost.toLowerCase().replace(/:\d+$/, "").trim();
  const suffix = `.${previewDomain.toLowerCase()}`;

  if (!host.endsWith(suffix)) {
    return { kind: "custom", hostname: host };
  }

  const label = host.slice(0, -suffix.length);
  if (!label || label.includes(".")) {
    return { kind: "custom", hostname: host };
  }

  const sep = label.indexOf("--");
  if (sep === -1) {
    return { kind: "production", projectSlug: label };
  }

  const prefix = label.slice(0, sep);
  const projectSlug = label.slice(sep + 2);
  if (!prefix || !projectSlug) {
    return { kind: "production", projectSlug: label };
  }

  if (prefix.startsWith("d-") && prefix.length > 2) {
    return { kind: "deployment", projectSlug, shortId: prefix.slice(2) };
  }

  return { kind: "branch", projectSlug, branchSlug: prefix };
}

export type EffectivePreviewProtection = "public" | "repo_members" | "password";

/**
 * Resolve the effective protection policy for a preview/production host:
 * - `"auto"`: public repositories are public; private repositories require repo member sign-in.
 * - `"public"`: open to anyone (even if the repository is private, when explicitly opted in).
 * - `"repo_members"`: requires signed-in Ombud user with `read` access to the repository.
 * - `"password"`: requires the project's preview password (can protect public or private repos).
 */
export function resolveEffectiveProtection(
  configured: HostingPreviewProtection,
  repoVisibility: "public" | "private",
): EffectivePreviewProtection {
  if (configured === "auto") {
    return repoVisibility === "public" ? "public" : "repo_members";
  }
  return configured;
}

export const PREVIEW_AUTH_COOKIE = "__ombud_preview_auth";

export interface PreviewAuthClaims {
  /** Project ID this cookie authorizes. */
  readonly pid: string;
  /** Authorization mode that minted the cookie. */
  readonly mode: "repo_members" | "password";
  /** User ID when mode is "repo_members". */
  readonly uid?: string;
  /** Expiration epoch seconds. */
  readonly exp: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded =
      input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Mint a signed preview access token (used both for handoff query tokens and HttpOnly cookies). */
export async function signPreviewAuthToken(
  claims: PreviewAuthClaims,
  signingSecret: string,
): Promise<string> {
  const payloadBytes = new TextEncoder().encode(JSON.stringify(claims));
  const payload = toBase64Url(payloadBytes);
  const key = await importHmacKey(signingSecret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
  return `${payload}.${toBase64Url(sig)}`;
}

/** Verify a signed preview access token and ensure it matches the project and is not expired. */
export async function verifyPreviewAuthToken(
  token: string,
  signingSecret: string,
  expectedProjectId: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<PreviewAuthClaims | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return null;

  const key = await importHmacKey(signingSecret);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
  if (!timingSafeEqualBytes(sigBytes, expectedSig)) return null;

  const rawPayload = fromBase64Url(payload);
  if (!rawPayload) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(rawPayload)) as Partial<PreviewAuthClaims>;
    if (
      typeof parsed.pid !== "string" ||
      parsed.pid !== expectedProjectId ||
      (parsed.mode !== "repo_members" && parsed.mode !== "password") ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return parsed as PreviewAuthClaims;
  } catch {
    return null;
  }
}

const PBKDF2_ITERATIONS = 100_000;

/** Hash a preview gate password using PBKDF2-SHA256 with a 16-byte random salt. */
export async function hashPreviewPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
      keyMaterial,
      256,
    ),
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
}

/** Verify a password candidate against a stored PBKDF2 hash in constant time. */
export async function verifyPreviewPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  const salt = fromBase64Url(parts[2]!);
  const expected = fromBase64Url(parts[3]!);
  if (!salt || !expected) return false;

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
      keyMaterial,
      expected.length * 8,
    ),
  );
  return timingSafeEqualBytes(derived, expected);
}
