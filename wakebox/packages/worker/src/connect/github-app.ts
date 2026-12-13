/**
 * GitHub App OAuth, Ombud OAuth 2.1 PKCE, installation token minting (pure
 * WebCrypto RS256 with PKCS#1 -> PKCS#8 wrapping), repository discovery,
 * public capability-scoped Connect Session API, and signed GitHub webhook
 * handling for Wakebox White-Label Git Connect (`connect.wakebox.io`, custom
 * CF-for-SaaS domains, and `wakebox.io`).
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { buildAad, decrypt, encrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRepoBindings,
  wakeboxAgents,
  wakeboxBrandingProfiles,
  wakeboxConnectSessions,
  wakeboxGitConnections,
} from "@infrawrench/server-core/db/wakebox-schema";
import { validatePublicHttpsUrl } from "@infrawrench/wakebox-core";
import { db, newId } from "../db/client";
import { connectOrigin, proxyOrigin, type Env } from "../env";
import { createPkcePair } from "./connect";

export interface GitRemoteRepo {
  readonly externalId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly private: boolean;
  readonly defaultBranch: string;
  readonly pushedAt: string | null;
}

export interface StoredGitTokens {
  readonly installationId?: string | null;
  readonly accessToken?: string | null;
  readonly refreshToken?: string | null;
}

export function gitConnectionAad(connectionId: string): string {
  return buildAad("wakeboxGitConnection", connectionId, "tokens");
}

export async function decryptGitConnectionTokens(conn: {
  readonly id: string;
  readonly orgId: string;
  readonly tokensCiphertext: string;
  readonly tokensIv: string;
}): Promise<StoredGitTokens> {
  let raw: string;
  try {
    raw = await decrypt(conn.tokensCiphertext, conn.tokensIv, gitConnectionAad(conn.id));
  } catch {
    // Fallback for legacy connections encrypted with (orgId, connectionId) AAD.
    raw = await decrypt(
      conn.tokensCiphertext,
      conn.tokensIv,
      buildAad("wakeboxGitConnection", conn.orgId, conn.id),
    );
  }
  try {
    const parsed = JSON.parse(raw) as StoredGitTokens;
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // Legacy raw bearer token string.
  }
  return { accessToken: raw };
}

export function sanitizeConnectReturnUrl(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"))
    ) {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URLs.
  }
  return null;
}

export function sanitizeTargetPath(candidate: string | undefined, repoName: string): string {
  const safeRepo = repoName.replace(/[^a-zA-Z0-9._-]/g, "_") || "repo";
  if (!candidate || !candidate.trim()) return `/workspace/${safeRepo}`;
  const normalized = candidate.trim().replace(/\\/g, "/");
  if (normalized.includes("..") || normalized.includes("\0")) {
    return `/workspace/${safeRepo}`;
  }
  const withPrefix = normalized.startsWith("/workspace/")
    ? normalized
    : normalized.startsWith("/")
      ? `/workspace/${normalized.replace(/^\/+/, "")}`
      : `/workspace/${normalized}`;
  return withPrefix.replace(/\/+/g, "/");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function derLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derSequence(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const lenBytes = derLength(total);
  const out = new Uint8Array(1 + lenBytes.length + total);
  out[0] = 0x30;
  out.set(lenBytes, 1);
  let offset = 1 + lenBytes.length;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Wraps a PKCS#1 RSA private key DER payload into PKCS#8 PrivateKeyInfo for WebCrypto. */
function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // rsaEncryption OID 1.2.840.113549.1.1.1 + NULL
  const algId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const lenBytes = derLength(pkcs1Der.length);
  const octetString = new Uint8Array(1 + lenBytes.length + pkcs1Der.length);
  octetString[0] = 0x04;
  octetString.set(lenBytes, 1);
  octetString.set(pkcs1Der, 1 + lenBytes.length);
  return derSequence([version, algId, octetString]);
}

function pemToPkcs8Der(pem: string): Uint8Array {
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const stripped = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  const der = fromBase64(stripped);
  return isPkcs1 ? wrapPkcs1InPkcs8(der) : der;
}

/** Mints a short-lived GitHub App RS256 JWT valid for 9 minutes. */
export async function mintGithubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const enc = new TextEncoder();
  const header = toBase64Url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = toBase64Url(
    enc.encode(
      JSON.stringify({
        iat: nowSec - 60,
        exp: nowSec + 540,
        iss: appId,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const pkcs8 = pemToPkcs8Der(privateKeyPem);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8.buffer.slice(pkcs8.byteOffset, pkcs8.byteOffset + pkcs8.byteLength) as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Verifies GitHub's `X-Hub-Signature-256` HMAC-SHA256 webhook header in constant time. */
export async function verifyGithubWebhookSignature(
  rawBody: string,
  sigHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!sigHeader || !secret || !sigHeader.startsWith("sha256=")) return false;
  const provided = sigHeader.slice("sha256=".length).toLowerCase();
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const expected = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/** Mints a scoped GitHub App installation token for Git proxy clone/fetch/push. */
export async function mintGithubInstallationToken(params: {
  readonly appId: string;
  readonly privateKeyPem: string;
  readonly installationId: string;
  readonly repositories?: readonly string[];
  readonly fetcher?: typeof fetch;
}): Promise<{ readonly token: string; readonly expiresAt: string }> {
  const jwt = await mintGithubAppJwt(params.appId, params.privateKeyPem);
  const fetcher = params.fetcher ?? fetch;
  const res = await fetcher(
    `https://api.github.com/app/installations/${encodeURIComponent(params.installationId)}/access_tokens`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        accept: "application/vnd.github+json",
        "user-agent": "wakebox-connect/1.0",
        "content-type": "application/json",
      },
      body: JSON.stringify(
        params.repositories && params.repositories.length > 0
          ? { repositories: params.repositories }
          : {},
      ),
    },
  );
  if (!res.ok) {
    throw new Error(`GitHub installation token request failed (${res.status})`);
  }
  const json = (await res.json()) as { readonly token?: string; readonly expires_at?: string };
  if (!json.token) throw new Error("GitHub did not return an installation access token");
  return { token: json.token, expiresAt: json.expires_at ?? "" };
}

interface ResolvedGithubCreds {
  readonly appId: string | undefined;
  readonly slug: string;
  readonly clientId: string | undefined;
  readonly clientSecret: string | undefined;
  readonly privateKeyPem: string | undefined;
  readonly webhookSecret: string | undefined;
}

async function resolveGithubAppCreds(
  env: Env,
  brandingId: string | null | undefined,
): Promise<ResolvedGithubCreds> {
  if (brandingId) {
    const [profile] = await db
      .select()
      .from(wakeboxBrandingProfiles)
      .where(eq(wakeboxBrandingProfiles.id, brandingId))
      .limit(1);
    if (
      profile?.byoGithubAppId &&
      profile.byoGithubSecretsCiphertext &&
      profile.byoGithubSecretsIv
    ) {
      try {
        const raw = await decrypt(
          profile.byoGithubSecretsCiphertext,
          profile.byoGithubSecretsIv,
          buildAad("wakeboxBrandingGithub", profile.id, "secrets"),
        );
        const parsed = JSON.parse(raw) as {
          readonly clientSecret?: string;
          readonly privateKeyPem?: string;
          readonly webhookSecret?: string;
        };
        return {
          appId: profile.byoGithubAppId,
          slug: profile.byoGithubSlug || env.GITHUB_APP_SLUG || "wakebox-connect",
          clientId: profile.byoGithubClientId ?? undefined,
          clientSecret: parsed.clientSecret,
          privateKeyPem: parsed.privateKeyPem,
          webhookSecret: parsed.webhookSecret ?? env.GITHUB_APP_WEBHOOK_SECRET,
        };
      } catch {
        // Fall through to platform app credentials.
      }
    }
  }
  return {
    appId: env.GITHUB_APP_ID,
    slug: env.GITHUB_APP_SLUG || "wakebox-connect",
    clientId: env.GITHUB_APP_CLIENT_ID,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET,
    privateKeyPem: env.GITHUB_APP_PRIVATE_KEY_PEM,
    webhookSecret: env.GITHUB_APP_WEBHOOK_SECRET,
  };
}

/** Mints a single-repo GitHub installation token or returns the decrypted OAuth bearer token for Git Smart HTTP proxy. */
export async function mintUpstreamGitTokenForBinding(params: {
  readonly conn: typeof wakeboxGitConnections.$inferSelect;
  readonly repoName: string;
  readonly env: Env;
}): Promise<string | null> {
  const { conn, repoName, env } = params;
  const tokens = await decryptGitConnectionTokens(conn);

  if (conn.provider === "github") {
    const installationId = conn.githubInstallationId || tokens.installationId || null;
    const creds = await resolveGithubAppCreds(env, conn.brandingId);
    if (installationId && creds.appId && creds.privateKeyPem) {
      const minted = await mintGithubInstallationToken({
        appId: creds.appId,
        privateKeyPem: creds.privateKeyPem,
        installationId,
        repositories: [repoName],
      });
      return minted.token;
    }
    return tokens.accessToken ?? null;
  }

  return tokens.accessToken ?? null;
}

/** Lists repositories accessible to a GitHub or Ombud connection via live upstream APIs. */
export async function listRemoteReposForConnection(
  conn: typeof wakeboxGitConnections.$inferSelect,
  env: Env,
): Promise<GitRemoteRepo[]> {
  const tokens = await decryptGitConnectionTokens(conn);

  if (conn.provider === "github") {
    const installationId = conn.githubInstallationId || tokens.installationId || null;
    const creds = await resolveGithubAppCreds(env, conn.brandingId);

    if (installationId && creds.appId && creds.privateKeyPem) {
      const { token } = await mintGithubInstallationToken({
        appId: creds.appId,
        privateKeyPem: creds.privateKeyPem,
        installationId,
      });
      const res = await fetch("https://api.github.com/installation/repositories?per_page=100", {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "user-agent": "wakebox-connect/1.0",
        },
      });
      if (res.ok) {
        const json = (await res.json()) as {
          readonly repositories?: ReadonlyArray<{
            readonly id: number;
            readonly name: string;
            readonly full_name: string;
            readonly private: boolean;
            readonly default_branch?: string;
            readonly pushed_at?: string | null;
            readonly owner?: { readonly login?: string };
          }>;
        };
        return (json.repositories ?? []).map((r) => ({
          externalId: String(r.id),
          owner: r.owner?.login ?? r.full_name.split("/")[0] ?? "",
          name: r.name,
          fullName: r.full_name,
          private: Boolean(r.private),
          defaultBranch: r.default_branch || "main",
          pushedAt: r.pushed_at ?? null,
        }));
      }
    }

    if (tokens.accessToken) {
      const res = await fetch(
        "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member",
        {
          headers: {
            authorization: `Bearer ${tokens.accessToken}`,
            accept: "application/vnd.github+json",
            "user-agent": "wakebox-connect/1.0",
          },
        },
      );
      if (res.ok) {
        const list = (await res.json()) as ReadonlyArray<{
          readonly id: number;
          readonly name: string;
          readonly full_name: string;
          readonly private: boolean;
          readonly default_branch?: string;
          readonly pushed_at?: string | null;
          readonly owner?: { readonly login?: string };
        }>;
        return list.map((r) => ({
          externalId: String(r.id),
          owner: r.owner?.login ?? r.full_name.split("/")[0] ?? "",
          name: r.name,
          fullName: r.full_name,
          private: Boolean(r.private),
          defaultBranch: r.default_branch || "main",
          pushedAt: r.pushed_at ?? null,
        }));
      }
    }
    return [];
  }

  if (conn.provider === "ombud" && tokens.accessToken) {
    const ombudBase = (env.OMBUD_ORIGIN || "https://ombud.io").replace(/\/+$/, "");
    const res = await fetch(`${ombudBase}/api/v1/repos`, {
      headers: {
        authorization: `Bearer ${tokens.accessToken}`,
        accept: "application/json",
      },
    });
    if (res.ok) {
      const json = (await res.json()) as {
        readonly repos?: ReadonlyArray<{
          readonly id?: string;
          readonly owner?: string;
          readonly name?: string;
          readonly fullName?: string;
          readonly private?: boolean;
          readonly defaultBranch?: string;
          readonly updatedAt?: string | null;
        }>;
      };
      return (json.repos ?? [])
        .filter((r) => r.owner && r.name)
        .map((r) => ({
          externalId: String(r.id ?? `${r.owner}/${r.name}`),
          owner: r.owner!,
          name: r.name!,
          fullName: r.fullName ?? `${r.owner}/${r.name}`,
          private: Boolean(r.private),
          defaultBranch: r.defaultBranch || "main",
          pushedAt: r.updatedAt ?? null,
        }));
    }
  }

  return [];
}

async function resolveSessionOrigin(
  session: typeof wakeboxConnectSessions.$inferSelect,
  request: Request,
  env: Env,
): Promise<string> {
  if (session.brandingId) {
    const [profile] = await db
      .select({
        customDomain: wakeboxBrandingProfiles.customDomain,
        customDomainStatus: wakeboxBrandingProfiles.customDomainStatus,
      })
      .from(wakeboxBrandingProfiles)
      .where(eq(wakeboxBrandingProfiles.id, session.brandingId))
      .limit(1);
    if (profile?.customDomain && profile.customDomainStatus === "active") {
      return `https://${profile.customDomain}`;
    }
  }
  const reqOrigin = new URL(request.url).origin;
  return reqOrigin || connectOrigin(env);
}

/** Starts the GitHub App installation + OAuth authorization flow for a Connect session. */
export async function handleGithubOAuthStart(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sessionId")?.trim();
  if (!sessionId) return new Response("Missing sessionId", { status: 400 });

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, sessionId))
    .limit(1);
  if (!session) return new Response("Connect session not found", { status: 404 });
  if (session.expiresAt.getTime() <= Date.now() || session.status === "expired") {
    return new Response("Connect session has expired", { status: 410 });
  }
  if (session.status === "cancelled") {
    return new Response("Connect session was cancelled", { status: 410 });
  }

  const creds = await resolveGithubAppCreds(env, session.brandingId);
  const target = new URL(
    `https://github.com/apps/${encodeURIComponent(creds.slug)}/installations/new`,
  );
  target.searchParams.set("state", session.id);
  return Response.redirect(target.toString(), 302);
}

/** Handles GitHub's `/oauth/callback/github` redirect after install + OAuth consent. */
export async function handleGithubOAuthCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const installationId = url.searchParams.get("installation_id");
  const state = url.searchParams.get("state");
  const baseConnect = connectOrigin(env);

  if (!state) {
    return new Response("Missing OAuth state parameter", { status: 400 });
  }

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, state))
    .limit(1);

  if (!session) {
    return new Response("Connect session not found or expired", { status: 404 });
  }
  if (session.expiresAt.getTime() <= Date.now() || session.status === "expired") {
    await db
      .update(wakeboxConnectSessions)
      .set({ status: "expired" })
      .where(eq(wakeboxConnectSessions.id, session.id));
    return new Response("Connect session has expired", { status: 410 });
  }

  const creds = await resolveGithubAppCreds(env, session.brandingId);
  let externalLogin = "github-user";
  let oauthTokenPayload: StoredGitTokens = {
    installationId: installationId ?? null,
  };

  if (code && creds.clientId && creds.clientSecret) {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "wakebox-connect/1.0",
      },
      body: JSON.stringify({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        code,
      }),
    });
    if (tokenRes.ok) {
      const tokenJson = (await tokenRes.json()) as {
        readonly access_token?: string;
        readonly refresh_token?: string;
      };
      if (tokenJson.access_token) {
        oauthTokenPayload = {
          ...oauthTokenPayload,
          accessToken: tokenJson.access_token,
          refreshToken: tokenJson.refresh_token ?? null,
        };
        const userRes = await fetch("https://api.github.com/user", {
          headers: {
            authorization: `Bearer ${tokenJson.access_token}`,
            accept: "application/vnd.github+json",
            "user-agent": "wakebox-connect/1.0",
          },
        });
        if (userRes.ok) {
          const userJson = (await userRes.json()) as { readonly login?: string };
          if (userJson.login) externalLogin = userJson.login;
        }
      }
    }
  }

  // If GitHub didn't include a user OAuth code (installation-only flow), resolve account login via App JWT.
  if (externalLogin === "github-user" && installationId && creds.appId && creds.privateKeyPem) {
    try {
      const jwt = await mintGithubAppJwt(creds.appId, creds.privateKeyPem);
      const instRes = await fetch(
        `https://api.github.com/app/installations/${encodeURIComponent(installationId)}`,
        {
          headers: {
            authorization: `Bearer ${jwt}`,
            accept: "application/vnd.github+json",
            "user-agent": "wakebox-connect/1.0",
          },
        },
      );
      if (instRes.ok) {
        const instJson = (await instRes.json()) as {
          readonly account?: { readonly login?: string };
        };
        if (instJson.account?.login) externalLogin = instJson.account.login;
      }
    } catch {
      // Non-fatal fallback to default label.
    }
  }

  const connectionId = newId("wbgc");
  const sealed = await encrypt(JSON.stringify(oauthTokenPayload), gitConnectionAad(connectionId));

  await db.insert(wakeboxGitConnections).values({
    id: connectionId,
    orgId: session.orgId,
    endUserId: session.endUserId,
    provider: "github",
    brandingId: session.brandingId,
    externalAccountLogin: externalLogin,
    githubInstallationId: installationId ?? null,
    tokensCiphertext: sealed.ciphertext,
    tokensIv: sealed.iv,
    scopesJson: ["contents:write", "metadata:read", "pull_requests:write"],
  });

  await db
    .update(wakeboxConnectSessions)
    .set({ status: "authorized" })
    .where(eq(wakeboxConnectSessions.id, session.id));

  // Always return to the Connect session page so the user selects which single repository to bind.
  const targetOrigin = (await resolveSessionOrigin(session, request, env)) || baseConnect;
  const redirectUrl = new URL(`/s/${encodeURIComponent(session.id)}`, targetOrigin);
  redirectUrl.searchParams.set("connected", "github");
  redirectUrl.searchParams.set("connectionId", connectionId);
  return Response.redirect(redirectUrl.toString(), 302);
}

/** Starts Ombud OAuth 2.1 + PKCE authorization for a Connect session. */
export async function handleOmbudOAuthStart(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sessionId")?.trim();
  if (!sessionId) return new Response("Missing sessionId", { status: 400 });

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, sessionId))
    .limit(1);
  if (!session) return new Response("Connect session not found", { status: 404 });
  if (session.expiresAt.getTime() <= Date.now()) {
    return new Response("Connect session has expired", { status: 410 });
  }

  let clientId = env.OMBUD_OAUTH_CLIENT_ID;
  if (session.brandingId) {
    const [profile] = await db
      .select({ byoOmbudClientId: wakeboxBrandingProfiles.byoOmbudClientId })
      .from(wakeboxBrandingProfiles)
      .where(eq(wakeboxBrandingProfiles.id, session.brandingId))
      .limit(1);
    if (profile?.byoOmbudClientId) clientId = profile.byoOmbudClientId;
  }
  if (!clientId) {
    return Response.json(
      {
        error: "ombud_oauth_not_configured",
        detail: "Ombud OAuth is not configured on this deployment.",
      },
      { status: 503 },
    );
  }

  const pkce = await createPkcePair();
  const sealedVerifier = await encrypt(
    pkce.verifier,
    buildAad("wakeboxConnectPkce", session.id, "verifier"),
  );
  await db
    .update(wakeboxConnectSessions)
    .set({
      pkceVerifierCiphertext: sealedVerifier.ciphertext,
      pkceVerifierIv: sealedVerifier.iv,
    })
    .where(eq(wakeboxConnectSessions.id, session.id));

  const targetOrigin = await resolveSessionOrigin(session, request, env);
  const ombudBase = (env.OMBUD_ORIGIN || "https://ombud.io").replace(/\/+$/, "");
  const authUrl = new URL(`${ombudBase}/oauth/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", `${targetOrigin}/oauth/callback/ombud`);
  authUrl.searchParams.set("scope", "repo:read repo:write");
  authUrl.searchParams.set("code_challenge", pkce.challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", session.id);
  return Response.redirect(authUrl.toString(), 302);
}

/** Handles Ombud OAuth 2.1 PKCE callback. */
export async function handleOmbudOAuthCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return new Response("Missing code or state", { status: 400 });

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, state))
    .limit(1);
  if (!session) return new Response("Connect session not found", { status: 404 });
  if (session.expiresAt.getTime() <= Date.now()) {
    return new Response("Connect session has expired", { status: 410 });
  }
  if (!session.pkceVerifierCiphertext || !session.pkceVerifierIv) {
    return new Response("Missing PKCE verifier for session", { status: 400 });
  }

  const verifier = await decrypt(
    session.pkceVerifierCiphertext,
    session.pkceVerifierIv,
    buildAad("wakeboxConnectPkce", session.id, "verifier"),
  );

  let clientId = env.OMBUD_OAUTH_CLIENT_ID;
  let clientSecret = env.OMBUD_OAUTH_CLIENT_SECRET;
  if (session.brandingId) {
    const [profile] = await db
      .select()
      .from(wakeboxBrandingProfiles)
      .where(eq(wakeboxBrandingProfiles.id, session.brandingId))
      .limit(1);
    if (profile?.byoOmbudClientId && profile.byoOmbudSecretCiphertext && profile.byoOmbudSecretIv) {
      clientId = profile.byoOmbudClientId;
      clientSecret = await decrypt(
        profile.byoOmbudSecretCiphertext,
        profile.byoOmbudSecretIv,
        buildAad("wakeboxBrandingOmbud", profile.id, "secret"),
      );
    }
  }
  if (!clientId) return new Response("Ombud OAuth not configured", { status: 503 });

  const targetOrigin = await resolveSessionOrigin(session, request, env);
  const ombudBase = (env.OMBUD_ORIGIN || "https://ombud.io").replace(/\/+$/, "");
  const tokenRes = await fetch(`${ombudBase}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      redirect_uri: `${targetOrigin}/oauth/callback/ombud`,
      code_verifier: verifier,
    }).toString(),
  });
  if (!tokenRes.ok) {
    return new Response(`Ombud token exchange failed (${tokenRes.status})`, { status: 502 });
  }
  const tokenJson = (await tokenRes.json()) as {
    readonly access_token?: string;
    readonly refresh_token?: string;
  };
  if (!tokenJson.access_token) {
    return new Response("Ombud did not return an access token", { status: 502 });
  }

  let externalLogin = "ombud-user";
  const meRes = await fetch(`${ombudBase}/api/v1/whoami`, {
    headers: { authorization: `Bearer ${tokenJson.access_token}`, accept: "application/json" },
  }).catch(() => null);
  if (meRes?.ok) {
    const meJson = (await meRes.json().catch(() => null)) as {
      readonly username?: string;
      readonly email?: string;
    } | null;
    if (meJson?.username) externalLogin = meJson.username;
    else if (meJson?.email) externalLogin = meJson.email;
  }

  const connectionId = newId("wbgc");
  const sealed = await encrypt(
    JSON.stringify({
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? null,
    }),
    gitConnectionAad(connectionId),
  );

  await db.insert(wakeboxGitConnections).values({
    id: connectionId,
    orgId: session.orgId,
    endUserId: session.endUserId,
    provider: "ombud",
    brandingId: session.brandingId,
    externalAccountLogin: externalLogin,
    githubInstallationId: null,
    tokensCiphertext: sealed.ciphertext,
    tokensIv: sealed.iv,
    scopesJson: ["repo:read", "repo:write"],
  });

  await db
    .update(wakeboxConnectSessions)
    .set({ status: "authorized", pkceVerifierCiphertext: null, pkceVerifierIv: null })
    .where(eq(wakeboxConnectSessions.id, session.id));

  const redirectUrl = new URL(`/s/${encodeURIComponent(session.id)}`, targetOrigin);
  redirectUrl.searchParams.set("connected", "ombud");
  redirectUrl.searchParams.set("connectionId", connectionId);
  return Response.redirect(redirectUrl.toString(), 302);
}

/**
 * Public capability-scoped Connect Session API used by `/s/:sessionId` on
 * `connect.wakebox.io`, custom white-label domains, and `wakebox.io`:
 *  - `GET  /api/connect/sessions/:id`
 *  - `GET  /api/connect/sessions/:id/repos`
 *  - `POST /api/connect/sessions/:id/bind`
 *  - `POST /api/connect/sessions/:id/cancel`
 */
export async function handlePublicConnectApi(
  request: Request,
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const url = new URL(request.url);
  const match = /^\/api\/connect\/sessions\/([^/]+)(\/repos|\/bind|\/cancel)?$/.exec(url.pathname);
  if (!match) return Response.json({ error: "Not found" }, { status: 404 });

  const sessionId = decodeURIComponent(match[1]!);
  const action = match[2] ?? "";

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, sessionId))
    .limit(1);

  if (!session) {
    return Response.json({ error: "Connect session not found or expired." }, { status: 404 });
  }

  const isExpired = session.expiresAt.getTime() <= Date.now() || session.status === "expired";
  if (isExpired) {
    if (session.status !== "expired") {
      await db
        .update(wakeboxConnectSessions)
        .set({ status: "expired" })
        .where(eq(wakeboxConnectSessions.id, session.id));
    }
    return Response.json({ error: "This Git Connect session has expired." }, { status: 410 });
  }

  // GET /api/connect/sessions/:id
  if (action === "" && request.method === "GET") {
    const [machineRows, brandingRows, connections, existingBindings] = await Promise.all([
      db
        .select({ id: wakeboxAgents.id, name: wakeboxAgents.name })
        .from(wakeboxAgents)
        .where(and(eq(wakeboxAgents.id, session.agentId), isNull(wakeboxAgents.deletedAt)))
        .limit(1),
      session.brandingId
        ? db
            .select()
            .from(wakeboxBrandingProfiles)
            .where(eq(wakeboxBrandingProfiles.id, session.brandingId))
            .limit(1)
        : Promise.resolve([]),
      db
        .select()
        .from(wakeboxGitConnections)
        .where(
          and(
            eq(wakeboxGitConnections.orgId, session.orgId),
            eq(wakeboxGitConnections.endUserId, session.endUserId),
            isNull(wakeboxGitConnections.revokedAt),
          ),
        )
        .orderBy(desc(wakeboxGitConnections.createdAt))
        .limit(5),
      db
        .select()
        .from(wakeboxAgentRepoBindings)
        .where(
          and(
            eq(wakeboxAgentRepoBindings.agentId, session.agentId),
            isNull(wakeboxAgentRepoBindings.revokedAt),
          ),
        )
        .orderBy(desc(wakeboxAgentRepoBindings.createdAt))
        .limit(10),
    ]);

    const branding = brandingRows[0] ?? null;
    const machine = machineRows[0] ?? null;
    return Response.json(
      {
        id: session.id,
        machineId: session.agentId,
        machineName: machine?.name ?? session.agentId,
        providers: [...session.providersJson],
        permissions: session.permissions,
        allowedPushRefPrefix: session.allowedPushRefPrefix,
        status: session.status,
        returnUrl: sanitizeConnectReturnUrl(session.returnUrl),
        expiresAt: session.expiresAt.toISOString(),
        ombudConfigured: Boolean(branding?.byoOmbudClientId || env.OMBUD_OAUTH_CLIENT_ID),
        githubConfigured: Boolean(branding?.byoGithubAppId || env.GITHUB_APP_ID),
        branding: branding
          ? {
              displayName: branding.displayName,
              hidePoweredBy: branding.hidePoweredBy,
              supportUrl: sanitizeConnectReturnUrl(branding.supportUrl),
              privacyUrl: sanitizeConnectReturnUrl(branding.privacyUrl),
              termsUrl: sanitizeConnectReturnUrl(branding.termsUrl),
              theme: branding.themeJson,
              copy: branding.copyJson,
              logoLightUrl: branding.logoLightR2Key
                ? `/assets/logo/${branding.logoLightR2Key.replace(/^logos\//, "")}`
                : null,
              logoDarkUrl: branding.logoDarkR2Key
                ? `/assets/logo/${branding.logoDarkR2Key.replace(/^logos\//, "")}`
                : null,
            }
          : null,
        connections: connections.map((c) => ({
          id: c.id,
          provider: c.provider,
          externalAccountLogin: c.externalAccountLogin,
          createdAt: c.createdAt.toISOString(),
        })),
        boundRepos: existingBindings.map((b) => ({
          bindingId: b.id,
          connectionId: b.connectionId,
          provider: b.provider,
          repoOwner: b.repoOwner,
          repoName: b.repoName,
          defaultBranch: b.defaultBranch,
          targetPath: b.targetPath,
          permissions: b.permissions,
        })),
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  // GET /api/connect/sessions/:id/repos
  if (action === "/repos" && request.method === "GET") {
    const requestedConnId = url.searchParams.get("connectionId");
    const conns = await db
      .select()
      .from(wakeboxGitConnections)
      .where(
        and(
          eq(wakeboxGitConnections.orgId, session.orgId),
          eq(wakeboxGitConnections.endUserId, session.endUserId),
          isNull(wakeboxGitConnections.revokedAt),
        ),
      )
      .orderBy(desc(wakeboxGitConnections.createdAt))
      .limit(10);

    const conn =
      (requestedConnId ? conns.find((c) => c.id === requestedConnId) : undefined) ?? conns[0];
    if (!conn) {
      return Response.json(
        { connectionId: null, repos: [] },
        { headers: { "cache-control": "no-store" } },
      );
    }

    try {
      const repos = await listRemoteReposForConnection(conn, env);
      return Response.json(
        {
          connectionId: conn.id,
          provider: conn.provider,
          accountLogin: conn.externalAccountLogin,
          repos,
        },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (err) {
      return Response.json(
        {
          error: err instanceof Error ? err.message : "Failed to fetch repositories from provider.",
        },
        { status: 502 },
      );
    }
  }

  // POST /api/connect/sessions/:id/bind
  if (action === "/bind" && request.method === "POST") {
    if (session.status === "cancelled") {
      return Response.json({ error: "Connect session was cancelled." }, { status: 410 });
    }
    let body: {
      readonly connectionId?: string;
      readonly repoOwner?: string;
      readonly repoName?: string;
      readonly repoExternalId?: string;
      readonly defaultBranch?: string;
      readonly targetPath?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const repoOwner = body.repoOwner?.trim();
    const repoName = body.repoName?.trim();
    if (!repoOwner || !repoName) {
      return Response.json({ error: "repoOwner and repoName are required." }, { status: 400 });
    }

    const conns = await db
      .select()
      .from(wakeboxGitConnections)
      .where(
        and(
          eq(wakeboxGitConnections.orgId, session.orgId),
          eq(wakeboxGitConnections.endUserId, session.endUserId),
          isNull(wakeboxGitConnections.revokedAt),
        ),
      )
      .orderBy(desc(wakeboxGitConnections.createdAt))
      .limit(10);

    const conn =
      (body.connectionId ? conns.find((c) => c.id === body.connectionId) : undefined) ?? conns[0];
    if (!conn) {
      return Response.json(
        { error: "Authorize a GitHub or Ombud account before selecting a repository." },
        { status: 400 },
      );
    }

    const bindingId = newId("wbrepo");
    const targetPath = sanitizeTargetPath(
      body.targetPath ?? session.cloneConfigJson.targetPath,
      repoName,
    );
    const defaultBranch = body.defaultBranch?.trim() || session.cloneConfigJson.branch || "main";

    const [binding] = await db
      .insert(wakeboxAgentRepoBindings)
      .values({
        id: bindingId,
        orgId: session.orgId,
        agentId: session.agentId,
        connectionId: conn.id,
        provider: conn.provider,
        repoOwner,
        repoName,
        repoExternalId: body.repoExternalId ?? null,
        defaultBranch,
        targetPath,
        permissions: session.permissions,
        allowedPushRefPrefix: session.allowedPushRefPrefix,
      })
      .returning();

    await db
      .update(wakeboxConnectSessions)
      .set({ status: "completed" })
      .where(eq(wakeboxConnectSessions.id, session.id));

    const repoPayload = {
      bindingId: binding!.id,
      connectionId: binding!.connectionId,
      provider: binding!.provider,
      repoOwner: binding!.repoOwner,
      repoName: binding!.repoName,
      defaultBranch: binding!.defaultBranch,
      targetPath: binding!.targetPath,
      permissions: binding!.permissions,
      proxyRemoteUrl: `${proxyOrigin(env)}/git/${binding!.id}.git`,
    };

    if (session.webhookUrl) {
      const check = validatePublicHttpsUrl(session.webhookUrl);
      if (check.ok) {
        waitUntil(
          fetch(session.webhookUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              event: "connect.session.completed",
              sessionId: session.id,
              machineId: session.agentId,
              endUserId: session.endUserId,
              repo: repoPayload,
            }),
            redirect: "manual",
            signal: AbortSignal.timeout(8_000),
          }).catch(() => {
            // Non-fatal webhook delivery.
          }),
        );
      }
    }

    return Response.json(
      {
        ok: true,
        repo: repoPayload,
        returnUrl: sanitizeConnectReturnUrl(session.returnUrl),
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  // POST /api/connect/sessions/:id/cancel
  if (action === "/cancel" && request.method === "POST") {
    await db
      .update(wakeboxConnectSessions)
      .set({ status: "cancelled" })
      .where(eq(wakeboxConnectSessions.id, session.id));
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Method not allowed" }, { status: 405 });
}

/** Handles signed GitHub App webhooks (`installation`, `installation_repositories`). */
export async function handleGithubWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const url = new URL(request.url);
  const brandingMatch = /^\/webhooks\/github\/([^/]+)/.exec(url.pathname);
  const brandingId =
    brandingMatch?.[1] && brandingMatch[1] !== "platform" ? brandingMatch[1] : null;
  const creds = await resolveGithubAppCreds(env, brandingId);
  const secret = creds.webhookSecret;
  if (!secret) {
    return Response.json({ error: "webhook_not_configured" }, { status: 503 });
  }
  const rawBody = await request.text();
  const valid = await verifyGithubWebhookSignature(
    rawBody,
    request.headers.get("x-hub-signature-256"),
    secret,
  );
  if (!valid) {
    return Response.json({ error: "invalid_signature" }, { status: 401 });
  }

  const eventName = request.headers.get("x-github-event") ?? "";
  let payload: {
    readonly action?: string;
    readonly installation?: { readonly id?: number };
    readonly repositories_removed?: ReadonlyArray<{ readonly full_name?: string }>;
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  const installationId = payload.installation?.id ? String(payload.installation.id) : null;
  if (eventName === "installation" && payload.action === "deleted" && installationId) {
    const now = new Date();
    const conns = await db
      .update(wakeboxGitConnections)
      .set({ revokedAt: now, updatedAt: now })
      .where(eq(wakeboxGitConnections.githubInstallationId, installationId))
      .returning({ id: wakeboxGitConnections.id });
    for (const c of conns) {
      await db
        .update(wakeboxAgentRepoBindings)
        .set({ revokedAt: now })
        .where(eq(wakeboxAgentRepoBindings.connectionId, c.id));
    }
  } else if (
    eventName === "installation_repositories" &&
    payload.action === "removed" &&
    installationId &&
    Array.isArray(payload.repositories_removed)
  ) {
    const now = new Date();
    const conns = await db
      .select({ id: wakeboxGitConnections.id })
      .from(wakeboxGitConnections)
      .where(eq(wakeboxGitConnections.githubInstallationId, installationId));
    for (const c of conns) {
      for (const removed of payload.repositories_removed) {
        const full = removed.full_name ?? "";
        const [owner, name] = full.split("/");
        if (!owner || !name) continue;
        await db
          .update(wakeboxAgentRepoBindings)
          .set({ revokedAt: now })
          .where(
            and(
              eq(wakeboxAgentRepoBindings.connectionId, c.id),
              eq(wakeboxAgentRepoBindings.repoOwner, owner),
              eq(wakeboxAgentRepoBindings.repoName, name),
            ),
          );
      }
    }
  }

  return Response.json({ ok: true, event: eventName });
}
