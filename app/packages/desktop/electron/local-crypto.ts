/**
 * Local-mode quantum readiness, for the renderer's Quantum readiness tab
 * (over RPC).
 *
 * The cloud path (`GET /api/org/:orgId/crypto`) computes the inventory
 * server-side over an organization's synced rows. This is the same
 * computation (client-core's `computeCryptoInventory`, over the same `crypto`
 * flags on the plugins' fields and outputs) run against the desktop's local
 * SQLite workspace. It reads the workspace and loads plugin *metadata* only:
 * no plugin client is constructed, no account credentials are decrypted and no
 * provider is contacted.
 *
 * The keys this workspace holds are listed as the cloud lists its own, and
 * **nothing is decrypted to classify one**: an SSH key and a tunnel's key are
 * stored encrypted with no type beside them, and a trusted host is a
 * fingerprint, so all three read `unknown`, which is what is known.
 *
 * There are no endpoints here. Probing is the cloud poller's, and a local
 * workspace has no schedule, no rate limit and no list to keep.
 *
 * Dismissals are local, in the `crypto_dismissals` table, keyed by the
 * asset's key like the cloud's: accepting an asset on a workspace that has
 * never seen the cloud must not require an account.
 *
 * The client-core import is dynamic because this module graph is CommonJS and
 * client-core ships ESM (the same bridge as local-posture.ts).
 *
 * No GUI side effects (no `ipcMain` import), per the rule in CLAUDE.md that
 * keeps electron/db.ts and its consumers importable from electron/cli/*.
 */
import { Context, Effect, Layer } from "effect";
import { LocalWorkspaceError } from "../shared/rpc/errors";
import { getDb } from "./main-utils";
import { loadPlugins } from "../src/plugins/loader";

import {
  inventoryRows,
  dismissInventoryRow,
  restoreInventoryRow,
  type LocalCryptoInventory,
} from "./local-inventory-rows";
export { describeLocalHeldKeys, type LocalCryptoInventory } from "./local-inventory-rows";

export async function listLocalCrypto(): Promise<LocalCryptoInventory> {
  return inventoryRows(await getDb(), loadPlugins);
}

export async function dismissLocalCryptoAsset(
  assetKey: string,
  reason: string | null,
): Promise<string | null> {
  return dismissInventoryRow(await getDb(), assetKey, reason);
}

export async function restoreLocalCryptoAsset(assetKey: string): Promise<boolean> {
  return restoreInventoryRow(await getDb(), assetKey);
}

/** Local quantum readiness as an Effect service, for the renderer's tab over RPC. */
export class LocalCrypto extends Context.Service<
  LocalCrypto,
  {
    readonly inventory: Effect.Effect<LocalCryptoInventory, LocalWorkspaceError>;
    readonly dismiss: (
      assetKey: string,
      reason: string | null,
    ) => Effect.Effect<string | null, LocalWorkspaceError>;
    readonly restore: (assetKey: string) => Effect.Effect<boolean, LocalWorkspaceError>;
  }
>()("infrawrench/desktop/LocalCrypto") {
  static readonly layer = Layer.succeed(LocalCrypto)(
    LocalCrypto.of({
      inventory: Effect.tryPromise({
        try: () => listLocalCrypto(),
        catch: LocalWorkspaceError.fromCause,
      }),
      dismiss: (assetKey, reason) =>
        Effect.tryPromise({
          try: () => dismissLocalCryptoAsset(assetKey, reason),
          catch: LocalWorkspaceError.fromCause,
        }),
      restore: (assetKey) =>
        Effect.tryPromise({
          try: () => restoreLocalCryptoAsset(assetKey),
          catch: LocalWorkspaceError.fromCause,
        }),
    }),
  );
}
