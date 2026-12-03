/**
 * The repositories an organisation asked to have scanned
 * (`code_crypto_repositories`), with what the newest scan of each found.
 *
 * No credential lives here, as with pull request checks: the only
 * organisation input that reaches GitHub is a repository name and an
 * installation id, and the installation id is checked against the
 * organisation's own `github_installations` rows on every write (an
 * installation id is a guessable integer).
 *
 * Postgres only, so every route over this runs on the edge. "Scan now" is a
 * request left on the row for the github-watcher, never a call to GitHub.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  CODE_CRYPTO_LIMITS,
  type CodeCryptoRepository,
  type CodeCryptoRepositoryCreate,
  type CodeCryptoRepositoryListResponse,
  type CodeCryptoRepositoryUpdate,
  type CodeCryptoScan,
  type CryptoAssetCounts,
  type CryptoPriority,
  type QuantumStatus,
} from "@infrawrench/client-core";

import { CryptoInputError } from "../crypto/errors.js";
import { db } from "../db/client.js";
import {
  codeCryptoAssets,
  codeCryptoDismissals,
  codeCryptoRepositories,
  codeCryptoScans,
} from "../db/schema.js";
import { isGithubAppConfigured } from "../github/app.js";
import { isRepoFullName } from "../github/issues-api.js";
import { orgInstallationIds } from "../github-issues/settings.js";
import type { CodeCryptoRepositoryRow, CodeCryptoScanRow } from "./store.js";

function emptyCounts(): CryptoAssetCounts {
  return {
    total: 0,
    byStatus: { vulnerable: 0, hybrid: 0, pq: 0, "not-affected": 0, unknown: 0 },
    byPriority: { 1: 0, 2: 0, 3: 0, 4: 0 },
  };
}

export function toCodeCryptoScan(row: CodeCryptoScanRow): CodeCryptoScan {
  return {
    id: row.id,
    commitSha: row.commitSha,
    branch: row.branch,
    scannerVersion: row.scannerVersion,
    status: row.status,
    trigger: row.trigger,
    filesScanned: row.filesScanned,
    assetsCount: row.assetsCount,
    capsHit: row.capsHit ?? [],
    skippedCounts: row.skippedCounts ?? {},
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export interface RepositoryScans {
  /** The newest finished scan: the inventory. */
  done: CodeCryptoScanRow | null;
  /** A scan in flight. */
  running: CodeCryptoScanRow | null;
  /** The newest scan when it failed and nothing finished after it. */
  failed: CodeCryptoScanRow | null;
}

/** Each repository's scans that matter, from the few kept per repository. */
export async function scansByRepository(
  organizationId: string,
  repositoryIds: readonly string[],
): Promise<Map<string, RepositoryScans>> {
  const out = new Map<string, RepositoryScans>();
  if (repositoryIds.length === 0) return out;
  const rows = await db
    .select()
    .from(codeCryptoScans)
    .where(
      and(
        eq(codeCryptoScans.organizationId, organizationId),
        inArray(codeCryptoScans.repositoryId, [...repositoryIds]),
      ),
    )
    .orderBy(desc(codeCryptoScans.createdAt));
  for (const row of rows) {
    let entry = out.get(row.repositoryId);
    if (!entry) {
      entry = { done: null, running: null, failed: null };
      out.set(row.repositoryId, entry);
    }
    if (row.status === "running") entry.running ??= row;
    else if (row.status === "done") entry.done ??= row;
    else if (!entry.done) entry.failed ??= row;
  }
  return out;
}

interface CountRow {
  scanId: string;
  status: string;
  priority: number;
  dismissed: boolean;
  leaked: number;
  count: number;
}

/**
 * Counts of the given scans' assets, split by whether a dismissal covers
 * them. Aggregated in Postgres: a repository can hold thousands of assets
 * and the list only needs numbers.
 */
async function countScans(organizationId: string, scanIds: readonly string[]): Promise<CountRow[]> {
  if (scanIds.length === 0) return [];
  const dismissed = sql<boolean>`${codeCryptoDismissals.id} is not null`;
  return db
    .select({
      scanId: codeCryptoAssets.scanId,
      status: codeCryptoAssets.status,
      priority: codeCryptoAssets.priority,
      dismissed,
      leaked: sql<number>`(count(*) filter (where ${codeCryptoAssets.detail} ->> 'leakedPrivateKey' = 'true'))::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(codeCryptoAssets)
    .innerJoin(codeCryptoRepositories, eq(codeCryptoRepositories.id, codeCryptoAssets.repositoryId))
    .leftJoin(
      codeCryptoDismissals,
      and(
        eq(codeCryptoDismissals.organizationId, codeCryptoAssets.organizationId),
        eq(codeCryptoDismissals.repo, sql`lower(${codeCryptoRepositories.repo})`),
        eq(codeCryptoDismissals.assetKey, codeCryptoAssets.assetKey),
      ),
    )
    .where(
      and(
        eq(codeCryptoAssets.organizationId, organizationId),
        inArray(codeCryptoAssets.scanId, [...scanIds]),
      ),
    )
    .groupBy(
      codeCryptoAssets.scanId,
      codeCryptoAssets.status,
      codeCryptoAssets.priority,
      dismissed,
    );
}

function toRepository(
  row: CodeCryptoRepositoryRow,
  scans: RepositoryScans | undefined,
  counts: readonly CountRow[],
): CodeCryptoRepository {
  const live = emptyCounts();
  let dismissedCount = 0;
  let leakedPrivateKeys = 0;
  for (const c of counts) {
    if (c.dismissed) {
      dismissedCount += c.count;
      continue;
    }
    live.total += c.count;
    leakedPrivateKeys += c.leaked;
    if (c.status in live.byStatus) live.byStatus[c.status as QuantumStatus] += c.count;
    if (c.priority in live.byPriority) live.byPriority[c.priority as CryptoPriority] += c.count;
  }
  const failed = scans?.failed ?? null;
  return {
    id: row.id,
    installationId: row.installationId,
    repo: row.repo,
    enabled: row.enabled,
    defaultBranch: row.defaultBranch,
    counts: live,
    dismissedCount,
    leakedPrivateKeys,
    lastScan: scans?.done ? toCodeCryptoScan(scans.done) : null,
    runningScan: scans?.running ? toCodeCryptoScan(scans.running) : null,
    scanRequestedAt: row.scanRequestedAt?.toISOString() ?? null,
    lastError: row.lastError ?? failed?.error ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function describe(
  organizationId: string,
  rows: readonly CodeCryptoRepositoryRow[],
): Promise<CodeCryptoRepository[]> {
  const scans = await scansByRepository(
    organizationId,
    rows.map((r) => r.id),
  );
  const doneIds = [...scans.values()].flatMap((s) => (s.done ? [s.done.id] : []));
  const counts = await countScans(organizationId, doneIds);
  return rows.map((row) => {
    const entry = scans.get(row.id);
    return toRepository(
      row,
      entry,
      entry?.done ? counts.filter((c) => c.scanId === entry.done!.id) : [],
    );
  });
}

export async function listCodeCryptoRepositories(
  organizationId: string,
): Promise<CodeCryptoRepositoryListResponse> {
  const rows = await db
    .select()
    .from(codeCryptoRepositories)
    .where(eq(codeCryptoRepositories.organizationId, organizationId))
    .orderBy(asc(codeCryptoRepositories.repo));
  return {
    appConfigured: isGithubAppConfigured(),
    repositories: await describe(organizationId, rows),
    limits: {
      maxRepositories: CODE_CRYPTO_LIMITS.maxRepositories,
      scanNowCooldownSeconds: CODE_CRYPTO_LIMITS.scanNowCooldownSeconds,
    },
  };
}

async function findRow(organizationId: string, id: string): Promise<CodeCryptoRepositoryRow> {
  const [row] = await db
    .select()
    .from(codeCryptoRepositories)
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        eq(codeCryptoRepositories.id, id),
      ),
    )
    .limit(1);
  if (!row) throw new CryptoInputError("Unknown repository", 404);
  return row;
}

/**
 * List a repository for scanning. Its first scan is asked for at once, so
 * the watcher does not wait for the head-check interval.
 */
export async function createCodeCryptoRepository(
  organizationId: string,
  input: CodeCryptoRepositoryCreate,
  userId: string | null,
): Promise<CodeCryptoRepository> {
  const repo = input.repo.trim();
  if (!isRepoFullName(repo)) throw new CryptoInputError("Pick a repository.");
  if (!(await orgInstallationIds(organizationId)).has(input.installationId)) {
    throw new CryptoInputError("That GitHub installation is not connected to this organization.");
  }
  const existing = await db
    .select({ id: codeCryptoRepositories.id })
    .from(codeCryptoRepositories)
    .where(eq(codeCryptoRepositories.organizationId, organizationId));
  if (existing.length >= CODE_CRYPTO_LIMITS.maxRepositories) {
    throw new CryptoInputError(
      `At most ${CODE_CRYPTO_LIMITS.maxRepositories} repositories can be scanned.`,
    );
  }
  const now = new Date();
  const [row] = await db
    .insert(codeCryptoRepositories)
    .values({
      id: randomUUID(),
      organizationId,
      installationId: input.installationId,
      repo,
      enabled: true,
      scanRequestedAt: now,
      scanRequestedByUserId: userId,
      createdByUserId: userId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new CryptoInputError(`${repo} is already on the list.`, 409);
  return toRepository(row, undefined, []);
}

export async function updateCodeCryptoRepository(
  organizationId: string,
  id: string,
  patch: CodeCryptoRepositoryUpdate,
): Promise<CodeCryptoRepository> {
  const current = await findRow(organizationId, id);
  if (patch.enabled === undefined || patch.enabled === current.enabled) {
    return (await describe(organizationId, [current]))[0]!;
  }
  const [row] = await db
    .update(codeCryptoRepositories)
    .set({
      enabled: patch.enabled,
      // Turning a repository back on looks at it on the next pass.
      ...(patch.enabled ? { lastCheckedAt: null } : { scanRequestedAt: null }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        eq(codeCryptoRepositories.id, id),
      ),
    )
    .returning();
  if (!row) throw new CryptoInputError("Unknown repository", 404);
  return (await describe(organizationId, [row]))[0]!;
}

/** Take a repository off the list, with its scans and its cache. Its dismissals stay. */
export async function deleteCodeCryptoRepository(
  organizationId: string,
  id: string,
): Promise<{ id: string; repo: string }> {
  const [row] = await db
    .delete(codeCryptoRepositories)
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        eq(codeCryptoRepositories.id, id),
      ),
    )
    .returning({ id: codeCryptoRepositories.id, repo: codeCryptoRepositories.repo });
  if (!row) throw new CryptoInputError("Unknown repository", 404);
  return row;
}

/**
 * "Scan now": leave a request on the row for the github-watcher, which
 * picks it up on its next pass. Refused for a repository that is off, while
 * a scan is already asked for or running, and within the cooldown of the
 * last request, so a button cannot queue a pile of archive downloads.
 */
export async function requestCodeCryptoScan(
  organizationId: string,
  id: string,
  userId: string | null,
  now: Date = new Date(),
): Promise<CodeCryptoRepository> {
  const current = await findRow(organizationId, id);
  if (!current.enabled) {
    throw new CryptoInputError("Scanning is turned off for this repository.", 409);
  }
  if (current.scanRequestedAt !== null) {
    throw new CryptoInputError("A scan of this repository is already waiting to start.", 409);
  }
  const scans = (await scansByRepository(organizationId, [id])).get(id);
  if (scans?.running) {
    throw new CryptoInputError("A scan of this repository is already running.", 409);
  }
  const newest = scans?.done ?? scans?.failed ?? null;
  const cooldownMs = CODE_CRYPTO_LIMITS.scanNowCooldownSeconds * 1_000;
  if (newest && now.getTime() - newest.startedAt.getTime() < cooldownMs) {
    throw new CryptoInputError("This repository was scanned a moment ago.", 409);
  }
  const [row] = await db
    .update(codeCryptoRepositories)
    .set({ scanRequestedAt: now, scanRequestedByUserId: userId, updatedAt: now })
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        eq(codeCryptoRepositories.id, id),
        sql`${codeCryptoRepositories.scanRequestedAt} is null`,
      ),
    )
    .returning();
  if (!row) {
    throw new CryptoInputError("A scan of this repository is already waiting to start.", 409);
  }
  return (await describe(organizationId, [row]))[0]!;
}
