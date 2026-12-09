/**
 * `RepoShardDO`: stateless read/index shard Durable Object for parallelizing
 * commit-change indexing and cold history walks across independent isolates,
 * CPU cores and R2 connection pools (`idFromName("${repoId}:s${shard}")`).
 *
 * Loaded lazily on first call through `durable-objects.ts` so it adds ~200
 * bytes to Worker start-up.
 */
import { DurableObject } from "cloudflare:workers";
import type { DurableObjectState } from "@cloudflare/workers-types/index";
import type { ObjectId } from "@infrawrench/git-core";
import type { Env } from "../../env";
import { REPO_LOCATION } from "./client";
import type { Bucket } from "./platform";
import {
  type CommitIndexShards,
  ShardExecutor,
  type ShardIndexedCommit,
  type ShardPackDescriptor,
} from "./shard-worker";

/** Number of parallel shard DOs per repository (8 × 6 = 48 concurrent R2 reads). */
export const REPO_SHARD_COUNT = 8;

export class RepoShardDO extends DurableObject<Env> {
  private readonly executor: ShardExecutor;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.executor = new ShardExecutor(env.OBJECTS as unknown as Bucket);
  }

  async indexCommitSlice(
    repoId: string,
    packs: readonly ShardPackDescriptor[],
    oids: readonly ObjectId[],
  ): Promise<ShardIndexedCommit[]> {
    return this.executor.indexCommitSlice(repoId, packs, oids);
  }

  async walkDirSlice(
    repoId: string,
    packs: readonly ShardPackDescriptor[],
    dirPath: string,
    commits: readonly ObjectId[],
    nextParent: ObjectId,
    names: readonly string[],
  ): Promise<Record<string, ObjectId>> {
    return this.executor.walkDirSlice(repoId, packs, dirPath, commits, nextParent, names);
  }
}

type ShardRpc = Pick<RepoShardDO, "indexCommitSlice" | "walkDirSlice">;

/** Returns a `CommitIndexShards` backed by `env.REPO_SHARD`, or undefined when unbound. */
export function doShards(env: Pick<Env, "REPO_SHARD">): CommitIndexShards | undefined {
  const ns = env.REPO_SHARD;
  if (!ns) return undefined;
  const stub = (repoId: string, shardIndex: number): ShardRpc =>
    ns.get(ns.idFromName(`${repoId}:s${shardIndex}`), REPO_LOCATION) as unknown as ShardRpc;
  return {
    count: REPO_SHARD_COUNT,
    indexCommitSlice: (shardIndex, repoId, packs, oids) =>
      stub(repoId, shardIndex).indexCommitSlice(repoId, packs, oids),
    walkDirSlice: (shardIndex, repoId, packs, dirPath, commits, nextParent, names) =>
      stub(repoId, shardIndex).walkDirSlice(repoId, packs, dirPath, commits, nextParent, names),
  };
}
