/**
 * The forge's own GitHub App: what a link to a GitHub repository acts
 * through. Not the app's GitHub App (CI's), which has its own webhook
 * address at app.infrawrench.com; this one sends its webhooks here
 * (`webhook.ts`) and is set up by the `GITHUB_SYNC_*` secrets.
 *
 * - **As the app**: an RS256 JWT signed with its private key (WebCrypto, so
 *   no Node `crypto`), exchanged for an installation token scoped to the one
 *   repository a run works on. Tokens are kept in this isolate until five
 *   minutes before they expire.
 * - **As a person**: the app's user authorization (OAuth). The browser goes
 *   to GitHub with a `state` bound to the person's session (`accounts.ts`),
 *   and the code that comes back is exchanged here for an access token that
 *   lasts eight hours and a refresh token.
 *
 * Every request goes to a constant host, never follows a redirect, and
 * fails with a fixed sentence (`GitHubError`): nothing GitHub answered, and
 * no token, reaches a log or a row.
 */
import { Option, Schema } from "effect";
import type { Env } from "../env";
import { GITHUB_API, GITHUB_API_VERSION, GitHubError, errorKind } from "../import/github";

const GITHUB_WEB = "https://github.com";
const USER_AGENT = "infrawrench-git-sync";
const REQUEST_TIMEOUT_MS = 15_000;
/** An installation token is renewed this long before GitHub says it expires. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

export interface GithubAppConfig {
  readonly appId: string;
  /** The app's URL name, for its install page. */
  readonly slug: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** PEM, PKCS#1 (as GitHub hands it out) or PKCS#8. */
  readonly privateKey: string;
  readonly webhookSecret: string;
}

/** The app's settings, or null while any is missing: GitHub sync is then off. */
export const githubAppConfig = (env: Env): GithubAppConfig | null => {
  const appId = env.GITHUB_SYNC_APP_ID?.trim();
  const slug = env.GITHUB_SYNC_APP_SLUG?.trim();
  const clientId = env.GITHUB_SYNC_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_SYNC_CLIENT_SECRET?.trim();
  const privateKey = env.GITHUB_SYNC_PRIVATE_KEY?.trim();
  const webhookSecret = env.GITHUB_SYNC_WEBHOOK_SECRET?.trim();
  if (!appId || !slug || !clientId || !clientSecret || !privateKey || !webhookSecret) return null;
  return { appId, slug, clientId, clientSecret, privateKey, webhookSecret };
};

/** Where a person installs the app on an account or picks more repositories for it. */
export const installAppUrl = (config: GithubAppConfig): string =>
  `${GITHUB_WEB}/apps/${encodeURIComponent(config.slug)}/installations/new`;

/** The `fetch` the module calls: the Worker's, or a test's. */
export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GithubAppDeps {
  readonly fetch: GithubFetch;
  readonly now: () => number;
}

export const githubAppDeps = (): GithubAppDeps => ({
  fetch: (url, init) => fetch(url, init),
  now: Date.now,
});

// ---------------------------------------------------------------------------
// The app's JWT
// ---------------------------------------------------------------------------

const base64url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** DER's length octets. */
const derLength = (length: number): number[] => {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
};

const der = (tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> => {
  const head = [tag, ...derLength(content.length)];
  const out = new Uint8Array(head.length + content.length);
  out.set(head, 0);
  out.set(content, head.length);
  return out;
};

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** `AlgorithmIdentifier { rsaEncryption, NULL }`. */
const RSA_ALGORITHM = Uint8Array.of(
  0x30,
  0x0d,
  0x06,
  0x09,
  0x2a,
  0x86,
  0x48,
  0x86,
  0xf7,
  0x0d,
  0x01,
  0x01,
  0x01,
  0x05,
  0x00,
);

/**
 * The key as PKCS#8 DER, which is what WebCrypto imports. GitHub hands out
 * PKCS#1 (`BEGIN RSA PRIVATE KEY`): that is wrapped as
 * `PrivateKeyInfo { version 0, rsaEncryption, OCTET STRING pkcs1 }`.
 */
export const pkcs8Of = (pem: string): Uint8Array<ArrayBuffer> => {
  const text = pem.includes("\\n") ? pem.replace(/\\n/g, "\n") : pem;
  const pkcs1 = /-----BEGIN RSA PRIVATE KEY-----/.test(text);
  const body = text.replace(/-----(BEGIN|END) (RSA )?PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (!pkcs1) return bytes;
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  return der(0x30, concat(version, RSA_ALGORITHM, der(0x04, bytes)));
};

let keyCache: { readonly pem: string; readonly key: Promise<CryptoKey> } | null = null;

const signingKey = (pem: string): Promise<CryptoKey> => {
  if (keyCache?.pem !== pem) {
    const key = crypto.subtle.importKey(
      "pkcs8",
      pkcs8Of(pem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    keyCache = { pem, key };
  }
  return keyCache.key;
};

/**
 * The app's JWT: valid from a minute ago for nine minutes (GitHub takes ten
 * at most), issued by the app's client id, which GitHub recommends over the
 * numeric app id.
 */
export const appJwt = async (config: GithubAppConfig, now: number): Promise<string> => {
  const seconds = Math.floor(now / 1000);
  const header = base64url(utf8(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = base64url(
    utf8(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: config.clientId })),
  );
  const signed = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    await signingKey(config.privateKey),
    utf8(signed),
  );
  return `${signed}.${base64url(new Uint8Array(signature))}`;
};

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  body: unknown,
  status: number,
): S["Type"] => {
  const decoded = Schema.decodeUnknownOption(schema)(body);
  if (Option.isNone(decoded)) throw new GitHubError("invalid", status);
  return decoded.value;
};

const send = async (
  deps: GithubAppDeps,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<Response> => {
  try {
    return await deps.fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // What `fetch` throws can quote the request: none of it is kept.
    throw new GitHubError("unavailable", 0);
  }
};

const apiHeaders = (authorization: string): Record<string, string> => ({
  authorization,
  accept: "application/vnd.github+json",
  "x-github-api-version": GITHUB_API_VERSION,
  "user-agent": USER_AGENT,
});

// ---------------------------------------------------------------------------
// Installation tokens
// ---------------------------------------------------------------------------

const InstallationToken = Schema.Struct({ token: Schema.String, expires_at: Schema.String });

const installationTokens = new Map<string, { readonly token: string; readonly until: number }>();

/**
 * A token of the installation, limited to one repository when `repositoryId`
 * is given. Kept in this isolate until shortly before it expires.
 */
export const installationToken = async (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  installationId: number,
  repositoryId: number | null,
): Promise<string> => {
  const key = `${config.appId}:${installationId}:${repositoryId ?? "*"}`;
  const cached = installationTokens.get(key);
  if (cached && cached.until > deps.now()) return cached.token;
  const response = await send(
    deps,
    `${GITHUB_API}/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`,
    {
      method: "POST",
      headers: {
        ...apiHeaders(`Bearer ${await appJwt(config, deps.now())}`),
        "content-type": "application/json",
      },
      body: JSON.stringify(repositoryId === null ? {} : { repository_ids: [repositoryId] }),
    },
  );
  if (response.status !== 201 && response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new GitHubError(errorKind(response.status), response.status);
  }
  const body = decode(InstallationToken, await response.json().catch(() => null), 201);
  const expires = Date.parse(body.expires_at);
  installationTokens.set(key, {
    token: body.token,
    until: (Number.isFinite(expires) ? expires : deps.now() + 3_600_000) - TOKEN_MARGIN_MS,
  });
  return body.token;
};

/** Drops a cached installation token GitHub refused, so the next call mints another. */
export const forgetInstallationTokens = (installationId: number): void => {
  for (const key of [...installationTokens.keys()]) {
    if (key.split(":")[1] === String(installationId)) installationTokens.delete(key);
  }
};

// ---------------------------------------------------------------------------
// A person's authorization (OAuth)
// ---------------------------------------------------------------------------

/** A PKCE verifier: 32 random bytes, base64url (43 characters). */
export const newCodeVerifier = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

const codeChallenge = async (verifier: string): Promise<string> =>
  base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(verifier))));

/**
 * Where the browser goes to authorize the app for the person, with PKCE
 * (`S256`), which GitHub supports for GitHub Apps and recommends.
 */
export const authorizeUrl = async (
  config: GithubAppConfig,
  redirectUri: string,
  state: string,
  verifier: string,
): Promise<string> => {
  const url = new URL(`${GITHUB_WEB}/login/oauth/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("allow_signup", "false");
  return url.toString();
};

export interface UserTokens {
  readonly accessToken: string;
  /** Null when the app's tokens do not expire. */
  readonly refreshToken: string | null;
  /** Milliseconds since the epoch, or null for a token that does not expire. */
  readonly expiresAt: number | null;
}

const TokenAnswer = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Finite),
  error: Schema.optional(Schema.String),
});

/** GitHub answers a refused exchange with 200 and an `error` in practice, or another status: both are failures here. */
const exchange = async (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  fields: Record<string, string>,
): Promise<UserTokens> => {
  const response = await send(deps, `${GITHUB_WEB}/login/oauth/access_token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": USER_AGENT,
    },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...fields,
    }).toString(),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new GitHubError(errorKind(response.status), response.status);
  }
  const body = decode(TokenAnswer, await response.json().catch(() => null), 200);
  if (body.error !== undefined || body.access_token === undefined) {
    throw new GitHubError("unauthorized", 200);
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: body.expires_in === undefined ? null : deps.now() + body.expires_in * 1000,
  };
};

export const exchangeUserCode = (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  code: string,
  redirectUri: string,
  verifier: string,
): Promise<UserTokens> =>
  exchange(config, deps, { code, redirect_uri: redirectUri, code_verifier: verifier });

export const refreshUserTokens = (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  refreshToken: string,
): Promise<UserTokens> =>
  exchange(config, deps, { grant_type: "refresh_token", refresh_token: refreshToken });

// ---------------------------------------------------------------------------
// What a person's token reaches
// ---------------------------------------------------------------------------

const Viewer = Schema.Struct({ id: Schema.Finite, login: Schema.String });
export type GithubViewer = typeof Viewer.Type;

const Installation = Schema.Struct({
  id: Schema.Finite,
  account: Schema.optional(
    Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.optional(Schema.String) })),
  ),
});
const Installations = Schema.Struct({ installations: Schema.Array(Installation) });

const Repository = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  owner: Schema.Struct({ login: Schema.String }),
  private: Schema.optional(Schema.Boolean),
  default_branch: Schema.optional(Schema.NullOr(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
  permissions: Schema.optional(
    Schema.Struct({
      admin: Schema.optional(Schema.Boolean),
      push: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type GithubRepository = typeof Repository.Type;
const Repositories = Schema.Struct({ repositories: Schema.Array(Repository) });

const getAs = async <S extends Schema.Top & { readonly DecodingServices: never }>(
  deps: GithubAppDeps,
  token: string,
  path: string,
  schema: S,
): Promise<S["Type"]> => {
  const response = await send(deps, `${GITHUB_API}${path}`, {
    method: "GET",
    headers: apiHeaders(`Bearer ${token}`),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new GitHubError(errorKind(response.status), response.status);
  }
  return decode(schema, await response.json().catch(() => null), 200);
};

/** Who a person's token is. */
export const viewer = (deps: GithubAppDeps, token: string): Promise<GithubViewer> =>
  getAs(deps, token, "/user", Viewer);

/** Most installations and repositories listed for the picker. */
const MAX_PAGES = 10;

export interface GithubInstallationRepositories {
  readonly installationId: number;
  readonly account: string | null;
  readonly repositories: readonly GithubRepository[];
}

/**
 * The repositories the app is installed on that the person can reach, by
 * installation: what the link picker offers. At most a thousand each.
 */
export const reachableRepositories = async (
  deps: GithubAppDeps,
  token: string,
): Promise<GithubInstallationRepositories[]> => {
  const { installations } = await getAs(
    deps,
    token,
    "/user/installations?per_page=100",
    Installations,
  );
  const out: GithubInstallationRepositories[] = [];
  for (const installation of installations.slice(0, 50)) {
    const repositories: GithubRepository[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { repositories: batch } = await getAs(
        deps,
        token,
        `/user/installations/${installation.id}/repositories?per_page=100&page=${page}`,
        Repositories,
      );
      repositories.push(...batch);
      if (batch.length < 100) break;
    }
    out.push({
      installationId: installation.id,
      account: installation.account?.login ?? null,
      repositories,
    });
  }
  return out;
};
