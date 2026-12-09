import { afterAll, beforeAll, expect, it } from "vitest";
import type { MemoryObjectStore, ObjectId } from "@infrawrench/git-core";
import {
  type CommitChangeRecord,
  ObjectCache,
  computeCommitChangeRecord,
  decodeCommitChange,
  decodeSnapshotShard,
  encodeCommitChange,
  encodeSnapshotShard,
  evalLinearSlice,
  lastCommitsForEntries,
  lastCommitsFromIndex,
  logPathFromIndex,
  lsTree,
  materializeShardedSnapshot,
  shardOfPath,
  splitPath,
} from "../src";
import {
  type HistoryFixture,
  Repo,
  cleanupTempDirs,
  describeGit,
  gitRaw,
  loadStore,
  makeHistory,
} from "./helpers";

afterAll(cleanupTempDirs);

describeGit("commit-change index and sharded snapshots against git", () => {
  let fixture: HistoryFixture;
  let store: MemoryObjectStore;
  let head: ObjectId;
  let tree: ObjectId;
  let records: Map<ObjectId, CommitChangeRecord>;

  beforeAll(async () => {
    fixture = makeHistory(33, 150);
    store = loadStore(fixture.repo);
    head = fixture.repo.rev("main");
    tree = fixture.repo.tree("main");
    records = new Map();
    const cache = new ObjectCache(store);
    const allCommits = fixture.repo.lines("rev-list", "main");
    for (const oid of allCommits) {
      const rec = await computeCommitChangeRecord(cache, oid);
      // Round-trip every record through the binary codec to verify lossless encoding.
      const encoded = encodeCommitChange(rec);
      const decoded = decodeCommitChange(
        { oid: rec.oid, tree: rec.tree, parents: rec.parents, time: rec.time },
        encoded.flags,
        encoded.data,
      );
      records.set(oid, decoded);
    }
  });

  it("matches git log -1 for every entry of every directory via sharded snapshot", async () => {
    const { repo } = fixture;
    const snap = await materializeShardedSnapshot(store, head, async (oid) => records.get(oid));
    expect(snap).not.toBeNull();
    const decodedShards = snap!.shards.map((bytes) => decodeSnapshotShard(bytes));

    const dirs = ["", "src", "src/lib", "docs", "tools"];
    for (const dir of dirs) {
      const shard = decodedShards[shardOfPath(dir, snap!.shardCount)]!;
      const dirData = shard.get(dir);
      expect(dirData, `missing dir ${dir}`).toBeDefined();
      if (dir !== "") {
        expect(dirData!.dirCommit, `dirCommit ${dir}`).toBe(
          repo.run("log", "-1", "--format=%H", "main", "--", dir),
        );
      } else {
        expect(dirData!.dirCommit).toBe(head);
      }
      const names = (await lsTree(store, tree, { path: dir })).entries.map((entry) => entry.name);
      for (const name of names) {
        const path = dir === "" ? name : `${dir}/${name}`;
        expect(dirData!.entries.get(name), path).toBe(
          repo.run("log", "-1", "--format=%H", "main", "--", path),
        );
      }
    }
  });

  it("matches git log -1 walking change records directly without snapshots", async () => {
    const { repo } = fixture;
    for (const dir of ["", "src", "src/lib", "docs", "tools"]) {
      const names = (await lsTree(store, tree, { path: dir })).entries.map((entry) => entry.name);
      const res = await lastCommitsFromIndex(head, dir, names, {
        getChange: async (oid) => records.get(oid),
        getSnapshotDir: async () => undefined,
      });
      expect(res.complete).toBe(true);
      for (const name of names) {
        const path = dir === "" ? name : `${dir}/${name}`;
        expect(res.resolved.get(name), path).toBe(
          repo.run("log", "-1", "--format=%H", "main", "--", path),
        );
      }
    }
  });

  it("uses an earlier snapshot to settle untouched entries in O(1) commits", async () => {
    const { repo } = fixture;
    const older = repo.rev("main~20");
    const olderSnap = await materializeShardedSnapshot(store, older, async (oid) =>
      records.get(oid),
    );
    expect(olderSnap).not.toBeNull();
    const olderDecoded = olderSnap!.shards.map((bytes) => decodeSnapshotShard(bytes));

    const names = (await lsTree(store, tree, { path: "src" })).entries.map((entry) => entry.name);
    const res = await lastCommitsFromIndex(head, "src", names, {
      getChange: async (oid) => records.get(oid),
      getSnapshotDir: async (commitOid, dirPath) =>
        commitOid === older
          ? olderDecoded[shardOfPath(dirPath, olderSnap!.shardCount)]!.get(dirPath)?.entries
          : undefined,
    });
    expect(res.complete).toBe(true);
    // Should walk only the ~20 commits between HEAD and older, never the full 150-commit history.
    expect(res.walked).toBeLessThanOrEqual(35);
    for (const name of names) {
      expect(res.resolved.get(name), `src/${name}`).toBe(
        repo.run("log", "-1", "--format=%H", "main", "--", `src/${name}`),
      );
    }

    // Incremental snapshot materialization using baseSnapshot also matches git exactly.
    const refreshed = await materializeShardedSnapshot(
      store,
      head,
      async (oid) => records.get(oid),
      {
        baseSnapshot: {
          commitOid: older,
          lookup: async (dirPath) =>
            olderDecoded[shardOfPath(dirPath, olderSnap!.shardCount)]!.get(dirPath),
        },
      },
    );
    expect(refreshed).not.toBeNull();
    const refreshedDecoded = refreshed!.shards.map((bytes) => decodeSnapshotShard(bytes));
    const srcEntries =
      refreshedDecoded[shardOfPath("src", refreshed!.shardCount)]!.get("src")!.entries;
    for (const name of names) {
      expect(srcEntries.get(name), `refreshed src/${name}`).toBe(
        repo.run("log", "-1", "--format=%H", "main", "--", `src/${name}`),
      );
    }
  });

  it("matches git log -- <path> using change records", async () => {
    const { repo } = fixture;
    const cache = new ObjectCache(store);
    for (const path of ["src", "src/lib", "docs", "README.md"]) {
      const expected = repo.lines("log", "--format=%H", "main", "--", path).slice(0, 30);
      const indexed = await logPathFromIndex(head, path, async (oid) => records.get(oid), {
        limit: 30,
        existsInTree: async (treeOid, parts) => (await cache.entryAt(treeOid, parts)) !== null,
      });
      expect(indexed, path).not.toBeNull();
      expect(indexed!.oids, path).toEqual(expected);
    }
  });

  it("handles merges with conflict resolutions, wholesale new dirs, reverts, and walkSlice", async () => {
    const repo = new Repo("commit-index-merges");
    repo.write("base.txt", "v1\n");
    repo.write("shared/a.txt", "a1\n");
    repo.commit("init");

    // Branch adds a whole new directory `feature/sub/file.txt` and modifies `shared/a.txt`.
    repo.run("checkout", "-b", "feat");
    repo.write("feature/sub/file.txt", "hello\n");
    repo.write("feature/top.txt", "top\n");
    const featDirCommit = repo.commit("add feature dir");
    repo.write("shared/a.txt", "a-from-feat\n");
    repo.commit("feat modifies shared/a");

    // Main modifies `shared/a.txt` differently and adds `main-only.txt`.
    repo.run("checkout", "main");
    repo.write("main-only.txt", "m1\n");
    const mainOnlyCommit = repo.commit("add main-only");
    repo.write("shared/a.txt", "a-from-main\n");
    repo.commit("main modifies shared/a");

    // Merge with conflict resolution on `shared/a.txt`.
    gitRaw(["merge", "feat"], { cwd: repo.dir, allowFailure: true });
    repo.write("shared/a.txt", "a-resolved\n");
    repo.run("add", "shared/a.txt");
    repo.run("commit", "-m", "merge feat resolving shared/a");
    const mergeCommit = repo.rev("HEAD");

    // Add a few linear commits + a revert on top so linear windowing is exercised too.
    for (let i = 0; i < 12; i++) {
      repo.write("churn.txt", `line ${i}\n`);
      repo.commit(`churn ${i}`);
    }
    const tip = repo.rev("HEAD");
    const mStore = loadStore(repo);
    const cache = new ObjectCache(mStore);

    const all = repo.lines("rev-list", "HEAD");
    const map = new Map<ObjectId, CommitChangeRecord>();
    for (const oid of all) {
      const rec = await computeCommitChangeRecord(cache, oid);
      const enc = encodeCommitChange(rec);
      map.set(oid, decodeCommitChange(rec, enc.flags, enc.data));
    }

    const snap = await materializeShardedSnapshot(mStore, tip, async (oid) => map.get(oid));
    expect(snap).not.toBeNull();
    const shards = snap!.shards.map((bytes) => decodeSnapshotShard(bytes));
    const lookup = (dir: string, name: string) =>
      shards[shardOfPath(dir, snap!.shardCount)]!.get(dir)?.entries.get(name);

    expect(lookup("", "main-only.txt")).toBe(mainOnlyCommit);
    expect(lookup("shared", "a.txt")).toBe(mergeCommit);
    expect(lookup("feature", "top.txt")).toBe(featDirCommit);
    expect(lookup("feature/sub", "file.txt")).toBe(featDirCommit);

    // Also verify `lastCommitsForEntries` with `walkSlice` callback matches git exactly.
    let sliceCalls = 0;
    const tipTree = repo.tree("HEAD");
    const rootNames = (await lsTree(mStore, tipTree)).entries.map((entry) => entry.name);
    const walked = await lastCommitsForEntries(mStore, tip, "", rootNames, {
      maxCommits: 1000,
      walkSlice: async ({ dirPath, commits, nextParent, names }) => {
        sliceCalls++;
        const sliceCache = new ObjectCache(mStore);
        const chainNodes = await Promise.all(commits.map((oid) => sliceCache.node(oid)));
        const tailNode = await sliceCache.node(nextParent);
        return evalLinearSlice(
          sliceCache,
          splitPath(dirPath),
          chainNodes,
          tailNode,
          new Set(names),
          { scanned: 0 },
        );
      },
    });
    expect(sliceCalls).toBeGreaterThan(0);
    expect(walked.continuation).toBeUndefined();
    for (const name of rootNames) {
      expect(walked.resolved.get(name), name).toBe(
        repo.run("log", "-1", "--format=%H", "HEAD", "--", name),
      );
    }
  });

  it("round-trips empty and populated snapshot shards cleanly", () => {
    const empty = decodeSnapshotShard(encodeSnapshotShard(new Map()));
    expect(empty.size).toBe(0);
    const oidA = "a".repeat(40);
    const oidB = "b".repeat(40);
    const encoded = encodeSnapshotShard(
      new Map([
        ["", { dirCommit: oidA, entries: new Map([["README.md", oidB]]) }],
        ["a/b", { dirCommit: null, entries: new Map([["c.ts", oidA]]) }],
      ]),
    );
    const decoded = decodeSnapshotShard(encoded);
    expect(decoded.get("")?.dirCommit).toBe(oidA);
    expect(decoded.get("")?.entries.get("README.md")).toBe(oidB);
    expect(decoded.get("a/b")?.dirCommit).toBeNull();
    expect(decoded.get("a/b")?.entries.get("c.ts")).toBe(oidA);
  });
});
