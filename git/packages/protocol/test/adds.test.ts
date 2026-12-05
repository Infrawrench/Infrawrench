/**
 * A clone chosen from what each commit adds holds exactly what a walk of
 * every tree finds: the same set, on a history built to catch a diff that
 * leaves something out (merges, a moved directory, a file put back as it
 * was, the same file at two paths, a submodule, a tree that ends up empty).
 */
import {
  type GitObject,
  type ObjectId,
  type ObjectReader,
  type TreeEntry,
  hashObjectSync,
  serializeCommit,
  serializeTree,
} from "@infrawrench/git-core";
import { describe, expect, it } from "vitest";
import {
  CommitGraph,
  MemoryCommitRecords,
  commitAdds,
  reachableObjects,
  recordHistory,
  selectCommits,
  selectObjects,
} from "../src";

class Store implements ObjectReader {
  readonly objects = new Map<ObjectId, GitObject>();
  reads = 0;

  put(type: GitObject["type"], data: Uint8Array): ObjectId {
    const oid = hashObjectSync(type, data);
    this.objects.set(oid, { type, data });
    return oid;
  }

  async read(oid: ObjectId): Promise<GitObject | null> {
    this.reads++;
    return this.objects.get(oid) ?? null;
  }

  async has(oid: ObjectId): Promise<boolean> {
    return this.objects.has(oid);
  }
}

/** A directory as nested objects: a string is a file's text, an object a directory, `null` a submodule. */
type Dir = { readonly [name: string]: string | Dir | null };

const SUBMODULE = "1234567890123456789012345678901234567890";

function tree(store: Store, dir: Dir): ObjectId {
  const entries: TreeEntry[] = Object.entries(dir).map(([name, value]) => {
    if (value === null) return { mode: "160000", name, oid: SUBMODULE };
    if (typeof value === "string") {
      return { mode: "100644", name, oid: store.put("blob", new TextEncoder().encode(value)) };
    }
    return { mode: "040000", name, oid: tree(store, value) };
  });
  return store.put("tree", serializeTree(entries));
}

let clock = 1_700_000_000;
function commit(store: Store, dir: Dir, parents: ObjectId[]): ObjectId {
  const who = { name: "T", email: "t@example.com", timestamp: clock++, timezoneOffset: 0 };
  return store.put(
    "commit",
    serializeCommit({
      tree: tree(store, dir),
      parents,
      author: who,
      committer: who,
      message: `c${clock}\n`,
      extraHeaders: [],
    }),
  );
}

async function walked(store: Store, tips: ObjectId[]): Promise<string[]> {
  const graph = new CommitGraph(store);
  const commits = await selectCommits(graph, tips, [], new Set(), new Set());
  const { objects } = await selectObjects(graph, {
    commits: commits.commits,
    edges: [],
    tags: [],
    trees: [],
    blobs: [],
  });
  return [...objects].sort();
}

async function fromRecords(
  store: Store,
  records: MemoryCommitRecords,
  tips: ObjectId[],
): Promise<string[]> {
  const objects = await reachableObjects(new CommitGraph(store), records, {
    commits: tips,
    tags: [],
    trees: [],
    blobs: [],
  });
  return [...objects!].sort();
}

function history(store: Store): { main: ObjectId; side: ObjectId; orphan: ObjectId } {
  const root = commit(
    store,
    { "a.txt": "a1", lib: { "x.ts": "x1", deep: { "y.ts": "y1" } }, sub: null },
    [],
  );
  const changed = commit(
    store,
    { "a.txt": "a2", lib: { "x.ts": "x1", deep: { "y.ts": "y2" } }, sub: null },
    [root],
  );
  // The directory moves, and a file goes back to what it was.
  const moved = commit(
    store,
    { "a.txt": "a1", src: { "x.ts": "x1", deep: { "y.ts": "y2" } }, sub: null },
    [changed],
  );
  const side = commit(
    store,
    { "a.txt": "a2", lib: { "x.ts": "x3", deep: { "y.ts": "y2" } }, copy: { "x.ts": "x3" } },
    [changed],
  );
  // A merge whose tree takes from both sides and adds a file of its own.
  const merged = commit(
    store,
    {
      "a.txt": "a1",
      src: { "x.ts": "x3", deep: { "y.ts": "y2" } },
      copy: { "x.ts": "x3" },
      "m.txt": "merge only",
    },
    [moved, side],
  );
  const emptied = commit(store, { "a.txt": "a1", src: {}, "m.txt": "merge only" }, [merged]);
  // Unrelated history, merged in later.
  const orphan = commit(store, { other: { "z.txt": "z" } }, []);
  const main = commit(store, { "a.txt": "a1", other: { "z.txt": "z" } }, [emptied, orphan]);
  return { main, side, orphan };
}

describe("what each commit adds", () => {
  it("holds exactly what a walk of every tree finds", async () => {
    const store = new Store();
    const { main, side, orphan } = history(store);
    for (const tips of [[main], [side], [orphan], [main, side]]) {
      const records = new MemoryCommitRecords();
      expect(await fromRecords(store, records, tips)).toEqual(await walked(store, tips));
      // Again with every record kept: nothing is read but what the wants are.
      store.reads = 0;
      expect(await fromRecords(store, records, tips)).toEqual(await walked(store, tips));
    }
  });

  it("reads no tree once every commit has a record", async () => {
    const store = new Store();
    const { main } = history(store);
    const records = new MemoryCommitRecords();
    await fromRecords(store, records, [main]);
    expect(records.written).toBe(records.records.size);
    store.reads = 0;
    await fromRecords(store, records, [main]);
    expect(store.reads).toBe(0);
    expect(records.written).toBe(records.records.size);
  });

  it("diffs only the commits it has no record of", async () => {
    const store = new Store();
    const { main } = history(store);
    const records = new MemoryCommitRecords();
    await fromRecords(store, records, [main]);
    const before = records.records.size;
    const next = commit(store, { "a.txt": "a1", other: { "z.txt": "z" }, "new.txt": "new" }, [
      main,
    ]);
    expect(await fromRecords(store, records, [next])).toEqual(await walked(store, [next]));
    expect(records.records.size).toBe(before + 1);
  });

  it("diffs nothing and answers null when more commits than allowed have no record", async () => {
    const store = new Store();
    const { main } = history(store);
    const records = new MemoryCommitRecords();
    const graph = new CommitGraph(store);
    const input = { commits: [main], tags: [], trees: [], blobs: [] };
    expect(await reachableObjects(graph, records, input, { maxUnknown: 3 })).toBeNull();
    expect(records.records.size).toBe(0);
    expect(await recordHistory(graph, records, [main], { maxUnknown: 3 })).toBeNull();
    expect(records.records.size).toBe(0);
    expect(await recordHistory(graph, records, [main])).toBe(records.records.size);
    const objects = await reachableObjects(graph, records, input, { maxUnknown: 0 });
    expect([...objects!].sort()).toEqual(await walked(store, [main]));
  });

  it("leaves out a subtree a parent has unchanged, and opens only what changed", async () => {
    const store = new Store();
    const base = tree(store, { big: { a: "1", b: "2", c: { d: "3" } }, "f.txt": "f1" });
    const next = tree(store, { big: { a: "1", b: "2", c: { d: "3" } }, "f.txt": "f2" });
    store.reads = 0;
    const adds = await commitAdds(store, next, [base]);
    // The new root tree and the new blob; `big` is not even read.
    expect(adds.length / 20).toBe(2);
    expect(store.reads).toBe(2);
  });
});
