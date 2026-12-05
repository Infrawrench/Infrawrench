/**
 * Everything a set of commits reaches, without reading every tree of every
 * commit.
 *
 * What a commit adds is the trees and blobs of its tree that none of its
 * parents' trees has at the same place: what a diff against the parents
 * reads, a handful of trees for an ordinary commit. The trees and blobs of a
 * commit are then what it adds together with its parents' trees and blobs,
 * so everything a set of commits reaches, history included, is the commits
 * and what each of them adds. That is never an approximation: a clone made
 * this way holds exactly what a walk of every tree would find.
 *
 * What a commit adds never changes (its id names its content), so storage
 * keeps it (`CommitRecords`) and only commits it has not seen are diffed. A
 * full clone of a large repository then reads a row per commit where it
 * used to read every tree in its history.
 */
import {
  GitError,
  type GitObject,
  type ObjectId,
  type ObjectReader,
  toHex,
} from "@infrawrench/git-core";
import { OidSet, forEachTreeEntry } from "./oid-set";
import type { CommitGraph } from "./walk";

const OID_BYTES = 20;

/** A commit as a clone needs it: where its history goes, and what it adds to it. */
export interface CommitRecord {
  readonly parents: readonly ObjectId[];
  /** Ids of 20 bytes each: the trees and blobs no parent has at the same place, its own tree first. */
  readonly adds: Uint8Array;
}

/** Where a backend keeps what commits add. Nothing in it is ever wrong once written. */
export interface CommitRecords {
  /** The records kept for these commits. One that is missing is worked out and given to `put`. */
  get(oids: readonly ObjectId[]): Promise<ReadonlyMap<ObjectId, CommitRecord>>;
  put(records: ReadonlyMap<ObjectId, CommitRecord>): Promise<void>;
  /**
   * Told when a fetch found too much of the history of `tips` without
   * records to diff it itself, and walked every tree instead. A backend
   * records that history in the background (`recordHistory`), so the next
   * fetch does not walk.
   */
  incomplete?(tips: readonly ObjectId[]): void;
}

/** Trees read at once by one diff, as the walk does (`TREES_AT_ONCE` in `walk.ts`). */
const TREES_AT_ONCE = 32;
/** Commits diffed at once when storage has no record of them. */
const COMMITS_AT_ONCE = 8;
/** Records asked of storage at once. */
const RECORDS_AT_ONCE = 512;

interface Entry {
  readonly name: string;
  readonly isTree: boolean;
  /** Where the entry's id starts in the tree's bytes. */
  readonly at: number;
}

/** A tree's entries by name, gitlinks left out. Names are kept byte for byte. */
function entriesOf(data: Uint8Array): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  let at = 0;
  while (at < data.length) {
    const first = data[at]!;
    const second = data[at + 1]!;
    let space = at;
    while (space < data.length && data[space] !== 0x20) space++;
    let nul = space + 1;
    while (nul < data.length && data[nul] !== 0) nul++;
    const oidAt = nul + 1;
    if (oidAt + OID_BYTES > data.length) break;
    const isGitlink = first === 0x31 && second === 0x36;
    if (!isGitlink) {
      let name = "";
      for (let i = space + 1; i < nul; i++) name += String.fromCharCode(data[i]!);
      entries.set(name, {
        name,
        isTree: first === 0x34 || (first === 0x30 && second === 0x34),
        at: oidAt,
      });
    }
    at = oidAt + OID_BYTES;
  }
  return entries;
}

const sameId = (a: Uint8Array, aAt: number, b: Uint8Array, bAt: number): boolean => {
  for (let i = 0; i < OID_BYTES; i++) if (a[aAt + i] !== b[bAt + i]) return false;
  return true;
};

async function readTree(reader: ObjectReader, oid: ObjectId): Promise<GitObject> {
  const object = await reader.read(oid);
  if (!object) throw new GitError("missing-object", `tree ${oid} is missing`);
  if (object.type !== "tree") throw new GitError("bad-object", `${oid} is not a tree`);
  return object;
}

/** A tree being diffed and the trees at the same place in the parents. */
interface Pending {
  readonly oid: ObjectId;
  readonly bases: readonly ObjectId[];
}

/**
 * What a commit whose tree is `tree` adds over parents whose trees are
 * `parentTrees`: every tree and blob under `tree` that is not at the same
 * place under a parent's tree. A subtree a parent has unchanged is not
 * opened. An object that moved is counted again; that only makes the
 * record longer, never wrong.
 */
export async function commitAdds(
  reader: ObjectReader,
  tree: ObjectId,
  parentTrees: readonly ObjectId[],
): Promise<Uint8Array> {
  const adds = new OidSet(64);
  if (parentTrees.includes(tree)) return adds.list.bytes.slice();
  adds.add(tree);
  const stack: Pending[] = [{ oid: tree, bases: [...new Set(parentTrees)] }];
  while (stack.length > 0) {
    const batch = stack.splice(Math.max(0, stack.length - TREES_AT_ONCE));
    const read = await Promise.all(
      batch.map(async (pending) => ({
        pending,
        tree: await readTree(reader, pending.oid),
        bases: await Promise.all(pending.bases.map((oid) => readTree(reader, oid))),
      })),
    );
    for (const { tree: object, bases } of read) {
      const data = object.data;
      if (bases.length === 0) {
        // Nothing to compare with: everything below is added, and nothing need be named.
        const subtrees: number[] = [];
        forEachTreeEntry(data, (isTree, source, at) => {
          if (adds.addBytes(source, at) && isTree) subtrees.push(adds.size - 1);
        });
        for (const index of subtrees) stack.push({ oid: adds.list.hexAt(index), bases: [] });
        continue;
      }
      const baseEntries = bases.map((base) => ({ data: base.data, entries: entriesOf(base.data) }));
      for (const entry of entriesOf(data).values()) {
        const under: ObjectId[] = [];
        let unchanged = false;
        for (const base of baseEntries) {
          const there = base.entries.get(entry.name);
          if (!there) continue;
          if (sameId(data, entry.at, base.data, there.at)) {
            unchanged = true;
            break;
          }
          if (entry.isTree && there.isTree)
            under.push(toHex(base.data, there.at, there.at + OID_BYTES));
        }
        if (unchanged || !adds.addBytes(data, entry.at)) continue;
        if (entry.isTree) stack.push({ oid: adds.list.hexAt(adds.size - 1), bases: under });
      }
    }
  }
  return adds.list.bytes.slice();
}

export interface ReachableInput {
  readonly commits: readonly ObjectId[];
  /** Tag objects, sent as they are. */
  readonly tags: readonly ObjectId[];
  /** Trees wanted directly (a tag of a tree): everything under them. */
  readonly trees: readonly ObjectId[];
  readonly blobs: readonly ObjectId[];
  /** Called now and then with the number of objects found so far. */
  readonly onProgress?: (count: number) => void;
}

/**
 * Every object `input` reaches, history included: what `selectCommits` and
 * `selectObjects` choose for a fetch with no haves and no shallow
 * boundary, with what each commit adds read from `records` instead of
 * every tree. Commits `records` does not know are diffed against their
 * parents and given back to it, unless there are more of them than
 * `maxUnknown`: then nothing is diffed and the answer is null, since
 * diffing a long history one commit at a time reads more than walking it.
 */
export async function reachableObjects(
  graph: CommitGraph,
  records: CommitRecords,
  input: ReachableInput,
  options: { readonly maxUnknown?: number } = {},
): Promise<OidSet | null> {
  const found = await history(graph, records, input.commits, options.maxUnknown ?? Infinity, false);
  if (!found) {
    records.incomplete?.(input.commits);
    return null;
  }
  const { commits, known } = found;
  let total = input.tags.length + commits.length;
  for (const oid of commits) total += known.get(oid)!.adds.length / OID_BYTES;
  const objects = new OidSet(total);
  for (const oid of input.tags) objects.add(oid);
  for (const oid of commits) objects.add(oid);
  let reported = 0;
  for (const oid of commits) {
    const adds = known.get(oid)!.adds;
    for (let at = 0; at < adds.length; at += OID_BYTES) objects.addBytes(adds, at);
    if (input.onProgress && objects.size - reported >= 5000) {
      reported = objects.size;
      input.onProgress(reported);
    }
  }
  for (const oid of input.trees) await addWholeTree(graph.reader, oid, objects);
  for (const oid of input.blobs) objects.add(oid);
  return objects;
}

/**
 * Makes sure every commit `tips` reach has a record, diffing those that do
 * not: what a backend runs in the background so that a clone diffs
 * nothing. Returns how many commits were diffed, or null when more than
 * `maxUnknown` had no record (and none was diffed). With `newOnly` it stops
 * at commits that have a record, which is all a push needs: what it
 * brought sits on history recorded before it.
 */
export async function recordHistory(
  graph: CommitGraph,
  records: CommitRecords,
  tips: readonly ObjectId[],
  options: { readonly newOnly?: boolean; readonly maxUnknown?: number } = {},
): Promise<number | null> {
  const found = await history(
    graph,
    records,
    tips,
    options.maxUnknown ?? Infinity,
    options.newOnly ?? false,
  );
  return found ? found.learned : null;
}

interface History {
  /** Every commit, tips first. */
  readonly commits: ObjectId[];
  readonly known: ReadonlyMap<ObjectId, CommitRecord>;
  /** Commits diffed here. */
  readonly learned: number;
}

/**
 * Every commit `tips` reach, each with its record. The commits are found
 * first (from records, or reading the commit where there is none), then
 * those without a record are diffed, unless there are more than
 * `maxUnknown` of them. With `newOnly` the history below a commit that has
 * a record is not looked at.
 */
async function history(
  graph: CommitGraph,
  records: CommitRecords,
  tips: readonly ObjectId[],
  maxUnknown: number,
  newOnly: boolean,
): Promise<History | null> {
  const known = new Map<ObjectId, CommitRecord>();
  const parentsOf = new Map<ObjectId, readonly ObjectId[]>();
  const unknown: ObjectId[] = [];
  const seen = new Set<ObjectId>();
  const commits: ObjectId[] = [];
  let frontier = [...new Set(tips)];
  for (const oid of frontier) seen.add(oid);
  while (frontier.length > 0) {
    await fetchRecords(records, frontier, known);
    const reading = frontier.filter((oid) => !known.has(oid));
    for (let i = 0; i < reading.length; i += COMMITS_AT_ONCE) {
      const chunk = reading.slice(i, i + COMMITS_AT_ONCE);
      const nodes = await Promise.all(chunk.map((oid) => graph.get(oid)));
      nodes.forEach((node, index) => {
        const oid = chunk[index]!;
        if (!node) throw new GitError("missing-object", `commit ${oid} is missing`);
        parentsOf.set(oid, node.parents);
        unknown.push(oid);
      });
    }
    if (unknown.length > maxUnknown) return null;
    const next: ObjectId[] = [];
    for (const oid of frontier) {
      commits.push(oid);
      const record = known.get(oid);
      if (record && newOnly) continue;
      for (const parent of record?.parents ?? parentsOf.get(oid)!) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        next.push(parent);
      }
    }
    // Missing parents are the far side of the repository's own shallow history, as in `selectCommits`.
    frontier = next.length > 0 ? await present(graph, records, next, known) : next;
  }

  // Diffed newest first, a few at a time, through a cache of trees: a parent's
  // trees are read as the base of its child's diff and again, soon after, for its own.
  const trees = new TreeCache(graph.reader);
  const learned = new Map<ObjectId, CommitRecord>();
  for (let i = 0; i < unknown.length; i += COMMITS_AT_ONCE) {
    await Promise.all(
      unknown.slice(i, i + COMMITS_AT_ONCE).map(async (oid) => {
        const record = await recordOf(graph, trees, oid);
        known.set(oid, record);
        learned.set(oid, record);
      }),
    );
    // Kept as it goes: work cut short is not lost.
    if (learned.size >= RECORDS_AT_ONCE) {
      await records.put(new Map(learned));
      learned.clear();
    }
  }
  if (learned.size > 0) await records.put(learned);
  return { commits, known, learned: unknown.length };
}

/** Bytes of trees `TreeCache` keeps. */
const TREE_CACHE_BYTES = 16 * 1024 * 1024;

/** Trees by id, the most recently used kept up to `TREE_CACHE_BYTES`. */
class TreeCache implements ObjectReader {
  private readonly kept = new Map<ObjectId, Promise<GitObject | null>>();
  private readonly sizes = new Map<ObjectId, number>();
  private bytes = 0;

  constructor(private readonly reader: ObjectReader) {}

  read(oid: ObjectId): Promise<GitObject | null> {
    const hit = this.kept.get(oid);
    if (hit) {
      this.kept.delete(oid);
      this.kept.set(oid, hit);
      return hit;
    }
    const reading = this.reader.read(oid);
    this.kept.set(oid, reading);
    reading.then(
      (object) => {
        if (!object || object.type !== "tree") {
          this.kept.delete(oid);
          return;
        }
        if (!this.kept.has(oid)) return;
        this.sizes.set(oid, object.data.length);
        this.bytes += object.data.length;
        for (const [old] of this.kept) {
          if (this.bytes <= TREE_CACHE_BYTES) break;
          const size = this.sizes.get(old);
          if (size === undefined) continue;
          this.kept.delete(old);
          this.sizes.delete(old);
          this.bytes -= size;
        }
      },
      () => this.kept.delete(oid),
    );
    return reading;
  }

  has(oid: ObjectId): Promise<boolean> {
    return this.reader.has(oid);
  }
}

/** The commits of `oids` the repository has: a record says so, or reading one does. */
async function present(
  graph: CommitGraph,
  records: CommitRecords,
  oids: readonly ObjectId[],
  known: Map<ObjectId, CommitRecord>,
): Promise<ObjectId[]> {
  const kept: ObjectId[] = [];
  const unsure: ObjectId[] = [];
  await fetchRecords(records, oids, known);
  for (const oid of oids) (known.has(oid) ? kept : unsure).push(oid);
  for (let i = 0; i < unsure.length; i += COMMITS_AT_ONCE) {
    const nodes = await Promise.all(
      unsure.slice(i, i + COMMITS_AT_ONCE).map((oid) => graph.get(oid)),
    );
    nodes.forEach((node, index) => {
      if (node) kept.push(unsure[i + index]!);
    });
  }
  return kept;
}

/** Asks storage for the records of `oids` not already in `known`. */
async function fetchRecords(
  records: CommitRecords,
  oids: readonly ObjectId[],
  known: Map<ObjectId, CommitRecord>,
): Promise<void> {
  const asking = oids.filter((oid) => !known.has(oid));
  for (let i = 0; i < asking.length; i += RECORDS_AT_ONCE) {
    const found = await records.get(asking.slice(i, i + RECORDS_AT_ONCE));
    for (const [oid, record] of found) known.set(oid, record);
  }
}

/** What a commit adds, worked out from its tree and its parents' trees. */
async function recordOf(
  graph: CommitGraph,
  trees: ObjectReader,
  oid: ObjectId,
): Promise<CommitRecord> {
  const node = await graph.get(oid);
  if (!node) throw new GitError("missing-object", `commit ${oid} is missing`);
  const parentTrees: ObjectId[] = [];
  for (const parent of node.parents) {
    // A parent the repository does not have adds nothing to compare with.
    const parentNode = await graph.get(parent);
    if (parentNode) parentTrees.push(parentNode.tree);
  }
  return { parents: node.parents, adds: await commitAdds(trees, node.tree, parentTrees) };
}

async function addWholeTree(reader: ObjectReader, root: ObjectId, objects: OidSet): Promise<void> {
  if (!objects.add(root)) return;
  const stack = [root];
  while (stack.length > 0) {
    const batch = stack.splice(Math.max(0, stack.length - TREES_AT_ONCE));
    const trees = await Promise.all(batch.map((oid) => readTree(reader, oid)));
    for (const tree of trees) {
      const subtrees: number[] = [];
      forEachTreeEntry(tree.data, (isTree, source, at) => {
        if (objects.addBytes(source, at) && isTree) subtrees.push(objects.size - 1);
      });
      for (const index of subtrees) stack.push(objects.list.hexAt(index));
    }
  }
}

/** Records in a map: the memory backend's, and the tests'. */
export class MemoryCommitRecords implements CommitRecords {
  readonly records = new Map<ObjectId, CommitRecord>();
  /** Records handed to `put`, over the life of the store. */
  written = 0;

  async get(oids: readonly ObjectId[]): Promise<ReadonlyMap<ObjectId, CommitRecord>> {
    const found = new Map<ObjectId, CommitRecord>();
    for (const oid of oids) {
      const record = this.records.get(oid);
      if (record) found.set(oid, record);
    }
    return found;
  }

  async put(records: ReadonlyMap<ObjectId, CommitRecord>): Promise<void> {
    for (const [oid, record] of records) this.records.set(oid, record);
    this.written += records.size;
  }
}
