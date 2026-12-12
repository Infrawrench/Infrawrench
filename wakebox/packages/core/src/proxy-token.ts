/**
 * Wake-epoch-scoped `PROXY_TOKEN` (`wbt_...`) signing and verification using
 * WebCrypto HMAC-SHA256.
 *
 * Format: `wbt_<agentId>.<wakeEpoch>.<expUnixSec>.<hmacSha256Hex>`
 *
 * Minted fresh on every container wake; invalidated immediately when the
 * container sleeps, pauses on budget, or is killed (since `activeWakeEpoch`
 * advances or is cleared in `AgentContainerDO`).
 */

export interface ProxyTokenClaims {
  readonly agentId: string;
  readonly wakeEpoch: number;
  readonly exp: number;
}

const TOKEN_PREFIX = "wbt_";

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function mintProxyToken(
  claims: ProxyTokenClaims,
  signingKey: string,
): Promise<string> {
  if (!signingKey) throw new Error("Proxy token signing key is required");
  const body = `${claims.agentId}.${claims.wakeEpoch}.${claims.exp}`;
  const mac = await hmacHex(signingKey, body);
  return `${TOKEN_PREFIX}${body}.${mac}`;
}

export type VerifyProxyTokenResult =
  | { readonly valid: true; readonly claims: ProxyTokenClaims }
  | { readonly valid: false; readonly reason: string };

export async function verifyProxyToken(
  token: string,
  signingKey: string,
  options?: { readonly nowSec?: number; readonly expectedWakeEpoch?: number },
): Promise<VerifyProxyTokenResult> {
  if (!token.startsWith(TOKEN_PREFIX)) {
    return { valid: false, reason: "Missing wbt_ prefix" };
  }
  const rest = token.slice(TOKEN_PREFIX.length);
  const parts = rest.split(".");
  if (parts.length !== 4) {
    return { valid: false, reason: "Malformed token structure" };
  }
  const [agentId = "", epochStr = "", expStr = "", providedMac = ""] = parts;
  if (
    !agentId ||
    !/^\d+$/.test(epochStr) ||
    !/^\d+$/.test(expStr) ||
    !/^[0-9a-f]{64}$/.test(providedMac)
  ) {
    return { valid: false, reason: "Malformed token fields" };
  }

  const wakeEpoch = Number(epochStr);
  const exp = Number(expStr);
  const body = `${agentId}.${wakeEpoch}.${exp}`;
  const expectedMac = await hmacHex(signingKey, body);
  if (!timingSafeEqualHex(providedMac, expectedMac)) {
    return { valid: false, reason: "Invalid token signature" };
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (exp <= nowSec) {
    return { valid: false, reason: "Token expired" };
  }

  if (options?.expectedWakeEpoch !== undefined && wakeEpoch !== options.expectedWakeEpoch) {
    return { valid: false, reason: "Stale wake epoch" };
  }

  return {
    valid: true,
    claims: { agentId, wakeEpoch, exp },
  };
}
