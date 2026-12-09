/**
 * Persistent commit-change records and sharded directory last-commit snapshots.
 *
 * Walking history tree-by-tree for a directory reads every intermediate tree on
 * every commit (root -> a -> b -> dir) until the oldest untouched entry
 * settles. On a repository whose packs live in R2, each cache miss costs an R2
 * round trip, so finding entries last touched hundreds of commits ago takes
 * seconds across dozens of requests.
 *
 * Two immutable, exact structures eliminate those tree walks:
 *
 * 1. **Commit change records** (`CommitChangeRecord`): what each commit
 *    changes relative to its first parent (`P0`), directory by directory, with
 *    exact multi-parent TREESAME routing for merges. Computed once per commit
 *    (immutable forever because a commit id names its content). Walking
 *    thousands of commits over these records reads zero Git trees.
 *
 * 2. **Sharded directory snapshots** (`SnapshotShard`): for a commit (such as
 *    the default branch tip), the exact last commit for every entry of every
 *    directory, partitioned across `shardCount` shards by `shardOfPath(dir)`.
 *    A query at that commit, or a few commits ahead of it on any branch, walks
 *    only the few recent change records and settles every remaining entry in
 *    one O(1) shard lookup.
 */
import {
  type ObjectId,
  type ObjectReader,
  type TreeEntry,
  decodeText,
  encodeText,
  fromHex,
  toHex,
} from "@infrawrench/git-core";
import { Heap } from "../heap";
import type { Limits } from "../limits";
import { type CommitNode, type EntryRef, type ObjectCache, cacheOf, splitPath } from "../objects";

/** Max changed entries stored inline for a single commit before marking overflow. */
export const DEFAULT_MAX_INDEXED_ENTRIES = 4_000;

/** Subtrees diffed concurrently within one commit. */
const DIFF_BATCH = 24;

/** Binary format versions. */
const CHANGE_FORMAT_VERSION = 1;
const SHARD_FORMAT_VERSION = 1;

/** Action value meaning an entry differs from every parent and settles at this commit. */
export const ACTION_SETTLE = -1;

/** How one directory changed in a commit relative to its first parent (`P0`). */
export interface DirChange {
  /**
   * Present (`>= 1`) when the directory did not exist in `P0` and its whole
   * tree equals `parents[wholesaleParent]`. Every entry inside this directory
   * (and every subdirectory beneath it) passes wholesale to that parent.
   */
  readonly wholesaleParent?: number;
  /**
   * Direct entries of this directory whose `(mode, oid)` differs from `P0`.
   * Each action is `ACTION_SETTLE` (`-1`, differs from all parents) or a parent
   * index `>= 1` (matches `parents[action]`). Entries absent from this list
   * match `P0` and implicitly pass to `P0`.
   */
  readonly entries?: ReadonlyArray<readonly [name: string, action: number]>;
}

/** Exact per-commit change record for history walks. */
export interface CommitChangeRecord {
  readonly oid: ObjectId;
  readonly tree: ObjectId;
  readonly parents: readonly ObjectId[];
  readonly time: number;
  /** Root commit (`parents.length === 0`): remaining entries present in it settle here. */
  readonly isRoot?: boolean;
  /** Changed more entries than the inline cap: a walker falls back to trees for this commit alone. */
  readonly overflow?: boolean;
  /** Changed directories keyed by clean directory path (`""` for root). */
  readonly dirs: Readonly<Record<string, DirChange>>;
}

/** Stored payload of a commit change record (everything except the commit's own graph fields). */
export interface EncodedChangeData {
  readonly flags: number;
  readonly data: Uint8Array;
}

export const CHANGE_FLAG_ROOT = 1;
export const CHANGE_FLAG_OVERFLOW = 2;

const entryKey = (entry: EntryRef | undefined): string =>
  entry === undefined ? "" : `${entry.mode}${entry.oid}`;

/**
 * Deterministic shard index for a directory path: FNV-1a 32-bit.
 * Clean paths (`""`, `"app/packages"`, ...) map uniformly across `[0, shardCount)`.
 */
export function shardOfPath(dirPath: string, shardCount: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dirPath.length; i++) {
    hash ^= dirPath.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % shardCount;
}

/** Picks a shard count that keeps each snapshot shard compact (typically 5–30 KiB). */
export function chooseShardCount(directoryCount: number): number {
  if (directoryCount <= 64) return 4;
  if (directoryCount <= 512) return 16;
  if (directoryCount <= 8192) return 32;
  return 64;
}

/**
 * Computes the exact `CommitChangeRecord` for `oid` by diffing its tree
 * against its parents' trees, descending only into subtrees that differ from
 * `P0`.
 */
export async function computeCommitChangeRecord(
  reader: ObjectReader,
  oid: ObjectId,
  options: { readonly maxEntries?: number; readonly limits?: Partial<Limits> } = {},
): Promise<CommitChangeRecord> {
  const cache = cacheOf(reader, options.limits);
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_INDEXED_ENTRIES;
  const node = await cache.node(oid);
  if (node.parents.length === 0) {
    return { oid, tree: node.tree, parents: [], time: node.time, isRoot: true, dirs: {} };
  }
  const parentNodes = await Promise.all(node.parents.map((parent) => cache.node(parent)));
  const p0Tree = parentNodes[0]!.tree;
  if (node.tree === p0Tree) {
    return { oid, tree: node.tree, parents: node.parents, time: node.time, dirs: {} };
  }

  const dirs: Record<string, DirChange> = {};
  let recorded = 0;
  let overflow = false;

  if (parentNodes.length === 1) {
    // Fast path for single-parent commits (~99.5% of commits).
    interface Pair {
      readonly path: string;
      readonly cur: ObjectId;
      readonly base: ObjectId | null;
    }
    const stack: Pair[] = [{ path: "", cur: node.tree, base: p0Tree }];
    while (stack.length > 0 && !overflow) {
      const batch = stack.splice(Math.max(0, stack.length - DIFF_BATCH));
      const loaded = await Promise.all(
        batch.map(async (pair) => {
          const [curEntries, baseEntries] = await Promise.all([
            cache.tree(pair.cur),
            pair.base !== null ? cache.tree(pair.base) : Promise.resolve<readonly TreeEntry[]>([]),
          ]);
          return { pair, curEntries, baseEntries };
        }),
      );
      for (const { pair, curEntries, baseEntries } of loaded) {
        const baseMap = new Map<string, TreeEntry>();
        for (const entry of baseEntries) baseMap.set(entry.name, entry);
        const curMap = new Map<string, TreeEntry>();
        const changed: Array<readonly [string, number]> = [];
        for (const entry of curEntries) {
          curMap.set(entry.name, entry);
          const prev = baseMap.get(entry.name);
          if (prev && prev.mode === entry.mode && prev.oid === entry.oid) continue;
          changed.push([entry.name, ACTION_SETTLE]);
          recorded++;
          if (recorded > maxEntries) {
            overflow = true;
            break;
          }
          if (entry.mode === "040000") {
            const subPath = pair.path === "" ? entry.name : `${pair.path}/${entry.name}`;
            stack.push({
              path: subPath,
              cur: entry.oid,
              base: prev?.mode === "040000" ? prev.oid : null,
            });
          }
        }
        if (overflow) break;
        for (const prev of baseEntries) {
          if (curMap.has(prev.name)) continue;
          changed.push([prev.name, ACTION_SETTLE]);
          recorded++;
          if (recorded > maxEntries) {
            overflow = true;
            break;
          }
        }
        if (changed.length > 0) dirs[pair.path] = { entries: changed };
      }
    }
  } else {
    // Exact multi-parent merge diff against P0 with TREESAME routing to P1..Pk.
    interface MergePair {
      readonly path: string;
      readonly cur: ObjectId | null;
      readonly p0: ObjectId | null;
      readonly others: ReadonlyArray<ObjectId | null>;
    }
    const stack: MergePair[] = [
      {
        path: "",
        cur: node.tree,
        p0: p0Tree,
        others: parentNodes.slice(1).map((parent) => parent.tree),
      },
    ];
    while (stack.length > 0 && !overflow) {
      const batch = stack.splice(Math.max(0, stack.length - DIFF_BATCH));
      const loaded = await Promise.all(
        batch.map(async (item) => {
          const [curEntries, p0Entries, otherEntries] = await Promise.all([
            item.cur !== null ? cache.tree(item.cur) : Promise.resolve<readonly TreeEntry[]>([]),
            item.p0 !== null ? cache.tree(item.p0) : Promise.resolve<readonly TreeEntry[]>([]),
            Promise.all(
              item.others.map((treeOid) =>
                treeOid !== null ? cache.tree(treeOid) : Promise.resolve<readonly TreeEntry[]>([]),
              ),
            ),
          ]);
          return { item, curEntries, p0Entries, otherEntries };
        }),
      );
      for (const { item, curEntries, p0Entries, otherEntries } of loaded) {
        if (item.p0 === null && item.cur !== null) {
          const matchIndex = item.others.findIndex((treeOid) => treeOid === item.cur);
          if (matchIndex >= 0) {
            dirs[item.path] = { wholesaleParent: matchIndex + 1 };
            continue;
          }
        }
        const curMap = new Map<string, TreeEntry>();
        for (const entry of curEntries) curMap.set(entry.name, entry);
        const p0Map = new Map<string, TreeEntry>();
        for (const entry of p0Entries) p0Map.set(entry.name, entry);
        const otherMaps = otherEntries.map((entries) => {
          const map = new Map<string, TreeEntry>();
          for (const entry of entries) map.set(entry.name, entry);
          return map;
        });

        const allNames = new Set<string>();
        for (const entry of curEntries) allNames.add(entry.name);
        for (const entry of p0Entries) allNames.add(entry.name);

        const changed: Array<readonly [string, number]> = [];
        for (const name of allNames) {
          const curEntry = curMap.get(name);
          const p0Entry = p0Map.get(name);
          const curK = entryKey(curEntry);
          if (curK === entryKey(p0Entry)) continue;
          let action = ACTION_SETTLE;
          for (let k = 0; k < otherMaps.length; k++) {
            if (entryKey(otherMaps[k]!.get(name)) === curK) {
              action = k + 1;
              break;
            }
          }
          changed.push([name, action]);
          recorded++;
          if (recorded > maxEntries) {
            overflow = true;
            break;
          }
          if (curEntry?.mode === "040000") {
            const subPath = item.path === "" ? name : `${item.path}/${name}`;
            if (action >= 1 && p0Entry?.mode !== "040000") {
              dirs[subPath] = { wholesaleParent: action };
            } else {
              stack.push({
                path: subPath,
                cur: curEntry.oid,
                p0: p0Entry?.mode === "040000" ? p0Entry.oid : null,
                others: otherMaps.map((map) => {
                  const other = map.get(name);
                  return other?.mode === "040000" ? other.oid : null;
                }),
              });
            }
          }
        }
        if (overflow) break;
        if (changed.length > 0) dirs[item.path] = { entries: changed };
      }
    }
  }

  if (overflow) {
    return {
      oid,
      tree: node.tree,
      parents: node.parents,
      time: node.time,
      overflow: true,
      dirs: {},
    };
  }
  return { oid, tree: node.tree, parents: node.parents, time: node.time, dirs };
}

// ---------------------------------------------------------------------------
// Compact binary codecs (CommitChangeRecord and SnapshotShard)
// ---------------------------------------------------------------------------

class ByteWriter {
  private buf = new Uint8Array(256);
  private pos = 0;

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    let next = this.buf.length;
    while (next < this.pos + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.pos));
    this.buf = grown;
  }

  u8(value: number): void {
    this.ensure(1);
    this.buf[this.pos++] = value & 0xff;
  }

  varint(value: number): void {
    let v = value >>> 0;
    while (v >= 0x80) {
      this.u8((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    this.u8(v);
  }

  bytes(data: Uint8Array): void {
    this.ensure(data.length);
    this.buf.set(data, this.pos);
    this.pos += data.length;
  }

  str(value: string): void {
    const encoded = encodeText(value);
    this.varint(encoded.length);
    this.bytes(encoded);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

class ByteReader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  u8(): number {
    return this.buf[this.pos++]!;
  }

  varint(): number {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = this.buf[this.pos++]!;
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value >>> 0;
      shift += 7;
    }
  }

  slice(length: number): Uint8Array {
    const out = this.buf.subarray(this.pos, this.pos + length);
    this.pos += length;
    return out;
  }

  str(): string {
    const len = this.varint();
    return decodeText(this.slice(len));
  }
}

/** Encodes a `CommitChangeRecord`'s flags and directory diffs into compact binary. */
export function encodeCommitChange(record: CommitChangeRecord): EncodedChangeData {
  let flags = 0;
  if (record.isRoot) flags |= CHANGE_FLAG_ROOT;
  if (record.overflow) flags |= CHANGE_FLAG_OVERFLOW;
  const entries = Object.entries(record.dirs);
  if (flags !== 0 || entries.length === 0) {
    return { flags, data: new Uint8Array(0) };
  }
  const writer = new ByteWriter();
  writer.u8(CHANGE_FORMAT_VERSION);
  writer.varint(entries.length);
  for (const [dirPath, change] of entries) {
    writer.str(dirPath);
    if (change.wholesaleParent !== undefined) {
      writer.u8(1);
      writer.varint(change.wholesaleParent);
    } else {
      writer.u8(0);
      const list = change.entries ?? [];
      writer.varint(list.length);
      for (const [name, action] of list) {
        writer.str(name);
        // Encoded as `action + 1`: 0 = ACTION_SETTLE (-1), k+1 = parent k (>= 1).
        writer.varint(action + 1);
      }
    }
  }
  return { flags, data: writer.finish() };
}

/** Decodes a stored `CommitChangeRecord` given its graph node fields. */
export function decodeCommitChange(
  node: CommitNode,
  flags: number,
  data: Uint8Array,
): CommitChangeRecord {
  const isRoot = (flags & CHANGE_FLAG_ROOT) !== 0;
  const overflow = (flags & CHANGE_FLAG_OVERFLOW) !== 0;
  const dirs: Record<string, DirChange> = {};
  if (data.length > 0 && !isRoot && !overflow) {
    const reader = new ByteReader(data);
    const version = reader.u8();
    if (version !== CHANGE_FORMAT_VERSION) {
      return { ...node, overflow: true, dirs: {} };
    }
    const dirCount = reader.varint();
    for (let i = 0; i < dirCount; i++) {
      const dirPath = reader.str();
      const kind = reader.u8();
      if (kind === 1) {
        dirs[dirPath] = { wholesaleParent: reader.varint() };
      } else {
        const entryCount = reader.varint();
        const list: Array<readonly [string, number]> = [];
        for (let j = 0; j < entryCount; j++) {
          const name = reader.str();
          const action = reader.varint() - 1;
          list.push([name, action]);
        }
        dirs[dirPath] = { entries: list };
      }
    }
  }
  return {
    oid: node.oid,
    tree: node.tree,
    parents: node.parents,
    time: node.time,
    ...(isRoot ? { isRoot: true } : {}),
    ...(overflow ? { overflow: true } : {}),
    dirs,
  };
}

/** One directory's materialized last-commit answers inside a snapshot shard. */
export interface SnapshotDirData {
  /** The last commit that changed this directory itself (or null if unknown). */
  readonly dirCommit: ObjectId | null;
  /** Entry name -> last commit oid that changed it. */
  readonly entries: ReadonlyMap<string, ObjectId>;
}

/** Decoded shard: directory path -> `SnapshotDirData`. */
export type DecodedSnapshotShard = ReadonlyMap<string, SnapshotDirData>;

/** Encodes a shard's directories into a compact binary payload with a shared 20-byte OID table. */
export function encodeSnapshotShard(dirs: ReadonlyMap<string, SnapshotDirData>): Uint8Array {
  const oidIndex = new Map<ObjectId, number>();
  const oids: ObjectId[] = [];
  const intern = (oid: ObjectId): number => {
    let idx = oidIndex.get(oid);
    if (idx === undefined) {
      idx = oids.length;
      oidIndex.set(oid, idx);
      oids.push(oid);
    }
    return idx;
  };
  for (const data of dirs.values()) {
    if (data.dirCommit !== null) intern(data.dirCommit);
    for (const oid of data.entries.values()) intern(oid);
  }
  const writer = new ByteWriter();
  writer.u8(SHARD_FORMAT_VERSION);
  writer.varint(oids.length);
  for (const oid of oids) writer.bytes(fromHex(oid));
  writer.varint(dirs.size);
  for (const [dirPath, data] of dirs) {
    writer.str(dirPath);
    writer.varint(data.dirCommit === null ? 0 : oidIndex.get(data.dirCommit)! + 1);
    writer.varint(data.entries.size);
    for (const [name, oid] of data.entries) {
      writer.str(name);
      writer.varint(oidIndex.get(oid)!);
    }
  }
  return writer.finish();
}

/** Decodes a binary snapshot shard into a map keyed by directory path. */
export function decodeSnapshotShard(bytes: Uint8Array): DecodedSnapshotShard {
  const out = new Map<string, SnapshotDirData>();
  if (bytes.length === 0) return out;
  const reader = new ByteReader(bytes);
  if (reader.u8() !== SHARD_FORMAT_VERSION) return out;
  const oidCount = reader.varint();
  const oids: ObjectId[] = new Array(oidCount);
  for (let i = 0; i < oidCount; i++) {
    const raw = reader.slice(20);
    oids[i] = toHex(raw, 0, 20);
  }
  const dirCount = reader.varint();
  for (let i = 0; i < dirCount; i++) {
    const dirPath = reader.str();
    const dirCommitRef = reader.varint();
    const dirCommit = dirCommitRef === 0 ? null : (oids[dirCommitRef - 1] ?? null);
    const entryCount = reader.varint();
    const entries = new Map<string, ObjectId>();
    for (let j = 0; j < entryCount; j++) {
      const name = reader.str();
      const oid = oids[reader.varint()]!;
      entries.set(name, oid);
    }
    out.set(dirPath, { dirCommit, entries });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ancestor wholesale check for merge commits
// ---------------------------------------------------------------------------

/**
 * If a merge commit recorded `wholesaleParent` on `dirPath` or any ancestor
 * directory of `dirPath`, returns that parent index (`>= 1`), else null.
 */
function wholesaleAncestorOf(record: CommitChangeRecord, dirPath: string): number | null {
  const direct = record.dirs[dirPath];
  if (direct?.wholesaleParent !== undefined) return direct.wholesaleParent;
  if (dirPath === "") return null;
  let slash = dirPath.lastIndexOf("/");
  while (slash > 0) {
    const parent = dirPath.slice(0, slash);
    const hit = record.dirs[parent];
    if (hit?.wholesaleParent !== undefined) return hit.wholesaleParent;
    slash = dirPath.lastIndexOf("/", slash - 1);
  }
  const top = record.dirs[""];
  return top?.wholesaleParent ?? null;
}

// ---------------------------------------------------------------------------
// Sharded snapshot materialization
// ---------------------------------------------------------------------------

export interface MaterializeSnapshotOptions {
  /** Maximum entries kept per directory (matches `maxTreeEntries`). Default 1000. */
  readonly maxEntriesPerDir?: number;
  /** Maximum directories materialized in one snapshot. Default 50 000. */
  readonly maxDirectories?: number;
  /** Explicit shard count; chosen automatically from directory count if omitted. */
  readonly shardCount?: number;
  /**
   * Optional earlier snapshot commit whose answers can settle untouched
   * entries without walking older history.
   */
  readonly baseSnapshot?: {
    readonly commitOid: ObjectId;
    readonly lookup: (dirPath: string) => Promise<SnapshotDirData | undefined>;
  };
}

export interface MaterializedSnapshot {
  readonly commitOid: ObjectId;
  readonly shardCount: number;
  readonly directoryCount: number;
  /** Binary payload per shard index `0 .. shardCount - 1`. */
  readonly shards: readonly Uint8Array[];
}

/**
 * Materializes the exact last-commit map for every directory and entry at
 * `commitOid` in a single pass over `CommitChangeRecord`s, partitioned into
 * `shardCount` binary shards.
 *
 * Returns `null` if any commit needed by the walk lacks a change record or has
 * `overflow: true` (the caller can finish indexing first or fall back).
 */
export async function materializeShardedSnapshot(
  reader: ObjectReader,
  commitOid: ObjectId,
  getRecord: (oid: ObjectId) => Promise<CommitChangeRecord | undefined>,
  options: MaterializeSnapshotOptions = {},
): Promise<MaterializedSnapshot | null> {
  const cache = cacheOf(reader);
  const maxEntriesPerDir = options.maxEntriesPerDir ?? 1000;
  const maxDirectories = options.maxDirectories ?? 50_000;
  const rootNode = await cache.node(commitOid);

  // Step 1: Collect every directory and its entry names at `commitOid` in parallel batches.
  const unresolvedRoot = new Map<string, Set<string>>();
  const allDirs: string[] = [];
  const pendingTrees: Array<{ path: string; oid: ObjectId }> = [{ path: "", oid: rootNode.tree }];
  while (pendingTrees.length > 0 && allDirs.length < maxDirectories) {
    const batch = pendingTrees.splice(0, DIFF_BATCH);
    const loaded = await Promise.all(
      batch.map(async (item) => ({ item, entries: await cache.tree(item.oid) })),
    );
    for (const { item, entries } of loaded) {
      if (allDirs.length >= maxDirectories) break;
      allDirs.push(item.path);
      const sorted =
        entries.length <= maxEntriesPerDir
          ? entries
          : [...entries]
              .sort(
                (a, b) =>
                  Number(b.mode === "040000") - Number(a.mode === "040000") ||
                  (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
              )
              .slice(0, maxEntriesPerDir);
      const names = new Set<string>();
      for (const entry of sorted) {
        names.add(entry.name);
        if (entry.mode === "040000") {
          pendingTrees.push({
            path: item.path === "" ? entry.name : `${item.path}/${entry.name}`,
            oid: entry.oid,
          });
        }
      }
      if (names.size > 0) unresolvedRoot.set(item.path, names);
    }
  }

  // Resolved entries: dirPath -> Map<entryName, commitOid>
  const resolved = new Map<string, Map<string, ObjectId>>();
  for (const dirPath of allDirs) resolved.set(dirPath, new Map());

  const settle = (dirPath: string, name: string, oid: ObjectId): void => {
    const map = resolved.get(dirPath);
    if (map && !map.has(name)) map.set(name, oid);
  };

  // Step 2: Walk backward over `CommitChangeRecord`s, tracking unresolved entries per active tip.
  // On linear chains (99.5% of commits), the single active map moves to P0 in O(1) with zero copying!
  const held = new Map<ObjectId, Map<string, Set<string>>>();
  const queue = new Heap<CommitNode>((a, b) => a.time > b.time);

  const enqueue = async (oid: ObjectId, dirsMap: Map<string, Set<string>>): Promise<void> => {
    if (dirsMap.size === 0) return;
    const existing = held.get(oid);
    if (!existing) {
      held.set(oid, dirsMap);
      const rec = await getRecord(oid);
      if (rec) {
        queue.push({ oid: rec.oid, tree: rec.tree, parents: rec.parents, time: rec.time });
      } else {
        queue.push(await cache.node(oid));
      }
      return;
    }
    // Small-to-large merge when two branches rejoin.
    const [small, large] = existing.size < dirsMap.size ? [existing, dirsMap] : [dirsMap, existing];
    for (const [dirPath, names] of small) {
      let target = large.get(dirPath);
      if (!target) large.set(dirPath, (target = new Set()));
      for (const name of names) target.add(name);
    }
    held.set(oid, large);
  };

  const addOne = (target: Map<string, Set<string>>, dirPath: string, name: string): void => {
    let set = target.get(dirPath);
    if (!set) target.set(dirPath, (set = new Set()));
    set.add(name);
  };

  if (unresolvedRoot.size > 0) {
    held.set(commitOid, unresolvedRoot);
    queue.push(rootNode);
  }

  const baseSnap = options.baseSnapshot;

  while (queue.size > 0) {
    const node = queue.pop()!;
    const active = held.get(node.oid)!;
    held.delete(node.oid);
    if (active.size === 0) continue;

    // Hit an earlier snapshot: settle all remaining entries from it in O(1)!
    if (baseSnap && node.oid === baseSnap.commitOid) {
      for (const [dirPath, names] of active) {
        const snapDir = await baseSnap.lookup(dirPath);
        if (!snapDir) return null;
        for (const name of names) {
          const found = snapDir.entries.get(name);
          if (found !== undefined) settle(dirPath, name, found);
        }
      }
      continue;
    }

    const record = await getRecord(node.oid);
    if (!record || record.overflow) return null;

    if (record.isRoot || record.parents.length === 0) {
      for (const [dirPath, names] of active) {
        for (const name of names) settle(dirPath, name, node.oid);
      }
      continue;
    }

    if (record.parents.length === 1) {
      // Single-parent fast path: inspect ONLY the directories changed by this commit!
      for (const [dirPath, change] of Object.entries(record.dirs)) {
        const wanted = active.get(dirPath);
        if (!wanted || !change.entries) continue;
        for (const [name] of change.entries) {
          if (wanted.delete(name)) settle(dirPath, name, node.oid);
        }
        if (wanted.size === 0) active.delete(dirPath);
      }
      if (active.size > 0) await enqueue(record.parents[0]!, active);
      continue;
    }

    // Merge commit: route entries that differ from P0 to Pk or settle here; everything else stays for P0.
    const routed = new Map<number, Map<string, Set<string>>>();
    const routeTo = (parentIndex: number): Map<string, Set<string>> => {
      let map = routed.get(parentIndex);
      if (!map) routed.set(parentIndex, (map = new Map()));
      return map;
    };

    // First handle any wholesale-parent dirs (including subdirs underneath them).
    const wholesaleDirs: Array<[string, number]> = [];
    for (const [dirPath, change] of Object.entries(record.dirs)) {
      if (change.wholesaleParent !== undefined) {
        wholesaleDirs.push([dirPath, change.wholesaleParent]);
      }
    }
    if (wholesaleDirs.length > 0) {
      for (const [dirPath, wanted] of [...active]) {
        const target = wholesaleAncestorOf(record, dirPath);
        if (target !== null) {
          active.delete(dirPath);
          const dest = routeTo(target);
          const existing = dest.get(dirPath);
          if (!existing) dest.set(dirPath, wanted);
          else for (const name of wanted) existing.add(name);
        }
      }
    }

    // Next handle per-entry diffs in directories modified relative to P0.
    for (const [dirPath, change] of Object.entries(record.dirs)) {
      if (change.wholesaleParent !== undefined || !change.entries) continue;
      const wanted = active.get(dirPath);
      if (!wanted) continue;
      for (const [name, action] of change.entries) {
        if (!wanted.delete(name)) continue;
        if (action === ACTION_SETTLE) settle(dirPath, name, node.oid);
        else addOne(routeTo(action), dirPath, name);
      }
      if (wanted.size === 0) active.delete(dirPath);
    }

    if (active.size > 0) await enqueue(record.parents[0]!, active);
    for (const [parentIndex, map] of routed) {
      const parentOid = record.parents[parentIndex];
      if (parentOid) await enqueue(parentOid, map);
    }
  }

  // Step 3: Partition all directories into `shardCount` binary shards.
  const shardCount = options.shardCount ?? chooseShardCount(allDirs.length);
  const buckets = Array.from({ length: shardCount }, () => new Map<string, SnapshotDirData>());
  for (const dirPath of allDirs) {
    let dirCommit: ObjectId | null = null;
    if (dirPath === "") {
      dirCommit = commitOid;
    } else {
      const slash = dirPath.lastIndexOf("/");
      const parentDir = slash < 0 ? "" : dirPath.slice(0, slash);
      const baseName = slash < 0 ? dirPath : dirPath.slice(slash + 1);
      dirCommit = resolved.get(parentDir)?.get(baseName) ?? null;
    }
    buckets[shardOfPath(dirPath, shardCount)]!.set(dirPath, {
      dirCommit,
      entries: resolved.get(dirPath)!,
    });
  }

  return {
    commitOid,
    shardCount,
    directoryCount: allDirs.length,
    shards: buckets.map((bucket) => encodeSnapshotShard(bucket)),
  };
}

// ---------------------------------------------------------------------------
// Indexed fast queries (zero tree reads for indexed commits)
// ---------------------------------------------------------------------------

export interface IndexedWalkSources {
  /** Change record for `oid`, or undefined if not indexed yet. */
  readonly getChange: (oid: ObjectId) => Promise<CommitChangeRecord | undefined>;
  /**
   * Materialized answers for `dirPath` at `commitOid` (from a snapshot shard or
   * `reader_cache`), or undefined if none exists at `commitOid`.
   */
  readonly getSnapshotDir: (
    commitOid: ObjectId,
    dirPath: string,
  ) => Promise<ReadonlyMap<string, ObjectId> | undefined>;
}

export interface IndexedLastCommitsResult {
  readonly resolved: Map<string, ObjectId>;
  /** True when every name settled purely from the index / snapshots without falling back to trees. */
  readonly complete: boolean;
  /** Commits visited in the index. */
  readonly walked: number;
  /** Remaining unresolved `(commitOid, names)` if an unindexed or overflow commit was reached. */
  readonly pending: ReadonlyArray<readonly [ObjectId, readonly string[]]>;
}

/**
 * Resolves the last commit for `entryNames` in `dirPath` at `start` using
 * `CommitChangeRecord`s and sharded snapshots — reading zero Git trees.
 *
 * Stops cleanly and returns `pending` if it hits an unindexed or overflow
 * commit (or exceeds `maxCommits`), so the caller can either return partial
 * results or hand `pending` directly to `lastCommitsForEntries`!
 */
export async function lastCommitsFromIndex(
  start: ObjectId,
  dirPath: string,
  entryNames: readonly string[],
  sources: IndexedWalkSources,
  options: { readonly maxCommits?: number } = {},
): Promise<IndexedLastCommitsResult> {
  const maxCommits = options.maxCommits ?? 10_000;
  const resolved = new Map<string, ObjectId>();
  if (entryNames.length === 0) return { resolved, complete: true, walked: 0, pending: [] };

  // Fast check: exact snapshot hit at `start` itself.
  const exact = await sources.getSnapshotDir(start, dirPath);
  if (exact) {
    let allFound = true;
    for (const name of entryNames) {
      const hit = exact.get(name);
      if (hit !== undefined) resolved.set(name, hit);
      else allFound = false;
    }
    if (allFound) return { resolved, complete: true, walked: 0, pending: [] };
  }

  const held = new Map<ObjectId, Set<string>>();
  const queue = new Heap<CommitNode>((a, b) => a.time > b.time);
  const blocked: Array<readonly [ObjectId, readonly string[]]> = [];

  const hold = async (oid: ObjectId, names: Iterable<string>): Promise<boolean> => {
    let set = held.get(oid);
    if (!set) {
      const rec = await sources.getChange(oid);
      if (!rec) {
        blocked.push([oid, [...names]]);
        return false;
      }
      held.set(oid, (set = new Set()));
      queue.push({ oid: rec.oid, tree: rec.tree, parents: rec.parents, time: rec.time });
    }
    for (const name of names) set.add(name);
    return true;
  };

  // Pre-seed initial remaining names.
  const initialRemaining = entryNames.filter((name) => !resolved.has(name));
  if (!(await hold(start, initialRemaining))) {
    return { resolved, complete: false, walked: 0, pending: blocked };
  }

  let walked = 0;
  while (queue.size > 0) {
    if (walked >= maxCommits) break;
    const node = queue.pop()!;
    const names = held.get(node.oid)!;
    held.delete(node.oid);

    // Check snapshot / cache at this commit (skip `start` which we already checked).
    if (node.oid !== start) {
      const snap = await sources.getSnapshotDir(node.oid, dirPath);
      if (snap) {
        const missing: string[] = [];
        for (const name of names) {
          const hit = snap.get(name);
          if (hit !== undefined) resolved.set(name, hit);
          else missing.push(name);
        }
        if (missing.length === 0) continue;
        // Re-check only any names not in the snapshot (e.g. beyond maxEntriesPerDir).
        names.clear();
        for (const name of missing) names.add(name);
      }
    }

    const record = await sources.getChange(node.oid);
    if (!record || record.overflow) {
      blocked.push([node.oid, [...names]]);
      continue;
    }
    walked++;

    if (record.isRoot || record.parents.length === 0) {
      // A root commit introduced whatever still existed at `start` and reached it.
      for (const name of names) resolved.set(name, node.oid);
      continue;
    }

    if (record.parents.length === 1) {
      const change = record.dirs[dirPath];
      if (change?.entries) {
        const changedSet = new Set(change.entries.map(([name]) => name));
        const pass: string[] = [];
        for (const name of names) {
          if (changedSet.has(name)) resolved.set(name, node.oid);
          else pass.push(name);
        }
        if (pass.length > 0) await hold(record.parents[0]!, pass);
      } else {
        await hold(record.parents[0]!, names);
      }
      continue;
    }

    // Merge commit.
    const wholesale = wholesaleAncestorOf(record, dirPath);
    if (wholesale !== null) {
      const targetParent = record.parents[wholesale];
      if (targetParent) await hold(targetParent, names);
      continue;
    }

    const change = record.dirs[dirPath];
    if (!change?.entries) {
      await hold(record.parents[0]!, names);
      continue;
    }

    const actionByName = new Map<string, number>(change.entries);
    const pass = record.parents.map(() => [] as string[]);
    for (const name of names) {
      const action = actionByName.get(name);
      if (action === undefined) pass[0]!.push(name);
      else if (action === ACTION_SETTLE) resolved.set(name, node.oid);
      else pass[action]!.push(name);
    }
    for (let p = 0; p < pass.length; p++) {
      if (pass[p]!.length > 0) await hold(record.parents[p]!, pass[p]!);
    }
  }

  for (const [oid, names] of held) blocked.push([oid, [...names]]);
  return {
    resolved,
    complete: blocked.length === 0,
    walked,
    pending: blocked,
  };
}

/**
 * Finds commits touching `path` (newest first, exact Git TREESAME semantics)
 * purely from `CommitChangeRecord`s — zero Git tree reads for non-root commits.
 *
 * Returns `null` if an unindexed, overflow, or deleted-ancestor commit is
 * encountered before the requested page is satisfied, so the caller can fall
 * back to `log()`.
 */
export async function logPathFromIndex(
  start: ObjectId,
  path: string,
  getChange: (oid: ObjectId) => Promise<CommitChangeRecord | undefined>,
  options: {
    readonly skip?: number;
    readonly limit?: number;
    readonly maxCommits?: number;
    /** Checks whether `path` exists in a root commit's tree. If omitted, reaching a root returns null. */
    readonly existsInTree?: (treeOid: ObjectId, parts: readonly string[]) => Promise<boolean>;
  } = {},
): Promise<{
  readonly oids: ObjectId[];
  readonly hasMore: boolean;
  readonly walked: number;
} | null> {
  const parts = splitPath(path);
  if (parts.length === 0) return null;
  const dirPath = parts.slice(0, -1).join("/");
  const targetName = parts[parts.length - 1]!;
  // Precompute ancestor (parentDir, childName, fullPath) triples to detect deleted-directory commits.
  const ancestors: Array<readonly [parentDir: string, childName: string, childPath: string]> = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const parentDir = i === 0 ? "" : parts.slice(0, i).join("/");
    const childName = parts[i]!;
    const childPath = parts.slice(0, i + 1).join("/");
    ancestors.push([parentDir, childName, childPath]);
  }
  const skip = options.skip ?? 0;
  const limit = options.limit ?? 30;
  const maxCommits = options.maxCommits ?? 20_000;

  const first = await getChange(start);
  if (!first) return null;

  const queue = new Heap<CommitNode>((a, b) => a.time > b.time);
  const seen = new Set<ObjectId>([start]);
  queue.push({ oid: first.oid, tree: first.tree, parents: first.parents, time: first.time });

  const oids: ObjectId[] = [];
  let skipped = 0;
  let walked = 0;
  let hasMore = false;

  while (queue.size > 0) {
    if (walked >= maxCommits) return null;
    const node = queue.pop()!;
    const record = await getChange(node.oid);
    if (!record || record.overflow) return null;
    walked++;

    let touched = false;
    let followParents: readonly ObjectId[] = [];

    if (record.isRoot || record.parents.length === 0) {
      if (!options.existsInTree) return null;
      touched = await options.existsInTree(record.tree, parts);
      followParents = [];
    } else if (record.parents.length === 1) {
      const change = record.dirs[dirPath];
      if (change?.entries) {
        touched = change.entries.some(([name]) => name === targetName);
      } else {
        // If an ancestor directory itself changed without a change entry for its subdir,
        // the ancestor directory was deleted or replaced with a non-tree; fall back to `log`.
        for (const [parentDir, childName, childPath] of ancestors) {
          const ancChange = record.dirs[parentDir];
          if (
            ancChange?.entries?.some(([name]) => name === childName) &&
            record.dirs[childPath] === undefined
          ) {
            return null;
          }
        }
        touched = false;
      }
      followParents = record.parents;
    } else {
      const wholesale = wholesaleAncestorOf(record, dirPath);
      if (wholesale !== null) {
        touched = false;
        const parent = record.parents[wholesale];
        followParents = parent ? [parent] : [];
      } else {
        const change = record.dirs[dirPath];
        if (!change?.entries) {
          for (const [parentDir, childName, childPath] of ancestors) {
            const ancChange = record.dirs[parentDir];
            if (
              ancChange?.entries?.some(([name]) => name === childName) &&
              record.dirs[childPath] === undefined
            ) {
              return null;
            }
          }
          touched = false;
          followParents = [record.parents[0]!];
        } else {
          const entry = change.entries.find(([name]) => name === targetName);
          if (entry === undefined) {
            // Matches P0 -> TREESAME on P0, follow only P0.
            touched = false;
            followParents = [record.parents[0]!];
          } else if (entry[1] === ACTION_SETTLE) {
            // Differs from ALL parents -> commit touched this path, follow all parents.
            touched = true;
            followParents = record.parents;
          } else {
            // Matches parents[entry[1]] -> TREESAME on that parent, follow only it.
            touched = false;
            const parent = record.parents[entry[1]];
            followParents = parent ? [parent] : [];
          }
        }
      }
    }

    for (const parent of followParents) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      const parentRec = await getChange(parent);
      if (!parentRec) return null;
      queue.push({
        oid: parentRec.oid,
        tree: parentRec.tree,
        parents: parentRec.parents,
        time: parentRec.time,
      });
    }

    if (!touched) continue;
    if (skipped < skip) {
      skipped++;
      continue;
    }
    if (oids.length >= limit) {
      hasMore = true;
      break;
    }
    oids.push(node.oid);
  }

  return { oids, hasMore, walked };
}
