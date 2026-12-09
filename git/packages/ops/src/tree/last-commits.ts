/**
 * The last commit that touched each entry of a directory: the column a
 * forge's file table shows beside every name.
 *
 * Asking `log -1 -- dir/name` once per name would walk the same history
 * once per name. Instead the names travel through history together: each
 * commit holds the names still unattributed on its line of history, hands a
 * name to the parent in which the entry is unchanged, and keeps the names
 * that differ from every parent. A name is only ever held by one commit, so
 * the answer for each is exactly what the per-name log would say.
 *
 * Along a linear run of single-parent commits (over 99% of typical history),
 * commits are evaluated in parallel windows so directory tree lookups overlap
 * across R2 reads and each commit's directory OID is resolved once rather than
 * twice (once as child, once as parent).
 */
import type { ObjectId, ObjectReader } from "@infrawrench/git-core";
import { Heap } from "../heap";
import type { Limits } from "../limits";
import { type CommitNode, type EntryRef, type ObjectCache, cacheOf, splitPath } from "../objects";

/** Commits evaluated in parallel along a single-parent chain. */
const LINEAR_WINDOW = 64;

export interface LastCommitsBudget {
  /** Commits to visit in this call. Default 500. */
  readonly maxCommits?: number;
  /** Stop after this long, checked between commits/windows. */
  readonly maxMillis?: number;
  /**
   * Directory entries and parents looked at in this call, checked between
   * commits. Each commit that changed the directory reads it in itself and
   * in every parent, so a directory of a hundred thousand names makes one
   * commit cost what thousands of small ones do. Default 1 000 000.
   */
  readonly maxEntries?: number;
  /**
   * Answers already worked out for this directory at some commit (a cache
   * the caller keeps): name to the commit that last changed it. A walk that
   * reaches such a commit settles every name it holds from the answer and
   * goes no further down that line, which is exact, because a name is only
   * handed to a commit in which its entry is unchanged.
   */
  readonly known?: (commit: ObjectId) => ReadonlyMap<string, ObjectId> | undefined;
  /**
   * Optional parallel shard evaluator for a linear run of commits
   * `[commits[0], ..., commits[k-1]]` ending at `nextParent`. Used by
   * `git-worker` to fan out cold unindexed walks across `RepoShardDO`s.
   */
  readonly walkSlice?: (input: {
    readonly dirPath: string;
    readonly commits: readonly ObjectId[];
    readonly nextParent: ObjectId;
    readonly names: readonly string[];
  }) => Promise<ReadonlyMap<string, ObjectId> | null>;
  readonly limits?: Partial<Limits>;
}

/** Where a walk stopped. Plain data: store it or send it to the client and pass it back to carry on. */
export interface LastCommitsContinuation {
  readonly dirPath: string;
  /** Each commit still holding names, with those names. */
  readonly pending: ReadonlyArray<readonly [ObjectId, readonly string[]]>;
}

export interface LastCommitsResult {
  /** Entry name to the commit that last changed it, for the names settled in this call. */
  readonly resolved: Map<string, ObjectId>;
  /** Present when names are left: call again with it. */
  readonly continuation?: LastCommitsContinuation;
  readonly walked: number;
}

function refKey(ref: EntryRef | undefined): string {
  return ref === undefined ? "" : `${ref.mode}${ref.oid}`;
}

async function directory(
  cache: ObjectCache,
  tree: ObjectId,
  parts: readonly string[],
): Promise<ObjectId | null> {
  const at = await cache.entryAt(tree, parts);
  return at !== null && at.mode === "040000" ? at.oid : null;
}

async function entryMap(
  cache: ObjectCache,
  tree: ObjectId | null,
  cost: { scanned: number },
): Promise<Map<string, EntryRef>> {
  const map = new Map<string, EntryRef>();
  if (tree === null) return map;
  const entries = await cache.tree(tree);
  cost.scanned += entries.length;
  for (const entry of entries) map.set(entry.name, entry);
  return map;
}

/**
 * Evaluates a linear run of single-parent commits `chain[0..k-1]` whose last
 * commit's parent is `tailParent`, resolving directory trees in parallel and
 * returning the newest commit in the window that changed each settled name.
 */
export async function evalLinearSlice(
  cache: ObjectCache,
  parts: readonly string[],
  chain: readonly CommitNode[],
  tailParent: CommitNode,
  names: ReadonlySet<string>,
  cost: { scanned: number },
): Promise<Map<string, ObjectId>> {
  // Resolve directory OID for every commit in chain + tailParent ONCE, in parallel.
  const nodes = [...chain, tailParent];
  const dirOids = await Promise.all(nodes.map((n) => directory(cache, n.tree, parts)));
  cost.scanned += chain.length;

  // Only load entry maps for commits where the directory tree OID actually changed.
  const changedIndices: number[] = [];
  const neededTrees = new Set<ObjectId>();
  for (let i = 0; i < chain.length; i++) {
    const cur = dirOids[i]!;
    const par = dirOids[i + 1]!;
    if (cur !== par) {
      changedIndices.push(i);
      if (cur !== null) neededTrees.add(cur);
      if (par !== null) neededTrees.add(par);
    }
  }

  const settled = new Map<string, ObjectId>();
  if (changedIndices.length === 0) return settled;

  const mapByTree = new Map<ObjectId, Map<string, EntryRef>>();
  await Promise.all(
    [...neededTrees].map(async (treeOid) => {
      mapByTree.set(treeOid, await entryMap(cache, treeOid, cost));
    }),
  );
  const empty = new Map<string, EntryRef>();

  const remaining = new Set(names);
  for (const i of changedIndices) {
    if (remaining.size === 0) break;
    const curMap = dirOids[i] !== null ? mapByTree.get(dirOids[i]!)! : empty;
    const parMap = dirOids[i + 1] !== null ? mapByTree.get(dirOids[i + 1]!)! : empty;
    const oid = chain[i]!.oid;
    for (const name of [...remaining]) {
      if (refKey(curMap.get(name)) !== refKey(parMap.get(name))) {
        settled.set(name, oid);
        remaining.delete(name);
      }
    }
  }
  return settled;
}

/**
 * Starts from a commit and the names to attribute, or carries on from a
 * continuation. Names that the directory does not have at `start` settle on
 * the commit that removed them, or stay unresolved if they never existed.
 */
export async function lastCommitsForEntries(
  reader: ObjectReader,
  start: ObjectId | LastCommitsContinuation,
  dirPath: string,
  entryNames: readonly string[],
  budget: LastCommitsBudget = {},
): Promise<LastCommitsResult> {
  const cache = cacheOf(reader, budget.limits);
  const resumed = typeof start !== "string";
  const cleanDir = splitPath(resumed ? start.dirPath : dirPath).join("/");
  const parts = splitPath(cleanDir);
  const maxCommits = budget.maxCommits ?? 500;
  const maxEntries = budget.maxEntries ?? 1_000_000;
  const cost = { scanned: 0 };
  const deadline = budget.maxMillis === undefined ? null : Date.now() + budget.maxMillis;

  const held = new Map<ObjectId, Set<string>>();
  const queue = new Heap<CommitNode>((a, b) => a.time > b.time);
  const hold = async (oid: ObjectId, names: Iterable<string>): Promise<void> => {
    let set = held.get(oid);
    if (!set) {
      held.set(oid, (set = new Set()));
      queue.push(await cache.node(oid));
    }
    for (const name of names) set.add(name);
  };
  if (resumed) for (const [oid, names] of start.pending) await hold(oid, names);
  else if (entryNames.length > 0) await hold(start, entryNames);

  const resolved = new Map<string, ObjectId>();
  let walked = 0;
  while (queue.size > 0) {
    if (
      walked >= maxCommits ||
      cost.scanned >= maxEntries ||
      (deadline !== null && Date.now() >= deadline)
    ) {
      break;
    }

    // Fast path: single active single-parent chain -> evaluate a parallel window!
    if (queue.size === 1) {
      const head = queue.peek()!;
      if (head.parents.length === 1 && !budget.known?.(head.oid)) {
        const remainingBudget = maxCommits - walked;
        const windowCap = Math.min(budget.walkSlice ? 128 : LINEAR_WINDOW, remainingBudget);
        if (windowCap >= 2) {
          queue.pop();
          const names = held.get(head.oid)!;
          held.delete(head.oid);

          const chain: CommitNode[] = [head];
          let nextNode = await cache.node(head.parents[0]!);
          while (
            chain.length < windowCap &&
            nextNode.parents.length === 1 &&
            !budget.known?.(nextNode.oid) &&
            (deadline === null || Date.now() < deadline)
          ) {
            chain.push(nextNode);
            nextNode = await cache.node(nextNode.parents[0]!);
          }

          let settled: ReadonlyMap<string, ObjectId> | null = null;
          if (budget.walkSlice && chain.length >= 8) {
            settled = await budget.walkSlice({
              dirPath: cleanDir,
              commits: chain.map((n) => n.oid),
              nextParent: nextNode.oid,
              names: [...names],
            });
          }
          if (settled === null) {
            settled = await evalLinearSlice(cache, parts, chain, nextNode, names, cost);
          } else {
            cost.scanned += chain.length;
          }
          walked += chain.length;
          const stillUnresolved: string[] = [];
          for (const name of names) {
            const found = settled.get(name);
            if (found !== undefined) resolved.set(name, found);
            else stillUnresolved.push(name);
          }
          if (stillUnresolved.length > 0) {
            held.set(nextNode.oid, new Set(stillUnresolved));
            queue.push(nextNode);
          }
          continue;
        }
      }
    }

    const node = queue.pop()!;
    const names = held.get(node.oid)!;
    held.delete(node.oid);
    const answers = budget.known?.(node.oid);
    if (answers) {
      for (const name of names) {
        const last = answers.get(name);
        if (last !== undefined) resolved.set(name, last);
      }
      continue;
    }
    walked++;

    const hereTree = await directory(cache, node.tree, parts);
    if (node.parents.length === 0) {
      const here = await entryMap(cache, hereTree, cost);
      // A root commit introduced whatever it has. A name it lacks never existed on this line.
      for (const name of names) if (here.has(name)) resolved.set(name, node.oid);
      continue;
    }

    const parentNodes = await Promise.all(node.parents.map((parent) => cache.node(parent)));
    const parentTrees = await Promise.all(
      parentNodes.map((parent) => directory(cache, parent.tree, parts)),
    );
    cost.scanned += parentNodes.length;

    let wholesale: ObjectId | null = null;
    for (let i = 0; i < parentTrees.length; i++) {
      // The directory is untouched relative to this parent: every name goes there, unread.
      if (parentTrees[i] === hereTree) {
        wholesale = node.parents[i]!;
        break;
      }
    }
    if (wholesale !== null) {
      await hold(wholesale, names);
      continue;
    }

    const [here, ...parentMaps] = await Promise.all([
      entryMap(cache, hereTree, cost),
      ...parentTrees.map((tree) => entryMap(cache, tree, cost)),
    ]);
    const pass = node.parents.map(() => [] as string[]);
    for (const name of names) {
      const key = refKey(here.get(name));
      let passed = false;
      for (let p = 0; p < parentMaps.length; p++) {
        if (refKey(parentMaps[p]!.get(name)) === key) {
          pass[p]!.push(name);
          passed = true;
          break;
        }
      }
      if (!passed) resolved.set(name, node.oid);
    }
    for (let p = 0; p < pass.length; p++) {
      if (pass[p]!.length > 0) await hold(node.parents[p]!, pass[p]!);
    }
  }

  if (held.size === 0) return { resolved, walked };
  return {
    resolved,
    walked,
    continuation: {
      dirPath: cleanDir,
      pending: [...held].map(([oid, names]) => [oid, [...names]] as const),
    },
  };
}
