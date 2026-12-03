/**
 * Cloud-mode quantum readiness: the `crypto` API through the one cloud
 * transport (`./cloud-client.ts`). The local-mode counterpart is
 * `localCryptoClient` in lib/local-crypto.ts.
 *
 * A refusal is shown as the server wrote it (`withServerMessage`): "probe
 * now" answers 409 while probing is off, for a disabled endpoint and inside
 * the cooldown, and each of those is a sentence worth reading.
 */
import type {
  CryptoAssetFilters,
  CryptoAssetListResponse,
  CryptoEndpoint,
  CryptoEndpointListResponse,
  CryptoSummaryResponse,
} from "@infrawrench/client-core";
import type { CryptoClient } from "@infrawrench/ui";
import { Effect, Predicate } from "effect";
import { cloudClient, withServerMessage } from "./cloud-client";
import { definedFields } from "./cloud-payload";
import { runRpc } from "./rpc/client";

/** What the caller may do, which decides the controls the panel offers. */
export interface CloudCryptoAccess {
  /** `resources:write`: dismiss, restore and "probe now". */
  canWrite: boolean;
  /** `org:settings:write`: the endpoint list's edits and the settings. */
  canConfigure: boolean;
}

/** The asset list's query as the endpoint's schema takes it: strings, set keys only. */
function assetQuery(filters: CryptoAssetFilters) {
  return {
    ...(filters.source ? { source: filters.source } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.priority ? { priority: String(filters.priority) as "1" | "2" | "3" | "4" } : {}),
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(filters.dismissed ? { dismissed: "true" as const } : {}),
    ...(filters.limit ? { limit: filters.limit } : {}),
  };
}

export function cloudCryptoClient(orgId: string, access: CloudCryptoAccess): CryptoClient {
  const crypto = cloudClient("crypto").crypto;
  const params = { orgId };
  return {
    // The transport resolves with the endpoint's wire type, whose arrays are
    // readonly; the client-core types are the same JSON with mutable ones.
    summary: () =>
      runRpc(crypto.summary({ params }).pipe(withServerMessage)) as Promise<CryptoSummaryResponse>,
    assets: (filters = {}) =>
      runRpc(
        crypto.assets({ params, query: assetQuery(filters) }).pipe(withServerMessage),
      ) as Promise<CryptoAssetListResponse>,
    cbom: () =>
      runRpc(
        crypto.cbom({ params }).pipe(
          withServerMessage,
          // A text endpoint answers the body as sent; the object branch is the
          // type's, never taken.
          Effect.map((body) => (Predicate.isString(body) ? body : JSON.stringify(body, null, 2))),
        ),
      ),
    forge: () => runRpc(crypto.forge({ params }).pipe(withServerMessage)),
    ...(access.canWrite
      ? {
          dismiss: async (assetKey: string, reason: string) => {
            await runRpc(
              crypto.dismiss({ params, payload: { assetKey, reason } }).pipe(withServerMessage),
            );
          },
          restore: async (assetKey: string) => {
            await runRpc(crypto.restore({ params, query: { assetKey } }).pipe(withServerMessage));
          },
        }
      : {}),
    endpoints: {
      list: () =>
        runRpc(
          crypto.endpoints({ params }).pipe(withServerMessage),
        ) as Promise<CryptoEndpointListResponse>,
      ...(access.canWrite
        ? {
            probe: (endpointId: string) =>
              runRpc(
                crypto.probeEndpoint({ params: { orgId, endpointId } }).pipe(withServerMessage),
              ) as Promise<CryptoEndpoint>,
          }
        : {}),
      ...(access.canConfigure
        ? {
            create: (input) =>
              runRpc(
                crypto
                  .createEndpoint({ params, payload: definedFields(input) })
                  .pipe(withServerMessage),
              ) as Promise<CryptoEndpoint>,
            update: (endpointId, patch) =>
              runRpc(
                crypto
                  .updateEndpoint({
                    params: { orgId, endpointId },
                    payload: definedFields(patch),
                  })
                  .pipe(withServerMessage),
              ) as Promise<CryptoEndpoint>,
            remove: async (endpointId) => {
              await runRpc(
                crypto.deleteEndpoint({ params: { orgId, endpointId } }).pipe(withServerMessage),
              );
            },
          }
        : {}),
    },
    ...(access.canConfigure
      ? {
          settings: {
            get: () => runRpc(crypto.getSettings({ params }).pipe(withServerMessage)),
            update: (patch) =>
              runRpc(
                crypto
                  .updateSettings({ params, payload: definedFields(patch) })
                  .pipe(withServerMessage),
              ),
          },
        }
      : {}),
  };
}
