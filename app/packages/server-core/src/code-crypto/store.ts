/**
 * The default-branch scan's rows: claiming repositories and scans, the blob
 * cache, and writing a finished scan. Everything the pass does to Postgres.
 *
 * Two claims, both a conditional write so any number of watcher replicas
 * split the work without a lock:
 *
 * - a **repository** is looked at by whoever moves its `last_checked_at`
 *   forward from the value it read;
 * - a **scan** is one row with `status = 'running'` per repository (a
 *   partial unique index, so the insert is the claim), worked on by whoever
 *   holds its lease.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { CODE_CRYPTO_LIMITS, cryptoAssetKey, type CryptoAsset } from "@infrawrench/client-core";

import { db } from "../db/client.js";
import {
  codeCryptoAssets,
  codeCryptoBlobResults,
  codeCryptoRepositories,
  codeCryptoScans,
  githubInstallations,
  type CodeCryptoScanTrigger,
} from "../db/schema.js";
import type { CodeCryptoBlobCache, CodeCryptoBlobResult } from "./scan.js";

/** How long a step may hold a scan before another replica takes it over. */
export const SCAN_LEASE_MS = 15 * 60_000;
/** Steps a scan gets. A repository that cannot be read in this many is failed, not retried forever. */
export const MAX_SCAN_ATTEMPTS = 6;
/** Scans kept per repository, newest first; the newest finished one is the inventory. */
const SCANS_KEPT = 5;
const INSERT_CHUNK = 500;
const DELETE_CHUNK = 200;

export type CodeCryptoRepositoryRow = typeof codeCryptoRepositories.$inferSelect;
export type CodeCryptoScanRow = typeof codeCryptoScans.$inferSelect;

/**
 * Enabled repositories that are due a look, each claimed: its installation
 * is still connected to its organisation, and either somebody pressed Scan
 * now or the last look is older than the interval. Asked-for scans first.
 */
export async function claimDueRepositories(
  now: Date,
  limit: number,
): Promise<CodeCryptoRepositoryRow[]> {
  const cutoff = new Date(now.getTime() - CODE_CRYPTO_LIMITS.headCheckIntervalMinutes * 60_000);
  const rows = await db
    .select({ repository: codeCryptoRepositories })
    .from(codeCryptoRepositories)
    .innerJoin(
      githubInstallations,
      and(
        eq(githubInstallations.organizationId, codeCryptoRepositories.organizationId),
        eq(githubInstallations.installationId, codeCryptoRepositories.installationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .where(
      and(
        eq(codeCryptoRepositories.enabled, true),
        or(
          sql`${codeCryptoRepositories.scanRequestedAt} is not null`,
          isNull(codeCryptoRepositories.lastCheckedAt),
          lt(codeCryptoRepositories.lastCheckedAt, cutoff),
        ),
      ),
    )
    .orderBy(
      sql`${codeCryptoRepositories.scanRequestedAt} asc nulls last`,
      sql`${codeCryptoRepositories.lastCheckedAt} asc nulls first`,
    )
    .limit(limit);

  const claimed: CodeCryptoRepositoryRow[] = [];
  for (const { repository } of rows) {
    const observed = repository.lastCheckedAt;
    const won = await db
      .update(codeCryptoRepositories)
      .set({ lastCheckedAt: now })
      .where(
        and(
          eq(codeCryptoRepositories.id, repository.id),
          observed === null
            ? isNull(codeCryptoRepositories.lastCheckedAt)
            : eq(codeCryptoRepositories.lastCheckedAt, observed),
        ),
      )
      .returning({ id: codeCryptoRepositories.id });
    if (won.length > 0) claimed.push(repository);
  }
  return claimed;
}

/** What a look at a repository found, written back whether or not a scan follows. */
export async function recordRepositoryCheck(
  repositoryId: string,
  check: { defaultBranch: string; headSha: string } | { error: string },
  now: Date,
): Promise<void> {
  await db
    .update(codeCryptoRepositories)
    .set(
      "error" in check
        ? { lastError: check.error.slice(0, 1_000), updatedAt: now }
        : {
            defaultBranch: check.defaultBranch,
            headSha: check.headSha,
            lastError: null,
            updatedAt: now,
          },
    )
    .where(eq(codeCryptoRepositories.id, repositoryId));
}

/** The newest scan of a repository, whatever its state. */
export async function latestScan(repositoryId: string): Promise<CodeCryptoScanRow | null> {
  const [row] = await db
    .select()
    .from(codeCryptoScans)
    .where(eq(codeCryptoScans.repositoryId, repositoryId))
    .orderBy(desc(codeCryptoScans.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Start a scan of a commit and hold its lease. Null when the repository
 * already has one in flight, which is the other replica's (or an earlier
 * step's) to finish. Clears the "Scan now" request either way: it is being
 * answered.
 */
export async function startScan(
  repository: CodeCryptoRepositoryRow,
  input: {
    commitSha: string;
    branch: string;
    scannerVersion: string;
    trigger: CodeCryptoScanTrigger;
  },
  now: Date,
): Promise<CodeCryptoScanRow | null> {
  const [row] = await db
    .insert(codeCryptoScans)
    .values({
      id: randomUUID(),
      organizationId: repository.organizationId,
      repositoryId: repository.id,
      commitSha: input.commitSha,
      branch: input.branch,
      scannerVersion: input.scannerVersion,
      status: "running",
      trigger: input.trigger,
      requestedByUserId: input.trigger === "manual" ? repository.scanRequestedByUserId : null,
      attempts: 1,
      leaseExpiresAt: new Date(now.getTime() + SCAN_LEASE_MS),
      startedAt: now,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning();
  await db
    .update(codeCryptoRepositories)
    .set({ scanRequestedAt: null, scanRequestedByUserId: null })
    .where(eq(codeCryptoRepositories.id, repository.id));
  return row ?? null;
}

export interface ClaimedScan {
  scan: CodeCryptoScanRow;
  repository: CodeCryptoRepositoryRow;
}

/**
 * Scans in flight whose lease has run out (a step that stopped at its
 * deadline, or a replica that died), each claimed by taking the lease. One
 * past its attempts is failed here and not returned.
 */
export async function claimUnfinishedScans(now: Date, limit: number): Promise<ClaimedScan[]> {
  const rows = await db
    .select({ scan: codeCryptoScans, repository: codeCryptoRepositories })
    .from(codeCryptoScans)
    .innerJoin(codeCryptoRepositories, eq(codeCryptoRepositories.id, codeCryptoScans.repositoryId))
    .innerJoin(
      githubInstallations,
      and(
        eq(githubInstallations.organizationId, codeCryptoRepositories.organizationId),
        eq(githubInstallations.installationId, codeCryptoRepositories.installationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .where(
      and(
        eq(codeCryptoScans.status, "running"),
        or(isNull(codeCryptoScans.leaseExpiresAt), lt(codeCryptoScans.leaseExpiresAt, now)),
      ),
    )
    .orderBy(asc(codeCryptoScans.createdAt))
    .limit(limit);

  const claimed: ClaimedScan[] = [];
  for (const { scan, repository } of rows) {
    if (scan.attempts >= MAX_SCAN_ATTEMPTS || !repository.enabled) {
      await failScan(
        scan.id,
        repository.enabled
          ? "The scan did not finish. The repository may be too large to read in the time a scan gets."
          : "The repository was turned off while the scan was running.",
        now,
      );
      continue;
    }
    const won = await db
      .update(codeCryptoScans)
      .set({
        leaseExpiresAt: new Date(now.getTime() + SCAN_LEASE_MS),
        attempts: sql`${codeCryptoScans.attempts} + 1`,
      })
      .where(
        and(
          eq(codeCryptoScans.id, scan.id),
          eq(codeCryptoScans.status, "running"),
          scan.leaseExpiresAt === null
            ? isNull(codeCryptoScans.leaseExpiresAt)
            : eq(codeCryptoScans.leaseExpiresAt, scan.leaseExpiresAt),
        ),
      )
      .returning({ id: codeCryptoScans.id });
    if (won.length > 0) claimed.push({ scan, repository });
  }
  return claimed;
}

/** Give a scan back before its lease runs out, so the next pass continues it. */
export async function releaseScan(scanId: string, now: Date): Promise<void> {
  await db
    .update(codeCryptoScans)
    .set({ leaseExpiresAt: now })
    .where(and(eq(codeCryptoScans.id, scanId), eq(codeCryptoScans.status, "running")));
}

export async function failScan(scanId: string, error: string, now: Date): Promise<void> {
  await db
    .update(codeCryptoScans)
    .set({
      status: "failed",
      error: error.slice(0, 1_000),
      leaseExpiresAt: null,
      finishedAt: now,
    })
    .where(and(eq(codeCryptoScans.id, scanId), eq(codeCryptoScans.status, "running")));
}

export interface FinishedScan {
  assets: readonly CryptoAsset[];
  filesScanned: number;
  capsHit: readonly string[];
  skippedCounts: Record<string, number>;
}

/**
 * Write what a scan found and mark it done, then drop the repository's
 * older scans past the few that are kept. The assets go in first: a scan is
 * only `done`, and so only the inventory, once all of them are there.
 */
export async function finishScan(
  scan: CodeCryptoScanRow,
  result: FinishedScan,
  now: Date,
): Promise<void> {
  for (let i = 0; i < result.assets.length; i += INSERT_CHUNK) {
    const chunk = result.assets.slice(i, i + INSERT_CHUNK);
    await db.insert(codeCryptoAssets).values(
      chunk.map((asset) => {
        const location = asset.location;
        const detail: Record<string, string | number | boolean | null> = {};
        for (const [key, value] of Object.entries(asset.detail)) {
          if (value !== undefined) detail[key] = value;
        }
        return {
          id: randomUUID(),
          organizationId: scan.organizationId,
          scanId: scan.id,
          repositoryId: scan.repositoryId,
          assetKey: cryptoAssetKey(asset),
          path: location.kind === "file" ? location.path : "",
          line: location.kind === "file" ? location.line : 1,
          column: location.kind === "file" ? location.column : 1,
          algorithm: asset.algorithm,
          keySize: asset.keySize ?? null,
          curve: asset.curve ?? null,
          usage: asset.usage,
          status: asset.status,
          priority: asset.priority,
          confidence: asset.confidence,
          ruleId: asset.ruleId,
          detail,
          createdAt: now,
        };
      }),
    );
  }
  const done = await db
    .update(codeCryptoScans)
    .set({
      status: "done",
      filesScanned: result.filesScanned,
      assetsCount: result.assets.length,
      capsHit: [...result.capsHit],
      skippedCounts: result.skippedCounts,
      error: null,
      leaseExpiresAt: null,
      finishedAt: now,
    })
    .where(and(eq(codeCryptoScans.id, scan.id), eq(codeCryptoScans.status, "running")))
    .returning({ id: codeCryptoScans.id });
  if (done.length === 0) {
    // Failed or removed under us: its assets are nobody's inventory.
    await db.delete(codeCryptoAssets).where(eq(codeCryptoAssets.scanId, scan.id));
    return;
  }
  await pruneScans(scan.repositoryId);
}

/** Keep a repository's newest scans; their assets go with the ones removed. */
export async function pruneScans(repositoryId: string): Promise<void> {
  const kept = await db
    .select({ id: codeCryptoScans.id })
    .from(codeCryptoScans)
    .where(eq(codeCryptoScans.repositoryId, repositoryId))
    .orderBy(desc(codeCryptoScans.createdAt))
    .limit(SCANS_KEPT);
  if (kept.length < SCANS_KEPT) return;
  await db.delete(codeCryptoScans).where(
    and(
      eq(codeCryptoScans.repositoryId, repositoryId),
      ne(codeCryptoScans.status, "running"),
      notInArray(
        codeCryptoScans.id,
        kept.map((k) => k.id),
      ),
    ),
  );
}

/**
 * The blob cache of one repository at one scanner version. Every statement
 * names the organisation and the repository: a result is never read or
 * written for another tenant's, or another repository's, blob.
 */
export function blobCache(
  scope: { organizationId: string; repositoryId: string },
  scannerVersion: string,
): CodeCryptoBlobCache {
  const own = and(
    eq(codeCryptoBlobResults.organizationId, scope.organizationId),
    eq(codeCryptoBlobResults.repositoryId, scope.repositoryId),
  );
  return {
    async load(): Promise<CodeCryptoBlobResult[]> {
      // Results of another scanner version are of no use to anyone now.
      await db
        .delete(codeCryptoBlobResults)
        .where(and(own, ne(codeCryptoBlobResults.scannerVersion, scannerVersion)));
      return db
        .select({
          blobSha: codeCryptoBlobResults.blobSha,
          path: codeCryptoBlobResults.path,
          assets: codeCryptoBlobResults.assets,
          skipped: codeCryptoBlobResults.skipped,
          bytes: codeCryptoBlobResults.bytes,
        })
        .from(codeCryptoBlobResults)
        .where(and(own, eq(codeCryptoBlobResults.scannerVersion, scannerVersion)));
    },
    async save(results): Promise<void> {
      for (let i = 0; i < results.length; i += INSERT_CHUNK) {
        await db
          .insert(codeCryptoBlobResults)
          .values(
            results.slice(i, i + INSERT_CHUNK).map((r) => ({
              organizationId: scope.organizationId,
              repositoryId: scope.repositoryId,
              blobSha: r.blobSha,
              path: r.path,
              scannerVersion,
              assets: r.assets,
              skipped: r.skipped,
              bytes: r.bytes,
            })),
          )
          .onConflictDoNothing();
      }
    },
    async remove(keys): Promise<void> {
      for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
        const chunk = keys.slice(i, i + DELETE_CHUNK);
        await db
          .delete(codeCryptoBlobResults)
          .where(
            and(
              own,
              eq(codeCryptoBlobResults.scannerVersion, scannerVersion),
              or(
                ...chunk.map((k) =>
                  and(
                    eq(codeCryptoBlobResults.blobSha, k.blobSha),
                    eq(codeCryptoBlobResults.path, k.path),
                  ),
                ),
              ),
            ),
          );
      }
    },
  };
}
