import type { CryptoAsset, CryptoAssetCounts } from "./asset";
import type { CryptoDismissal } from "./api";
import type { CryptoPriority, CryptoUsage, QuantumStatus } from "./classify";

/**
 * Wire types of the GitHub half of quantum readiness: the routes under
 * `/api/org/:orgId/crypto/code` (`api-contract/src/domains/crypto.ts`, the
 * `cryptoCode` group; server `server-core/src/code-crypto/`).
 *
 * The cryptography the static scanner finds on the default branch of the
 * GitHub repositories an organisation listed, read through its GitHub App
 * installation by the github-watcher. Static only: nothing here is a model's
 * output.
 */

export const CODE_CRYPTO_LIMITS = {
  /** Repositories one organisation may list. */
  maxRepositories: 100,
  /** Assets kept from one scan. Past it the scan says `assets` in `capsHit`. */
  maxAssetsPerScan: 20_000,
  /** How often the default branch's head is looked at, in minutes. */
  headCheckIntervalMinutes: 5,
  /** How soon after one "Scan now" another is accepted, in seconds. */
  scanNowCooldownSeconds: 60,
} as const;

export const CODE_CRYPTO_SCAN_STATUSES = ["running", "done", "failed"] as const;
export type CodeCryptoScanStatus = (typeof CODE_CRYPTO_SCAN_STATUSES)[number];

export const CODE_CRYPTO_SCAN_TRIGGERS = ["push", "manual"] as const;
export type CodeCryptoScanTrigger = (typeof CODE_CRYPTO_SCAN_TRIGGERS)[number];

/** One scan of a repository's default branch. */
export interface CodeCryptoScan {
  id: string;
  commitSha: string;
  branch: string;
  scannerVersion: string;
  status: CodeCryptoScanStatus;
  trigger: CodeCryptoScanTrigger;
  filesScanned: number;
  assetsCount: number;
  /**
   * The caps the scan ran into, so a capped scan never reads as a complete
   * one: the scanner's own (`file-count`, `file-size`, `total-bytes`,
   * `assets-per-file`), `tree` when GitHub truncated the tree listing and
   * `assets` when the scan found more than it keeps.
   */
  capsHit: string[];
  /** Every file left out, by the scanner's reason. */
  skippedCounts: Record<string, number>;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface CodeCryptoRepository {
  id: string;
  installationId: number;
  /** `owner/name`. */
  repo: string;
  enabled: boolean;
  defaultBranch: string | null;
  /** Live assets of the newest finished scan. Dismissed ones are in `dismissedCount`. */
  counts: CryptoAssetCounts;
  dismissedCount: number;
  /** Private keys committed to the repository, by the newest finished scan. Type and place only. */
  leakedPrivateKeys: number;
  /** The newest finished scan: what the counts are of. */
  lastScan: CodeCryptoScan | null;
  /** A scan that has not finished yet, when one is in flight. */
  runningScan: CodeCryptoScan | null;
  /** Set between "Scan now" and the watcher starting the scan. */
  scanRequestedAt: string | null;
  /** Why the last look at the repository failed, when it did. */
  lastError: string | null;
  createdAt: string;
}

export interface CodeCryptoRepositoryListResponse {
  /** Whether the server has a GitHub App at all. */
  appConfigured: boolean;
  repositories: CodeCryptoRepository[];
  limits: { maxRepositories: number; scanNowCooldownSeconds: number };
}

export interface CodeCryptoRepositoryCreate {
  installationId: number;
  repo: string;
}

export interface CodeCryptoRepositoryUpdate {
  enabled?: boolean | undefined;
}

/** A static asset in a repository's file, with the repository it is in. */
export interface CodeCryptoAssetRow extends CryptoAsset {
  key: string;
  label: string;
  repositoryId: string;
  repo: string;
  /** The commit the asset was found at. */
  commitSha: string;
  /** The file at that commit on GitHub, at the asset's line. */
  url: string;
  dismissal?: CryptoDismissal;
}

export interface CodeCryptoAssetFilters {
  repositoryId?: string | undefined;
  status?: QuantumStatus | undefined;
  priority?: CryptoPriority | undefined;
  usage?: CryptoUsage | undefined;
  /** A path prefix. */
  path?: string | undefined;
  dismissed?: boolean | undefined;
  limit?: number | undefined;
}

export interface CodeCryptoAssetListResponse {
  assets: CodeCryptoAssetRow[];
  totalCount: number;
  counts: CryptoAssetCounts;
  generatedAt: string;
}

export interface CodeCryptoSettings {
  /** Whether pull request checks carry the cryptography section. */
  prCheckEnabled: boolean;
}

export type CodeCryptoSettingsPatch = Partial<CodeCryptoSettings>;

/** The page of a file at a commit on github.com, at a line. */
export function githubBlobUrl(repo: string, commitSha: string, path: string, line: number): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${encodeURIComponent(commitSha)}/${encoded}#L${line}`;
}

/** The query string of `GET /crypto/code/assets` for these filters, `?` included, or "". */
export function codeCryptoAssetQuery(filters: CodeCryptoAssetFilters = {}): string {
  const query = new URLSearchParams();
  if (filters.repositoryId) query.set("repositoryId", filters.repositoryId);
  if (filters.status) query.set("status", filters.status);
  if (filters.priority) query.set("priority", String(filters.priority));
  if (filters.usage) query.set("usage", filters.usage);
  if (filters.path) query.set("path", filters.path);
  if (filters.dismissed) query.set("dismissed", "true");
  if (filters.limit) query.set("limit", String(filters.limit));
  const text = query.toString();
  return text ? `?${text}` : "";
}
