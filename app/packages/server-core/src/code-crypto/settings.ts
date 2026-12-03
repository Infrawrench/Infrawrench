/**
 * Per-organisation settings of the code side of quantum readiness
 * (`code_crypto_settings`). A missing row means the shipped default: pull
 * request checks carry the cryptography section.
 */
import { eq } from "drizzle-orm";
import type { CodeCryptoSettings, CodeCryptoSettingsPatch } from "@infrawrench/client-core";

import { db } from "../db/client.js";
import { codeCryptoSettings } from "../db/schema.js";

export const DEFAULT_CODE_CRYPTO_SETTINGS: CodeCryptoSettings = { prCheckEnabled: true };

export async function getCodeCryptoSettings(organizationId: string): Promise<CodeCryptoSettings> {
  const [row] = await db
    .select({ prCheckEnabled: codeCryptoSettings.prCheckEnabled })
    .from(codeCryptoSettings)
    .where(eq(codeCryptoSettings.organizationId, organizationId))
    .limit(1);
  return row ? { prCheckEnabled: row.prCheckEnabled } : { ...DEFAULT_CODE_CRYPTO_SETTINGS };
}

export async function updateCodeCryptoSettings(
  organizationId: string,
  patch: CodeCryptoSettingsPatch,
): Promise<CodeCryptoSettings> {
  const current = await getCodeCryptoSettings(organizationId);
  const next: CodeCryptoSettings = {
    prCheckEnabled: patch.prCheckEnabled ?? current.prCheckEnabled,
  };
  const now = new Date();
  await db
    .insert(codeCryptoSettings)
    .values({ organizationId, ...next, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: codeCryptoSettings.organizationId,
      set: { ...next, updatedAt: now },
    });
  return next;
}
