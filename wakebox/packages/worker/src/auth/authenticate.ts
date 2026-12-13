/**
 * Request authentication for Wakebox (`api.wakebox.io` & `wakebox.io`):
 * 1. Org-scoped Bearer API keys (`wbk_...`, keyed-hashed in `wakebox_api_keys`)
 * 2. Signed HTTP-only WorkOS session cookie (`__Host-wakebox_session`)
 */
import { eq, and, isNull } from "drizzle-orm";
import { keyedHash } from "@infrawrench/server-core/encryption";
import { wakeboxApiKeys } from "@infrawrench/server-core/db/wakebox-schema";
import type { WakeboxCallerValue } from "@infrawrench/wakebox-contract";
import { db } from "../db/client";
import type { Env } from "../env";

export const SESSION_COOKIE_NAME = "__Host-wakebox_session";

interface SessionCookiePayload {
  readonly userId: string;
  readonly orgId: string;
  readonly email: string;
  readonly exp: number;
}

async function hmacBase64Url(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return part.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

export async function sealSessionCookie(
  payload: SessionCookiePayload,
  cookiePassword: string,
): Promise<string> {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const sig = await hmacBase64Url(cookiePassword, encoded);
  return `${SESSION_COOKIE_NAME}=${encoded}.${sig}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`;
}

export async function verifySessionCookie(
  cookieHeader: string | null,
  cookiePassword: string,
): Promise<SessionCookiePayload | null> {
  const raw = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  const encoded = raw.slice(0, dot);
  const providedSig = raw.slice(dot + 1);
  const expectedSig = await hmacBase64Url(cookiePassword, encoded);
  if (providedSig.length !== expectedSig.length) return null;
  let diff = 0;
  for (let i = 0; i < providedSig.length; i++) {
    diff |= providedSig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
  }
  if (diff !== 0) return null;

  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(atob(padded)) as SessionCookiePayload;
    if (!decoded.userId || !decoded.orgId || decoded.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export async function authenticateWakeboxRequest(
  request: Request,
  env: Env,
): Promise<WakeboxCallerValue> {
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const token = auth.slice("Bearer ".length).trim();
    if (token.startsWith("wbk_")) {
      const hash = await keyedHash(token, "wakebox-api-key");
      const [row] = await db
        .select()
        .from(wakeboxApiKeys)
        .where(and(eq(wakeboxApiKeys.keyHash, hash), isNull(wakeboxApiKeys.revokedAt)))
        .limit(1);
      if (row) {
        void db
          .update(wakeboxApiKeys)
          .set({ lastUsedAt: new Date() })
          .where(eq(wakeboxApiKeys.id, row.id))
          .catch(() => {});
        return {
          userId: row.createdByUserId,
          orgId: row.orgId,
          email: null,
          via: "api-key",
          apiKeyId: row.id,
        };
      }
      return { userId: null, orgId: null, email: null, via: "anonymous", apiKeyId: null };
    }
  }

  const session = await verifySessionCookie(
    request.headers.get("cookie"),
    env.WORKOS_COOKIE_PASSWORD,
  );
  if (session) {
    return {
      userId: session.userId,
      orgId: session.orgId,
      email: session.email,
      via: "session",
      apiKeyId: null,
    };
  }

  return { userId: null, orgId: null, email: null, via: "anonymous", apiKeyId: null };
}
