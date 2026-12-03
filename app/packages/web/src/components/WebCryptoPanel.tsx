import { useMemo } from "react";
import {
  CryptoPanel,
  GitHubRepositoriesSection,
  type CryptoClient,
  type CryptoCodeClient,
  type CryptoResourceRef,
} from "@infrawrench/ui";
import {
  codeCryptoAssetQuery,
  cryptoAssetQuery,
  type CodeCryptoAssetListResponse,
  type CodeCryptoRepository,
  type CodeCryptoRepositoryListResponse,
  type CodeCryptoSettings,
  type CryptoAssetListResponse,
  type CryptoEndpoint,
  type CryptoEndpointListResponse,
  type CryptoForgeLink,
  type CryptoSettings,
  type CryptoSummaryResponse,
} from "@infrawrench/client-core";
import { usePermissions } from "@/auth/permissions-context";
import { apiDelete, apiGet, apiGetText, apiPost, apiPut } from "@/lib/api";

interface WebCryptoPanelProps {
  orgId: string;
  openResource: (resource: CryptoResourceRef) => void;
}

/**
 * Web host for the shared quantum readiness panel: the `crypto` API over
 * `fetch`. A control whose permission the caller lacks is left off the client,
 * so the panel renders without it rather than offering an action that would
 * 403. Until the shell's permission read lands `has()` is false, so those
 * controls appear when it does.
 */
export function WebCryptoPanel({ orgId, openResource }: WebCryptoPanelProps) {
  const { has } = usePermissions();
  const canWrite = has("resources:write");
  const canConfigure = has("org:settings:write");

  const client = useMemo<CryptoClient>(() => {
    const base = `/api/org/${orgId}/crypto`;
    const endpoint = (id: string) => `${base}/endpoints/${encodeURIComponent(id)}`;
    return {
      summary: () => apiGet<CryptoSummaryResponse>(base),
      assets: (filters = {}) =>
        apiGet<CryptoAssetListResponse>(`${base}/assets${cryptoAssetQuery(filters)}`),
      cbom: () => apiGetText(`${base}/cbom`),
      forge: () => apiGet<CryptoForgeLink>(`${base}/forge`),
      ...(canWrite
        ? {
            dismiss: async (assetKey: string, reason: string) => {
              await apiPost(`${base}/dismissals`, { assetKey, reason });
            },
            restore: async (assetKey: string) => {
              await apiDelete(`${base}/dismissals?assetKey=${encodeURIComponent(assetKey)}`);
            },
          }
        : {}),
      endpoints: {
        list: () => apiGet<CryptoEndpointListResponse>(`${base}/endpoints`),
        ...(canWrite
          ? { probe: (id: string) => apiPost<CryptoEndpoint>(`${endpoint(id)}/probe`) }
          : {}),
        ...(canConfigure
          ? {
              create: (input) => apiPost<CryptoEndpoint>(`${base}/endpoints`, input),
              update: (id, patch) => apiPut<CryptoEndpoint>(endpoint(id), patch),
              remove: async (id) => {
                await apiDelete(endpoint(id));
              },
            }
          : {}),
      },
      ...(canConfigure
        ? {
            settings: {
              get: () => apiGet<CryptoSettings>(`${base}/settings`),
              update: (patch) => apiPut<CryptoSettings>(`${base}/settings`, patch),
            },
          }
        : {}),
    };
  }, [orgId, canWrite, canConfigure]);

  // The GitHub half of the inventory: the `/crypto/code` routes, gated the same way.
  const codeClient = useMemo<CryptoCodeClient>(() => {
    const base = `/api/org/${orgId}/crypto/code`;
    const repository = (id: string) => `${base}/repositories/${encodeURIComponent(id)}`;
    return {
      repositories: () => apiGet<CodeCryptoRepositoryListResponse>(`${base}/repositories`),
      assets: (filters = {}) =>
        apiGet<CodeCryptoAssetListResponse>(`${base}/assets${codeCryptoAssetQuery(filters)}`),
      ...(canWrite
        ? {
            scan: (id: string) => apiPost<CodeCryptoRepository>(`${repository(id)}/scan`),
            dismiss: async (repositoryId: string, assetKey: string, reason: string) => {
              await apiPost(`${base}/dismissals`, { repositoryId, assetKey, reason });
            },
            restore: async (repositoryId: string, assetKey: string) => {
              await apiDelete(
                `${base}/dismissals?repositoryId=${encodeURIComponent(repositoryId)}&assetKey=${encodeURIComponent(assetKey)}`,
              );
            },
          }
        : {}),
      ...(canConfigure
        ? {
            manage: {
              githubRepos: async () =>
                (
                  await apiGet<{
                    repos: Awaited<
                      ReturnType<NonNullable<CryptoCodeClient["manage"]>["githubRepos"]>
                    >;
                  }>(`/api/org/${orgId}/github/repos`)
                ).repos,
              add: (input) => apiPost<CodeCryptoRepository>(`${base}/repositories`, input),
              setEnabled: (id, enabled) =>
                apiPut<CodeCryptoRepository>(repository(id), { enabled }),
              remove: async (id) => {
                await apiDelete(repository(id));
              },
              getSettings: () => apiGet<CodeCryptoSettings>(`${base}/settings`),
              updateSettings: (patch) => apiPut<CodeCryptoSettings>(`${base}/settings`, patch),
            },
          }
        : {}),
    };
  }, [orgId, canWrite, canConfigure]);

  const openExternal = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

  return (
    <CryptoPanel
      client={client}
      openExternal={openExternal}
      onOpenResource={openResource}
      githubRepositories={
        <GitHubRepositoriesSection client={codeClient} openExternal={openExternal} />
      }
    />
  );
}
