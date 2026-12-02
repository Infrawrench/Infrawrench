/**
 * A person's GitHub account, connected through the forge's GitHub App
 * (`git_github_accounts`): the sign-in's `state` and PKCE verifier while it
 * is under way, then GitHub's id and login and the sealed tokens.
 *
 * - **The `state` belongs to a session.** A sign-in is begun by a signed-in
 *   person and finished only in a request carrying that person's session
 *   (`callback.ts`), so a link with somebody else's `code` and `state`
 *   connects nothing to whoever follows it. A `state` lasts ten minutes and
 *   is spent once.
 * - **The tokens** (and the verifier, before them) are one JSON object
 *   sealed with server-core's `encrypt`, bound to the row
 *   (`gitGithubAccount:<userId>:credentials`). They are read in one place,
 *   `userToken`, which renews an access token that is about to expire.
 * - **One account here per GitHub account.** Connecting a GitHub account
 *   that is someone else's here is refused, since it decides whose
 *   activity on GitHub is theirs here.
 */
import { eq, sql } from "drizzle-orm";
import { gitGithubAccounts } from "@infrawrench/server-core/db/schema";
import { buildAad, decrypt, encrypt } from "@infrawrench/server-core/encryption";
import { db, isUniqueViolation } from "../db/client";
import {
  type GithubAppConfig,
  type GithubAppDeps,
  type UserTokens,
  authorizeUrl,
  exchangeUserCode,
  newCodeVerifier,
  refreshUserTokens,
  viewer,
} from "./app";

export type GithubAccountRow = typeof gitGithubAccounts.$inferSelect;

const STATE_MS = 10 * 60 * 1000;
/** An access token is renewed when it has less than this left. */
const RENEW_MS = 5 * 60 * 1000;

interface Sealed {
  readonly verifier?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string | null;
}

const aad = (userId: string): string => buildAad("gitGithubAccount", userId, "credentials");

const seal = async (userId: string, value: Sealed) => {
  const sealed = await encrypt(JSON.stringify(value), aad(userId));
  return { credentialsCiphertext: sealed.ciphertext, credentialsIv: sealed.iv };
};

const open = async (row: GithubAccountRow): Promise<Sealed | null> => {
  if (!row.credentialsCiphertext || !row.credentialsIv) return null;
  try {
    return JSON.parse(
      await decrypt(row.credentialsCiphertext, row.credentialsIv, aad(row.userId)),
    ) as Sealed;
  } catch {
    return null;
  }
};

export const getGithubAccount = async (userId: string): Promise<GithubAccountRow | null> => {
  const [row] = await db
    .select()
    .from(gitGithubAccounts)
    .where(eq(gitGithubAccounts.userId, userId));
  return row ?? null;
};

/** Whether the person has a connected account (not just a sign-in under way). */
export const isConnected = (row: GithubAccountRow | null): boolean =>
  row !== null && row.githubUserId !== null && row.connectedAt !== null;

/** A path on this site to go back to, or the fallback: never another origin. */
export const safeReturnTo = (value: string | null | undefined, fallback: string): string =>
  typeof value === "string" && /^\/(?![/\\])[^\s]*$/.test(value) && value.length <= 512
    ? value
    : fallback;

/**
 * Begins a sign-in: a fresh `state` and verifier on the person's row (the
 * tokens of an account already connected are kept until the new ones
 * arrive). Answers where to send the browser.
 */
export const beginGithubSignIn = async (
  config: GithubAppConfig,
  userId: string,
  redirectUri: string,
  returnTo: string,
): Promise<string> => {
  const state = newCodeVerifier();
  const verifier = newCodeVerifier();
  const existing = await getGithubAccount(userId);
  const kept = existing ? await open(existing) : null;
  const sealed = await seal(userId, { ...(kept ?? {}), verifier });
  const values = {
    oauthState: state,
    oauthStateExpiresAt: sql`now() + make_interval(secs => ${STATE_MS / 1000})`,
    returnTo,
    ...sealed,
    updatedAt: sql`now()`,
  };
  await db
    .insert(gitGithubAccounts)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: gitGithubAccounts.userId, set: values });
  return authorizeUrl(config, redirectUri, state, verifier);
};

export type SignInOutcome =
  | { readonly kind: "connected"; readonly returnTo: string }
  | { readonly kind: "failed"; readonly returnTo: string }
  /** The GitHub account is connected to someone else here. */
  | { readonly kind: "taken"; readonly returnTo: string };

/**
 * Finishes a sign-in begun by `userId` with this `state`: the `state` is
 * spent whatever happens, the code exchanged with the verifier, and the
 * GitHub account read and recorded.
 */
export const completeGithubSignIn = async (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  userId: string,
  state: string,
  code: string | null,
  redirectUri: string,
  fallback: string,
): Promise<SignInOutcome | null> => {
  if (state === "") return null;
  // Spend the state first: a second request with it finds nothing.
  const [row] = await db
    .update(gitGithubAccounts)
    .set({ oauthState: null, oauthStateExpiresAt: null })
    .where(
      sql`${gitGithubAccounts.userId} = ${userId} and ${gitGithubAccounts.oauthState} = ${state} and ${gitGithubAccounts.oauthStateExpiresAt} > now()`,
    )
    .returning();
  if (!row) return null;
  const returnTo = safeReturnTo(row.returnTo, fallback);
  const sealed = await open(row);
  if (!code || !sealed?.verifier) return { kind: "failed", returnTo };
  let tokens: UserTokens;
  let who: { readonly id: number; readonly login: string };
  try {
    tokens = await exchangeUserCode(config, deps, code, redirectUri, sealed.verifier);
    who = await viewer(deps, tokens.accessToken);
  } catch {
    return { kind: "failed", returnTo };
  }
  try {
    await db
      .update(gitGithubAccounts)
      .set({
        githubUserId: who.id,
        login: who.login,
        ...(await seal(userId, {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
        })),
        tokenExpiresAt: tokens.expiresAt === null ? null : new Date(tokens.expiresAt),
        connectedAt: sql`now()`,
        returnTo: null,
        updatedAt: sql`now()`,
      })
      .where(eq(gitGithubAccounts.userId, userId));
  } catch (error) {
    if (isUniqueViolation(error)) return { kind: "taken", returnTo };
    throw error;
  }
  return { kind: "connected", returnTo };
};

/** Disconnects the person's GitHub account: the row and its tokens go. */
export const disconnectGithubAccount = async (userId: string): Promise<boolean> => {
  const rows = await db
    .delete(gitGithubAccounts)
    .where(eq(gitGithubAccounts.userId, userId))
    .returning({ userId: gitGithubAccounts.userId });
  return rows.length > 0;
};

/**
 * The person's GitHub access token, renewed first when it has less than
 * five minutes left. Null when they have none, or it cannot be renewed (the
 * person then connects again; the row says nothing more).
 */
export const userToken = async (
  config: GithubAppConfig,
  deps: GithubAppDeps,
  userId: string,
): Promise<string | null> => {
  const row = await getGithubAccount(userId);
  if (!row || !isConnected(row)) return null;
  const sealed = await open(row);
  if (!sealed?.accessToken) return null;
  const expires = row.tokenExpiresAt?.getTime() ?? null;
  if (expires === null || expires - RENEW_MS > deps.now()) return sealed.accessToken;
  if (!sealed.refreshToken) return null;
  let tokens: UserTokens;
  try {
    tokens = await refreshUserTokens(config, deps, sealed.refreshToken);
  } catch {
    return null;
  }
  // GitHub spends the refresh token with the access token it renews: the new pair replaces both.
  await db
    .update(gitGithubAccounts)
    .set({
      ...(await seal(userId, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      })),
      tokenExpiresAt: tokens.expiresAt === null ? null : new Date(tokens.expiresAt),
      updatedAt: sql`now()`,
    })
    .where(eq(gitGithubAccounts.userId, userId));
  return tokens.accessToken;
};
