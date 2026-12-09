/**
 * Stateless read/index shard logic for a repository's immutable R2 packs.
 *
 * Runs inside `RepoShardDO` in production (giving each shard its own CPU
 * isolate, 128 MiB memory and 6 concurrent R2 connections) and directly over a
 * `Bucket` in Node tests and benchmarks.
 */
import type { CommitSummary } from "@infrawrench/git-contract";
import {
  type Commit as GitCommit,
  type GitObject,
  type ObjectId,
  type ObjectReader,
  PackIndex,
  RangeBlockCache,
  type Signature as GitSignature,
  messageSubject,
} from "@infrawrench/git-core";
import { coAuthorsOf } from "@infrawrench/git-contract/trailers";
import {
  type CommitGraphSource,
  type CommitNode,
  ObjectCache,
  computeCommitChangeRecord,
  encodeCommitChange,
  evalLinearSlice,
  splitPath,
} from "@infrawrench/git-ops";
import { PackHandle, PackStore, idxKey, packKey } from "./pack-store";
import type { Bucket, Sql } from "./platform";

/** Minimal pack descriptor passed from `RepoDO` to a shard. */
export interface ShardPackDescriptor {
  readonly id: string;
  readonly size: number;
  readonly selfContained: boolean;
}

/** One commit's graph node, compact summary and encoded directory-change record. */
export interface ShardIndexedCommit {
  readonly oid: ObjectId;
  readonly tree: ObjectId;
  readonly parents: readonly ObjectId[];
  readonly time: number;
  readonly summaryJson: string;
  readonly flags: number;
  readonly data: Uint8Array;
}

/** Fan-out interface `CommitIndexStore` calls for parallel sharded indexing and cold walks. */
export interface CommitIndexShards {
  readonly count: number;
  indexCommitSlice(
    shardIndex: number,
    repoId: string,
    packs: readonly ShardPackDescriptor[],
    oids: readonly ObjectId[],
  ): Promise<ShardIndexedCommit[]>;
  walkDirSlice(
    shardIndex: number,
    repoId: string,
    packs: readonly ShardPackDescriptor[],
    dirPath: string,
    commits: readonly ObjectId[],
    nextParent: ObjectId,
    names: readonly string[],
  ): Promise<Record<string, ObjectId>>;
}

const COMMITS_AT_ONCE = 12;
const SHARD_SUMMARY_MAX_MESSAGE_BYTES = 4 * 1024;
const MAX_GRAPH_NODES = 100_000;

const signatureOf = (signature: GitSignature): CommitSummary["author"] => {
  const millis = signature.timestamp * 1000;
  const when = new Date(Number.isFinite(millis) && Math.abs(millis) < 8.64e15 ? millis : 0);
  return {
    name: signature.name,
    email: signature.email,
    when: when.toISOString(),
    timezoneOffset: Object.is(signature.timezoneOffset, -0) ? 0 : signature.timezoneOffset,
  };
};

/** Compact `CommitSummary` built directly from a parsed Git commit (mirrors `queries/session.ts`). */
export const compactSummaryOf = (oid: ObjectId, commit: GitCommit): CommitSummary => {
  const summary = messageSubject(commit.message);
  return {
    oid,
    summary,
    hasBody: commit.message.slice(summary.length).trim() !== "",
    author: signatureOf(commit.author),
    committer: signatureOf(commit.committer),
    authorUser: null,
    coAuthors: coAuthorsOf(commit.message, commit.author.email).map((person) => ({
      ...person,
      user: null,
    })),
    parents: [...commit.parents],
    status: null,
  };
};

class ShardGraph implements CommitGraphSource {
  private readonly nodes = new Map<ObjectId, CommitNode>();

  get(oid: ObjectId): CommitNode | undefined {
    return this.nodes.get(oid);
  }

  set(node: CommitNode): void {
    if (this.nodes.size >= MAX_GRAPH_NODES) {
      let drop = this.nodes.size >> 1;
      for (const key of this.nodes.keys()) {
        if (drop-- <= 0) break;
        this.nodes.delete(key);
      }
    }
    this.nodes.set(node.oid, node);
  }
}

/** A read-only dummy Sql passed to PackStore; shards never touch SQLite for packs. */
const NO_SQL: Sql = {
  exec: () => ({ toArray: () => [] }),
};

/**
 * Per-shard cache of loaded pack indexes, block cache and commit graph for a
 * single repository. Reused across calls while the shard DO is awake.
 */
export class ShardExecutor {
  private repoId: string | null = null;
  private store: PackStore | null = null;
  private readonly handles = new Map<string, PackHandle>();
  private readonly blocks = new RangeBlockCache({
    blockSize: 256 * 1024,
    maxBlocks: 24,
    readAhead: 2,
  });
  private readonly graph = new ShardGraph();

  constructor(private readonly bucket: Bucket) {}

  private ensureRepo(repoId: string): PackStore {
    if (this.repoId !== repoId || !this.store) {
      this.repoId = repoId;
      this.handles.clear();
      this.blocks.clear();
      this.store = new PackStore(this.bucket, NO_SQL, repoId);
    }
    return this.store;
  }

  private async openPacks(
    repoId: string,
    descriptors: readonly ShardPackDescriptor[],
  ): Promise<{ store: PackStore; packs: PackHandle[] }> {
    const store = this.ensureRepo(repoId);
    const keep = new Set(descriptors.map((pack) => pack.id));
    for (const id of this.handles.keys()) {
      if (!keep.has(id)) this.handles.delete(id);
    }
    const packs = await Promise.all(
      descriptors.map(async (desc) => {
        const cached = this.handles.get(desc.id);
        if (cached) return cached;
        const object = await this.bucket.get(idxKey(repoId, desc.id));
        if (!object) throw new Error(`index of pack ${desc.id} is missing from storage`);
        const handle = new PackHandle(
          desc.id,
          packKey(repoId, desc.id),
          desc.size,
          desc.selfContained,
          new PackIndex(new Uint8Array(await object.arrayBuffer())),
          this.bucket,
          null,
          this.blocks,
        );
        this.handles.set(desc.id, handle);
        return handle;
      }),
    );
    return { store, packs };
  }

  private readerOf(store: PackStore, packs: readonly PackHandle[]): ObjectReader {
    return {
      read: (oid): Promise<GitObject | null> => store.read(packs, oid),
      has: async (oid): Promise<boolean> => store.has(packs, oid),
    };
  }

  /**
   * Computes `CommitMeta` (node + summary) and `CommitChangeRecord` for every
   * commit in `oids` in parallel batches.
   */
  async indexCommitSlice(
    repoId: string,
    descriptors: readonly ShardPackDescriptor[],
    oids: readonly ObjectId[],
  ): Promise<ShardIndexedCommit[]> {
    if (oids.length === 0) return [];
    const { store, packs } = await this.openPacks(repoId, descriptors);
    const cache = new ObjectCache(
      this.readerOf(store, packs),
      { maxMessageBytes: SHARD_SUMMARY_MAX_MESSAGE_BYTES },
      { graph: this.graph },
    );
    const out: ShardIndexedCommit[] = [];
    for (let i = 0; i < oids.length; i += COMMITS_AT_ONCE) {
      const batch = oids.slice(i, i + COMMITS_AT_ONCE);
      const indexed = await Promise.all(
        batch.map(async (oid): Promise<ShardIndexedCommit | null> => {
          try {
            const [commit, record] = await Promise.all([
              cache.commit(oid),
              computeCommitChangeRecord(cache, oid),
            ]);
            const encoded = encodeCommitChange(record);
            const summary = compactSummaryOf(oid, commit);
            return {
              oid,
              tree: record.tree,
              parents: record.parents,
              time: record.time,
              summaryJson: JSON.stringify(summary),
              flags: encoded.flags,
              data: encoded.data,
            };
          } catch {
            // A commit whose parent is missing (shallow repository) or malformed is skipped cleanly.
            return null;
          }
        }),
      );
      for (const item of indexed) {
        if (item !== null) out.push(item);
      }
    }
    return out;
  }

  /**
   * Evaluates a linear run of single-parent commits for `dirPath` and `names`,
   * returning the newest commit in `commits` that changed each settled entry.
   */
  async walkDirSlice(
    repoId: string,
    descriptors: readonly ShardPackDescriptor[],
    dirPath: string,
    commits: readonly ObjectId[],
    nextParent: ObjectId,
    names: readonly string[],
  ): Promise<Record<string, ObjectId>> {
    if (commits.length === 0 || names.length === 0) return {};
    const { store, packs } = await this.openPacks(repoId, descriptors);
    const cache = new ObjectCache(this.readerOf(store, packs), {}, { graph: this.graph });
    const [chainNodes, tailNode] = await Promise.all([
      Promise.all(commits.map((oid) => cache.node(oid))),
      cache.node(nextParent),
    ]);
    const settled = await evalLinearSlice(
      cache,
      splitPath(dirPath),
      chainNodes,
      tailNode,
      new Set(names),
      { scanned: 0 },
    );
    return Object.fromEntries(settled);
  }
}

/**
 * In-process pool of `count` independent `ShardExecutor`s over the same
 * `Bucket`: used in Node tests and benchmarks to exercise the exact sharded
 * fan-out without workerd.
 */
export function localShards(bucket: Bucket, count = 8): CommitIndexShards {
  const pool = Array.from({ length: count }, () => new ShardExecutor(bucket));
  return {
    count,
    indexCommitSlice: (shardIndex, repoId, packs, oids) =>
      pool[shardIndex % count]!.indexCommitSlice(repoId, packs, oids),
    walkDirSlice: (shardIndex, repoId, packs, dirPath, commits, nextParent, names) =>
      pool[shardIndex % count]!.walkDirSlice(repoId, packs, dirPath, commits, nextParent, names),
  };
}
