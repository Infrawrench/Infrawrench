/**
 * Email notifications on git.infrawrench.com: which kinds there are, what a
 * person's settings say, and the link that stops them.
 *
 * The forge's Worker decides who is told about a change and queues a row
 * for each (`git_notifications`); the app's poller mails them, because the
 * Worker holds no mail key. Both import this module, so the kinds, the
 * defaults and the unsubscribe token have one definition. It is pure
 * (WebCrypto and `TextEncoder` only), so it runs in a Worker, in Node and
 * in a test alike.
 */

/**
 * Why a person is told about a change, the most specific first: when one
 * change gives a person several reasons, the first one they have left on is
 * the one the message carries, and they get one message.
 *
 * - `mention`: a description or a comment names them (`@username`).
 * - `assigned`: someone assigned them an issue or a branch.
 * - `review`: someone reviewed a branch they proposed.
 * - `state`: an issue or a branch of theirs was closed, reopened or merged
 *   by someone else.
 * - `comment`: a comment on an issue or a branch they take part in (they
 *   opened it, are assigned to it or commented on it).
 */
export const GIT_NOTIFICATION_KINDS = [
  "mention",
  "assigned",
  "review",
  "state",
  "comment",
] as const;
export type GitNotificationKind = (typeof GIT_NOTIFICATION_KINDS)[number];

export const isGitNotificationKind = (value: unknown): value is GitNotificationKind =>
  typeof value === "string" && (GIT_NOTIFICATION_KINDS as readonly string[]).includes(value);

/**
 * What happened, as the message words it. A kind says why the person is
 * told; this says what they are told.
 */
export const GIT_NOTIFICATION_ACTIONS = [
  "opened",
  "commented",
  "assigned",
  "approved",
  "changes_requested",
  "reviewed",
  "closed",
  "reopened",
  "merged",
] as const;
export type GitNotificationAction = (typeof GIT_NOTIFICATION_ACTIONS)[number];

/** A person's settings: whether mail is sent at all, and for which kinds. */
export interface GitNotificationSettings {
  email: boolean;
  kinds: Record<GitNotificationKind, boolean>;
}

/** Everything on: what a person who has never opened the page has. */
export const DEFAULT_GIT_NOTIFICATION_SETTINGS: GitNotificationSettings = {
  email: true,
  kinds: { mention: true, assigned: true, review: true, state: true, comment: true },
};

/**
 * Settings from what is stored: whether mail is on, and the kinds turned
 * off. Stored as the kinds that are off, so a kind added later is on for
 * everyone who has not said otherwise. Null is no row: the defaults.
 */
export function gitNotificationSettingsOf(
  stored: { emailEnabled: boolean; disabledKinds: readonly string[] } | null | undefined,
): GitNotificationSettings {
  if (!stored) {
    return {
      email: DEFAULT_GIT_NOTIFICATION_SETTINGS.email,
      kinds: { ...DEFAULT_GIT_NOTIFICATION_SETTINGS.kinds },
    };
  }
  const off = new Set(stored.disabledKinds);
  const kinds = { ...DEFAULT_GIT_NOTIFICATION_SETTINGS.kinds };
  for (const kind of GIT_NOTIFICATION_KINDS) kinds[kind] = !off.has(kind);
  return { email: stored.emailEnabled, kinds };
}

/** The kinds a person has turned off, in the order of {@link GIT_NOTIFICATION_KINDS}. */
export const disabledGitNotificationKinds = (
  settings: GitNotificationSettings,
): GitNotificationKind[] => GIT_NOTIFICATION_KINDS.filter((kind) => !settings.kinds[kind]);

/**
 * The reason a person is mailed for, of the reasons a change gives them: the
 * first, in the order of {@link GIT_NOTIFICATION_KINDS}, that they have left
 * on. Null when mail is off or none of the reasons is one they want.
 */
export function wantedGitNotificationKind(
  settings: GitNotificationSettings,
  reasons: Iterable<GitNotificationKind>,
): GitNotificationKind | null {
  if (!settings.email) return null;
  const given = new Set(reasons);
  return GIT_NOTIFICATION_KINDS.find((kind) => given.has(kind) && settings.kinds[kind]) ?? null;
}

/** How much of a comment travels in a message. */
export const GIT_NOTIFICATION_EXCERPT_LENGTH = 2000;

/** A text cut to what a message carries, on a character boundary. */
export function gitNotificationExcerpt(text: string): string {
  const trimmed = text.trim();
  const characters = [...trimmed];
  if (characters.length <= GIT_NOTIFICATION_EXCERPT_LENGTH) return trimmed;
  return `${characters.slice(0, GIT_NOTIFICATION_EXCERPT_LENGTH).join("").trimEnd()}…`;
}

/**
 * The usernames a text names (`@ada`), lowercased, in the order they appear,
 * each once, at most `limit`. The same boundaries as the forge's Mentions
 * list (`mentionPattern` in the Worker's `db/workspace.ts`): an `@` that
 * follows a letter, a digit, `_`, `.` or `-` is part of an address or a
 * package name, and the name is every character a username can have after
 * it, less the full stop that ends a sentence.
 */
export function gitMentionedUsernames(text: string, limit = 20): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(^|[^a-z0-9_.-])@([a-z0-9_][a-z0-9._-]*)/gi)) {
    const username = match[2]!.replace(/\.+$/, "").toLowerCase();
    if (username === "" || found.includes(username)) continue;
    found.push(username);
    if (found.length >= limit) break;
  }
  return found;
}

/** Where a mail client's unsubscribe button posts, and where the Worker answers it. */
export const GIT_NOTIFICATION_UNSUBSCRIBE_PATH = "/-/notifications/unsubscribe";

/** Separates this use of the key from any other the same secret may get. */
const UNSUBSCRIBE_LABEL = "infrawrench git notification unsubscribe v1\n";

const MIN_KEY_LENGTH = 32;
const MAX_TOKEN_LENGTH = 512;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function unsubscribeKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  if (secret.length < MIN_KEY_LENGTH) {
    throw new Error(`The unsubscribe key must be at least ${MIN_KEY_LENGTH} characters.`);
  }
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

/**
 * The token of a person's unsubscribe link: `<user id>.<signature>`, both
 * base64url, the signature HMAC-SHA256 over a label and the id under the
 * key the app and the Worker share (`GIT_JOB_TOKEN_KEY`). It does not
 * expire and nothing is stored for it: all it can do is turn that person's
 * mail off, which they turn back on in their settings.
 */
export async function signGitUnsubscribeToken(secret: string, userId: string): Promise<string> {
  if (userId === "") throw new Error("An unsubscribe token names a person.");
  const payload = toBase64Url(encoder.encode(userId));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await unsubscribeKey(secret, "sign"),
    encoder.encode(`${UNSUBSCRIBE_LABEL}${payload}`),
  );
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

/** The person a token names, or null for anything that was not signed with the key. */
export async function verifyGitUnsubscribeToken(
  secret: string,
  token: string,
): Promise<string | null> {
  if (token.length > MAX_TOKEN_LENGTH) return null;
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0) return null;
  const signed = fromBase64Url(signature);
  const named = fromBase64Url(payload);
  if (!signed || !named) return null;
  let key: CryptoKey;
  try {
    key = await unsubscribeKey(secret, "verify");
  } catch {
    return null;
  }
  const good = await crypto.subtle.verify(
    "HMAC",
    key,
    signed,
    encoder.encode(`${UNSUBSCRIBE_LABEL}${payload}`),
  );
  if (!good) return null;
  try {
    return decoder.decode(named) || null;
  } catch {
    return null;
  }
}
