/**
 * A repository's cryptography inventory: the static scanner over the whole
 * tree of its default branch, within the scanner's caps.
 *
 * - **Queued by a push to the default branch**, and by Scan now. A message
 *   on the static queue names the scan's row (`git_crypto_scans`); the row
 *   holds the state and the lease.
 * - **Only what changed is read.** The tree is listed in one call, the blob
 *   cache answers for every blob it has seen at that path
 *   (`crypto-cache.ts`), and the rest are scanned beside the data. A scan
 *   that dies is taken over once its lease has passed and finds everything
 *   it had read in the cache.
 * - **Git objects only.** A secret file is its committed pointer or
 *   skeleton here; its plaintext is in another store and is never read.
 * - **Caps are told, never silent**: the scanner's own (`file-count`,
 *   `file-size`, `total-bytes`, `assets-per-file`) and two of this module's
 *   (`tree` for a walk cut short, `assets` for an inventory cut at
 *   {@link INVENTORY_LIMITS}), with every file left out counted by reason.
 * - **Off with the check.** A repository that turned the `crypto` static
 *   check off gets no inventory either.
 */
import { CRYPTO_SCAN_DEFAULTS, type CryptoAsset } from "@infrawrench/client-core";
import { locatorOf } from "../api/context";
import { getRepositoryById } from "../db/repositories";
import { getReviewSettings } from "../db/review";
import type { Env } from "../env";
import { RepoReaderError } from "../repo/reader";
import type { RepoReaderFactory } from "../repo/select";
import {
  type BlobResultStore,
  databaseBlobResults,
  dropStaleBlobResults,
  scanBlobsThrough,
} from "./crypto-cache";
import {
  type CryptoScanRow,
  allCryptoAssets,
  assetOfRow,
  claimCryptoScan,
  completeCryptoScan,
  failCryptoScan,
  getCryptoScan,
  releaseCryptoScan,
  renewCryptoScan,
  scansOf,
} from "./crypto-store";
import { enabledStaticChecks } from "./index";
import { blobKey } from "./types";

export const INVENTORY_LIMITS = {
  /** How long a scan holds its row between renewals. */
  leaseMs: 10 * 60_000,
  maxAttempts: 4,
  /** Assets one inventory keeps. */
  maxAssets: 20_000,
} as const;

export interface InventoryDeps {
  readonly env: Env;
  readonly readers: RepoReaderFactory;
  readonly blobResults?: BlobResultStore | undefined;
  readonly now?: (() => number) | undefined;
}

export type InventoryOutcome = "done" | "failed" | "ignored" | "busy";

const add = (counts: Record<string, number>, reason: string): void => {
  counts[reason] = (counts[reason] ?? 0) + 1;
};

const scan = async (
  row: CryptoScanRow,
  deps: InventoryDeps,
): Promise<{ readonly failed: string } | { readonly done: true }> => {
  const now = deps.now ?? Date.now;
  const repo = await getRepositoryById(row.repositoryId);
  if (!repo) return { failed: "Skipped: the repository is gone" };
  const settings = await getReviewSettings(repo.repository.id);
  if (!enabledStaticChecks(settings.staticChecks).includes("crypto")) {
    return { failed: "Skipped: the cryptography check is off for this repository" };
  }
  const reader = deps.readers(deps.env, locatorOf(repo));
  let tree;
  try {
    tree = await reader.cryptoTree({ ref: row.commitOid, maxFiles: CRYPTO_SCAN_DEFAULTS.maxFiles });
  } catch (error) {
    if (error instanceof RepoReaderError && error.code !== "unavailable") {
      return { failed: `The commit could not be read: ${error.code}` };
    }
    throw error;
  }
  const skippedCounts: Record<string, number> = { ...tree.skippedCounts };
  const capsHit = new Set<string>();
  if (tree.truncated) capsHit.add("tree");
  if ((skippedCounts["file-cap"] ?? 0) > 0) capsHit.add("file-count");

  const scans = await scanBlobsThrough(
    reader,
    deps.blobResults ?? databaseBlobResults,
    repo.repository.id,
    tree.files,
    {
      afterBatch: async () => {
        await renewCryptoScan(row.id, new Date(now()), INVENTORY_LIMITS.leaseMs);
      },
    },
  );

  const assets: CryptoAsset[] = [];
  let filesScanned = 0;
  let bytes = 0;
  for (const file of tree.files) {
    const result = scans.get(blobKey(file));
    if (!result) {
      add(skippedCounts, "unread");
      continue;
    }
    if (result.skipped !== null) {
      add(skippedCounts, result.skipped);
      if (result.skipped === "too-large") capsHit.add("file-size");
      if (result.skipped === "asset-cap") capsHit.add("assets-per-file");
      if (result.skipped !== "asset-cap") continue;
    }
    if (bytes + result.bytes > CRYPTO_SCAN_DEFAULTS.maxTotalBytes) {
      add(skippedCounts, "total-bytes-cap");
      capsHit.add("total-bytes");
      continue;
    }
    bytes += result.bytes;
    filesScanned++;
    for (const asset of result.assets) {
      if (assets.length >= INVENTORY_LIMITS.maxAssets) {
        capsHit.add("assets");
        break;
      }
      assets.push(asset);
    }
  }
  await completeCryptoScan(
    row,
    { treeOid: tree.treeOid, assets, filesScanned, capsHit: [...capsHit].sort(), skippedCounts },
    new Date(now()),
  );
  await dropStaleBlobResults(repo.repository.id);
  return { done: true };
};

export const runCryptoScan = async (
  scanId: string,
  deps: InventoryDeps,
): Promise<InventoryOutcome> => {
  const now = deps.now ?? Date.now;
  const existing = await getCryptoScan(scanId);
  if (!existing || existing.status === "done" || existing.status === "failed") return "ignored";
  const row = await claimCryptoScan(scanId, new Date(now()), INVENTORY_LIMITS.leaseMs);
  if (!row) return "busy";
  if (row.attempts > INVENTORY_LIMITS.maxAttempts) {
    await failCryptoScan(scanId, "The scan did not finish after several tries", new Date(now()));
    return "failed";
  }
  let ended;
  try {
    ended = await scan(row, deps);
  } catch (error) {
    // Ours (the database, the storage away): give the scan back and let the delivery retry.
    await releaseCryptoScan(scanId).catch(() => {});
    throw error;
  }
  if ("failed" in ended) {
    await failCryptoScan(scanId, ended.failed, new Date(now()));
    return "failed";
  }
  return "done";
};

/** What the default branch's inventory is: the newest finished scan and its assets. */
export interface CryptoInventoryValue {
  readonly scan: CryptoScanRow;
  readonly assets: ReadonlyArray<{
    readonly asset: CryptoAsset;
    readonly key: string;
    /** A person set it aside. Still in the inventory: a dismissal hides, it does not delete. */
    readonly dismissed: boolean;
  }>;
}

/**
 * The default branch's cryptography inventory of a repository, or null
 * before its first finished scan. The seam the `crypto` review point's
 * `read_crypto_inventory` tool and the inventory's AI assessment read; it
 * decides no access, so its caller has already asked `repoAccess`.
 */
export const defaultBranchCryptoInventory = async (
  repositoryId: string,
): Promise<CryptoInventoryValue | null> => {
  const done = (await scansOf([repositoryId])).get(repositoryId)?.done ?? null;
  if (!done) return null;
  return {
    scan: done,
    assets: (await allCryptoAssets(done.id)).map(({ asset, dismissal }) => ({
      asset: assetOfRow(asset),
      key: asset.assetKey,
      dismissed: dismissal !== null,
    })),
  };
};
