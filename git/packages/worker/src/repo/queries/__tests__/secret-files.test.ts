/**
 * `secretFiles`, the walk of every directory that lists a commit's secret
 * files. Starting work and the branch page's state waited on it, and on a
 * monorepo whose Durable Object had just woken it read one tree at a time
 * from the bucket for minutes. It now reads several at once, callers that
 * ask while it runs share the one walk, and its answer is written down by
 * tree, so an object that wakes again does not walk a tree it listed.
 */
import { describe, expect, it } from "vitest";
import {
  MemoryObjectStore,
  type ObjectId,
  type ObjectReader,
  type TreeEntry,
  serializeTree,
} from "@infrawrench/git-core";
import { formatSecretPointer } from "@infrawrench/client-core/git-secret-files";
import { nodeStorage } from "../../../../test/support/node-platform";
import type { Sql } from "../../do/platform";
import { migrate } from "../../do/schema";
import { secretFiles } from "../secrets";
import { DEFAULT_READER_LIMITS, type ReaderContext } from "../session";
import { ReaderState } from "../state";

const text = (value: string) => new TextEncoder().encode(value);

/** A tree from `{ name: content | subtree }`, written to `store`. */
function writeTree(store: MemoryObjectStore, layout: Record<string, unknown>): ObjectId {
  const entries: TreeEntry[] = Object.entries(layout).map(([name, value]) =>
    typeof value === "string"
      ? { mode: "100644", name, oid: store.write("blob", text(value)) }
      : { mode: "040000", name, oid: writeTree(store, value as Record<string, unknown>) },
  );
  return store.write("tree", serializeTree(entries));
}

function writeCommit(store: MemoryObjectStore, tree: ObjectId): ObjectId {
  const who = "A <a@example.com> 0 +0000";
  return store.write("commit", text(`tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nwork\n`));
}

/** Reads that take a turn of the event loop, counting how many are in flight at once. */
class SlowReader implements ObjectReader {
  inFlight = 0;
  most = 0;
  trees = 0;

  constructor(private readonly store: MemoryObjectStore) {}

  async read(oid: ObjectId) {
    this.inFlight++;
    this.most = Math.max(this.most, this.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    this.inFlight--;
    const object = await this.store.read(oid);
    if (object?.type === "tree") this.trees++;
    return object;
  }

  has(oid: ObjectId) {
    return this.store.has(oid);
  }

  async size(oid: ObjectId) {
    return this.store.get(oid)?.data.length ?? null;
  }
}

/** A Durable Object's SQLite, migrated. */
function database(): Sql {
  const storage = nodeStorage();
  migrate(storage);
  return storage.sql;
}

function contextFor(
  reader: ObjectReader,
  commit: ObjectId,
  sql: Sql = database(),
  state = new ReaderState(),
): ReaderContext {
  return {
    repo: {
      isReady: () => true,
      objects: async () => reader,
      listRefs: () => [{ name: "refs/heads/main", oid: commit }],
      head: () => "refs/heads/main",
      secrets: { states: () => new Map() },
      database: sql,
    },
    state,
    locator: { id: "repo", owner: "acme", name: "site" },
    limits: DEFAULT_READER_LIMITS,
    now: () => Date.now(),
  } as unknown as ReaderContext;
}

const POINTER = formatSecretPointer("0".repeat(64));

/** Forty packages of three directories each, and one secret file deep inside. */
function monorepo(store: MemoryObjectStore, attributes: string): ObjectId {
  const packages: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    packages[`p${i}`] = {
      "package.json": `{"name":"p${i}"}`,
      src: { "index.ts": `export const n = ${i};`, lib: { "a.ts": `// ${i}` } },
    };
  }
  return writeCommit(
    store,
    writeTree(store, {
      ".gitattributes": attributes,
      infra: { prod: { "terraform.tfstate": POINTER, "main.tf": "# main" } },
      packages,
    }),
  );
}

describe("secretFiles", () => {
  it("lists the marked files of a tree it reads several directories of at once", async () => {
    const store = new MemoryObjectStore();
    const commit = monorepo(store, "infra/prod/terraform.tfstate filter=iwsecret\n");
    const reader = new SlowReader(store);

    const { files, truncated } = await secretFiles(contextFor(reader, commit), { ref: "main" });

    expect(files).toEqual([{ path: "infra/prod/terraform.tfstate", mode: "file", purged: false }]);
    expect(truncated).toBe(false);
    expect(reader.most).toBeGreaterThan(1);
  });

  it("answers none for a tree whose attributes mark nothing", async () => {
    const store = new MemoryObjectStore();
    const commit = monorepo(store, "*.png binary\n");

    const { files } = await secretFiles(contextFor(new SlowReader(store), commit), {
      ref: "main",
    });

    expect(files).toEqual([]);
  });

  it("walks once for callers that ask while it runs, and keeps the answer", async () => {
    const store = new MemoryObjectStore();
    const commit = monorepo(store, "infra/prod/terraform.tfstate filter=iwsecret\n");
    const reader = new SlowReader(store);
    const cx = contextFor(reader, commit);

    const [first, second] = await Promise.all([
      secretFiles(cx, { ref: "main" }),
      secretFiles(cx, { ref: "main" }),
    ]);
    const walked = reader.trees;
    const third = await secretFiles(cx, { ref: "main" });

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(reader.trees).toBe(walked);
  });
});

describe("secretFiles across a wake", () => {
  it("answers a tree it listed before from the table, without walking it again", async () => {
    const store = new MemoryObjectStore();
    const commit = monorepo(store, "infra/prod/terraform.tfstate filter=iwsecret\n");
    const sql = database();
    const before = new SlowReader(store);
    const first = await secretFiles(contextFor(before, commit, sql), { ref: "main" });

    // A new object over the same storage: nothing in memory.
    const after = new SlowReader(store);
    const again = await secretFiles(contextFor(after, commit, sql, new ReaderState()), {
      ref: "main",
    });

    expect(again).toEqual(first);
    // The commit is read to find its root tree, and no tree at all.
    expect(after.trees).toBe(0);
  });

  it("walks again once a purge forgot what was kept", async () => {
    const store = new MemoryObjectStore();
    const commit = monorepo(store, "infra/prod/terraform.tfstate filter=iwsecret\n");
    const sql = database();
    const state = new ReaderState();
    await secretFiles(contextFor(new SlowReader(store), commit, sql, state), { ref: "main" });

    state.forgetSecretFiles(sql);
    const reader = new SlowReader(store);
    const again = await secretFiles(contextFor(reader, commit, sql, state), { ref: "main" });

    expect(again.files).toEqual([
      { path: "infra/prod/terraform.tfstate", mode: "file", purged: false },
    ]);
    expect(reader.trees).toBeGreaterThan(40);
  });

  it("keeps listings apart from the history walks' rows", async () => {
    const sql = database();
    const state = new ReaderState();
    state.saveSecretFiles(sql, "a".repeat(40), { files: [], truncated: false }, 1);
    for (let i = 0; i < 200; i++) state.saveCount(sql, i.toString(16).padStart(40, "0"), i, i + 2);

    expect(state.secretFiles(sql, "a".repeat(40))).toEqual({ files: [], truncated: false });
  });
});

describe("ReaderState.remember", () => {
  it("forgets a computation that failed, so the next caller tries again", async () => {
    const state = new ReaderState();
    await expect(
      state.remember("key", () => Promise.reject(new Error("storage did not answer"))),
    ).rejects.toThrow("storage did not answer");
    await expect(state.remember("key", async () => "found")).resolves.toBe("found");
  });
});
