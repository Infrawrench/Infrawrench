// Short-lived credentials for `invoke` backends, sealed at rest: keys an
// `aws-lambda` backend signs with, or the token a `bearer-http` backend sends.
//
// The admin API seals a `DeployRouterCredentials` with AES-256-GCM under
// `CREDENTIALS_KEY` (32 random bytes, base64) before it reaches the
// credential's Durable Object, with the credential key as additional data so
// a sealed value moved to another key does not open. The object stores only
// `v1.<iv>.<ciphertext>`. An isolate keeps an opened credential at most 60 s
// and never past 60 s before it expires.

/** Keys an `aws-lambda` backend signs with. */
export interface SigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string | null;
  /** ISO 8601. */
  expiresAt: string;
  bearerToken?: never;
}

/** The token a `bearer-http` backend sends as it is. */
export interface BearerCredentials {
  bearerToken: string;
  /** ISO 8601. */
  expiresAt: string;
  accessKeyId?: never;
  secretAccessKey?: never;
  sessionToken?: never;
}

/** A `DeployRouterCredentials` (plugin-base): keys or a bearer token. */
export type RouterCredentials = SigningCredentials | BearerCredentials;

export function isBearerCredentials(value: RouterCredentials): value is BearerCredentials {
  return typeof value.bearerToken === "string";
}

/** A WebCrypto key (named this way: the package's types have no DOM `SecretKey`). */
export type SecretKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const CACHE_MS = 60_000;
/** A credential this close to expiry is treated as expired. */
const EXPIRY_MARGIN_MS = 60_000;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The AES-GCM key from `CREDENTIALS_KEY`, or null when it is unset or not 32 bytes. */
export async function credentialsKey(secret: string | undefined): Promise<SecretKey | null> {
  if (!secret) return null;
  let raw: Uint8Array;
  try {
    raw = fromBase64(secret.trim());
  } catch {
    return null;
  }
  if (raw.length !== 32) return null;
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function sealCredentials(
  key: SecretKey,
  credentialKey: string,
  value: RouterCredentials,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(credentialKey) },
    key,
    data,
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

/** The credentials, or null when the value does not open under this key and credential key. */
export async function openCredentials(
  key: SecretKey,
  credentialKey: string,
  sealed: string,
): Promise<RouterCredentials | null> {
  const [version, iv, body] = sealed.split(".");
  if (version !== "v1" || !iv || !body) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64(iv),
        additionalData: new TextEncoder().encode(credentialKey),
      },
      key,
      fromBase64(body),
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
    return credentialsProblem(parsed) === null ? (parsed as RouterCredentials) : null;
  } catch {
    return null;
  }
}

/** Why a body is not a `DeployRouterCredentials`, or null. */
export function credentialsProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "not an object";
  const v = value as Record<string, unknown>;
  if (v.bearerToken !== undefined) {
    if (typeof v.bearerToken !== "string" || v.bearerToken === "") return "bearerToken is empty";
    if (v.accessKeyId !== undefined || v.secretAccessKey !== undefined) {
      return "credentials are either keys or a bearer token, not both";
    }
    if (typeof v.expiresAt !== "string" || Number.isNaN(Date.parse(v.expiresAt))) {
      return "expiresAt is not a date";
    }
    return null;
  }
  if (typeof v.accessKeyId !== "string" || v.accessKeyId === "") return "accessKeyId is missing";
  if (typeof v.secretAccessKey !== "string" || v.secretAccessKey === "") {
    return "secretAccessKey is missing";
  }
  if (v.sessionToken !== null && typeof v.sessionToken !== "string") {
    return "sessionToken must be a string or null";
  }
  if (typeof v.expiresAt !== "string" || Number.isNaN(Date.parse(v.expiresAt))) {
    return "expiresAt is not a date";
  }
  return null;
}

/**
 * The credentials in a body that passed {@link credentialsProblem}, with
 * nothing else it carried.
 */
export function credentialsOf(v: Record<string, unknown>): RouterCredentials {
  if (typeof v.bearerToken === "string") {
    return { bearerToken: v.bearerToken, expiresAt: v.expiresAt as string };
  }
  return {
    accessKeyId: v.accessKeyId as string,
    secretAccessKey: v.secretAccessKey as string,
    sessionToken: (v.sessionToken as string | null) ?? null,
    expiresAt: v.expiresAt as string,
  };
}

/** Where sealed values live (the credential Durable Objects). */
export interface CredentialVault {
  get(credentialKey: string): Promise<string | null>;
  put(credentialKey: string, sealed: string): Promise<void>;
  delete(credentialKey: string): Promise<void>;
}

/** Opened credentials by key, for signing; a per-isolate cache over the vault. */
export class CredentialCache {
  private readonly entries = new Map<string, { value: RouterCredentials; until: number }>();

  constructor(
    private readonly vault: CredentialVault,
    private readonly key: SecretKey | null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Usable credentials for `credentialKey`, or null (missing, unreadable or expired). */
  async get(credentialKey: string): Promise<RouterCredentials | null> {
    const now = this.now();
    const cached = this.entries.get(credentialKey);
    if (cached && cached.until > now) return cached.value;
    this.entries.delete(credentialKey);
    if (this.key === null) return null;
    const sealed = await this.vault.get(credentialKey);
    if (sealed === null) return null;
    const value = await openCredentials(this.key, credentialKey, sealed);
    if (value === null) return null;
    const expires = Date.parse(value.expiresAt) - EXPIRY_MARGIN_MS;
    if (expires <= now) return null;
    this.entries.set(credentialKey, { value, until: Math.min(now + CACHE_MS, expires) });
    return value;
  }

  forget(credentialKey: string): void {
    this.entries.delete(credentialKey);
  }
}
