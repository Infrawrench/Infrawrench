/**
 * One step of scanning a commit's tree for cryptography, with GitHub and the
 * blob cache handed in. No database and no network of its own: the pass
 * (`pass.ts`) supplies both, and the tests supply fakes.
 *
 * - **The tree decides what is read.** The recursive listing names every
 *   file with its blob id and size, so the scanner's path rules, the file
 *   size cap, the file count cap and the total bytes cap are all applied
 *   before a byte is fetched. Everything left out is counted by reason.
 * - **A blob is scanned once.** Results are cached by blob id, path and
 *   `SCANNER_VERSION` (the path picks the language), so a push costs the
 *   blobs it changed. The cache is the caller's, scoped to one organisation
 *   and one repository.
 * - **Few missing blobs are fetched one by one; many come from the archive.**
 *   Reading a repository blob by blob would spend the installation's hourly
 *   request budget on one scan, so past `maxBlobFetches` the commit's
 *   archive is downloaded once and the missing files are read from it. A
 *   file from the archive is cached only when its bytes hash to the blob id
 *   the tree names, since `export-subst` and end-of-line attributes can make
 *   an archive differ from the repository.
 * - **A step can stop early** (the deadline) and say so; what it scanned is
 *   already cached, so the next step picks up where it stopped.
 * - **No file content is kept.** A cached result is the scanner's assets:
 *   an algorithm, a place and the matched call.
 */
import {
  CRYPTO_SCAN_DEFAULTS,
  classifyScanPath,
  compareCryptoAssetsByLocation,
  scanCryptoFile,
  type CryptoAsset,
  type CryptoAssetDetail,
  type CryptoConfidence,
  type CryptoPriority,
  type CryptoUsage,
  type QuantumStatus,
  type TerraformCryptoAttributes,
} from "@infrawrench/client-core";

import type { CodeCryptoBlobAsset } from "../db/code-crypto-schema.js";
import type { CodeCryptoGithub } from "./github.js";

export interface CodeCryptoScanTarget {
  installationId: number;
  /** `owner/name`. */
  repo: string;
  commitSha: string;
}

/** The scanner's result for one blob at one path. */
export interface CodeCryptoBlobResult {
  blobSha: string;
  path: string;
  assets: CodeCryptoBlobAsset[];
  /** The scanner's reason when the blob was not read, or read only in part. */
  skipped: string | null;
  bytes: number;
}

/** The blob cache of one repository at one scanner version. */
export interface CodeCryptoBlobCache {
  load(): Promise<CodeCryptoBlobResult[]>;
  save(results: readonly CodeCryptoBlobResult[]): Promise<void>;
  /** Drop results the commit's tree no longer has. */
  remove(keys: readonly { blobSha: string; path: string }[]): Promise<void>;
}

export interface CodeCryptoScanLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxAssetsPerFile: number;
  /** Assets kept from one scan. */
  maxAssets: number;
  /** Blobs fetched one by one in a step; past it the archive is used. */
  maxBlobFetches: number;
  /** Blob requests in flight at once. */
  concurrency: number;
  /** How long one step may run before it stops and reports itself incomplete. */
  deadlineMs: number;
}

export const CODE_CRYPTO_SCAN_LIMITS: CodeCryptoScanLimits = {
  maxFiles: CRYPTO_SCAN_DEFAULTS.maxFiles,
  maxFileBytes: CRYPTO_SCAN_DEFAULTS.maxFileBytes,
  maxTotalBytes: CRYPTO_SCAN_DEFAULTS.maxTotalBytes,
  maxAssetsPerFile: CRYPTO_SCAN_DEFAULTS.maxAssetsPerFile,
  maxAssets: 20_000,
  maxBlobFetches: 100,
  concurrency: 6,
  deadlineMs: 8 * 60_000,
};

export interface CodeCryptoScanOutcome {
  /** False when the step stopped at its deadline; the rest is then partial and not to be stored. */
  complete: boolean;
  /** Sorted by path, line, column and rule. */
  assets: CryptoAsset[];
  filesScanned: number;
  /**
   * The scanner's caps (`file-count`, `file-size`, `total-bytes`,
   * `assets-per-file`), `tree` when GitHub truncated the listing and
   * `assets` when more were found than a scan keeps. Sorted.
   */
  capsHit: string[];
  /** Every file left out, by reason. `unread` is a file GitHub would not give. */
  skippedCounts: Record<string, number>;
  stats: {
    treeEntries: number;
    candidates: number;
    cacheHits: number;
    blobsFetched: number;
    archiveFiles: number;
    usedArchive: boolean;
  };
}

interface Candidate {
  path: string;
  blobSha: string;
  size: number;
}

const cacheKey = (blobSha: string, path: string): string => `${blobSha}\u001f${path}`;

function toStored(asset: CryptoAsset): CodeCryptoBlobAsset {
  const detail: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(asset.detail)) {
    if (value !== undefined) detail[key] = value;
  }
  const location = asset.location;
  return {
    line: location.kind === "file" ? location.line : 1,
    column: location.kind === "file" ? location.column : 1,
    algorithm: asset.algorithm,
    ...(asset.keySize !== undefined ? { keySize: asset.keySize } : {}),
    ...(asset.curve !== undefined ? { curve: asset.curve } : {}),
    usage: asset.usage,
    status: asset.status,
    priority: asset.priority,
    confidence: asset.confidence,
    ruleId: asset.ruleId,
    detail,
  };
}

/** A stored asset back as the scanner's shape, at the path it was found in. */
export function storedCryptoAsset(path: string, stored: CodeCryptoBlobAsset): CryptoAsset {
  const asset: CryptoAsset = {
    source: "static",
    location: { kind: "file", path, line: stored.line, column: stored.column },
    algorithm: stored.algorithm,
    usage: stored.usage as CryptoUsage,
    status: stored.status as QuantumStatus,
    priority: stored.priority as CryptoPriority,
    confidence: stored.confidence as CryptoConfidence,
    ruleId: stored.ruleId,
    detail: { ...stored.detail } as CryptoAssetDetail,
  };
  if (stored.keySize !== undefined && stored.keySize !== null) asset.keySize = stored.keySize;
  if (stored.curve !== undefined && stored.curve !== null) asset.curve = stored.curve;
  return asset;
}

const CAP_OF_REASON: Readonly<Record<string, string>> = {
  "too-large": "file-size",
  "file-cap": "file-count",
  "total-bytes-cap": "total-bytes",
  "asset-cap": "assets-per-file",
};

/**
 * Scan a commit's tree as far as one step goes. Throws what GitHub or the
 * cache throws; the caller records it on the scan.
 */
export async function scanRepositoryCommit(
  target: CodeCryptoScanTarget,
  deps: {
    github: CodeCryptoGithub;
    cache: CodeCryptoBlobCache;
    terraformCryptoAttributes?: TerraformCryptoAttributes | undefined;
    limits?: Partial<CodeCryptoScanLimits> | undefined;
    /** Milliseconds, for the deadline. Defaults to `Date.now`. */
    clock?: (() => number) | undefined;
  },
): Promise<CodeCryptoScanOutcome> {
  const limits = { ...CODE_CRYPTO_SCAN_LIMITS, ...deps.limits };
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + limits.deadlineMs;
  const { installationId, repo, commitSha } = target;
  const scanOptions = {
    maxFileBytes: limits.maxFileBytes,
    maxAssetsPerFile: limits.maxAssetsPerFile,
    ...(deps.terraformCryptoAttributes
      ? { terraformCryptoAttributes: deps.terraformCryptoAttributes }
      : {}),
  };

  const skippedCounts: Record<string, number> = {};
  const caps = new Set<string>();
  const skip = (reason: string, by = 1) => {
    skippedCounts[reason] = (skippedCounts[reason] ?? 0) + by;
    const cap = CAP_OF_REASON[reason];
    if (cap) caps.add(cap);
  };

  // 1. What the tree has, and what of it is read at all.
  const tree = await deps.github.listTree(installationId, repo, commitSha);
  if (tree.truncated) caps.add("tree");
  const entries = [...tree.entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const candidates: Candidate[] = [];
  let plannedBytes = 0;
  for (const entry of entries) {
    const decision = classifyScanPath(entry.path);
    if (!decision.scan) {
      skip(decision.reason);
      continue;
    }
    if (candidates.length >= limits.maxFiles) {
      skip("file-cap");
      continue;
    }
    if (entry.size > limits.maxFileBytes) {
      skip("too-large");
      continue;
    }
    if (plannedBytes + entry.size > limits.maxTotalBytes) {
      skip("total-bytes-cap");
      continue;
    }
    plannedBytes += entry.size;
    candidates.push({ path: entry.path, blobSha: entry.sha, size: entry.size });
  }

  // 2. What the cache already knows.
  const results = new Map<string, CodeCryptoBlobResult>();
  const wantedKeys = new Set(candidates.map((c) => cacheKey(c.blobSha, c.path)));
  const stale: { blobSha: string; path: string }[] = [];
  for (const row of await deps.cache.load()) {
    const key = cacheKey(row.blobSha, row.path);
    if (wantedKeys.has(key)) results.set(key, row);
    else stale.push({ blobSha: row.blobSha, path: row.path });
  }
  const cacheHits = results.size;
  const missing = candidates.filter((c) => !results.has(cacheKey(c.blobSha, c.path)));

  // 3. Scan what is missing.
  let pending: CodeCryptoBlobResult[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    await deps.cache.save(batch);
  };
  const record = async (candidate: Candidate, bytes: Uint8Array | null) => {
    let result: CodeCryptoBlobResult;
    if (bytes === null) {
      result = {
        blobSha: candidate.blobSha,
        path: candidate.path,
        assets: [],
        skipped: "unread",
        bytes: 0,
      };
    } else {
      const scanned = scanCryptoFile({ path: candidate.path, content: bytes }, scanOptions);
      result = {
        blobSha: candidate.blobSha,
        path: candidate.path,
        assets: scanned.assets.map(toStored),
        skipped: scanned.skipped ?? null,
        bytes: scanned.bytes,
      };
    }
    results.set(cacheKey(candidate.blobSha, candidate.path), result);
    // A file GitHub would not give is not cached: the next scan asks again.
    if (bytes !== null) pending.push(result);
    if (pending.length >= 200) await flush();
  };

  let blobsFetched = 0;
  let archiveFiles = 0;
  let usedArchive = false;
  let timedOut = false;
  let left = missing;

  if (left.length > limits.maxBlobFetches) {
    usedArchive = true;
    const byPath = new Map(left.map((c) => [c.path, c]));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.max(0, deadline - clock()));
    try {
      const files = deps.github.readArchive(
        installationId,
        repo,
        commitSha,
        (path) => byPath.has(path),
        abort.signal,
      );
      for await (const file of files) {
        const candidate = byPath.get(file.path);
        // Bytes that are not the blob the tree names are not that blob's result.
        if (candidate && file.blobSha === candidate.blobSha) {
          byPath.delete(file.path);
          archiveFiles++;
          await record(candidate, file.bytes);
        }
        if (clock() >= deadline) {
          timedOut = true;
          abort.abort();
          break;
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) throw err;
      timedOut = true;
    } finally {
      clearTimeout(timer);
    }
    await flush();
    left = [...byPath.values()];
  }

  if (!timedOut && left.length > 0) {
    // What the archive did not hold (or a small change): blob by blob, up to the budget.
    const fetchable = left.slice(0, limits.maxBlobFetches);
    const unfetched = left.slice(fetchable.length);
    let next = 0;
    const worker = async () => {
      while (next < fetchable.length && !timedOut) {
        const candidate = fetchable[next++]!;
        if (clock() >= deadline) {
          timedOut = true;
          return;
        }
        const bytes = await deps.github.getBlob(installationId, repo, candidate.blobSha);
        blobsFetched++;
        await record(candidate, bytes);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(limits.concurrency, fetchable.length) }, () => worker()),
    );
    await flush();
    if (!timedOut) {
      // Only after an archive can anything be left: files it did not hold as
      // the tree names them, past the fetch budget. Counted, never guessed.
      for (const candidate of unfetched) {
        results.set(cacheKey(candidate.blobSha, candidate.path), {
          blobSha: candidate.blobSha,
          path: candidate.path,
          assets: [],
          skipped: "unread",
          bytes: 0,
        });
      }
    }
  }

  const stats = {
    treeEntries: entries.length,
    candidates: candidates.length,
    cacheHits,
    blobsFetched,
    archiveFiles,
    usedArchive,
  };
  if (timedOut) {
    return {
      complete: false,
      assets: [],
      filesScanned: 0,
      capsHit: [...caps].sort(),
      skippedCounts,
      stats,
    };
  }

  // 4. Put the inventory together, in path order.
  const assets: CryptoAsset[] = [];
  let filesScanned = 0;
  for (const candidate of candidates) {
    const result = results.get(cacheKey(candidate.blobSha, candidate.path));
    if (!result) {
      skip("unread");
      continue;
    }
    if (result.skipped !== null) {
      skip(result.skipped);
      if (result.skipped !== "asset-cap") continue;
    }
    filesScanned++;
    for (const stored of result.assets) {
      if (assets.length >= limits.maxAssets) {
        caps.add("assets");
        break;
      }
      assets.push(storedCryptoAsset(candidate.path, stored));
    }
  }
  assets.sort(compareCryptoAssetsByLocation);
  if (stale.length > 0) await deps.cache.remove(stale);

  return {
    complete: true,
    assets,
    filesScanned,
    capsHit: [...caps].sort(),
    skippedCounts,
    stats,
  };
}
