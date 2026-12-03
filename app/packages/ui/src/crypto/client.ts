import type {
  CryptoAssetFilters,
  CryptoAssetListResponse,
  CryptoAssetLocation,
  CryptoEndpoint,
  CryptoEndpointCreate,
  CryptoEndpointListResponse,
  CryptoEndpointUpdate,
  CryptoForgeLink,
  CryptoSettings,
  CryptoSettingsPatch,
  CryptoSummaryResponse,
} from "@infrawrench/client-core";

/**
 * The endpoint list's transport. A host leaves out what the caller may not
 * do, and the section renders without that control: `probe` needs
 * `resources:write`; `create`, `update` and `remove` need `org:settings:write`.
 */
export interface CryptoEndpointsClient {
  list(): Promise<CryptoEndpointListResponse>;
  /** Probe one endpoint now. Rejects with the server's sentence on a 409. */
  probe?: ((endpointId: string) => Promise<CryptoEndpoint>) | undefined;
  create?: ((input: CryptoEndpointCreate) => Promise<CryptoEndpoint>) | undefined;
  update?:
    ((endpointId: string, patch: CryptoEndpointUpdate) => Promise<CryptoEndpoint>) | undefined;
  remove?: ((endpointId: string) => Promise<void>) | undefined;
}

export interface CryptoSettingsClient {
  get(): Promise<CryptoSettings>;
  update(patch: CryptoSettingsPatch): Promise<CryptoSettings>;
}

/**
 * Everything the quantum readiness panel asks its host for. The panel never
 * talks to a network: web hands it `fetch` calls, the desktop hands it the
 * cloud transport in cloud mode and the local workspace's scan in local mode.
 *
 * Optional members are capabilities. A host leaves one out when the caller
 * lacks its permission or the mode has no such thing (local mode has no
 * endpoints, settings or forge), and the panel hides that section or control.
 */
export interface CryptoClient {
  summary(): Promise<CryptoSummaryResponse>;
  assets(filters?: CryptoAssetFilters): Promise<CryptoAssetListResponse>;
  /** The inventory as a CycloneDX CBOM document, as text to save byte for byte. */
  cbom(): Promise<string>;
  /** Accept an asset, with the operator's note. Needs `resources:write`. */
  dismiss?: ((assetKey: string, reason: string) => Promise<void>) | undefined;
  /** Undo a dismissal. Needs `resources:write`. */
  restore?: ((assetKey: string) => Promise<void>) | undefined;
  endpoints?: CryptoEndpointsClient | undefined;
  /** Needs `org:settings:write`, reads included. */
  settings?: CryptoSettingsClient | undefined;
  forge?: (() => Promise<CryptoForgeLink>) | undefined;
}

/** A resource an asset or an endpoint was read from, as much as opening it needs. */
export type CryptoResourceRef = Pick<
  Extract<CryptoAssetLocation, { kind: "resource" }>,
  "pluginId" | "accountId" | "resourceTypeId" | "resourceId"
>;
