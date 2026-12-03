/**
 * Cloud-mode quantum readiness for GitHub repositories: the `cryptoCode`
 * group of the `crypto` API through the one cloud transport
 * (`./cloud-client.ts`). There is no local-mode counterpart: the scans are
 * the cloud watcher's.
 *
 * A refusal is shown as the server wrote it (`withServerMessage`): "Scan
 * now" answers 409 while a scan is waiting or running and inside the
 * cooldown, and each of those is a sentence worth reading.
 */
import type {
  CodeCryptoAssetFilters,
  CodeCryptoAssetListResponse,
  CodeCryptoRepository,
  CodeCryptoRepositoryListResponse,
} from "@infrawrench/client-core";
import type { CryptoCodeClient } from "@infrawrench/ui";
import { cloudClient, withServerMessage } from "./cloud-client";
import type { CloudCryptoAccess } from "./cloud-crypto";
import { runRpc } from "./rpc/client";

/** The asset list's query as the endpoint's schema takes it: strings, set keys only. */
function assetQuery(filters: CodeCryptoAssetFilters) {
  return {
    ...(filters.repositoryId ? { repositoryId: filters.repositoryId } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.priority ? { priority: String(filters.priority) as "1" | "2" | "3" | "4" } : {}),
    ...(filters.usage ? { usage: filters.usage } : {}),
    ...(filters.path ? { path: filters.path } : {}),
    ...(filters.dismissed ? { dismissed: "true" as const } : {}),
    ...(filters.limit ? { limit: filters.limit } : {}),
  };
}

export function cloudCryptoCodeClient(orgId: string, access: CloudCryptoAccess): CryptoCodeClient {
  const code = cloudClient("crypto").cryptoCode;
  const params = { orgId };
  const one = (repositoryId: string) => ({ orgId, repositoryId });
  return {
    // The transport resolves with the endpoint's wire type, whose arrays are
    // readonly; the client-core types are the same JSON with mutable ones.
    repositories: () =>
      runRpc(
        code.listRepositories({ params }).pipe(withServerMessage),
      ) as Promise<CodeCryptoRepositoryListResponse>,
    assets: (filters = {}) =>
      runRpc(
        code.listAssets({ params, query: assetQuery(filters) }).pipe(withServerMessage),
      ) as Promise<CodeCryptoAssetListResponse>,
    ...(access.canWrite
      ? {
          scan: (repositoryId: string) =>
            runRpc(
              code.scanRepository({ params: one(repositoryId) }).pipe(withServerMessage),
            ) as Promise<CodeCryptoRepository>,
          dismiss: async (repositoryId: string, assetKey: string, reason: string) => {
            await runRpc(
              code
                .dismissAsset({ params, payload: { repositoryId, assetKey, reason } })
                .pipe(withServerMessage),
            );
          },
          restore: async (repositoryId: string, assetKey: string) => {
            await runRpc(
              code
                .restoreAsset({ params, query: { repositoryId, assetKey } })
                .pipe(withServerMessage),
            );
          },
        }
      : {}),
    ...(access.canConfigure
      ? {
          manage: {
            githubRepos: async () => {
              const { repos } = await runRpc(
                cloudClient("github").github.repos({ params }).pipe(withServerMessage),
              );
              return [...repos];
            },
            add: (input) =>
              runRpc(
                code.createRepository({ params, payload: input }).pipe(withServerMessage),
              ) as Promise<CodeCryptoRepository>,
            setEnabled: (repositoryId, enabled) =>
              runRpc(
                code
                  .updateRepository({ params: one(repositoryId), payload: { enabled } })
                  .pipe(withServerMessage),
              ) as Promise<CodeCryptoRepository>,
            remove: async (repositoryId) => {
              await runRpc(
                code.deleteRepository({ params: one(repositoryId) }).pipe(withServerMessage),
              );
            },
            getSettings: () => runRpc(code.getCodeSettings({ params }).pipe(withServerMessage)),
            updateSettings: (patch) =>
              runRpc(
                code
                  .updateCodeSettings({
                    params,
                    payload:
                      patch.prCheckEnabled === undefined
                        ? {}
                        : { prCheckEnabled: patch.prCheckEnabled },
                  })
                  .pipe(withServerMessage),
              ),
          },
        }
      : {}),
  };
}
