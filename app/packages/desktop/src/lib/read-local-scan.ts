import type { HostPlugin, ResourceTypeDefinition } from "@infrawrench/plugin-base";
import type { DnsScanResource } from "@infrawrench/client-core";

interface LocalResourceRow {
  id: string;
  plugin_id: string;
  resource_type_id: string;
  account_id: string;
  display_name: string;
  external_id: string | null;
  parent_resource_id: string | null;
  fields_json: string | null;
}

/** SQLite stores the fields bag as TEXT; a hand-edited row may not parse. */
function parseBag(json: string | null): unknown {
  if (!json) return undefined;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The rows used by the DNS, expiry and posture scans. Carries the plugins' full resource-type
 * definitions so the same rows feed `computeExpiryFeed`,
 * `computeDnsInventory` and `computePostureFindings` alike: the posture pass
 * takes the DNS inventory as an input, and reading the rows twice would let
 * the two disagree about what is synced.
 */
export interface LocalScanRows {
  plugins: { id: string; displayName: string; resourceTypes: readonly ResourceTypeDefinition[] }[];
  accounts: { id: string; displayName: string; pluginId: string }[];
  resources: DnsScanResource[];
}

export async function readLocalScanRows(
  select: <T>(sql: string) => Promise<T[]>,
  loadPlugins: () => Promise<{ plugin: Pick<HostPlugin, "manifest" | "resourceTypes"> }[]>,
): Promise<LocalScanRows> {
  // Load the catalog only after both read-only queries have succeeded.
  const [resourceRows, accountRows] = await Promise.all([
    select<LocalResourceRow>(
      `SELECT id, plugin_id, resource_type_id, account_id, display_name,
              external_id, parent_resource_id, fields_json
       FROM resources WHERE deleted_at IS NULL`,
    ),
    select<{ id: string; display_name: string; plugin_id: string }>(
      `SELECT id, display_name, plugin_id FROM accounts WHERE deleted_at IS NULL`,
    ),
  ]);
  const plugins = await loadPlugins();

  return {
    plugins: plugins.map(({ plugin }) => ({
      id: plugin.manifest.id,
      displayName: plugin.manifest.displayName,
      resourceTypes: plugin.resourceTypes,
    })),
    accounts: accountRows.map((a) => ({
      id: a.id,
      displayName: a.display_name,
      pluginId: a.plugin_id,
    })),
    resources: resourceRows.map((r) => ({
      id: r.id,
      pluginId: r.plugin_id,
      resourceTypeId: r.resource_type_id,
      accountId: r.account_id,
      displayName: r.display_name,
      externalId: r.external_id,
      parentResourceId: r.parent_resource_id,
      fields: parseBag(r.fields_json),
    })),
  };
}
