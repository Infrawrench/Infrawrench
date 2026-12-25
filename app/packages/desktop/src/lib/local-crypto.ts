/**
 * Local-mode quantum readiness. Mirrors the server's `/crypto` endpoints
 * against the desktop SQLite: the main process runs client-core's
 * `computeCryptoInventory` over this workspace's stored resources and the
 * `crypto` flags of the loaded plugins (electron/local-crypto.ts), and this
 * module shapes that one answer into what the shared panel asks for.
 * Credential-free: the inventory is a property of stored state, so it works
 * with the network off.
 *
 * Infrastructure and held keys only. Endpoints, probes, the settings and the
 * forge link belong to the cloud, so the client has none of them and the
 * panel leaves those sections out.
 *
 * Dismissals are local too, in the `crypto_dismissals` table. Cloud mode
 * records the same decision through the API instead (lib/cloud-crypto.ts),
 * because there it is org state.
 */
import {
  filterLocalCrypto,
  localCryptoCbom,
  summarizeLocalCrypto,
  type LocalCryptoInventory,
} from "./local-inventory-view";
export * from "./local-inventory-view";
import type { CryptoClient } from "@infrawrench/ui";
import { DesktopRpcClient, runRpc } from "./rpc/client";

/** The cloud's default page size (`CRYPTO_ASSET_LIST_DEFAULT_LIMIT`). */
export async function loadLocalCryptoInventory(): Promise<LocalCryptoInventory> {
  const answer = await runRpc(DesktopRpcClient.use((rpc) => rpc.LocalCryptoInventory()));
  // The RPC schema states `detail` as a record of scalars, which is what the
  // contract's `CryptoAssetDetail` is with its named keys spelled out.
  return answer as LocalCryptoInventory;
}

/**
 * The panel's client over the local workspace. One panel refresh asks for the
 * summary and several lists at once, so calls that overlap share one scan.
 */
export function localCryptoClient(): CryptoClient {
  let inFlight: Promise<LocalCryptoInventory> | null = null;
  const inventory = (): Promise<LocalCryptoInventory> => {
    inFlight ??= loadLocalCryptoInventory().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  return {
    summary: async () => summarizeLocalCrypto(await inventory()),
    assets: async (filters) => filterLocalCrypto(await inventory(), filters),
    cbom: async () => localCryptoCbom(await inventory()),
    dismiss: async (assetKey, reason) => {
      await runRpc(DesktopRpcClient.use((rpc) => rpc.LocalCryptoDismiss({ assetKey, reason })));
    },
    restore: async (assetKey) => {
      await runRpc(DesktopRpcClient.use((rpc) => rpc.LocalCryptoRestore({ assetKey })));
    },
  };
}
