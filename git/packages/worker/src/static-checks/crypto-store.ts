/**
 * A repository's cryptography inventory in Postgres: the scans of its
 * default branch (`git_crypto_scans`), what each found
 * (`git_crypto_assets`) and what people set aside (`git_crypto_dismissals`,
 * by asset key, with no tie to a scan's rows, so a dismissal outlives every
 * rescan).
 *
 * The inventory is the newest finished scan's assets. A scan in progress
 * changes nothing a reader sees until it is done.
 */
import { type SQL, and, asc, desc, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  CRYPTO_TEST_PATH_PATTERN,
  type CryptoAsset,
  cryptoAssetKey,
} from "@infrawrench/client-core";
import {
  gitCryptoAssets,
  gitCryptoDismissals,
  gitCryptoScans,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../db/client";
import { carryCryptoAssessments } from "../review/crypto-assessment-store";
import { FORGE_SCANNER_VERSION } from "./scanner";

export type CryptoScanRow = typeof gitCryptoScans.$inferSelect;
export type CryptoAssetRow = typeof gitCryptoAssets.$inferSelect;
export type CryptoDismissalRow = typeof gitCryptoDismissals.$inferSelect;

const ACTIVE = ["queued", "running"] as const;

/** One repository's scans are queued one at a time: the lock two deliveries of a push meet at. */
const lockRepository = (tx: Pick<typeof db, "execute">, repositoryId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`git_crypto:${repositoryId}`}))`);

/**
 * Queue a scan of a commit of the default branch.
 *
 * A push: null when this commit already has a scan by this scanner (a second
 * delivery), and scans of older commits that nothing has started are
 * removed, since the newest commit is the one worth reading. Asked for by a
 * person: the scan already queued or running when there is one, else a new
 * one, of the same commit again if need be.
 */
export const queueCryptoScan = (scan: {
  readonly repositoryId: string;
  readonly commitOid: string;
  readonly trigger: "push" | "manual";
  readonly requestedByUserId: string | null;
}): Promise<{ readonly row: CryptoScanRow; readonly queued: boolean } | null> =>
  db.transaction(async (tx) => {
    await lockRepository(tx, scan.repositoryId);
    const here = eq(gitCryptoScans.repositoryId, scan.repositoryId);
    if (scan.trigger === "manual") {
      const [active] = await tx
        .select()
        .from(gitCryptoScans)
        .where(and(here, inArray(gitCryptoScans.status, [...ACTIVE])))
        .orderBy(desc(gitCryptoScans.createdAt))
        .limit(1);
      if (active) return { row: active, queued: false };
    } else {
      const [seen] = await tx
        .select({ id: gitCryptoScans.id })
        .from(gitCryptoScans)
        .where(
          and(
            here,
            eq(gitCryptoScans.commitOid, scan.commitOid),
            eq(gitCryptoScans.scannerVersion, FORGE_SCANNER_VERSION),
            ne(gitCryptoScans.status, "failed"),
          ),
        )
        .limit(1);
      if (seen) return null;
      await tx.delete(gitCryptoScans).where(and(here, eq(gitCryptoScans.status, "queued")));
    }
    const [row] = await tx
      .insert(gitCryptoScans)
      .values({
        id: newId(),
        repositoryId: scan.repositoryId,
        commitOid: scan.commitOid,
        scannerVersion: FORGE_SCANNER_VERSION,
        trigger: scan.trigger,
        requestedByUserId: scan.requestedByUserId,
      })
      .returning();
    return { row: row!, queued: true };
  });

export const getCryptoScan = async (scanId: string): Promise<CryptoScanRow | null> => {
  const [row] = await db
    .select()
    .from(gitCryptoScans)
    .where(eq(gitCryptoScans.id, scanId))
    .limit(1);
  return row ?? null;
};

/** Take a scan: queued, or running with a lease that has passed. Null when finished, gone or held. */
export const claimCryptoScan = async (
  scanId: string,
  now: Date,
  leaseMs: number,
): Promise<CryptoScanRow | null> => {
  const [row] = await db
    .update(gitCryptoScans)
    .set({
      status: "running",
      startedAt: now,
      finishedAt: null,
      error: null,
      leaseExpiresAt: new Date(now.getTime() + leaseMs),
      attempts: sql`${gitCryptoScans.attempts} + 1`,
    })
    .where(
      and(
        eq(gitCryptoScans.id, scanId),
        or(
          eq(gitCryptoScans.status, "queued"),
          and(eq(gitCryptoScans.status, "running"), lt(gitCryptoScans.leaseExpiresAt, now)),
        ),
      ),
    )
    .returning();
  return row ?? null;
};

/** Keep holding a scan that is still being worked on. False when it is no longer this holder's. */
export const renewCryptoScan = async (
  scanId: string,
  now: Date,
  leaseMs: number,
): Promise<boolean> => {
  const rows = await db
    .update(gitCryptoScans)
    .set({ leaseExpiresAt: new Date(now.getTime() + leaseMs) })
    .where(and(eq(gitCryptoScans.id, scanId), eq(gitCryptoScans.status, "running")))
    .returning({ id: gitCryptoScans.id });
  return rows.length > 0;
};

export const releaseCryptoScan = async (scanId: string): Promise<void> => {
  await db
    .update(gitCryptoScans)
    .set({ status: "queued", startedAt: null, leaseExpiresAt: null })
    .where(and(eq(gitCryptoScans.id, scanId), eq(gitCryptoScans.status, "running")));
};

export const failCryptoScan = async (
  scanId: string,
  error: string,
  now: Date = new Date(),
): Promise<boolean> => {
  const rows = await db
    .update(gitCryptoScans)
    .set({ status: "failed", error, finishedAt: now, leaseExpiresAt: null })
    .where(and(eq(gitCryptoScans.id, scanId), inArray(gitCryptoScans.status, [...ACTIVE])))
    .returning({ id: gitCryptoScans.id });
  return rows.length > 0;
};

const ASSET_CHUNK = 500;

/**
 * End a scan with what it found: its assets are written and the scan is
 * marked done in one transaction, so a reader never sees half an inventory,
 * and the finished scans it replaces go (with their assets) in the same one.
 * The AI assessments of assets the new scan still has are copied to it
 * first (`review/crypto-assessment-store.ts`), since they go with the scans
 * they were made on.
 */
export const completeCryptoScan = (
  scan: Pick<CryptoScanRow, "id" | "repositoryId">,
  found: {
    readonly treeOid: string;
    readonly assets: readonly CryptoAsset[];
    readonly filesScanned: number;
    readonly capsHit: readonly string[];
    readonly skippedCounts: Readonly<Record<string, number>>;
  },
  now: Date = new Date(),
): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [held] = await tx
      .update(gitCryptoScans)
      .set({
        status: "done",
        treeOid: found.treeOid,
        filesScanned: found.filesScanned,
        assetsCount: found.assets.length,
        capsHit: [...found.capsHit],
        skippedCounts: { ...found.skippedCounts },
        finishedAt: now,
        leaseExpiresAt: null,
        error: null,
      })
      .where(and(eq(gitCryptoScans.id, scan.id), eq(gitCryptoScans.status, "running")))
      .returning({ id: gitCryptoScans.id });
    // Failed by the sweep, or taken over and finished, while this one worked.
    if (!held) return false;
    await tx.delete(gitCryptoAssets).where(eq(gitCryptoAssets.scanId, scan.id));
    for (let at = 0; at < found.assets.length; at += ASSET_CHUNK) {
      await tx.insert(gitCryptoAssets).values(
        found.assets.slice(at, at + ASSET_CHUNK).map((asset) => ({
          id: newId(),
          scanId: scan.id,
          repositoryId: scan.repositoryId,
          assetKey: cryptoAssetKey(asset),
          path: asset.location.kind === "file" ? asset.location.path : "",
          line: asset.location.kind === "file" ? asset.location.line : 1,
          column: asset.location.kind === "file" ? asset.location.column : 1,
          algorithm: asset.algorithm,
          keySize: asset.keySize ?? null,
          curve: asset.curve ?? null,
          usage: asset.usage,
          status: asset.status,
          priority: asset.priority,
          confidence: asset.confidence,
          ruleId: asset.ruleId,
          detail: Object.fromEntries(
            Object.entries(asset.detail).filter(([, value]) => value !== undefined),
          ) as CryptoAssetRow["detail"],
        })),
      );
    }
    // What a model said of assets this scan still has comes with them: it hangs off the
    // scans removed below. A copy of rows; nothing here asks a model.
    await carryCryptoAssessments(tx, scan);
    // Older finished and failed scans: the inventory is this one now.
    await tx
      .delete(gitCryptoScans)
      .where(
        and(
          eq(gitCryptoScans.repositoryId, scan.repositoryId),
          ne(gitCryptoScans.id, scan.id),
          inArray(gitCryptoScans.status, ["done", "failed"]),
        ),
      );
    return true;
  });

/** Scans still queued or running that were made before `before`, oldest first: what the sweep looks at. */
export const activeCryptoScansBefore = (before: Date, limit: number): Promise<CryptoScanRow[]> =>
  db
    .select()
    .from(gitCryptoScans)
    .where(and(inArray(gitCryptoScans.status, [...ACTIVE]), lt(gitCryptoScans.createdAt, before)))
    .orderBy(asc(gitCryptoScans.createdAt))
    .limit(limit);

/** The newest finished scan (the inventory) and the newest scan of any state, for these repositories. */
export const scansOf = async (
  repositoryIds: readonly string[],
): Promise<
  Map<string, { readonly done: CryptoScanRow | null; readonly latest: CryptoScanRow | null }>
> => {
  const out = new Map<string, { done: CryptoScanRow | null; latest: CryptoScanRow | null }>();
  if (repositoryIds.length === 0) return out;
  const rows = await db
    .select()
    .from(gitCryptoScans)
    .where(inArray(gitCryptoScans.repositoryId, [...repositoryIds]))
    .orderBy(desc(gitCryptoScans.createdAt));
  for (const row of rows) {
    const entry = out.get(row.repositoryId) ?? { done: null, latest: null };
    entry.latest ??= row;
    if (row.status === "done") entry.done ??= row;
    out.set(row.repositoryId, entry);
  }
  return out;
};

/** An asset's dismissal, when it has one: the join every reader of assets makes. */
const itsDismissal = and(
  eq(gitCryptoDismissals.repositoryId, gitCryptoAssets.repositoryId),
  eq(gitCryptoDismissals.assetKey, gitCryptoAssets.assetKey),
);
// A join, not a subquery: in a query of one table Drizzle writes a column without its table,
// and a subquery's `repository_id = repository_id` would then be true of every dismissal there is.
const isDismissed = sql<boolean>`(${gitCryptoDismissals.assetKey} is not null)`;

export interface CryptoCountsValue {
  readonly total: number;
  readonly byStatus: Record<string, number>;
  readonly byPriority: Record<string, number>;
  readonly dismissed: number;
}

const emptyCounts = (): CryptoCountsValue => ({
  total: 0,
  byStatus: { vulnerable: 0, hybrid: 0, pq: 0, "not-affected": 0, unknown: 0 },
  byPriority: { "1": 0, "2": 0, "3": 0, "4": 0 },
  dismissed: 0,
});

/** Counts of each scan's assets nobody dismissed, and how many were, by scan id. */
export const countsOfScans = async (
  scanIds: readonly string[],
): Promise<Map<string, CryptoCountsValue>> => {
  const out = new Map<string, CryptoCountsValue>(scanIds.map((id) => [id, emptyCounts()]));
  if (scanIds.length === 0) return out;
  const rows = await db
    .select({
      scanId: gitCryptoAssets.scanId,
      status: gitCryptoAssets.status,
      priority: gitCryptoAssets.priority,
      dismissed: isDismissed,
      count: sql<number>`count(*)::int`,
    })
    .from(gitCryptoAssets)
    .leftJoin(gitCryptoDismissals, itsDismissal)
    .where(inArray(gitCryptoAssets.scanId, [...scanIds]))
    .groupBy(gitCryptoAssets.scanId, gitCryptoAssets.status, gitCryptoAssets.priority, isDismissed);
  for (const row of rows) {
    const counts = out.get(row.scanId) as {
      total: number;
      byStatus: Record<string, number>;
      byPriority: Record<string, number>;
      dismissed: number;
    };
    if (row.dismissed) {
      counts.dismissed += row.count;
      continue;
    }
    counts.total += row.count;
    counts.byStatus[row.status] = (counts.byStatus[row.status] ?? 0) + row.count;
    const priority = String(row.priority);
    counts.byPriority[priority] = (counts.byPriority[priority] ?? 0) + row.count;
  }
  return out;
};

export interface ListedCryptoAsset {
  readonly asset: CryptoAssetRow;
  readonly dismissal: CryptoDismissalRow | null;
}

/** A page of a scan's assets, by path and line. `offset` is the cursor. */
export const listCryptoAssets = async (input: {
  readonly scanId: string;
  readonly view: "open" | "dismissed" | "all";
  readonly status?: string | undefined;
  readonly path?: string | undefined;
  /** Leave out assets in test files. */
  readonly hideTests?: boolean | undefined;
  readonly offset: number;
  readonly limit: number;
}): Promise<ListedCryptoAsset[]> => {
  const filters: (SQL | undefined)[] = [
    eq(gitCryptoAssets.scanId, input.scanId),
    input.view === "open"
      ? sql`${gitCryptoDismissals.assetKey} is null`
      : input.view === "dismissed"
        ? sql`${gitCryptoDismissals.assetKey} is not null`
        : undefined,
    input.status !== undefined ? eq(gitCryptoAssets.status, input.status) : undefined,
    input.path !== undefined && input.path !== ""
      ? sql`position(${input.path} in ${gitCryptoAssets.path}) > 0`
      : undefined,
    input.hideTests === true
      ? sql`${gitCryptoAssets.path} !~ ${CRYPTO_TEST_PATH_PATTERN}`
      : undefined,
  ];
  return db
    .select({ asset: gitCryptoAssets, dismissal: gitCryptoDismissals })
    .from(gitCryptoAssets)
    .leftJoin(gitCryptoDismissals, itsDismissal)
    .where(and(...filters))
    .orderBy(
      asc(gitCryptoAssets.path),
      asc(gitCryptoAssets.line),
      asc(gitCryptoAssets.column),
      asc(gitCryptoAssets.id),
    )
    .limit(input.limit)
    .offset(input.offset);
};

/** Whether a scan has an asset by this key. */
export const scanHasAsset = async (scanId: string, assetKey: string): Promise<boolean> => {
  const [row] = await db
    .select({ id: gitCryptoAssets.id })
    .from(gitCryptoAssets)
    .where(and(eq(gitCryptoAssets.scanId, scanId), eq(gitCryptoAssets.assetKey, assetKey)))
    .limit(1);
  return row !== undefined;
};

export const dismissCryptoAsset = async (input: {
  readonly repositoryId: string;
  readonly assetKey: string;
  readonly reason: string;
  readonly userId: string | null;
}): Promise<void> => {
  const values = {
    reason: input.reason,
    dismissedByUserId: input.userId,
    dismissedAt: new Date(),
  };
  await db
    .insert(gitCryptoDismissals)
    .values({ repositoryId: input.repositoryId, assetKey: input.assetKey, ...values })
    .onConflictDoUpdate({
      target: [gitCryptoDismissals.repositoryId, gitCryptoDismissals.assetKey],
      set: values,
    });
};

export const restoreCryptoAsset = async (repositoryId: string, assetKey: string): Promise<void> => {
  await db
    .delete(gitCryptoDismissals)
    .where(
      and(
        eq(gitCryptoDismissals.repositoryId, repositoryId),
        eq(gitCryptoDismissals.assetKey, assetKey),
      ),
    );
};

/** A stored asset as the scanner's shape. */
export const assetOfRow = (row: CryptoAssetRow): CryptoAsset => ({
  source: "static",
  location: { kind: "file", path: row.path, line: row.line, column: row.column },
  algorithm: row.algorithm,
  ...(row.keySize !== null ? { keySize: row.keySize } : {}),
  ...(row.curve !== null ? { curve: row.curve } : {}),
  usage: row.usage as CryptoAsset["usage"],
  status: row.status as CryptoAsset["status"],
  priority: row.priority as CryptoAsset["priority"],
  confidence: row.confidence as CryptoAsset["confidence"],
  ruleId: row.ruleId,
  detail: { ...row.detail },
});

/** Every asset of a scan with whether it is dismissed, by path and line. Bounded by the scan's own cap. */
export const allCryptoAssets = async (scanId: string): Promise<ListedCryptoAsset[]> => {
  const out: ListedCryptoAsset[] = [];
  const page = 2_000;
  for (;;) {
    const rows = await listCryptoAssets({ scanId, view: "all", offset: out.length, limit: page });
    out.push(...rows);
    if (rows.length < page) return out;
  }
};
