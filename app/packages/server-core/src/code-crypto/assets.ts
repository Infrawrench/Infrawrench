/**
 * Reads over the code inventory: the assets of each listed repository's
 * newest finished scan, with the organisation's dismissals replayed over
 * them, and the same assets for the CBOM.
 *
 * Postgres only. Filtering, ordering and counting happen in the database: a
 * repository can hold thousands of assets and a page of them is what a
 * caller wants.
 */
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  cryptoAlgorithmLabel,
  githubBlobUrl,
  type CodeCryptoAssetFilters,
  type CodeCryptoAssetListResponse,
  type CodeCryptoAssetRow,
  type CryptoAsset,
  type CryptoAssetCounts,
  type CryptoAssetDetail,
  type CryptoConfidence,
  type CryptoPriority,
  type CryptoUsage,
  type QuantumStatus,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import {
  codeCryptoAssets,
  codeCryptoDismissals,
  codeCryptoRepositories,
  users,
} from "../db/schema.js";
import { scansByRepository } from "./repositories.js";

const DEFAULT_LIMIT = 1_000;
const MAX_LIMIT = 5_000;
/** Code assets one CBOM carries. Past it the export says how many were left out. */
export const CODE_CRYPTO_CBOM_MAX_ASSETS = 50_000;

/** Most urgent first, the order `compareCryptoAssetsByUrgency` gives in memory. */
const STATUS_RANK = sql`case ${codeCryptoAssets.status} when 'vulnerable' then 0 when 'unknown' then 1 when 'hybrid' then 2 when 'pq' then 3 else 4 end`;

/** `%`, `_` and `\` in a path are themselves, not wildcards. */
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

type AssetRow = typeof codeCryptoAssets.$inferSelect;

function toAsset(row: AssetRow): CryptoAsset {
  const asset: CryptoAsset = {
    source: "static",
    location: { kind: "file", path: row.path, line: row.line, column: row.column },
    algorithm: row.algorithm,
    usage: row.usage as CryptoUsage,
    status: row.status as QuantumStatus,
    priority: row.priority as CryptoPriority,
    confidence: row.confidence as CryptoConfidence,
    ruleId: row.ruleId,
    detail: { ...row.detail } as CryptoAssetDetail,
  };
  if (row.keySize !== null) asset.keySize = row.keySize;
  if (row.curve !== null) asset.curve = row.curve;
  return asset;
}

/** The newest finished scan of each of the organisation's listed repositories. */
async function currentScans(
  organizationId: string,
  repositoryId?: string,
): Promise<Map<string, { repo: string; commitSha: string; repositoryId: string }>> {
  const repositories = await db
    .select({ id: codeCryptoRepositories.id, repo: codeCryptoRepositories.repo })
    .from(codeCryptoRepositories)
    .where(
      and(
        eq(codeCryptoRepositories.organizationId, organizationId),
        repositoryId ? eq(codeCryptoRepositories.id, repositoryId) : undefined,
      ),
    );
  const scans = await scansByRepository(
    organizationId,
    repositories.map((r) => r.id),
  );
  const out = new Map<string, { repo: string; commitSha: string; repositoryId: string }>();
  for (const repository of repositories) {
    const done = scans.get(repository.id)?.done;
    if (done) {
      out.set(done.id, {
        repo: repository.repo,
        commitSha: done.commitSha,
        repositoryId: repository.id,
      });
    }
  }
  return out;
}

/** The join that says whether a dismissal covers an asset. */
function dismissalJoin(): SQL | undefined {
  return and(
    eq(codeCryptoDismissals.organizationId, codeCryptoAssets.organizationId),
    eq(codeCryptoDismissals.repo, sql`lower(${codeCryptoRepositories.repo})`),
    eq(codeCryptoDismissals.assetKey, codeCryptoAssets.assetKey),
  );
}

/**
 * The organisation's code assets, most urgent first. Dismissed assets are
 * left out unless `dismissed` is set, which lists those instead.
 */
export async function listCodeCryptoAssets(
  organizationId: string,
  filters: CodeCryptoAssetFilters = {},
): Promise<CodeCryptoAssetListResponse> {
  const generatedAt = new Date().toISOString();
  const scans = await currentScans(organizationId, filters.repositoryId);
  const counts: CryptoAssetCounts = {
    total: 0,
    byStatus: { vulnerable: 0, hybrid: 0, pq: 0, "not-affected": 0, unknown: 0 },
    byPriority: { 1: 0, 2: 0, 3: 0, 4: 0 },
  };
  if (scans.size === 0) return { assets: [], totalCount: 0, counts, generatedAt };

  const where = and(
    eq(codeCryptoAssets.organizationId, organizationId),
    inArray(codeCryptoAssets.scanId, [...scans.keys()]),
    filters.status ? eq(codeCryptoAssets.status, filters.status) : undefined,
    filters.priority ? eq(codeCryptoAssets.priority, filters.priority) : undefined,
    filters.usage ? eq(codeCryptoAssets.usage, filters.usage) : undefined,
    filters.path
      ? sql`${codeCryptoAssets.path} like ${likePrefix(filters.path)} escape '\\'`
      : undefined,
    filters.dismissed
      ? sql`${codeCryptoDismissals.id} is not null`
      : sql`${codeCryptoDismissals.id} is null`,
  );

  const grouped = await db
    .select({
      status: codeCryptoAssets.status,
      priority: codeCryptoAssets.priority,
      count: sql<number>`count(*)::int`,
    })
    .from(codeCryptoAssets)
    .innerJoin(codeCryptoRepositories, eq(codeCryptoRepositories.id, codeCryptoAssets.repositoryId))
    .leftJoin(codeCryptoDismissals, dismissalJoin())
    .where(where)
    .groupBy(codeCryptoAssets.status, codeCryptoAssets.priority);
  for (const g of grouped) {
    counts.total += g.count;
    if (g.status in counts.byStatus) counts.byStatus[g.status as QuantumStatus] += g.count;
    if (g.priority in counts.byPriority) counts.byPriority[g.priority as CryptoPriority] += g.count;
  }

  const limit = Math.min(Math.max(filters.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const rows = await db
    .select({
      asset: codeCryptoAssets,
      dismissalReason: codeCryptoDismissals.reason,
      dismissedAt: codeCryptoDismissals.dismissedAt,
      dismissedByName: users.displayName,
      dismissedByEmail: users.email,
    })
    .from(codeCryptoAssets)
    .innerJoin(codeCryptoRepositories, eq(codeCryptoRepositories.id, codeCryptoAssets.repositoryId))
    .leftJoin(codeCryptoDismissals, dismissalJoin())
    .leftJoin(users, eq(users.id, codeCryptoDismissals.dismissedBy))
    .where(where)
    .orderBy(
      asc(codeCryptoAssets.priority),
      STATUS_RANK,
      asc(codeCryptoAssets.repositoryId),
      asc(codeCryptoAssets.path),
      asc(codeCryptoAssets.line),
      asc(codeCryptoAssets.column),
    )
    .limit(limit);

  const assets: CodeCryptoAssetRow[] = rows.map((row) => {
    const asset = toAsset(row.asset);
    const scan = scans.get(row.asset.scanId)!;
    return {
      ...asset,
      key: row.asset.assetKey,
      label: cryptoAlgorithmLabel(asset),
      repositoryId: scan.repositoryId,
      repo: scan.repo,
      commitSha: scan.commitSha,
      url: githubBlobUrl(scan.repo, scan.commitSha, row.asset.path, row.asset.line),
      ...(row.dismissedAt
        ? {
            dismissal: {
              assetKey: row.asset.assetKey,
              reason: row.dismissalReason,
              dismissedBy: row.dismissedByName || row.dismissedByEmail || null,
              dismissedAt: row.dismissedAt.toISOString(),
            },
          }
        : {}),
    };
  });
  return { assets, totalCount: counts.total, counts, generatedAt };
}

/**
 * Every code asset for the CBOM, dismissed ones included (a dismissal is a
 * decision about an asset, not a statement that it is gone). A file's place
 * is written `github.com/<owner>/<name>/<path>` so two repositories with the
 * same path stay two places. `omitted` is how many assets were past the cap.
 */
export async function codeCryptoCbomAssets(
  organizationId: string,
): Promise<{ assets: CryptoAsset[]; omitted: number }> {
  const scans = await currentScans(organizationId);
  if (scans.size === 0) return { assets: [], omitted: 0 };
  const where = and(
    eq(codeCryptoAssets.organizationId, organizationId),
    inArray(codeCryptoAssets.scanId, [...scans.keys()]),
  );
  const [total] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(codeCryptoAssets)
    .where(where);
  const rows = await db
    .select()
    .from(codeCryptoAssets)
    .where(where)
    .orderBy(
      asc(codeCryptoAssets.priority),
      STATUS_RANK,
      asc(codeCryptoAssets.repositoryId),
      asc(codeCryptoAssets.path),
      asc(codeCryptoAssets.line),
    )
    .limit(CODE_CRYPTO_CBOM_MAX_ASSETS);
  const assets = rows.map((row) => {
    const asset = toAsset(row);
    const repo = scans.get(row.scanId)!.repo;
    return { ...asset, location: { ...asset.location, path: `github.com/${repo}/${row.path}` } };
  }) as CryptoAsset[];
  return { assets, omitted: Math.max(0, (total?.count ?? 0) - assets.length) };
}
