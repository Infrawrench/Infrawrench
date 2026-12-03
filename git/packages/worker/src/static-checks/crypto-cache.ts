/**
 * Scanning blobs through the cache: `git_crypto_blob_results`, by
 * repository, blob, path and scanner version (the scanner's and the Terraform
 * attribute map's together, `scanner.ts`). A push rescans only the blobs
 * it changed, and a branch page's check and the default branch's inventory
 * share what either has read.
 *
 * **Per repository on purpose.** Keyed by blob alone, a hit would tell one
 * repository that another holds the same file. A fork scans its own blobs
 * again.
 *
 * **The path is part of the key.** It picks the scanner's language and some
 * of its parsers, so one blob at two paths is two results.
 *
 * What the cache does not hold is scanned beside the data
 * (`RepoReader.cryptoScan`), a batch a call, each call answering as much as
 * its budget allowed.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import type { CryptoAsset } from "@infrawrench/client-core";
import { type GitCryptoBlobAsset, gitCryptoBlobResults } from "@infrawrench/server-core/db/schema";
import { db } from "../db/client";
import type { CryptoBlobScan, CryptoFileRef, RepoReader } from "../repo/reader";
import { FORGE_SCANNER_VERSION } from "./scanner";
import { type BlobScans, blobKey } from "./types";

/** Where blob scans are kept. The database's in production; a map in the tests. */
export interface BlobResultStore {
  get(repositoryId: string, files: readonly CryptoFileRef[]): Promise<CryptoBlobScan[]>;
  put(repositoryId: string, results: readonly CryptoBlobScan[]): Promise<void>;
}

/** A blob's asset without its path, which is the row's. */
const stored = (asset: CryptoAsset): GitCryptoBlobAsset => ({
  line: asset.location.kind === "file" ? asset.location.line : 1,
  column: asset.location.kind === "file" ? asset.location.column : 1,
  algorithm: asset.algorithm,
  ...(asset.keySize !== undefined ? { keySize: asset.keySize } : {}),
  ...(asset.curve !== undefined ? { curve: asset.curve } : {}),
  usage: asset.usage,
  status: asset.status,
  priority: asset.priority,
  confidence: asset.confidence,
  ruleId: asset.ruleId,
  detail: Object.fromEntries(
    Object.entries(asset.detail).filter(([, value]) => value !== undefined),
  ) as GitCryptoBlobAsset["detail"],
});

/** The scanner's asset again, at the path the row is for. */
export const assetAt = (path: string, asset: GitCryptoBlobAsset): CryptoAsset => ({
  source: "static",
  location: { kind: "file", path, line: asset.line, column: asset.column },
  algorithm: asset.algorithm,
  ...(asset.keySize !== undefined ? { keySize: asset.keySize } : {}),
  ...(asset.curve !== undefined ? { curve: asset.curve } : {}),
  usage: asset.usage as CryptoAsset["usage"],
  status: asset.status as CryptoAsset["status"],
  priority: asset.priority as CryptoAsset["priority"],
  confidence: asset.confidence as CryptoAsset["confidence"],
  ruleId: asset.ruleId,
  detail: { ...asset.detail },
});

const CHUNK = 500;

export const databaseBlobResults: BlobResultStore = {
  get: async (repositoryId, files) => {
    const wanted = new Map(files.map((file) => [blobKey(file), file]));
    const oids = [...new Set(files.map((file) => file.oid))];
    const found: CryptoBlobScan[] = [];
    for (let at = 0; at < oids.length; at += CHUNK) {
      const rows = await db
        .select()
        .from(gitCryptoBlobResults)
        .where(
          and(
            eq(gitCryptoBlobResults.repositoryId, repositoryId),
            eq(gitCryptoBlobResults.scannerVersion, FORGE_SCANNER_VERSION),
            inArray(gitCryptoBlobResults.blobOid, oids.slice(at, at + CHUNK)),
          ),
        );
      for (const row of rows) {
        // The same blob at another path is another result.
        if (!wanted.has(blobKey({ oid: row.blobOid, path: row.path }))) continue;
        found.push({
          path: row.path,
          oid: row.blobOid,
          assets: row.assets.map((asset) => assetAt(row.path, asset)),
          skipped: row.skipped,
          bytes: row.bytes,
        });
      }
    }
    return found;
  },
  put: async (repositoryId, results) => {
    for (let at = 0; at < results.length; at += CHUNK) {
      await db
        .insert(gitCryptoBlobResults)
        .values(
          results.slice(at, at + CHUNK).map((result) => ({
            repositoryId,
            blobOid: result.oid,
            path: result.path,
            scannerVersion: FORGE_SCANNER_VERSION,
            assets: result.assets.map(stored),
            skipped: result.skipped,
            bytes: result.bytes,
          })),
        )
        .onConflictDoNothing();
    }
  },
};

/** Results of an older scanner: nothing reads them again. */
export const dropStaleBlobResults = async (repositoryId: string): Promise<void> => {
  await db
    .delete(gitCryptoBlobResults)
    .where(
      and(
        eq(gitCryptoBlobResults.repositoryId, repositoryId),
        ne(gitCryptoBlobResults.scannerVersion, FORGE_SCANNER_VERSION),
      ),
    );
};

export interface ScanBlobsOptions {
  /** Called after each batch the storage scanned: a long scan renews its lease here. */
  readonly afterBatch?: (() => Promise<void>) | undefined;
}

/**
 * The scan of each of `files`, from the cache where it has it and from the
 * storage where it does not. A file missing from the answer could not be
 * scanned (the storage answered for none of what was left); the caller
 * treats it as unread.
 */
export const scanBlobsThrough = async (
  reader: Pick<RepoReader, "cryptoScan">,
  store: BlobResultStore,
  repositoryId: string,
  files: readonly CryptoFileRef[],
  options: ScanBlobsOptions = {},
): Promise<BlobScans> => {
  const wanted = new Map(files.map((file) => [blobKey(file), file]));
  const scans = new Map<string, CryptoBlobScan>();
  for (const hit of await store.get(repositoryId, [...wanted.values()])) {
    scans.set(blobKey(hit), hit);
  }
  let todo = [...wanted.values()].filter((file) => !scans.has(blobKey(file)));
  while (todo.length > 0) {
    const { results } = await reader.cryptoScan({ files: todo });
    if (results.length === 0) break;
    await store.put(repositoryId, results);
    for (const result of results) scans.set(blobKey(result), result);
    todo = todo.slice(results.length);
    await options.afterBatch?.();
  }
  return scans;
};

/** A cache in memory, for tests. */
export const memoryBlobResults = (): BlobResultStore & { readonly size: () => number } => {
  const kept = new Map<string, CryptoBlobScan>();
  const key = (repositoryId: string, file: CryptoFileRef) =>
    `${repositoryId}\u0000${blobKey(file)}`;
  return {
    get: async (repositoryId, files) =>
      files.flatMap((file) => {
        const hit = kept.get(key(repositoryId, file));
        return hit ? [hit] : [];
      }),
    put: async (repositoryId, results) => {
      for (const result of results) kept.set(key(repositoryId, result), result);
    },
    size: () => kept.size,
  };
};
