/**
 * The wire shapes of the app's quantum readiness API
 * (`/api/org/:orgId/crypto`), shared by the server that sends them and the
 * web, desktop, mobile, CLI and MCP surfaces that read them. The endpoint
 * definitions are `@infrawrench/api-contract`'s `domains/crypto.ts`.
 *
 * Forge repositories are not here on purpose: the forge decides who reads a
 * repository, so the app links to the forge's own Cryptography page
 * (`CryptoForgeLink`) and never counts or lists what is in it.
 */
import type { CryptoAsset, CryptoAssetCounts, CryptoAssetSource } from "./asset";
import type { CryptoDeadlineSet, CryptoPriority, QuantumStatus } from "./classify";
import type { CryptoEndpointObservation, CryptoEndpointStatus } from "./inventory";

/** `ca1_` and 40 hex characters: what `cryptoAssetKey` returns. */
export const CRYPTO_ASSET_KEY_PATTERN = /^ca1_[0-9a-f]{40}$/;

/** The sources the app's own inventory has. Code sources live with their repositories. */
export const CRYPTO_INVENTORY_SOURCES = [
  "infrastructure",
  "endpoint",
  "held-key",
] as const satisfies readonly CryptoAssetSource[];
export type CryptoInventorySource = (typeof CRYPTO_INVENTORY_SOURCES)[number];

/** How severe newly introduced classical cryptography is in a review, by default. */
export const CRYPTO_NEW_CLASSICAL_SEVERITIES = ["note", "should-fix", "must-fix"] as const;
export type CryptoNewClassicalSeverity = (typeof CRYPTO_NEW_CLASSICAL_SEVERITIES)[number];

/** The limits the endpoint list and the probes are held to. */
export const CRYPTO_ENDPOINT_LIMITS = {
  /** Endpoints added by hand, per organisation. */
  manualPerOrganization: 100,
  /** Endpoints discovered from synced resources, per organisation. The rest are counted, not kept. */
  discoveredPerOrganization: 500,
  /** Scheduled probes per organisation in a day. */
  probesPerOrganizationPerDay: 300,
  /** An endpoint is probed on schedule at most once in this many hours. */
  probeIntervalHours: 24,
  /** "Probe now" on one endpoint, at most once in this many seconds. */
  probeNowCooldownSeconds: 60,
  /** Probes kept per endpoint. */
  probesKeptPerEndpoint: 5,
} as const;

/** Longest dismissal note stored. */
export const CRYPTO_DISMISSAL_REASON_MAX_LENGTH = 500;

export interface CryptoDismissal {
  assetKey: string;
  /** ISO instant the dismissal was recorded. */
  dismissedAt: string;
  /** Display name or email of whoever accepted it; null when unknown. */
  dismissedBy: string | null;
  reason: string | null;
}

/** An asset as the API lists it: with its key, its label and any dismissal. */
export interface CryptoAssetRow extends CryptoAsset {
  /** `cryptoAssetKey(asset)`: what a dismissal is recorded against. */
  key: string;
  /** `RSA-2048`, `ECDSA P-256`: the algorithm with what sizes it. */
  label: string;
  /** Present when the organisation accepted this asset. */
  dismissal?: CryptoDismissal;
}

export interface CryptoInventoryCounts extends CryptoAssetCounts {
  bySource: Record<CryptoInventorySource, number>;
}

/** NIST's two dates as the API sends them, with the document they come from. */
export interface CryptoNistTimeline {
  source: { name: string; title: string; published: string; url: string; doi: string };
  deprecatedAfter: number;
  disallowedAfter: number;
  milestones: { year: number; action: "deprecated" | "disallowed"; scope: string }[];
}

export interface CryptoTimeline {
  nist: CryptoNistTimeline;
  usFederal: CryptoDeadlineSet;
  cnsa: CryptoDeadlineSet;
}

export interface CryptoEndpointCounts {
  total: number;
  byStatus: Record<CryptoEndpointStatus, number>;
  /** Discovered endpoints past the cap, which are not kept or probed. */
  discoveredOmitted: number;
}

/** Wire shape of `GET /crypto`. */
export interface CryptoSummaryResponse {
  /** Live assets only: dismissed ones are counted in `dismissedCount`. */
  counts: CryptoInventoryCounts;
  dismissedCount: number;
  endpoints: CryptoEndpointCounts;
  probingEnabled: boolean;
  timeline: CryptoTimeline;
  generatedAt: string;
}

export interface CryptoAssetFilters {
  source?: CryptoInventorySource | undefined;
  status?: QuantumStatus | undefined;
  priority?: CryptoPriority | undefined;
  accountId?: string | undefined;
  /** `true` lists the dismissed assets in place of the live ones. */
  dismissed?: boolean | undefined;
  limit?: number | undefined;
}

/** Wire shape of `GET /crypto/assets`. */
export interface CryptoAssetListResponse {
  /** Most urgent first, at most `limit`. */
  assets: CryptoAssetRow[];
  /** How many assets match the filters, before `limit`. */
  totalCount: number;
  /** Counts of the matching assets, before `limit`. */
  counts: CryptoInventoryCounts;
  generatedAt: string;
}

export interface CryptoEndpointProbe extends CryptoEndpointObservation {
  checkedAt: string;
}

export interface CryptoEndpointResource {
  pluginId: string;
  accountId: string;
  resourceTypeId: string;
  resourceId: string;
  field: string;
  displayName: string;
  /** How many resources name this endpoint; this is the first of them. */
  count: number;
}

export interface CryptoEndpoint {
  id: string;
  host: string;
  port: number;
  protocol: "tls" | "ssh";
  /** `manual`: added by hand. `discovered`: read from a synced resource or an SSH host the organisation connects to. */
  origin: "manual" | "discovered";
  /** A disabled endpoint is listed and never probed. */
  enabled: boolean;
  /** The resource a discovered endpoint was read from, when it was one. */
  resource: CryptoEndpointResource | null;
  createdAt: string;
  createdBy: string | null;
  status: CryptoEndpointStatus;
  latestProbe: CryptoEndpointProbe | null;
}

/** Wire shape of `GET /crypto/endpoints`. */
export interface CryptoEndpointListResponse {
  endpoints: CryptoEndpoint[];
  probingEnabled: boolean;
  discoveredOmitted: number;
  limits: {
    manualPerOrganization: number;
    discoveredPerOrganization: number;
    probeIntervalHours: number;
    probeNowCooldownSeconds: number;
  };
}

export interface CryptoEndpointCreate {
  /** A hostname, `host:port` or an `https://` URL. */
  host: string;
  port?: number | undefined;
  protocol?: "tls" | "ssh" | undefined;
}

export interface CryptoEndpointUpdate {
  host?: string | undefined;
  port?: number | undefined;
  protocol?: "tls" | "ssh" | undefined;
  enabled?: boolean | undefined;
}

export interface CryptoSettings {
  /** Whether endpoints are probed at all, on schedule or by hand. */
  probingEnabled: boolean;
  defaultNewClassicalSeverity: CryptoNewClassicalSeverity;
}

export type CryptoSettingsPatch = Partial<CryptoSettings>;

/** Wire shape of `GET /crypto/forge`: a link out, and never a count. */
export interface CryptoForgeLink {
  /** Whether the organisation has a namespace on the forge. */
  connected: boolean;
  /** The forge's organisation-level Cryptography page; null when not connected or not the caller's to see. */
  url: string | null;
}
