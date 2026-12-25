import {
  CNSA_2_0_TIMELINE,
  CRYPTO_INVENTORY_SOURCES,
  NIST_IR_8547_TIMELINE,
  US_FEDERAL_PQC_DEADLINES,
  buildCryptoCbom,
  compareCryptoAssetsByUrgency,
  countCryptoAssets,
  serializeCryptoCbom,
  type CryptoAsset,
  type CryptoAssetFilters,
  type CryptoAssetListResponse,
  type CryptoAssetRow,
  type CryptoInventoryCounts,
  type CryptoSummaryResponse,
  type CryptoTimeline,
} from "@infrawrench/client-core";
const DEFAULT_LIMIT = 1000;

export interface LocalCryptoInventory {
  /** Every asset, most urgent first; a dismissed one carries its `dismissal`. */
  assets: CryptoAssetRow[];
  generatedAt: string;
}

/** Counts by status, priority and source; every bucket present. */
export function countLocalCryptoInventory(assets: readonly CryptoAsset[]): CryptoInventoryCounts {
  const bySource = Object.fromEntries(
    CRYPTO_INVENTORY_SOURCES.map((source) => [source, 0]),
  ) as CryptoInventoryCounts["bySource"];
  for (const asset of assets) {
    if (asset.source in bySource) bySource[asset.source as keyof typeof bySource]++;
  }
  return { ...countCryptoAssets(assets), bySource };
}

/** The published deadlines, the same constants the server sends. */
function timeline(): CryptoTimeline {
  return {
    nist: {
      source: { ...NIST_IR_8547_TIMELINE.source },
      deprecatedAfter: NIST_IR_8547_TIMELINE.deprecatedAfter,
      disallowedAfter: NIST_IR_8547_TIMELINE.disallowedAfter,
      milestones: NIST_IR_8547_TIMELINE.milestones.map((m) => ({ ...m })),
    },
    usFederal: US_FEDERAL_PQC_DEADLINES,
    cnsa: {
      source: CNSA_2_0_TIMELINE.source,
      scope: CNSA_2_0_TIMELINE.scope,
      milestones: CNSA_2_0_TIMELINE.milestones,
    },
  };
}

/** `GET /crypto` for a local workspace. There are no endpoints, so none are counted. */
export function summarizeLocalCrypto(inventory: LocalCryptoInventory): CryptoSummaryResponse {
  const live = inventory.assets.filter((asset) => !asset.dismissal);
  return {
    counts: countLocalCryptoInventory(live),
    dismissedCount: inventory.assets.length - live.length,
    endpoints: {
      total: 0,
      byStatus: { vulnerable: 0, unknown: 0, hybrid: 0, pq: 0, unreachable: 0, "not-probed": 0 },
      discoveredOmitted: 0,
    },
    probingEnabled: false,
    timeline: timeline(),
    generatedAt: inventory.generatedAt,
  };
}

/** `GET /crypto/assets` for a local workspace: the server's filters, applied here. */
export function filterLocalCrypto(
  inventory: LocalCryptoInventory,
  filters: CryptoAssetFilters = {},
): CryptoAssetListResponse {
  const wantDismissed = filters.dismissed === true;
  const matching = inventory.assets.filter((asset) => {
    if ((asset.dismissal !== undefined) !== wantDismissed) return false;
    if (filters.source !== undefined && asset.source !== filters.source) return false;
    if (filters.status !== undefined && asset.status !== filters.status) return false;
    if (filters.priority !== undefined && asset.priority !== filters.priority) return false;
    if (filters.accountId !== undefined) {
      if (asset.location.kind !== "resource") return false;
      if (asset.location.accountId !== filters.accountId) return false;
    }
    return true;
  });
  return {
    assets: matching.slice(0, Math.max(1, filters.limit ?? DEFAULT_LIMIT)),
    totalCount: matching.length,
    counts: countLocalCryptoInventory(matching),
    generatedAt: inventory.generatedAt,
  };
}

/** The local inventory as a CycloneDX CBOM, dismissed assets included like the cloud's. */
export function localCryptoCbom(inventory: LocalCryptoInventory): string {
  const assets: CryptoAsset[] = inventory.assets.map(
    ({ key: _key, label: _label, dismissal: _dismissal, ...asset }) => asset,
  );
  assets.sort(compareCryptoAssetsByUrgency);
  return serializeCryptoCbom(
    buildCryptoCbom(assets, {
      timestamp: inventory.generatedAt,
      subject: { name: "Local workspace" },
    }),
  );
}
