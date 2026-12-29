import { getSyncState, setSyncState } from "./db";
import crypto from "node:crypto";
import type { TokenPair } from "@infrawrench/client-core" with { "resolution-mode": "import" };
import { getEncryptionKey, encryptValue, decryptValue } from "./main-utils";
import { CLIENT_ID, CLOUD_URL, WORKOS_API_URL } from "../env";
import { markPhase } from "./startup-timing";

let currentTokens: TokenPair | null = null;
let refreshInFlight: Promise<boolean> | null = null;
let proactiveRefreshTimer: NodeJS.Timeout | null = null;

// Refresh long-running interactive sessions. The timer must not keep a command alive.
function scheduleProactiveRefresh(expiresAt: number): void {
  if (proactiveRefreshTimer) clearTimeout(proactiveRefreshTimer);
  const delay = Math.max(30_000, expiresAt - Date.now() - 60_000);
  proactiveRefreshTimer = setTimeout(() => {
    void refreshAccessToken();
  }, delay);
  proactiveRefreshTimer.unref?.();
}

function clearProactiveRefresh(): void {
  if (proactiveRefreshTimer) {
    clearTimeout(proactiveRefreshTimer);
    proactiveRefreshTimer = null;
  }
}

function jwtExpMillis(jwt: string): number {
  const parts = jwt.split(".");
  if (parts.length < 2) return Date.now() + 5 * 60 * 1000;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf-8")) as {
      exp?: number;
    };
    return typeof payload.exp === "number" ? payload.exp * 1000 : Date.now() + 5 * 60 * 1000;
  } catch {
    return Date.now() + 5 * 60 * 1000;
  }
}

async function storeTokenPair(
  tokens: TokenPair,
  identity?: { email: string; organization_id: string | null },
): Promise<void> {
  const encKey = getEncryptionKey();
  const { ciphertext: atCipher, iv: atIv } = encryptValue(tokens.accessToken, encKey);
  const { ciphertext: rtCipher, iv: rtIv } = encryptValue(tokens.refreshToken, encKey);
  await setSyncState({
    access_token_encrypted: atCipher,
    access_token_iv: atIv,
    refresh_token_encrypted: rtCipher,
    refresh_token_iv: rtIv,
    token_expires_at: String(tokens.expiresAt),
    ...identity,
  });
  currentTokens = tokens;
  scheduleProactiveRefresh(tokens.expiresAt);
}

export async function clearStoredTokens(): Promise<void> {
  currentTokens = null;
  clearProactiveRefresh();

  await setSyncState({
    access_token_encrypted: null,
    access_token_iv: null,
    refresh_token_encrypted: null,
    refresh_token_iv: null,
    token_expires_at: null,
    email: null,
    organization_id: null,
  });
}

/** Exchange the loopback login code for an encrypted CLI session. */
export async function exchangeAuthorizationCode(
  code: string,
  codeVerifier: string,
): Promise<{ email: string; organizationId?: string | undefined }> {
  const response = await fetch(`${WORKOS_API_URL}/user_management/authenticate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      code_verifier: codeVerifier,
    }),
  });

  if (!response.ok) {
    throw new Error(`Token exchange failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    user: { email: string };
    organization_id?: string;
  };

  await storeTokenPair(
    {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: jwtExpMillis(data.access_token),
    },
    { email: data.user.email, organization_id: data.organization_id ?? null },
  );

  return { email: data.user.email, organizationId: data.organization_id };
}

// WorkOS rotates refresh tokens on each use, so concurrent refreshes race and
// all but one get invalid_grant. Singleflight gates them.
async function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = doRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function doRefresh(): Promise<boolean> {
  if (!currentTokens?.refreshToken) return false;

  let response: Response;
  try {
    response = await fetch(`${WORKOS_API_URL}/user_management/authenticate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        client_id: CLIENT_ID,
        refresh_token: currentTokens.refreshToken,
      }),
    });
  } catch (e) {
    // Network error: keep tokens so a later attempt can succeed.
    console.warn("[cloud-auth] Refresh network error, will retry:", e);
    return false;
  }

  if (!response.ok) {
    // invalid_grant → refresh token is dead, sign the user out. Others are
    // treated as transient and the tokens are kept for a later retry.
    const text = await response.text().catch(() => "");
    let isHardFailure = false;
    if (response.status >= 400 && response.status < 500) {
      try {
        const body = JSON.parse(text) as { error?: string };
        isHardFailure = body.error === "invalid_grant";
      } catch {
        isHardFailure = response.status === 400 || response.status === 401;
      }
    }
    if (isHardFailure) {
      console.warn("[cloud-auth] Refresh rejected by server, signing out:", text);
      await clearStoredTokens();
    } else {
      console.warn("[cloud-auth] Refresh failed (transient), will retry:", response.status, text);
    }
    return false;
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
  };

  await storeTokenPair({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: jwtExpMillis(data.access_token),
  });
  return true;
}

// Called by cloudFetch on 401 to recover from server-side token rejection.
export async function forceRefreshAccessToken(): Promise<string | null> {
  const ok = await refreshAccessToken();
  return ok && currentTokens ? currentTokens.accessToken : null;
}

export async function getAccessToken(): Promise<string | null> {
  if (!currentTokens) {
    const atCipher = await getSyncState("access_token_encrypted");
    const atIv = await getSyncState("access_token_iv");
    const rtCipher = await getSyncState("refresh_token_encrypted");
    const rtIv = await getSyncState("refresh_token_iv");
    const expiresAt = await getSyncState("token_expires_at");

    // Reading a signed-out profile should leave the key file untouched.
    if (!atCipher || !atIv || !rtCipher || !rtIv) return null;

    const encKey = getEncryptionKey();
    currentTokens = {
      accessToken: decryptValue(atCipher, atIv, encKey),
      refreshToken: decryptValue(rtCipher, rtIv, encKey),
      expiresAt: Number(expiresAt ?? 0),
    };
    scheduleProactiveRefresh(currentTokens.expiresAt);
    markPhase("tokens loaded");
  }

  if (currentTokens.expiresAt < Date.now() + 60_000) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) return null;
  }

  return currentTokens?.accessToken ?? null;
}

export async function getAuthStatus(): Promise<{
  authenticated: boolean;
  email?: string | undefined;
  organizationId?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { authenticated: false };

  const email = await getSyncState("email");
  const orgId = await getSyncState("organization_id");

  return {
    authenticated: true,
    email: email ?? undefined,
    organizationId: orgId ?? undefined,
  };
}

/**
 * The signed-in user's organizations. `[]` means "signed out" (no token, or
 * the refresh token is dead): a network or server failure throws instead, so
 * callers can tell "you have no organizations" from "the request failed".
 * The CLI's top-level handler prints the error.
 */
export async function fetchCloudOrgs(): Promise<
  Array<{ id: string; displayName: string; role: string }>
> {
  let token = await getAccessToken();
  if (!token) return [];

  let response = await fetch(`${CLOUD_URL}/api/auth/orgs`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) {
    const refreshed = await forceRefreshAccessToken();
    if (!refreshed) return [];
    token = refreshed;
    response = await fetch(`${CLOUD_URL}/api/auth/orgs`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  }
  if (!response.ok) {
    throw new Error(`Loading organizations failed: HTTP ${response.status}`);
  }
  return (await response.json()) as Array<{ id: string; displayName: string; role: string }>;
}

export interface PkceChallenge {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export function createPkceChallenge(): PkceChallenge {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const state = crypto.randomBytes(32).toString("base64url");
  return { codeVerifier, codeChallenge, state };
}

export function buildAuthorizeUrl(challenge: PkceChallenge, redirectUri: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    provider: "authkit",
    code_challenge: challenge.codeChallenge,
    code_challenge_method: "S256",
    state: challenge.state,
  });
  return `${WORKOS_API_URL}/user_management/authorize?${params}`;
}
