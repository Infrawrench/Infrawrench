/**
 * End-to-end tests of the sharded commit-change index, sharded R2 directory
 * snapshots, `lastCommits: "cached"`, `blob` `lastCommit: "cached"`,
 * incremental push updates, indexed path-limited `listCommits`, and cleanup
 * on `destroy`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localShards } from "../src/repo/do/shard-worker";
import { Repository } from "../src/repo/do/repository";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import { cleanupTempDirs, commitFile, git, gitOut, hasGit, initRepo } from "./support/git";
import { MemoryBucket, nodeStorage } from "./support/node-platform";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

afterAll(cleanupTempDirs);

const LOCATOR = { id: "repo-idx", owner: "acme", name: "infra" };

describe.skipIf(!hasGit)("sharded commit-change index in the reader", () => {
  let repo: NodeRepo;
  let work: string;
  let firstCommit: string;
  let oldPkgCommit: string;
  let headCommit: string;

  beforeAll(async () => {
    repo = await startNodeRepo(LOCATOR.id, {
      shards: (bucket) => localShards(bucket, 4),
    });
    work = await initRepo("commit-index-worker");
    firstCommit = await commitFile(work, "README.md", "# infra\n", "initial readme");
    oldPkgCommit = await commitFile(
      work,
      "packages/legacy/index.ts",
      "export const legacy = 1;\n",
      "add legacy package",
    );
    await commitFile(work, "packages/web/app.ts", "export const v = 1;\n", "add web package");
    for (let i = 0; i < 12; i++) {
      await commitFile(
        work,
        "packages/web/app.ts",
        `export const v = ${i + 2};\n`,
        `web edit ${i}`,
      );
    }
    headCommit = await gitOut(["rev-parse", "HEAD"], { cwd: work });
    await git(["push", "-q", repo.url, "main"], { cwd: work });
    await repo.repository.warmed();
  });

  afterAll(async () => {
    expect(repo.errors).toEqual([]);
    await repo.close();
  });

  it("answers tree and blob commit info in one cached call after push indexing", async () => {
    // Fresh ReaderState over the persisted SQLite + R2 sharded snapshot.
    const reader = localRepoReader(repo.repository, new ReaderState(), LOCATOR);
    const root = await reader.tree({ ref: "main", path: "", lastCommits: "cached" });
    expect(root.lastCommitsComplete).toBe(true);
    expect(root.lastCommit?.oid).toBe(headCommit);
    expect(root.commitCount).toBe(15);
    expect(root.entries.find((e) => e.name === "README.md")?.lastCommit?.oid).toBe(firstCommit);
    expect(root.entries.find((e) => e.name === "packages")?.lastCommit?.oid).toBe(headCommit);

    const pkgs = await reader.tree({ ref: "main", path: "packages", lastCommits: "cached" });
    expect(pkgs.lastCommitsComplete).toBe(true);
    expect(pkgs.lastCommit?.oid).toBe(headCommit);
    expect(pkgs.entries.find((e) => e.name === "legacy")?.lastCommit?.oid).toBe(oldPkgCommit);
    expect(pkgs.entries.find((e) => e.name === "web")?.lastCommit?.oid).toBe(headCommit);

    const legacyBlob = await reader.blob({
      ref: "main",
      path: "packages/legacy/index.ts",
      lastCommit: "cached",
    });
    expect(legacyBlob.lastCommit?.oid).toBe(oldPkgCommit);

    const legacyLog = await reader.listCommits({
      ref: "main",
      path: "packages/legacy",
      limit: 10,
    });
    expect(legacyLog.items.map((item) => item.oid)).toEqual([oldPkgCommit]);
  });

  it("answers incrementally for new commits and feature branches on top of an existing snapshot", async () => {
    // Push a feature branch with 2 new commits on top of the indexed snapshot.
    await git(["checkout", "-q", "-b", "feat/new-dir"], { cwd: work });
    const featCommit = await commitFile(
      work,
      "packages/new-svc/main.ts",
      "export const ok = true;\n",
      "add new-svc",
    );
    await git(["push", "-q", repo.url, "feat/new-dir"], { cwd: work });
    await repo.repository.warmed();

    // Wake a brand-new Repository instance over the same bucket & SQLite to verify persistence.
    const woken = new Repository({
      bucket: repo.bucket,
      storage: repo.storage,
      events: null,
      shards: localShards(repo.bucket, 4),
    });
    woken.open(LOCATOR.id);
    const reader = localRepoReader(woken, new ReaderState(), LOCATOR);

    const pkgs = await reader.tree({
      ref: "feat/new-dir",
      path: "packages",
      lastCommits: "cached",
    });
    expect(pkgs.lastCommitsComplete).toBe(true);
    expect(pkgs.lastCommit?.oid).toBe(featCommit);
    expect(pkgs.entries.find((e) => e.name === "new-svc")?.lastCommit?.oid).toBe(featCommit);
    expect(pkgs.entries.find((e) => e.name === "legacy")?.lastCommit?.oid).toBe(oldPkgCommit);
    expect(pkgs.entries.find((e) => e.name === "web")?.lastCommit?.oid).toBe(headCommit);

    const file = await reader.blob({
      ref: "feat/new-dir",
      path: "packages/new-svc/main.ts",
      lastCommit: "cached",
    });
    expect(file.lastCommit?.oid).toBe(featCommit);
  });

  it("cleans up snapshot shards in R2 on destroy", async () => {
    const bucket = new MemoryBucket();
    const storage = nodeStorage();
    const fresh = new Repository({ bucket, storage, events: null, shards: localShards(bucket, 2) });
    fresh.open("repo-clean");
    const init = await fresh.init({
      defaultBranch: "main",
      initial: {
        files: [{ name: "README.md", content: "hello\n" }],
        authorName: "Ada",
        authorEmail: "ada@example.com",
      },
    });
    await fresh.indexCommitsNow(init.commit!, { forceSnapshot: true });
    const before = await bucket.list({ prefix: "repos/repo-clean/commit-index/" });
    expect(before.objects.length).toBeGreaterThan(0);

    await fresh.destroy();
    const after = await bucket.list({ prefix: "repos/repo-clean/" });
    expect(after.objects).toEqual([]);
  });
});
