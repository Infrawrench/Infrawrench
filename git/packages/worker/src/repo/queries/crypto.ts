/**
 * What the cryptography scanner (client-core `crypto/scan`) reads of a
 * repository, served beside the data: which files a commit has that the
 * scanner would read, what a version changed, and the scan of a batch of
 * blobs. The scan runs here because the blobs are here: a call a blob from
 * the Worker would be thousands of calls for one tree, and the scanner is
 * pure, so it runs anywhere.
 *
 * Git objects only. A secret file's committed blob is its pointer or its
 * skeleton, so nothing here ever reads a secret file's plaintext: the store
 * that holds it (`do/secrets.ts`) is not asked.
 *
 * Nothing is cached here across calls. The cache is the Worker's, in
 * Postgres, by repository, blob, path and scanner version
 * (`static-checks/crypto-cache.ts`); these calls are only made for what it
 * does not hold.
 */
import type { ObjectId } from "@infrawrench/git-core";
import { diffTreeFiles } from "@infrawrench/git-ops";
import {
  CRYPTO_EXCLUDED_DIRECTORIES,
  CRYPTO_SCAN_DEFAULTS,
  classifyScanPath,
  scanCryptoFile,
} from "@infrawrench/client-core";
import { FORGE_SCAN_OPTIONS } from "../../static-checks/scanner";
import type { CryptoBlobScan, CryptoChanges, CryptoFileRef, CryptoTree, RefInput } from "../reader";
import { sizesOf } from "./content";
import { treeOf } from "./diffs";
import { type ReaderContext, openSession, resolve } from "./session";

/** How far one walk of a tree goes before it says it was cut short. */
export const CRYPTO_TREE_LIMITS = { maxDirectories: 20_000 } as const;

/** What one `cryptoScan` call reads before it hands back what it has. */
export const CRYPTO_SCAN_BUDGET = {
  /** Blobs in one call. */
  maxFiles: 400,
  /** Bytes of blobs in one call. */
  maxBytes: 24 * 1024 * 1024,
  /** Wall time of one call. */
  maxMillis: 15_000,
} as const;

const isFile = (mode: string): boolean => mode === "100644" || mode === "100755";

const count = (counts: Record<string, number>, reason: string): void => {
  counts[reason] = (counts[reason] ?? 0) + 1;
};

/**
 * The files of a commit the scanner would read, by path, with their blob
 * ids. A directory the scanner never enters (`node_modules`, `vendor`) is not
 * walked and counts once under `excluded-directory`; every other file left
 * out is counted by the scanner's own reason. Past `maxFiles` the rest are
 * counted as `file-cap`.
 */
export async function cryptoTree(
  cx: ReaderContext,
  input: { readonly ref: RefInput; readonly maxFiles?: number | undefined },
): Promise<CryptoTree> {
  const session = await openSession(cx);
  const ref = await resolve(session, input.ref);
  const treeOid = (await session.cache.node(ref.commitOid)).tree;
  const maxFiles = Math.max(1, input.maxFiles ?? CRYPTO_SCAN_DEFAULTS.maxFiles);
  const files: CryptoFileRef[] = [];
  const skippedCounts: Record<string, number> = {};
  const pending: { readonly oid: ObjectId; readonly path: string }[] = [{ oid: treeOid, path: "" }];
  let directories = 0;
  let truncated = false;
  while (pending.length > 0) {
    if (directories >= CRYPTO_TREE_LIMITS.maxDirectories) {
      truncated = true;
      break;
    }
    directories++;
    const here = pending.pop()!;
    for (const entry of await session.cache.tree(here.oid)) {
      const path = here.path === "" ? entry.name : `${here.path}/${entry.name}`;
      if (entry.mode === "040000") {
        if (CRYPTO_EXCLUDED_DIRECTORIES.has(entry.name)) count(skippedCounts, "excluded-directory");
        else pending.push({ oid: entry.oid, path });
        continue;
      }
      // A symlink's blob is a path and a submodule has none: neither is a file to read.
      if (!isFile(entry.mode)) continue;
      const decision = classifyScanPath(path);
      if (!decision.scan) count(skippedCounts, decision.reason);
      else if (files.length >= maxFiles) count(skippedCounts, "file-cap");
      else files.push({ path, oid: entry.oid });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { commitOid: ref.commitOid, treeOid, files, skippedCounts, truncated };
}

/**
 * The files a version changed that the scanner would read, each with the
 * blob it had before: the same path's, a rename's source, or none for a file
 * that is new. Deleted files are left out, since nothing is introduced by a
 * deletion. `baseOid` null is a branch that shares no history with its base:
 * every file is new.
 *
 * The commit ids are the forge's own records of a version
 * (`git_branch_versions`) and are read as given, as `versionDiff` reads them.
 */
export async function cryptoChanges(
  cx: ReaderContext,
  input: { readonly baseOid: string | null; readonly headOid: string },
): Promise<CryptoChanges> {
  const session = await openSession(cx);
  const headTree = await treeOf(session, input.headOid);
  const baseTree = input.baseOid === null ? null : await treeOf(session, input.baseOid);
  const { changes, truncated } = await diffTreeFiles(session.cache, baseTree, headTree);
  const files: CryptoChanges["files"][number][] = [];
  const skippedCounts: Record<string, number> = {};
  for (const change of changes) {
    if (change.new === null || change.newPath === null || !isFile(change.new.mode)) continue;
    const decision = classifyScanPath(change.newPath);
    if (!decision.scan) {
      count(skippedCounts, decision.reason);
      continue;
    }
    const before =
      change.old !== null && change.oldPath !== null && isFile(change.old.mode)
        ? { path: change.oldPath, oid: change.old.oid }
        : null;
    files.push({ path: change.newPath, oid: change.new.oid, before });
  }
  return { files, skippedCounts, truncated };
}

/**
 * Scans blobs, each as the file at its path, with the generated Terraform
 * attribute map (`static-checks/scanner.ts`). Answers a prefix of what was
 * asked, in order: a call stops at its budget and the caller asks again for
 * the rest, so one call never outlasts the object's patience however large
 * the batch.
 */
export async function cryptoScan(
  cx: ReaderContext,
  input: { readonly files: readonly CryptoFileRef[] },
): Promise<{ readonly results: readonly CryptoBlobScan[] }> {
  const session = await openSession(cx);
  const wanted = input.files.slice(0, CRYPTO_SCAN_BUDGET.maxFiles);
  const sizes = await sizesOf(
    session,
    wanted.map((file) => file.oid as ObjectId),
  );
  const results: CryptoBlobScan[] = [];
  const started = cx.now();
  let bytes = 0;
  for (const file of wanted) {
    if (
      results.length > 0 &&
      (bytes >= CRYPTO_SCAN_BUDGET.maxBytes || cx.now() - started >= CRYPTO_SCAN_BUDGET.maxMillis)
    ) {
      break;
    }
    const size = sizes.get(file.oid as ObjectId);
    // Never read: a blob over the scanner's own bound is generated or data.
    if (size === undefined || size > CRYPTO_SCAN_DEFAULTS.maxFileBytes) {
      results.push({
        path: file.path,
        oid: file.oid,
        assets: [],
        skipped: size === undefined ? "unsupported" : "too-large",
        bytes: 0,
      });
      continue;
    }
    const data = await session.cache.blob(file.oid as ObjectId);
    bytes += data.length;
    const scan = scanCryptoFile({ path: file.path, content: data }, FORGE_SCAN_OPTIONS);
    results.push({
      path: file.path,
      oid: file.oid,
      assets: scan.assets,
      skipped: scan.skipped ?? null,
      bytes: scan.bytes,
    });
  }
  return { results };
}
