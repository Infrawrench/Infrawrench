/**
 * Accepted cryptography assets (`crypto_dismissals`).
 *
 * An asset is not a row (the inventory is recomputed on every read), so
 * "dismiss this" is a decision recorded against `cryptoAssetKey` and replayed
 * by the feed, which moves the matching assets out of the list and the
 * counts. Not a delete: the note and the author stay, the asset keeps being
 * computed, and the feed reports it back as dismissed, so an accepted risk
 * stays reviewable. The posture dismissals' shape, with one key in place of
 * `(resourceId, ruleId)`.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  CRYPTO_ASSET_KEY_PATTERN,
  CRYPTO_DISMISSAL_REASON_MAX_LENGTH,
  type CryptoDismissal,
} from "@infrawrench/client-core";
import { db } from "../db/client";
import { cryptoDismissals, users } from "../db/schema";
import { CryptoInputError } from "./errors";

interface DismissalRow {
  assetKey: string;
  reason: string | null;
  dismissedByName: string | null;
  dismissedByEmail: string | null;
  dismissedAt: Date;
}

/** `dismissedBy` is a name, not an id: every surface renders it directly. */
function toDismissal(row: DismissalRow): CryptoDismissal {
  return {
    assetKey: row.assetKey,
    reason: row.reason,
    dismissedBy: row.dismissedByName || row.dismissedByEmail || null,
    dismissedAt: row.dismissedAt.toISOString(),
  };
}

/** A function, so importing this module does not touch schema columns. */
function selection() {
  return {
    assetKey: cryptoDismissals.assetKey,
    reason: cryptoDismissals.reason,
    dismissedByName: users.displayName,
    dismissedByEmail: users.email,
    dismissedAt: cryptoDismissals.dismissedAt,
  };
}

/** Every dismissal the organisation has recorded, most recent first. */
export async function listCryptoDismissals(organizationId: string): Promise<CryptoDismissal[]> {
  const rows = await db
    .select(selection())
    .from(cryptoDismissals)
    .leftJoin(users, eq(users.id, cryptoDismissals.dismissedBy))
    .where(eq(cryptoDismissals.organizationId, organizationId))
    .orderBy(desc(cryptoDismissals.dismissedAt));
  return rows.map(toDismissal);
}

/** An empty or whitespace-only note is stored as "no note", never as `""`. */
export function normalizeCryptoDismissalReason(reason: string | null | undefined): string | null {
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  if (trimmed === "") return null;
  return trimmed.slice(0, CRYPTO_DISMISSAL_REASON_MAX_LENGTH);
}

function checkedKey(assetKey: string): string {
  const key = assetKey.trim();
  if (!CRYPTO_ASSET_KEY_PATTERN.test(key)) {
    throw new CryptoInputError("assetKey is not an asset key");
  }
  return key;
}

export interface DismissCryptoAssetInput {
  assetKey: string;
  reason?: string | null | undefined;
  /** Who is accepting it; null for an API-key caller with no user. */
  userId?: string | null | undefined;
}

/**
 * Accept an asset. Idempotent: dismissing something already dismissed
 * rewrites the note, the author and the time, so a retried request lands one
 * row and not an error.
 */
export async function dismissCryptoAsset(
  organizationId: string,
  input: DismissCryptoAssetInput,
): Promise<CryptoDismissal> {
  const assetKey = checkedKey(input.assetKey);
  const values = {
    reason: normalizeCryptoDismissalReason(input.reason),
    dismissedBy: input.userId ?? null,
    dismissedAt: new Date(),
  };
  await db
    .insert(cryptoDismissals)
    .values({ id: randomUUID(), organizationId, assetKey, ...values })
    .onConflictDoUpdate({
      target: [cryptoDismissals.organizationId, cryptoDismissals.assetKey],
      set: values,
    });
  const [record] = await db
    .select(selection())
    .from(cryptoDismissals)
    .leftJoin(users, eq(users.id, cryptoDismissals.dismissedBy))
    .where(
      and(
        eq(cryptoDismissals.organizationId, organizationId),
        eq(cryptoDismissals.assetKey, assetKey),
      ),
    )
    .limit(1);
  if (!record) throw new Error("Failed to dismiss the asset");
  return toDismissal(record);
}

/** Undo a dismissal. False when the key was never dismissed, which the route answers as 404. */
export async function restoreCryptoAsset(
  organizationId: string,
  assetKey: string,
): Promise<boolean> {
  const removed = await db
    .delete(cryptoDismissals)
    .where(
      and(
        eq(cryptoDismissals.organizationId, organizationId),
        eq(cryptoDismissals.assetKey, assetKey.trim()),
      ),
    )
    .returning({ id: cryptoDismissals.id });
  return removed.length > 0;
}
