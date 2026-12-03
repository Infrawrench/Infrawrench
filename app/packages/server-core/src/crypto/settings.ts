/**
 * Per-organisation quantum readiness settings (`crypto_settings`).
 *
 * A missing row means the shipped defaults, so an organisation that never
 * opens the form still has a well-defined stance: probing on, newly
 * introduced classical cryptography a `should-fix`.
 */
import { eq } from "drizzle-orm";
import {
  CRYPTO_NEW_CLASSICAL_SEVERITIES,
  type CryptoSettings,
  type CryptoSettingsPatch,
} from "@infrawrench/client-core";
import { db } from "../db/client";
import { cryptoSettings } from "../db/schema";
import { CryptoInputError } from "./errors";

export interface CryptoSettingsRecord extends CryptoSettings {
  organizationId: string;
  /** The discovery pass's claim; not a setting. */
  lastDiscoveryAt: Date | null;
  /** Discovered endpoints past the cap at the last discovery. */
  discoveredOmitted: number;
}

/** What an organisation that has never touched the form gets. */
export function defaultCryptoSettings(organizationId: string): CryptoSettingsRecord {
  return {
    organizationId,
    probingEnabled: true,
    defaultNewClassicalSeverity: "should-fix",
    lastDiscoveryAt: null,
    discoveredOmitted: 0,
  };
}

function toRecord(row: typeof cryptoSettings.$inferSelect): CryptoSettingsRecord {
  return {
    organizationId: row.organizationId,
    probingEnabled: row.probingEnabled,
    defaultNewClassicalSeverity: row.defaultNewClassicalSeverity,
    lastDiscoveryAt: row.lastDiscoveryAt,
    discoveredOmitted: row.discoveredOmitted,
  };
}

/** The organisation's settings, or the shipped defaults when it has no row. */
export async function getCryptoSettings(organizationId: string): Promise<CryptoSettingsRecord> {
  const [row] = await db
    .select()
    .from(cryptoSettings)
    .where(eq(cryptoSettings.organizationId, organizationId))
    .limit(1);
  return row ? toRecord(row) : defaultCryptoSettings(organizationId);
}

/** The settings as the API sends them: the two a person sets, nothing of the pass's. */
export function toWireCryptoSettings(record: CryptoSettings): CryptoSettings {
  return {
    probingEnabled: record.probingEnabled,
    defaultNewClassicalSeverity: record.defaultNewClassicalSeverity,
  };
}

/**
 * Write the organisation's settings, creating the row on first save. The
 * pass's claim (`last_discovery_at`) is left alone: a save must not make the
 * next discovery early or late.
 */
export async function updateCryptoSettings(
  organizationId: string,
  patch: CryptoSettingsPatch,
): Promise<CryptoSettingsRecord> {
  if (
    patch.defaultNewClassicalSeverity !== undefined &&
    !CRYPTO_NEW_CLASSICAL_SEVERITIES.includes(patch.defaultNewClassicalSeverity)
  ) {
    throw new CryptoInputError(
      `defaultNewClassicalSeverity must be one of ${CRYPTO_NEW_CLASSICAL_SEVERITIES.join(", ")}`,
    );
  }
  const current = await getCryptoSettings(organizationId);
  const next = {
    probingEnabled: patch.probingEnabled ?? current.probingEnabled,
    defaultNewClassicalSeverity:
      patch.defaultNewClassicalSeverity ?? current.defaultNewClassicalSeverity,
  };
  const [row] = await db
    .insert(cryptoSettings)
    .values({ organizationId, ...next })
    .onConflictDoUpdate({
      target: cryptoSettings.organizationId,
      set: { ...next, updatedAt: new Date() },
    })
    .returning();
  if (!row) throw new Error("Failed to save the quantum readiness settings");
  return toRecord(row);
}
