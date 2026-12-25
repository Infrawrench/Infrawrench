/**
 * Local-mode DNS inventory, for the renderer's DNS tab (over RPC) and the CLI.
 *
 * The cloud path (`GET /api/org/:orgId/dns`) computes the inventory
 * server-side over an organization's synced rows. This is the same
 * computation (client-core's `computeDnsInventory`, over the same declarative
 * `dnsRole` / `dnsServiceHosts` rules) run against the desktop's local SQLite
 * workspace, so `infrawrench dns --local` works signed out. It reads the
 * workspace and loads plugin *metadata* only: no plugin client is constructed,
 * no account credentials are decrypted, no provider is contacted, and no DNS
 * is resolved.
 *
 * One implementation for both callers: the renderer reaches it through the
 * `LocalDnsInventory` RPC ({@link LocalDns}), the CLI calls it directly.
 *
 * The `computeDnsInventory` import is dynamic because this module graph is
 * CommonJS and client-core ships ESM (the same CJS→ESM bridge as
 * local-posture.ts); electron-vite bundles it into the main chunk, so it
 * resolves at build time rather than being a runtime hop.
 *
 * No GUI side effects (no `ipcMain` import), per the rule in CLAUDE.md that
 * keeps electron/db.ts and its consumers importable from electron/cli/*.
 */
import { readLocalScanRows, type LocalScanRows } from "../src/lib/read-local-scan";
import type { DnsInventoryResponse } from "@infrawrench/client-core" with {
  "resolution-mode": "import",
};
import { Context, Effect, Layer } from "effect";
import { LocalWorkspaceError } from "../shared/rpc/errors";
import { getDb } from "./main-utils";
import { loadPlugins } from "../src/plugins/loader";

export type { LocalScanRows };

export async function localScanRows(): Promise<LocalScanRows> {
  const db = await getDb();
  return readLocalScanRows(<T>(sql: string) => db.select<T[]>(sql), loadPlugins);
}

/** The local workspace's DNS inventory, worst-status records first. */
export async function listLocalDns(): Promise<DnsInventoryResponse> {
  const [input, { computeDnsInventory }] = await Promise.all([
    localScanRows(),
    import("@infrawrench/client-core"),
  ]);
  return computeDnsInventory(input);
}

/** The DNS inventory as an Effect service, for the renderer's DNS tab over RPC. */
export class LocalDns extends Context.Service<
  LocalDns,
  { readonly inventory: Effect.Effect<DnsInventoryResponse, LocalWorkspaceError> }
>()("infrawrench/desktop/LocalDns") {
  static readonly layer = Layer.succeed(LocalDns)(
    LocalDns.of({
      inventory: Effect.tryPromise({
        try: () => listLocalDns(),
        catch: LocalWorkspaceError.fromCause,
      }),
    }),
  );
}
