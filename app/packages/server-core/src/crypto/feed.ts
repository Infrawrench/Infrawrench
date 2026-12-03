/**
 * An organisation's cryptography inventory, assembled server-side so the web
 * API, the CBOM export and any later reader (MCP, digest, compliance) share
 * one computation.
 *
 * Three sources, each labelled and none merged into another:
 *
 * - `infrastructure`: synced resources' fields and outputs their plugins flag
 *   `crypto`, read by `computeCryptoInventory` (client-core). Stored rows
 *   only: no plugin client, no credentials, no provider call.
 * - `held-key`: the keys Infrawrench holds (`held-keys.ts`).
 * - `endpoint`: what each endpoint's latest probe negotiated. A probe that
 *   did not reach its endpoint contributes nothing: the endpoint reads as
 *   unreachable in its own list and is never an asset with a status.
 *
 * Code is absent on purpose. Forge repositories are the forge's to show (it
 * decides who reads them), so the app links there (`cryptoForgeLink`).
 *
 * Postgres and plugin metadata only, so every read here runs on the edge.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  CNSA_2_0_TIMELINE,
  CRYPTO_INVENTORY_SOURCES,
  NIST_IR_8547_TIMELINE,
  US_FEDERAL_PQC_DEADLINES,
  buildCryptoCbom,
  compareCryptoAssetsByUrgency,
  computeCryptoInventory,
  countCryptoAssets,
  cryptoAlgorithmLabel,
  cryptoAssetKey,
  cryptoEndpointProbeAssets,
  gitForgeCryptographyUrl,
  serializeCryptoCbom,
  type CryptoAsset,
  type CryptoAssetFilters,
  type CryptoAssetListResponse,
  type CryptoAssetRow,
  type CryptoEndpointCounts,
  type CryptoForgeLink,
  type CryptoInventoryAccount,
  type CryptoInventoryCounts,
  type CryptoInventoryPlugin,
  type CryptoInventoryResource,
  type CryptoSummaryResponse,
  type CryptoTimeline,
} from "@infrawrench/client-core";
import { gitBaseUrl } from "../ci/source";
import { db } from "../db/client";
import { accounts, gitNamespaces, organizations, resources } from "../db/schema";
import { loadPlugins } from "../plugin-loader";
import { listCryptoDismissals } from "./dismissals";
import { listCryptoEndpoints } from "./endpoints";
import { CRYPTO_HELD_KEY_STORES, listCryptoHeldKeys } from "./held-keys";

export interface CryptoScanRows {
  plugins: CryptoInventoryPlugin[];
  accounts: CryptoInventoryAccount[];
  resources: CryptoInventoryResource[];
}

/**
 * The rows the inventory and the endpoint discovery both read: live
 * resources of live accounts, and every plugin's flagged definitions.
 */
export async function loadCryptoScanRows(organizationId: string): Promise<CryptoScanRows> {
  const [orgResources, orgAccounts, plugins] = await Promise.all([
    db
      .select({
        id: resources.id,
        pluginId: resources.pluginId,
        resourceTypeId: resources.resourceTypeId,
        accountId: resources.accountId,
        displayName: resources.displayName,
        fieldsJson: resources.fieldsJson,
        outputsJson: resources.outputsJson,
      })
      .from(resources)
      .where(and(eq(resources.organizationId, organizationId), isNull(resources.deletedAt))),
    db
      .select({ id: accounts.id, displayName: accounts.displayName })
      .from(accounts)
      .where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt))),
    loadPlugins(),
  ]);
  return {
    plugins: plugins.map(({ plugin }) => ({
      id: plugin.manifest.id,
      displayName: plugin.manifest.displayName,
      resourceTypes: plugin.resourceTypes,
    })),
    accounts: orgAccounts,
    resources: orgResources.map((r) => ({
      id: r.id,
      pluginId: r.pluginId,
      resourceTypeId: r.resourceTypeId,
      accountId: r.accountId,
      displayName: r.displayName,
      fields: r.fieldsJson,
      outputs: r.outputsJson,
    })),
  };
}

export interface CryptoInventoryOptions {
  /**
   * Whether the caller may see the organisation's SSH keys (`ssh-keys:read`).
   * Without it the `ssh-keys` store is left out, names and all. Defaults to
   * true for readers that act for the organisation (a pass, an export a
   * handler has already gated).
   */
  includeSshKeys?: boolean | undefined;
}

export interface CryptoInventory {
  /** Live assets, most urgent first. */
  assets: CryptoAssetRow[];
  /** Assets a dismissal is holding off the list, most urgent first. */
  dismissed: CryptoAssetRow[];
  endpoints: CryptoEndpointCounts;
  probingEnabled: boolean;
  generatedAt: string;
}

function toRow(asset: CryptoAsset): CryptoAssetRow {
  return { ...asset, key: cryptoAssetKey(asset), label: cryptoAlgorithmLabel(asset) };
}

/** Counts by status, priority and source; every bucket present. */
export function countCryptoInventory(assets: readonly CryptoAsset[]): CryptoInventoryCounts {
  const bySource = Object.fromEntries(
    CRYPTO_INVENTORY_SOURCES.map((source) => [source, 0]),
  ) as CryptoInventoryCounts["bySource"];
  for (const asset of assets) {
    if (asset.source in bySource) bySource[asset.source as keyof typeof bySource]++;
  }
  return { ...countCryptoAssets(assets), bySource };
}

/** The whole inventory of an organisation, dismissals applied. */
export async function listCryptoInventory(
  organizationId: string,
  options: CryptoInventoryOptions = {},
): Promise<CryptoInventory> {
  const [rows, held, endpointList, dismissals] = await Promise.all([
    loadCryptoScanRows(organizationId),
    listCryptoHeldKeys(organizationId),
    listCryptoEndpoints(organizationId),
    listCryptoDismissals(organizationId),
  ]);
  const heldKeys =
    options.includeSshKeys === false
      ? held.keys.filter((key) => key.store !== CRYPTO_HELD_KEY_STORES.sshKeys)
      : held.keys;

  const assets = computeCryptoInventory({ ...rows, heldKeys });
  const byStatus: CryptoEndpointCounts["byStatus"] = {
    vulnerable: 0,
    unknown: 0,
    hybrid: 0,
    pq: 0,
    unreachable: 0,
    "not-probed": 0,
  };
  for (const endpoint of endpointList.endpoints) {
    byStatus[endpoint.status]++;
    if (endpoint.latestProbe) {
      assets.push(...cryptoEndpointProbeAssets(endpoint, endpoint.latestProbe));
    }
  }
  assets.sort(compareCryptoAssetsByUrgency);

  const dismissalByKey = new Map(dismissals.map((d) => [d.assetKey, d]));
  const live: CryptoAssetRow[] = [];
  const dismissed: CryptoAssetRow[] = [];
  for (const asset of assets) {
    const row = toRow(asset);
    const dismissal = dismissalByKey.get(row.key);
    if (dismissal) dismissed.push({ ...row, dismissal });
    else live.push(row);
  }
  return {
    assets: live,
    dismissed,
    endpoints: {
      total: endpointList.endpoints.length,
      byStatus,
      discoveredOmitted: endpointList.discoveredOmitted,
    },
    probingEnabled: endpointList.probingEnabled,
    generatedAt: new Date().toISOString(),
  };
}

/** The dated deadlines the summary prints, each with the document it comes from. */
export function cryptoTimeline(): CryptoTimeline {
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

export function summarizeCryptoInventory(inventory: CryptoInventory): CryptoSummaryResponse {
  return {
    counts: countCryptoInventory(inventory.assets),
    dismissedCount: inventory.dismissed.length,
    endpoints: inventory.endpoints,
    probingEnabled: inventory.probingEnabled,
    timeline: cryptoTimeline(),
    generatedAt: inventory.generatedAt,
  };
}

export const CRYPTO_ASSET_LIST_DEFAULT_LIMIT = 1000;
export const CRYPTO_ASSET_LIST_MAX_LIMIT = 5000;

/** Filter and cap the inventory for the list. Pure. */
export function filterCryptoInventory(
  inventory: CryptoInventory,
  filters: CryptoAssetFilters = {},
): CryptoAssetListResponse {
  const pool = filters.dismissed ? inventory.dismissed : inventory.assets;
  const matching = pool.filter((asset) => {
    if (filters.source !== undefined && asset.source !== filters.source) return false;
    if (filters.status !== undefined && asset.status !== filters.status) return false;
    if (filters.priority !== undefined && asset.priority !== filters.priority) return false;
    if (filters.accountId !== undefined) {
      if (asset.location.kind !== "resource") return false;
      if (asset.location.accountId !== filters.accountId) return false;
    }
    return true;
  });
  const limit = Math.min(
    Math.max(1, filters.limit ?? CRYPTO_ASSET_LIST_DEFAULT_LIMIT),
    CRYPTO_ASSET_LIST_MAX_LIMIT,
  );
  return {
    assets: matching.slice(0, limit),
    totalCount: matching.length,
    counts: countCryptoInventory(matching),
    generatedAt: inventory.generatedAt,
  };
}

/**
 * The inventory as a CycloneDX CBOM. Every asset is in it, dismissed ones
 * too: a dismissal is the organisation's decision about an asset, not a
 * statement that the asset is gone.
 */
export async function exportCryptoCbom(
  organizationId: string,
  options: CryptoInventoryOptions = {},
  /** Assets of another source to carry along: the code inventory's (`code-crypto/assets.ts`). */
  extraAssets: readonly CryptoAsset[] = [],
): Promise<string> {
  const [inventory, [organization]] = await Promise.all([
    listCryptoInventory(organizationId, options),
    db
      .select({ name: organizations.displayName })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1),
  ]);
  const assets: CryptoAsset[] = [...inventory.assets, ...inventory.dismissed].map(
    ({ key: _key, label: _label, dismissal: _dismissal, ...asset }) => asset,
  );
  assets.push(...extraAssets);
  assets.sort(compareCryptoAssetsByUrgency);
  return serializeCryptoCbom(
    buildCryptoCbom(assets, {
      timestamp: inventory.generatedAt,
      subject: { name: organization?.name ?? organizationId },
    }),
  );
}

/**
 * Where the organisation's code inventory is: its namespace's Cryptography
 * page on the forge. A link and nothing more. The app never counts or lists
 * what is behind it, because a count would say that private repositories
 * exist and what is in them to people the forge would not show them to.
 */
export async function cryptoForgeLink(
  organizationId: string,
  options: { includeUrl: boolean },
): Promise<CryptoForgeLink> {
  const [namespace] = await db
    .select({ slug: gitNamespaces.slug })
    .from(gitNamespaces)
    .where(eq(gitNamespaces.organizationId, organizationId))
    .limit(1);
  if (!namespace) return { connected: false, url: null };
  return {
    connected: true,
    url: options.includeUrl ? gitForgeCryptographyUrl(gitBaseUrl(), namespace.slug) : null,
  };
}
