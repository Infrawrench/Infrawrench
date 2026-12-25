/**
 * Local-mode expiry feed, for the renderer's Expiry tab (over RPC) and the CLI.
 *
 * The cloud path (`GET /api/org/:orgId/expiring`) computes the feed
 * server-side over an organization's synced rows. This is the same
 * computation (client-core's `computeExpiryFeed`, over the same declarative
 * `expiryFields` rules) run against the desktop's local SQLite workspace, so
 * `infrawrench expiring --local` works signed out. It reads the workspace and
 * loads plugin *metadata* only: no plugin client is constructed, no account
 * credentials are decrypted, and no provider is contacted.
 *
 * One implementation for both callers: the renderer reaches it through the
 * `LocalExpiringList` RPC ({@link LocalExpiring}), the CLI calls it directly.
 *
 * The `computeExpiryFeed` import is dynamic because this module graph is
 * CommonJS and client-core ships ESM (the same CJS→ESM bridge as
 * cli/commands/graph.ts); electron-vite bundles it into the main chunk, so it
 * resolves at build time rather than being a runtime hop.
 *
 * No GUI side effects (no `ipcMain` import), per the rule in CLAUDE.md that
 * keeps electron/db.ts and its consumers importable from electron/cli/*.
 */
import type { ExpiryListResponse } from "@infrawrench/client-core" with {
  "resolution-mode": "import",
};
import { Context, Effect, Layer } from "effect";
import { LocalWorkspaceError } from "../shared/rpc/errors";
import { localScanRows } from "./local-dns";

/** The local workspace's expiry feed, soonest first. */
export async function listLocalExpiring(): Promise<ExpiryListResponse> {
  const [rows, { computeExpiryFeed }] = await Promise.all([
    localScanRows(),
    import("@infrawrench/client-core"),
  ]);
  return computeExpiryFeed(rows);
}

/** The expiry feed as an Effect service, for the renderer's Expiry tab over RPC. */
export class LocalExpiring extends Context.Service<
  LocalExpiring,
  { readonly list: Effect.Effect<ExpiryListResponse, LocalWorkspaceError> }
>()("infrawrench/desktop/LocalExpiring") {
  static readonly layer = Layer.succeed(LocalExpiring)(
    LocalExpiring.of({
      list: Effect.tryPromise({
        try: () => listLocalExpiring(),
        catch: LocalWorkspaceError.fromCause,
      }),
    }),
  );
}
