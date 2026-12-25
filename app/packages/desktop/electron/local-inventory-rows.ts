import { randomUUID } from "node:crypto";
import type {
  CryptoAssetDetail,
  CryptoDismissal,
  CryptoHeldKey,
  CryptoInventoryInput,
} from "@infrawrench/client-core" with { "resolution-mode": "import" };
import type { LocalCryptoInventory as LocalCryptoInventorySchema } from "../shared/rpc/groups/local-crypto";
interface DbClient {
  select<T>(sql: string, parameters?: unknown[]): Promise<T>;
  execute(sql: string, parameters?: unknown[]): Promise<void>;
}
import type { HostPlugin } from "@infrawrench/plugin-base" with { "resolution-mode": "import" };
/**
 * Every asset of the local workspace, most urgent first, dismissed ones
 * included and carrying their `dismissal`. The RPC's own type: what is built
 * here is what goes over the wire.
 */
export type LocalCryptoInventory = typeof LocalCryptoInventorySchema.Type;
type LocalCryptoAsset = LocalCryptoInventory["assets"][number];

interface LocalResourceRow {
  id: string;
  plugin_id: string;
  resource_type_id: string;
  account_id: string;
  display_name: string;
  fields_json: string | null;
  outputs_json: string | null;
}

interface LocalDismissalRow {
  asset_key: string;
  reason: string | null;
  updated_at: string;
}

/** SQLite stores the bags as TEXT; a hand-edited row may not parse. */
function parseBag(json: string | null): unknown {
  if (!json) return undefined;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

const ENCRYPTED_NOTE = "The key is stored encrypted and is not read for the inventory.";

/** What the local workspace holds itself, described from what is stored in the clear. */
export function describeLocalHeldKeys(rows: {
  sshKeys: readonly { id: string; name: string }[];
  hostKeys: readonly { id: string; host: string; port: number; fingerprint: string }[];
  tunnels: readonly { id: string; ssh_host: string; ssh_port: number }[];
}): CryptoHeldKey[] {
  return [
    ...rows.sshKeys.map((row): CryptoHeldKey => ({
      store: "ssh-keys",
      id: row.id,
      label: row.name,
      usage: "ssh-user-key",
      note: ENCRYPTED_NOTE,
    })),
    ...rows.hostKeys.map((row): CryptoHeldKey => ({
      store: "trusted-ssh-hosts",
      id: row.id,
      label: `${row.host}:${row.port}`,
      usage: "ssh-host-key",
      fingerprint: row.fingerprint,
      note: "Only the host key's fingerprint is stored.",
    })),
    ...rows.tunnels.map((row): CryptoHeldKey => ({
      store: "ssh-tunnels",
      id: row.id,
      label: `${row.ssh_host}:${row.ssh_port}`,
      usage: "ssh-user-key",
      note: ENCRYPTED_NOTE,
    })),
  ];
}

/** The detail as JSON carries it: a key whose value is `undefined` is not there. */
function definedDetail(detail: CryptoAssetDetail): LocalCryptoAsset["detail"] {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Local dismissals carry no author: the workspace is single-user. */
function toDismissal(row: LocalDismissalRow): CryptoDismissal {
  return {
    assetKey: row.asset_key,
    reason: row.reason,
    dismissedBy: null,
    dismissedAt: row.updated_at,
  };
}

export async function inventoryRows(
  db: Pick<DbClient, "select">,
  loadPlugins: () => Promise<readonly { plugin: Pick<HostPlugin, "resourceTypes" | "manifest"> }[]>,
): Promise<LocalCryptoInventory> {
  // Independent reads (and the lazy evaluator import); none feeds another.
  const [resourceRows, accountRows, sshKeys, hostKeys, tunnels, dismissalRows, plugins, core] =
    await Promise.all([
      db.select<LocalResourceRow[]>(
        `SELECT id, plugin_id, resource_type_id, account_id, display_name,
                fields_json, outputs_json
         FROM resources WHERE deleted_at IS NULL`,
      ),
      db.select<{ id: string; display_name: string }[]>(
        `SELECT id, display_name FROM accounts WHERE deleted_at IS NULL`,
      ),
      db.select<{ id: string; name: string }[]>(`SELECT id, name FROM ssh_keys`),
      db.select<{ id: string; host: string; port: number; fingerprint: string }[]>(
        `SELECT id, host, port, fingerprint FROM ssh_host_keys`,
      ),
      db.select<{ id: string; ssh_host: string; ssh_port: number }[]>(
        `SELECT id, ssh_host, ssh_port FROM ssh_tunnel_configs`,
      ),
      db.select<LocalDismissalRow[]>(`SELECT asset_key, reason, updated_at FROM crypto_dismissals`),
      loadPlugins(),
      import("@infrawrench/client-core"),
    ]);

  const input: CryptoInventoryInput = {
    plugins: plugins.map(({ plugin }) => ({
      id: plugin.manifest.id,
      displayName: plugin.manifest.displayName,
      resourceTypes: plugin.resourceTypes,
    })),
    accounts: accountRows.map((a) => ({ id: a.id, displayName: a.display_name })),
    resources: resourceRows.map((r) => ({
      id: r.id,
      pluginId: r.plugin_id,
      resourceTypeId: r.resource_type_id,
      accountId: r.account_id,
      displayName: r.display_name,
      fields: parseBag(r.fields_json),
      outputs: parseBag(r.outputs_json),
    })),
    heldKeys: describeLocalHeldKeys({ sshKeys, hostKeys, tunnels }),
  };

  const dismissals = new Map(dismissalRows.map((row) => [row.asset_key, toDismissal(row)]));
  return {
    assets: core.computeCryptoInventory(input).map((asset): LocalCryptoAsset => {
      const key = core.cryptoAssetKey(asset);
      const dismissal = dismissals.get(key);
      return {
        ...asset,
        detail: definedDetail(asset.detail),
        key,
        label: core.cryptoAlgorithmLabel(asset),
        ...(dismissal ? { dismissal } : {}),
      };
    }),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Accept an asset in the local workspace, or rewrite the note on one already
 * accepted. Idempotent on the asset key, like the cloud route. Returns the
 * note as stored (trimmed, and `null` for a blank one).
 *
 * The timestamps are written explicitly rather than left to the column
 * default: SQLite's `datetime('now')` is not ISO, which is what the cloud
 * path writes and the panel reads.
 */
export async function dismissInventoryRow(
  db: Pick<DbClient, "execute">,
  assetKey: string,
  reason: string | null,
): Promise<string | null> {
  const now = new Date().toISOString();
  const trimmed = (reason ?? "").trim().slice(0, 500);
  const stored = trimmed === "" ? null : trimmed;
  await db.execute(
    `INSERT INTO crypto_dismissals (id, asset_key, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(asset_key)
     DO UPDATE SET reason = excluded.reason, updated_at = excluded.updated_at`,
    [randomUUID(), assetKey, stored, now, now],
  );
  return stored;
}

/** Undo a local dismissal. Returns whether there was one to undo. */
export async function restoreInventoryRow(db: DbClient, assetKey: string): Promise<boolean> {
  const existing = await db.select<{ id: string }[]>(
    `SELECT id FROM crypto_dismissals WHERE asset_key = ?`,
    [assetKey],
  );
  if (existing.length === 0) return false;
  await db.execute(`DELETE FROM crypto_dismissals WHERE asset_key = ?`, [assetKey]);
  return true;
}
