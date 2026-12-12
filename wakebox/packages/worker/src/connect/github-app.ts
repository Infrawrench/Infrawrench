/**
 * GitHub App OAuth, installation token minting (pure WebCrypto RS256 with
 * PKCS#1 -> PKCS#8 wrapping), and `X-Hub-Signature-256` webhook handling for
 * Wakebox White-Label Git Connect (`connect.wakebox.io` & custom domains).
 */
import { eq } from "drizzle-orm";
import { buildAad, encrypt } from "@infrawrench/server-core/encryption";
import {
  wakeboxAgentRepoBindings,
  wakeboxConnectSessions,
  wakeboxGitConnections,
} from "@infrawrench/server-core/db/wakebox-schema";
import { db, newId } from "../db/client";
import { connectOrigin, type Env } from "../env";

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

/** Starts the GitHub App installation + OAuth authorization flow for a Connect session. */
export async function handleGithubOAuthStart(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sessionId")?.trim();
  if (!sessionId) return new Response("Missing sessionId", { status: 400 });

  const slug = env.GITHUB_APP_SLUG || "wakebox-connect";
  const target = new URL(`https://github.com/apps/${encodeURIComponent(slug)}/installations/new`);
  target.searchParams.set("state", sessionId);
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
    return Response.redirect(`${baseConnect}/`, 302);
  }

  const [session] = await db
    .select()
    .from(wakeboxConnectSessions)
    .where(eq(wakeboxConnectSessions.id, state))
    .limit(1);

  if (!session) {
    return new Response("Connect session not found or expired", { status: 404 });
  }

  let externalLogin = "github-user";
  let oauthTokenPayload: Record<string, unknown> = {
    installationId: installationId ?? null,
  };

  if (code && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET) {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "wakebox-connect/1.0",
      },
      body: JSON.stringify({
        client_id: env.GITHUB_APP_CLIENT_ID,
        client_secret: env.GITHUB_APP_CLIENT_SECRET,
        code,
      }),
    });
    if (tokenRes.ok) {
      const tokenJson = (await tokenRes.json()) as {
        readonly access_token?: string;
        readonly refresh_token?: string;
        readonly scope?: string;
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

  const connectionId = newId("wbgc");
  const sealed = await encrypt(
    JSON.stringify(oauthTokenPayload),
    buildAad("wakeboxGitConnection", session.orgId, connectionId),
  );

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

  const redirectTo = session.returnUrl || `${baseConnect}/s/${encodeURIComponent(session.id)}`;
  return Response.redirect(redirectTo, 302);
}

/** Handles signed GitHub App webhooks (`installation`, `installation_repositories`). */
export async function handleGithubWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const secret = env.GITHUB_APP_WEBHOOK_SECRET;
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
  }

  return Response.json({ ok: true, event: eventName });
}
