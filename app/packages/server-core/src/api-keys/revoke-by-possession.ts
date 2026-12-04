/**
 * Revoking an `iwk_` API key by presenting it.
 *
 * Holding a key is enough to revoke it. Whoever finds one (in a log, a paste,
 * a public repository, a former colleague's dotfiles) should be able to kill
 * it on the spot, without an account, without knowing which organization
 * minted it and without finding the person who did. The only thing the
 * request can do is end the key's access, which its holder could already
 * abuse far more than this, so possession is the whole authorization.
 *
 * The app (`POST /api/api-keys/revoke`) and the forge (`POST /oauth/revoke`)
 * both call this, so the two cannot disagree about which row a key is.
 */
import { and, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { apiKeys } from "../db/schema";
import { keyedHash, legacySha256Hex } from "../encryption";

/**
 * Domain label for the HMAC sub-key API keys are hashed under. Minting
 * (web's `http/domains/api-keys`), checking (web's `auth/api-auth.ts`, the
 * forge's `db/organizations.ts`) and revoking all read it from here.
 */
export const API_KEY_HASH_DOMAIN = "api-key";

export const API_KEY_PREFIX = "iwk_";

/**
 * Longer than any key we mint (the prefix and 43 base64url characters), short
 * enough that a stranger cannot make us hash a megabyte.
 */
const MAX_KEY_LENGTH = 256;

export interface RevokedApiKey {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly name: string;
  readonly prefix: string;
}

/**
 * Revoke the key `key` is, whichever organization it belongs to. Returns the
 * row this call revoked, or null when `key` is not one of ours or was already
 * revoked. An expired key, or one still on the legacy SHA-256 hash, is
 * revoked like any other: it costs nothing and leaves no doubt.
 */
export async function revokeApiKeyByPossession(
  key: string,
  now: Date = new Date(),
): Promise<RevokedApiKey | null> {
  if (!key.startsWith(API_KEY_PREFIX) || key.length > MAX_KEY_LENGTH) return null;
  const hashes = [await keyedHash(key, API_KEY_HASH_DOMAIN), await legacySha256Hex(key)];
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: now })
    .where(and(inArray(apiKeys.hashedKey, hashes), isNull(apiKeys.revokedAt)))
    .returning({
      id: apiKeys.id,
      organizationId: apiKeys.organizationId,
      userId: apiKeys.userId,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
    });
  return row ?? null;
}
