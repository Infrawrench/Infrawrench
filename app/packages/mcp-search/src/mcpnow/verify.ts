// MCPNow webhook signatures: Ed25519 over `<MCPNow-Timestamp>.<raw body>`,
// keys published as JWKs at /.well-known/mcpnow.json under `signing.keys`,
// matched by `kid` ("Webhook delivery" on https://mcpnow.app).

import { isRecord } from "./types";

/** Older deliveries are refused; MCPNow suggests five minutes. */
export const MAX_SKEW_SECONDS = 5 * 60;

export interface Jwk {
  kty: string;
  crv: string;
  x: string;
  kid: string;
}

export type KeySource = (kid: string, refresh: boolean) => Promise<Jwk | null>;

export type Verdict = { ok: true } | { ok: false; reason: string };

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) return null;
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** `keyid=<kid>,ed25519=<sig>`, in either order, nothing else required. */
export function parseSignatureHeader(header: string): { kid: string; sig: string } | null {
  const parts = new Map<string, string>();
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    parts.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  const kid = parts.get("keyid");
  const sig = parts.get("ed25519");
  return kid && sig ? { kid, sig } : null;
}

export async function verifyDelivery(
  headers: { get(name: string): string | null },
  rawBody: string,
  keys: KeySource,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<Verdict> {
  const timestamp = headers.get("MCPNow-Timestamp");
  const signature = headers.get("MCPNow-Signature");
  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "malformed timestamp" };
  const age = nowSeconds - Number(timestamp);
  // A little allowance for a clock ahead of ours; anything far in the future
  // is as suspect as anything stale.
  if (age > MAX_SKEW_SECONDS || age < -60) return { ok: false, reason: "stale timestamp" };
  const parsed = parseSignatureHeader(signature);
  if (!parsed) return { ok: false, reason: "malformed signature header" };
  const sig = base64UrlDecode(parsed.sig);
  if (!sig || sig.length !== 64) return { ok: false, reason: "malformed signature" };

  const message = new TextEncoder().encode(`${timestamp}.${rawBody}`);
  // A key we have not seen may be a rotation: refetch once before refusing.
  for (const refresh of [false, true]) {
    const jwk = await keys(parsed.kid, refresh);
    if (!jwk) continue;
    if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return { ok: false, reason: "unusable key" };
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify({ name: "Ed25519" }, key, sig, message);
    return ok ? { ok: true } : { ok: false, reason: "bad signature" };
  }
  return { ok: false, reason: "unknown key id" };
}

/** Picks a key out of a `/.well-known/mcpnow.json` document. */
export function findKey(document: unknown, kid: string): Jwk | null {
  if (!isRecord(document) || !isRecord(document.signing)) return null;
  const keys = document.signing.keys;
  if (!Array.isArray(keys)) return null;
  for (const key of keys) {
    if (
      isRecord(key) &&
      key.kid === kid &&
      typeof key.kty === "string" &&
      typeof key.crv === "string" &&
      typeof key.x === "string"
    ) {
      return { kid, kty: key.kty, crv: key.crv, x: key.x };
    }
  }
  return null;
}

/**
 * Keys fetched from MCPNow, kept for an hour per isolate. MCPNow publishes
 * one key at a time, so a rotation is an unknown kid, which refetches.
 */
export function mcpnowKeys(origin: string, fetcher: typeof fetch = fetch): KeySource {
  let cached: { at: number; document: unknown } | null = null;
  return async (kid, refresh) => {
    const age = cached ? Date.now() - cached.at : Infinity;
    // A forged kid must not turn every request into a fetch: refetch for an
    // unknown kid at most once a minute.
    if (age > 60 * 60 * 1000 || (refresh && age > 60 * 1000)) {
      const res = await fetcher(`${origin}/.well-known/mcpnow.json`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return cached ? findKey(cached.document, kid) : null;
      cached = { at: Date.now(), document: await res.json() };
    }
    return findKey(cached?.document, kid);
  };
}
