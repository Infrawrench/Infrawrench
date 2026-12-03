/**
 * Accepted code assets (`code_crypto_dismissals`).
 *
 * A dismissal names a repository by its name and an asset by
 * `cryptoAssetKey`, with no foreign key to either: the key is made of the
 * file, the rule, the algorithm and the matched call (not the line), so the
 * decision stays through rescans, code moving above the asset, a scanner
 * version, and the repository being taken off the list and put back. It is
 * replayed by the asset list, which moves the asset out of the counts and
 * reports it under `dismissed=true`. Not a delete.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { CRYPTO_ASSET_KEY_PATTERN, type CryptoDismissal } from "@infrawrench/client-core";

import { normalizeCryptoDismissalReason } from "../crypto/dismissals.js";
import { CryptoInputError } from "../crypto/errors.js";
import { db } from "../db/client.js";
import { codeCryptoDismissals, codeCryptoRepositories, users } from "../db/schema.js";

/** How a repository is named in a dismissal: GitHub names are case-insensitive. */
export function dismissalRepo(repo: string): string {
  return repo.trim().toLowerCase();
}

async function repositoryName(organizationId: string, repositoryId: string): Promise<string> {
  const [row] = await db
    .select({ repo: codeCryptoRepositories.repo })
    .from(codeCryptoRepositories)
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        eq(codeCryptoRepositories.id, repositoryId),
      ),
    )
    .limit(1);
  if (!row) throw new CryptoInputError("Unknown repository", 404);
  return dismissalRepo(row.repo);
}

function checkedKey(assetKey: string): string {
  const key = assetKey.trim();
  if (!CRYPTO_ASSET_KEY_PATTERN.test(key)) {
    throw new CryptoInputError("assetKey is not an asset key");
  }
  return key;
}

export interface DismissCodeCryptoAssetInput {
  repositoryId: string;
  assetKey: string;
  reason?: string | null | undefined;
  userId?: string | null | undefined;
}

/** Accept an asset. Idempotent: dismissing again rewrites the note, the author and the time. */
export async function dismissCodeCryptoAsset(
  organizationId: string,
  input: DismissCodeCryptoAssetInput,
): Promise<CryptoDismissal & { repo: string }> {
  const assetKey = checkedKey(input.assetKey);
  const repo = await repositoryName(organizationId, input.repositoryId);
  const values = {
    reason: normalizeCryptoDismissalReason(input.reason),
    dismissedBy: input.userId ?? null,
    dismissedAt: new Date(),
  };
  await db
    .insert(codeCryptoDismissals)
    .values({ id: randomUUID(), organizationId, repo, assetKey, ...values })
    .onConflictDoUpdate({
      target: [
        codeCryptoDismissals.organizationId,
        codeCryptoDismissals.repo,
        codeCryptoDismissals.assetKey,
      ],
      set: values,
    });
  const [record] = await db
    .select({
      reason: codeCryptoDismissals.reason,
      dismissedAt: codeCryptoDismissals.dismissedAt,
      dismissedByName: users.displayName,
      dismissedByEmail: users.email,
    })
    .from(codeCryptoDismissals)
    .leftJoin(users, eq(users.id, codeCryptoDismissals.dismissedBy))
    .where(
      and(
        eq(codeCryptoDismissals.organizationId, organizationId),
        eq(codeCryptoDismissals.repo, repo),
        eq(codeCryptoDismissals.assetKey, assetKey),
      ),
    )
    .limit(1);
  if (!record) throw new Error("Failed to dismiss the asset");
  return {
    repo,
    assetKey,
    reason: record.reason,
    dismissedBy: record.dismissedByName || record.dismissedByEmail || null,
    dismissedAt: record.dismissedAt.toISOString(),
  };
}

/** Undo a dismissal. False when the asset was never dismissed, which the route answers as 404. */
export async function restoreCodeCryptoAsset(
  organizationId: string,
  repositoryId: string,
  assetKey: string,
): Promise<boolean> {
  const repo = await repositoryName(organizationId, repositoryId);
  const removed = await db
    .delete(codeCryptoDismissals)
    .where(
      and(
        eq(codeCryptoDismissals.organizationId, organizationId),
        eq(codeCryptoDismissals.repo, repo),
        eq(codeCryptoDismissals.assetKey, assetKey.trim()),
      ),
    )
    .returning({ id: codeCryptoDismissals.id });
  return removed.length > 0;
}
