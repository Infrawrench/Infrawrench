/**
 * Persistent commit-change index, commit metadata/summaries, blob size cache,
 * and sharded R2 directory last-commit snapshots for one repository.
 *
 * Everything stored here is derived from immutable Git objects and can be
 * rebuilt at any time:
 * - `commit_meta` (DO SQLite): commit graph node + compact `CommitSummary`
 *   JSON so commit counts, walks and summaries never re-read commit objects
 *   from R2 packs.
 * - `commit_changes` (DO SQLite): exact binary per-commit directory/entry
 *   changes relative to first parent (`@infrawrench/git-ops` `commit-index.ts`).
 * - `commit_snapshots` (DO SQLite) + R2 shards
 *   `repos/<repoId>/commit-index/v1/<snapshotId>/s<shard>.bin`: exact
 *   materialized last-commit map for every directory, partitioned into
 *   4–64 small shards so any directory lookup costs at most one ~10 KiB R2
 *   read (and 0 reads while cached in memory).
 * - `blob_sizes` (DO SQLite): cached blob byte lengths for listed files so a
 *   woken DO never makes dozens of 128-byte R2 size probes per directory.
 *
 * Building the index or walking cold unindexed history fans out across
 * `CommitIndexShards` (`RepoShardDO` in production: 8 independent isolates,
 * 48 concurrent R2 connections).
 */
import type { CommitSummary } from "@infrawrench/git-contract";
import { type ObjectId, type ObjectReader, isObjectId } from "@infrawrench/git-core";
import {
  type CommitChangeRecord,
  type CommitNode,
  type DecodedSnapshotShard,
  ObjectCache,
  type SnapshotDirData,
  computeCommitChangeRecord,
  decodeCommitChange,
  decodeSnapshotShard,
  encodeCommitChange,
  materializeShardedSnapshot,
  shardOfPath,
} from "@infrawrench/git-ops";
import { type PackHandle, repoPrefix } from "./pack-store";
import type { Bucket, RepoStorage, Sql } from "./platform";
import {
  type CommitIndexShards,
  type ShardIndexedCommit,
  type ShardPackDescriptor,
  compactSummaryOf,
} from "./shard-worker";

/** SQLite parameter cap in Durable Objects is 100. */
const SQL_BATCH = 90;
/** Max R2 shard puts in flight at once (Cloudflare DO connection cap is 6). */
const R2_PUT_CONCURRENCY = 6;
/** How many snapshots to retain per repository; older ones are deleted from R2. */
const MAX_KEPT_SNAPSHOTS = 3;
/** Commits ahead of the newest snapshot before a push/maintenance refreshes it. */
export const SNAPSHOT_REFRESH_COMMITS = 64;
/**
 * Minimum indexed commits before materialising sharded R2 snapshots. Below this
 * threshold, walking `commit_changes` directly in DO SQLite takes < 1 ms with
 * zero R2 reads, so writing R2 snapshot shards would cost extra PUTs for no gain.
 */
export const SNAPSHOT_MIN_COMMITS = 64;
/** Commits indexed inline inside `warm()` without fanning out a full background build. */
const INLINE_INDEX_COMMITS = 16;
/** Max commits indexed in one `indexCommitSlice` batch per shard. */
const MAX_COMMITS_PER_SHARD_WAVE = 256;
/** Cap on `blob_sizes` rows so a repo with huge browsing volume never bloats SQLite. */
const MAX_BLOB_SIZE_ROWS = 50_000;
/** In-memory LRU cap for decoded snapshot shards (entries = shards, ~20 KiB each). */
const SHARD_CACHE_MAX = 64;
/** In-memory LRU cap for decoded `CommitChangeRecord`s. */
const CHANGE_CACHE_MAX = 4_096;
/** In-memory LRU cap for parsed `CommitSummary`s. */
const SUMMARY_CACHE_MAX = 4_096;

export interface SnapshotRow {
  readonly commit_oid: ObjectId;
  readonly snapshot_id: string;
  readonly shard_count: number;
  readonly created_at: number;
}

export interface CommitMetaRow {
  readonly oid: ObjectId;
  readonly tree: ObjectId;
  readonly parents: string;
  readonly committer_time: number;
  readonly summary_json: string;
}

const snapshotShardKey = (repoId: string, snapshotId: string, shard: number): string =>
  `${repoPrefix(repoId)}commit-index/v1/${snapshotId}/s${String(shard).padStart(2, "0")}.bin`;

const packDescriptors = (packs: readonly PackHandle[]): ShardPackDescriptor[] =>
  packs.map((pack) => ({
    id: pack.id,
    size: pack.size,
    selfContained: pack.selfContained,
  }));

class SmallLru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly max: number) {}

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }

  clear(): void {
    this.map.clear();
  }
}

export class CommitIndexStore {
  private readonly sql: Sql;
  private readonly shardsCache = new SmallLru<DecodedSnapshotShard>(SHARD_CACHE_MAX);
  private readonly changesCache = new SmallLru<CommitChangeRecord>(CHANGE_CACHE_MAX);
  private readonly summariesCache = new SmallLru<CommitSummary>(SUMMARY_CACHE_MAX);
  private readonly inflightShards = new Map<string, Promise<DecodedSnapshotShard | null>>();
  private snapshotsCache: Map<ObjectId, SnapshotRow> | null = null;
  private indexing: Promise<void> | null = null;

  constructor(
    readonly repoId: string,
    private readonly bucket: Bucket,
    private readonly storage: RepoStorage,
    private readonly shards?: CommitIndexShards,
    private readonly now: () => number = Date.now,
  ) {
    this.sql = storage.sql;
  }

  get hasShards(): boolean {
    return this.shards !== undefined && this.shards.count > 1;
  }

  /** Resets in-memory caches (e.g. after `destroy`). */
  clearMemory(): void {
    this.shardsCache.clear();
    this.changesCache.clear();
    this.summariesCache.clear();
    this.inflightShards.clear();
    this.snapshotsCache = null;
  }

  // ---------------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------------

  private snapshots(): Map<ObjectId, SnapshotRow> {
    if (!this.snapshotsCache) {
      const rows = this.sql
        .exec<SnapshotRow>(
          "SELECT commit_oid, snapshot_id, shard_count, created_at FROM commit_snapshots ORDER BY created_at DESC",
        )
        .toArray();
      this.snapshotsCache = new Map(rows.map((row) => [row.commit_oid, row]));
    }
    return this.snapshotsCache;
  }

  hasSnapshot(commitOid: ObjectId): boolean {
    return this.snapshots().has(commitOid);
  }

  hasAnySnapshot(): boolean {
    return this.snapshots().size > 0;
  }

  latestSnapshot(): SnapshotRow | null {
    for (const row of this.snapshots().values()) return row;
    return null;
  }

  /**
   * Loads one directory's materialized last-commit answers from the snapshot at
   * `commitOid`, reading at most one small shard from R2 and caching it in
   * memory for every other directory in that shard.
   */
  async loadSnapshotDir(
    commitOid: ObjectId,
    dirPath: string,
  ): Promise<SnapshotDirData | undefined> {
    const row = this.snapshots().get(commitOid);
    if (!row) return undefined;
    const shardIndex = shardOfPath(dirPath, row.shard_count);
    const shard = await this.loadShard(row.snapshot_id, shardIndex);
    return shard?.get(dirPath);
  }

  private async loadShard(
    snapshotId: string,
    shardIndex: number,
  ): Promise<DecodedSnapshotShard | null> {
    const cacheKey = `${snapshotId}:${shardIndex}`;
    const hit = this.shardsCache.get(cacheKey);
    if (hit) return hit;
    let loading = this.inflightShards.get(cacheKey);
    if (!loading) {
      loading = (async () => {
        const object = await this.bucket.get(snapshotShardKey(this.repoId, snapshotId, shardIndex));
        if (!object) return null;
        const decoded = decodeSnapshotShard(new Uint8Array(await object.arrayBuffer()));
        this.shardsCache.set(cacheKey, decoded);
        return decoded;
      })().finally(() => {
        this.inflightShards.delete(cacheKey);
      });
      this.inflightShards.set(cacheKey, loading);
    }
    return loading;
  }

  // ---------------------------------------------------------------------------
  // Commit metadata & summaries (`commit_meta`)
  // ---------------------------------------------------------------------------

  /** Reads cached `CommitSummary` objects for `oids` in one batched SQLite read. */
  getSummaries(oids: Iterable<ObjectId>): Map<ObjectId, CommitSummary> {
    const out = new Map<ObjectId, CommitSummary>();
    const missing: ObjectId[] = [];
    for (const oid of oids) {
      if (out.has(oid) || !isObjectId(oid)) continue;
      const mem = this.summariesCache.get(oid);
      if (mem) out.set(oid, mem);
      else missing.push(oid);
    }
    for (let i = 0; i < missing.length; i += SQL_BATCH) {
      const chunk = missing.slice(i, i + SQL_BATCH);
      const rows = this.sql
        .exec<{ oid: string; summary_json: string }>(
          `SELECT oid, summary_json FROM commit_meta WHERE oid IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) {
        try {
          const summary = JSON.parse(row.summary_json) as CommitSummary;
          this.summariesCache.set(row.oid, summary);
          out.set(row.oid, summary);
        } catch {
          // Corrupt row is ignored and re-read from pack.
        }
      }
    }
    return out;
  }

  /** Reads a single graph node from `commit_meta` (synchronous SQLite lookup, 0 R2 reads). */
  getGraphNode(oid: ObjectId): CommitNode | undefined {
    const [row] = this.sql
      .exec<{ oid: string; tree: string; parents: string; committer_time: number }>(
        "SELECT oid, tree, parents, committer_time FROM commit_meta WHERE oid = ?",
        oid,
      )
      .toArray();
    if (!row) return undefined;
    return {
      oid: row.oid,
      tree: row.tree,
      parents: row.parents === "" ? [] : row.parents.split(" "),
      time: row.committer_time,
    };
  }

  /** Reads graph nodes from `commit_meta` for `oids`. */
  getGraphNodes(oids: readonly ObjectId[]): Map<ObjectId, CommitNode> {
    const out = new Map<ObjectId, CommitNode>();
    for (let i = 0; i < oids.length; i += SQL_BATCH) {
      const chunk = oids.slice(i, i + SQL_BATCH);
      const rows = this.sql
        .exec<{ oid: string; tree: string; parents: string; committer_time: number }>(
          `SELECT oid, tree, parents, committer_time FROM commit_meta WHERE oid IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) {
        out.set(row.oid, {
          oid: row.oid,
          tree: row.tree,
          parents: row.parents === "" ? [] : row.parents.split(" "),
          time: row.committer_time,
        });
      }
    }
    return out;
  }

  /**
   * Loads the entire cached parent map from `commit_meta` for instant commit
   * counting (zero R2 reads when the repo is indexed).
   */
  loadAllParents(): Map<ObjectId, readonly ObjectId[]> {
    const rows = this.sql
      .exec<{ oid: string; parents: string }>("SELECT oid, parents FROM commit_meta")
      .toArray();
    const out = new Map<ObjectId, readonly ObjectId[]>();
    for (const row of rows) {
      out.set(row.oid, row.parents === "" ? [] : row.parents.split(" "));
    }
    return out;
  }

  /** Persists commit summaries discovered during normal reads so they are never fetched from R2 again. */
  saveSummaries(
    items: ReadonlyArray<{
      readonly node: CommitNode;
      readonly summary: CommitSummary;
    }>,
  ): void {
    if (items.length === 0) return;
    this.storage.transactionSync(() => {
      for (const { node, summary } of items) {
        this.summariesCache.set(node.oid, summary);
        this.sql.exec(
          "INSERT OR IGNORE INTO commit_meta (oid, tree, parents, committer_time, summary_json) VALUES (?, ?, ?, ?, ?)",
          node.oid,
          node.tree,
          node.parents.join(" "),
          node.time,
          JSON.stringify(summary),
        );
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Commit change records (`commit_changes`)
  // ---------------------------------------------------------------------------

  /** Fetches one decoded `CommitChangeRecord` from memory or SQLite. */
  getChange(oid: ObjectId): CommitChangeRecord | undefined {
    const mem = this.changesCache.get(oid);
    if (mem) return mem;
    const [row] = this.sql
      .exec<{
        oid: string;
        tree: string;
        parents: string;
        committer_time: number;
        flags: number;
        data: ArrayBuffer | Uint8Array;
      }>(
        "SELECT m.oid, m.tree, m.parents, m.committer_time, c.flags, c.data FROM commit_changes c INNER JOIN commit_meta m ON m.oid = c.oid WHERE c.oid = ?",
        oid,
      )
      .toArray();
    if (!row) return undefined;
    const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
    const decoded = decodeCommitChange(
      {
        oid: row.oid,
        tree: row.tree,
        parents: row.parents === "" ? [] : row.parents.split(" "),
        time: row.committer_time,
      },
      row.flags,
      bytes,
    );
    this.changesCache.set(oid, decoded);
    return decoded;
  }

  /** Batch-loads a set of `CommitChangeRecord`s into the in-memory cache. */
  prefetchChanges(oids: readonly ObjectId[]): void {
    const missing = oids.filter((oid) => !this.changesCache.get(oid));
    for (let i = 0; i < missing.length; i += SQL_BATCH) {
      const chunk = missing.slice(i, i + SQL_BATCH);
      const rows = this.sql
        .exec<{
          oid: string;
          tree: string;
          parents: string;
          committer_time: number;
          flags: number;
          data: ArrayBuffer | Uint8Array;
        }>(
          `SELECT m.oid, m.tree, m.parents, m.committer_time, c.flags, c.data FROM commit_changes c INNER JOIN commit_meta m ON m.oid = c.oid WHERE c.oid IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) {
        const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
        const decoded = decodeCommitChange(
          {
            oid: row.oid,
            tree: row.tree,
            parents: row.parents === "" ? [] : row.parents.split(" "),
            time: row.committer_time,
          },
          row.flags,
          bytes,
        );
        this.changesCache.set(row.oid, decoded);
      }
    }
  }

  /** Returns which OIDs in `oids` already have a row in `commit_changes`. */
  private existingChangeOids(oids: readonly ObjectId[]): Set<ObjectId> {
    const found = new Set<ObjectId>();
    for (let i = 0; i < oids.length; i += SQL_BATCH) {
      const chunk = oids.slice(i, i + SQL_BATCH);
      const rows = this.sql
        .exec<{ oid: string }>(
          `SELECT oid FROM commit_changes WHERE oid IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) found.add(row.oid);
    }
    return found;
  }

  private saveIndexed(items: readonly ShardIndexedCommit[]): void {
    if (items.length === 0) return;
    this.storage.transactionSync(() => {
      for (const item of items) {
        const bytes = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
        const buf =
          bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? (bytes.buffer as ArrayBuffer)
            : bytes.slice().buffer;
        this.sql.exec(
          "INSERT OR IGNORE INTO commit_meta (oid, tree, parents, committer_time, summary_json) VALUES (?, ?, ?, ?, ?)",
          item.oid,
          item.tree,
          item.parents.join(" "),
          item.time,
          item.summaryJson,
        );
        this.sql.exec(
          "INSERT OR IGNORE INTO commit_changes (oid, flags, data) VALUES (?, ?, ?)",
          item.oid,
          item.flags,
          buf,
        );
        const node: CommitNode = {
          oid: item.oid,
          tree: item.tree,
          parents: item.parents,
          time: item.time,
        };
        this.changesCache.set(item.oid, decodeCommitChange(node, item.flags, bytes));
        try {
          this.summariesCache.set(item.oid, JSON.parse(item.summaryJson) as CommitSummary);
        } catch {
          // ignore
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Blob size cache (`blob_sizes`)
  // ---------------------------------------------------------------------------

  getBlobSizes(oids: readonly ObjectId[]): Map<ObjectId, number> {
    const out = new Map<ObjectId, number>();
    for (let i = 0; i < oids.length; i += SQL_BATCH) {
      const chunk = oids.slice(i, i + SQL_BATCH);
      const rows = this.sql
        .exec<{ oid: string; size: number }>(
          `SELECT oid, size FROM blob_sizes WHERE oid IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) out.set(row.oid, row.size);
    }
    return out;
  }

  saveBlobSizes(entries: ReadonlyArray<readonly [ObjectId, number]>): void {
    if (entries.length === 0) return;
    this.storage.transactionSync(() => {
      for (const [oid, size] of entries) {
        this.sql.exec("INSERT OR IGNORE INTO blob_sizes (oid, size) VALUES (?, ?)", oid, size);
      }
      const [count] = this.sql
        .exec<{ n: number }>("SELECT COUNT(*) AS n FROM blob_sizes")
        .toArray();
      if ((count?.n ?? 0) > MAX_BLOB_SIZE_ROWS) {
        const drop = count!.n - MAX_BLOB_SIZE_ROWS + 1000;
        this.sql.exec(
          "DELETE FROM blob_sizes WHERE oid IN (SELECT oid FROM blob_sizes LIMIT ?)",
          drop,
        );
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Sharded parallel cold walk
  // ---------------------------------------------------------------------------

  /**
   * Fans a linear slice of commits out across `RepoShardDO`s so a cold,
   * unindexed directory walk runs across multiple isolates and R2 pools at once.
   */
  async walkSliceWithShards(
    packs: readonly PackHandle[],
    dirPath: string,
    commits: readonly ObjectId[],
    nextParent: ObjectId,
    names: readonly string[],
  ): Promise<ReadonlyMap<string, ObjectId> | null> {
    if (!this.shards || commits.length < 16 || names.length === 0) return null;
    const descriptors = packDescriptors(packs);
    const shardCount = Math.min(this.shards.count, Math.max(1, Math.ceil(commits.length / 24)));
    const chunkSize = Math.ceil(commits.length / shardCount);
    const slices: Array<{
      readonly shardIndex: number;
      readonly slice: readonly ObjectId[];
      readonly tail: ObjectId;
    }> = [];
    for (let i = 0; i < shardCount; i++) {
      const start = i * chunkSize;
      if (start >= commits.length) break;
      const end = Math.min(commits.length, start + chunkSize);
      const tail = end < commits.length ? commits[end]! : nextParent;
      slices.push({ shardIndex: i, slice: commits.slice(start, end), tail });
    }
    try {
      const answers = await Promise.all(
        slices.map(({ shardIndex, slice, tail }) =>
          this.shards!.walkDirSlice(
            shardIndex,
            this.repoId,
            descriptors,
            dirPath,
            slice,
            tail,
            names,
          ),
        ),
      );
      // Merge newest slice first: earlier slice always wins over older slice.
      const merged = new Map<string, ObjectId>();
      for (const answer of answers) {
        for (const [name, oid] of Object.entries(answer)) {
          if (!merged.has(name)) merged.set(name, oid);
        }
      }
      return merged;
    } catch {
      // Fall back to in-DO evaluation if any shard RPC fails transiently.
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Indexing & sharded snapshot building
  // ---------------------------------------------------------------------------

  /**
   * Collects commits reachable from `tips` that lack a `commit_changes` row.
   * With `newOnly`, stops walking past any commit that already has one.
   */
  private async findUnindexedCommits(
    cache: ObjectCache,
    tips: readonly ObjectId[],
    options: { readonly newOnly: boolean; readonly maxCommits?: number },
  ): Promise<ObjectId[]> {
    const unindexed: ObjectId[] = [];
    const seen = new Set<ObjectId>();
    let frontier = [...new Set(tips.filter(isObjectId))];
    for (const oid of frontier) seen.add(oid);

    while (frontier.length > 0) {
      if (options.maxCommits !== undefined && unindexed.length >= options.maxCommits) break;
      const hasChanges = this.existingChangeOids(frontier);
      const cachedMeta = this.getGraphNodes(frontier);
      const needNode = frontier.filter((oid) => !cachedMeta.has(oid));

      // Load missing CommitNodes in parallel batches (all commits cluster at the front of the pack).
      const loadedNodes = new Map<ObjectId, CommitNode>();
      for (let i = 0; i < needNode.length; i += 24) {
        const chunk = needNode.slice(i, i + 24);
        const nodes = await Promise.all(chunk.map((oid) => cache.node(oid).catch(() => null)));
        nodes.forEach((node, idx) => {
          if (node) loadedNodes.set(chunk[idx]!, node);
        });
      }

      const next: ObjectId[] = [];
      for (const oid of frontier) {
        const known = hasChanges.has(oid);
        if (!known) unindexed.push(oid);
        if (known && options.newOnly) continue;
        const node = cachedMeta.get(oid) ?? loadedNodes.get(oid);
        if (!node) continue;
        for (const parent of node.parents) {
          if (seen.has(parent)) continue;
          seen.add(parent);
          next.push(parent);
        }
      }
      frontier = next;
    }
    return unindexed;
  }

  /**
   * Indexes `oids` using parallel `RepoShardDO`s when available (or parallel
   * local batches when small or unbound), persisting `commit_meta` and
   * `commit_changes` wave by wave so interrupted work is never lost.
   */
  private async indexCommitList(
    reader: ObjectReader,
    packs: readonly PackHandle[],
    oids: readonly ObjectId[],
  ): Promise<number> {
    if (oids.length === 0) return 0;
    let total = 0;

    if (this.shards && oids.length > INLINE_INDEX_COMMITS) {
      const descriptors = packDescriptors(packs);
      const waveSize = this.shards.count * MAX_COMMITS_PER_SHARD_WAVE;
      for (let offset = 0; offset < oids.length; offset += waveSize) {
        const wave = oids.slice(offset, offset + waveSize);
        const shardCount = Math.min(this.shards.count, Math.max(1, Math.ceil(wave.length / 16)));
        const sliceSize = Math.ceil(wave.length / shardCount);
        const promises: Array<Promise<ShardIndexedCommit[]>> = [];
        for (let s = 0; s < shardCount; s++) {
          const slice = wave.slice(s * sliceSize, (s + 1) * sliceSize);
          if (slice.length === 0) break;
          promises.push(this.shards.indexCommitSlice(s, this.repoId, descriptors, slice));
        }
        const results = await Promise.all(promises);
        const flat = results.flat();
        this.saveIndexed(flat);
        total += flat.length;
      }
      return total;
    }

    // Inline parallel path (for small pushes or environments without shards).
    const cache = new ObjectCache(reader, { maxMessageBytes: 4 * 1024 });
    const batch: ShardIndexedCommit[] = [];
    for (let i = 0; i < oids.length; i += 8) {
      const chunk = oids.slice(i, i + 8);
      const indexed = await Promise.all(
        chunk.map(async (oid): Promise<ShardIndexedCommit | null> => {
          try {
            const [commit, record] = await Promise.all([
              cache.commit(oid),
              computeCommitChangeRecord(cache, oid),
            ]);
            const encoded = encodeCommitChange(record);
            return {
              oid,
              tree: record.tree,
              parents: record.parents,
              time: record.time,
              summaryJson: JSON.stringify(compactSummaryOf(oid, commit)),
              flags: encoded.flags,
              data: encoded.data,
            };
          } catch {
            return null;
          }
        }),
      );
      for (const item of indexed) {
        if (item !== null) batch.push(item);
      }
      if (batch.length >= 128) {
        this.saveIndexed(batch);
        total += batch.length;
        batch.length = 0;
      }
    }
    if (batch.length > 0) {
      this.saveIndexed(batch);
      total += batch.length;
    }
    return total;
  }

  /**
   * Indexes commits reachable from `headOid` and builds/refreshes the sharded
   * R2 snapshot at `headOid` when needed. Safe to call concurrently: callers
   * share one in-flight run.
   */
  ensureIndexed(
    reader: ObjectReader,
    packs: readonly PackHandle[],
    headOid: ObjectId,
    options: { readonly newOnly?: boolean; readonly forceSnapshot?: boolean } = {},
  ): Promise<void> {
    if (this.indexing) return this.indexing;
    this.indexing = this.runIndex(reader, packs, headOid, options).finally(() => {
      this.indexing = null;
    });
    return this.indexing;
  }

  /** Counts how many commits `headOid` is ahead of `target` along first-parent (capped). */
  private stepsToSnapshot(headOid: ObjectId, limit: number): number | null {
    const snaps = this.snapshots();
    if (snaps.size === 0) return null;
    let cur: ObjectId | undefined = headOid;
    for (let steps = 0; steps <= limit && cur !== undefined; steps++) {
      if (snaps.has(cur)) return steps;
      const rec = this.getChange(cur);
      if (!rec) return null;
      cur = rec.parents[0];
    }
    return null;
  }

  private async runIndex(
    reader: ObjectReader,
    packs: readonly PackHandle[],
    headOid: ObjectId,
    options: { readonly newOnly?: boolean; readonly forceSnapshot?: boolean },
  ): Promise<void> {
    if (!isObjectId(headOid)) return;
    const cache = new ObjectCache(reader, { maxMessageBytes: 4 * 1024 });
    const unindexed = await this.findUnindexedCommits(cache, [headOid], {
      newOnly: options.newOnly ?? false,
    });
    if (unindexed.length > 0) {
      await this.indexCommitList(reader, packs, unindexed);
    }

    // Decide whether to write a sharded snapshot at `headOid`.
    if (this.hasSnapshot(headOid) && !options.forceSnapshot) return;
    if (!options.forceSnapshot) {
      const [indexedCount] = this.sql
        .exec<{ n: number }>("SELECT COUNT(*) AS n FROM commit_changes")
        .toArray();
      if ((indexedCount?.n ?? 0) < SNAPSHOT_MIN_COMMITS) return;
      const distance = this.stepsToSnapshot(headOid, SNAPSHOT_REFRESH_COMMITS);
      if (distance !== null && distance < SNAPSHOT_REFRESH_COMMITS) return;
    }

    // Preload all needed change records from SQLite into memory for a ~10 ms materialization!
    const existingSnap = this.latestSnapshot();
    const snap = await materializeShardedSnapshot(
      cache,
      headOid,
      async (oid) => this.getChange(oid),
      {
        ...(existingSnap && existingSnap.commit_oid !== headOid
          ? {
              baseSnapshot: {
                commitOid: existingSnap.commit_oid,
                lookup: (dirPath) => this.loadSnapshotDir(existingSnap.commit_oid, dirPath),
              },
            }
          : {}),
      },
    );
    if (!snap) return;

    const snapshotId = `${this.now().toString(36)}-${headOid.slice(0, 12)}`;
    // Write shards to R2 in bounded parallel waves.
    for (let i = 0; i < snap.shards.length; i += R2_PUT_CONCURRENCY) {
      const wave = snap.shards.slice(i, i + R2_PUT_CONCURRENCY);
      await Promise.all(
        wave.map((bytes, idx) =>
          this.bucket.put(snapshotShardKey(this.repoId, snapshotId, i + idx), bytes),
        ),
      );
    }

    // Decode into local LRU cache immediately so the very next read pays 0 R2 reads.
    snap.shards.forEach((bytes, idx) => {
      this.shardsCache.set(`${snapshotId}:${idx}`, decodeSnapshotShard(bytes));
    });

    let dropped: SnapshotRow[] = [];
    this.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT OR REPLACE INTO commit_snapshots (commit_oid, snapshot_id, shard_count, created_at) VALUES (?, ?, ?, ?)",
        headOid,
        snapshotId,
        snap.shardCount,
        this.now(),
      );
      const all = this.sql
        .exec<SnapshotRow>(
          "SELECT commit_oid, snapshot_id, shard_count, created_at FROM commit_snapshots ORDER BY created_at DESC",
        )
        .toArray();
      if (all.length > MAX_KEPT_SNAPSHOTS) {
        dropped = all.slice(MAX_KEPT_SNAPSHOTS);
        for (const old of dropped) {
          this.sql.exec("DELETE FROM commit_snapshots WHERE commit_oid = ?", old.commit_oid);
        }
      }
      this.snapshotsCache = null;
    });

    // Clean up evicted snapshot shard files in R2 asynchronously.
    for (const old of dropped) {
      const keys = Array.from({ length: old.shard_count }, (_, idx) =>
        snapshotShardKey(this.repoId, old.snapshot_id, idx),
      );
      if (keys.length > 0) await this.bucket.delete(keys).catch(() => undefined);
    }
  }
}
