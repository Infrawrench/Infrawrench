/**
 * A full clone of a repository holding leftovers: chosen from what each
 * commit adds rather than a walk of every tree, and, once the alarm has put
 * the leftovers in a pack of their own, read out of one pack that holds
 * exactly the clone. The real `git` is on the other end: every clone has to
 * pass its `fsck`, hold what the branches and tags reach and nothing else,
 * and the pack the server wrote has to be indexed as `git index-pack` would.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  commitFile,
  git,
  gitOut,
  hasGit,
  initRepo,
  resetClock,
  tempDir,
} from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

afterAll(cleanupTempDirs);

const describeGit = describe.skipIf(!hasGit);

interface LivePack {
  readonly id: string;
  readonly objects: number;
}

describeGit("a full clone of a repository holding leftovers", () => {
  let repo: NodeRepo;
  let work: string;
  let now: number;

  beforeEach(async () => {
    resetClock();
    now = 1_700_000_000_000;
    repo = await startNodeRepo("repo-1", { now: () => now });
    work = await initRepo("work");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
  });
  afterEach(async () => {
    expect(repo.errors).toEqual([]);
    await repo.close();
  });

  const live = (): LivePack[] =>
    repo.storage.sql
      .exec<{ id: string; objects: number }>(
        "SELECT id, objects FROM packs WHERE state = 'live' ORDER BY seq, id",
      )
      .toArray();

  const clone = async (): Promise<string> => {
    const dir = join(tempDir("clone"), "clone");
    await git(["clone", "-q", "--mirror", repo.url, dir]);
    await git(["fsck", "--strict", "--no-dangling"], { cwd: dir });
    return dir;
  };

  const objectsOf = async (cwd: string, refs: readonly string[]): Promise<string[]> => {
    const out = await gitOut(["rev-list", "--objects", "--no-object-names", ...refs], { cwd });
    return out.split("\n").filter(Boolean).sort();
  };

  const storedObjects = async (cwd: string): Promise<string[]> => {
    const out = await gitOut(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"], {
      cwd,
    });
    return out.split("\n").filter(Boolean).sort();
  };

  /** History with deltas in it, a branch and a tag, then a forced push and a deleted branch. */
  const history = async (): Promise<{ left: string[]; reached: string[] }> => {
    const body = (round: number): string =>
      Array.from(
        { length: 200 },
        (_, line) => `line ${line} of round ${line < round * 10 ? round : 0}\n`,
      ).join("");
    for (let round = 1; round <= 6; round++) {
      await commitFile(work, "src/big.txt", body(round), `round ${round}`);
      await commitFile(work, `notes/${round}.txt`, `note ${round}\n`, `note ${round}`);
    }
    await git(["tag", "-a", "v1", "-m", "first", "HEAD~4"], { cwd: work });
    await git(["push", "-q", "origin", "main", "v1"], { cwd: work });
    await git(["checkout", "-q", "-b", "side"], { cwd: work });
    await commitFile(work, "side.txt", "only on side\n", "side");
    await git(["push", "-q", "origin", "side"], { cwd: work });
    await git(["checkout", "-q", "main"], { cwd: work });
    const before = await objectsOf(work, ["main", "side", "v1"]);
    // Rewritten history: the last three commits of main and the branch are left behind.
    await git(["reset", "-q", "--hard", "HEAD~3"], { cwd: work });
    await commitFile(work, "src/big.txt", body(9), "rewritten");
    await git(["push", "-q", "--force", "origin", "main"], { cwd: work });
    await git(["push", "-q", "origin", "--delete", "side"], { cwd: work });
    await git(["branch", "-q", "-D", "side"], { cwd: work });
    const reached = await objectsOf(work, ["main", "v1"]);
    const reachedSet = new Set(reached);
    return { left: before.filter((oid) => !reachedSet.has(oid)), reached };
  };

  it("sends what the branches and tags reach and nothing else, before and after the leftovers are put aside", async () => {
    const { left, reached } = await history();
    expect(left.length).toBeGreaterThan(3);
    const stored = live().reduce((sum, pack) => sum + pack.objects, 0);
    expect(stored).toBeGreaterThanOrEqual(reached.length + left.length);

    const first = await clone();
    expect(await storedObjects(first)).toEqual(reached);

    // Each push recorded what its commits add, so the alarm has only the separation to do.
    expect(await repo.repository.recordPending({ force: true })).toBe(false);
    expect(repo.storage.sql.exec("SELECT oid FROM commit_adds").toArray().length).toBeGreaterThan(
      10,
    );
    const before = live();
    expect(await repo.repository.separateLeftovers({ force: true })).toBe(true);
    const after = live();
    expect(after.map((pack) => pack.id)).not.toEqual(before.map((pack) => pack.id));
    expect(after.map((pack) => pack.objects).sort((a, b) => a - b)).toEqual(
      [left.length, reached.length].sort((a, b) => a - b),
    );
    // Asked once, done once.
    expect(await repo.repository.separateLeftovers({ force: true })).toBe(false);

    const second = await clone();
    expect(await storedObjects(second)).toEqual(reached);
    expect(repo.requests.at(-1)?.objectsSent).toBe(reached.length);
    // Every leftover is still stored: only `refs/pull/*`, a version or a later push may want it.
    const backend = repo.repository.backend();
    for (const oid of left) expect(await backend.has(oid)).toBe(true);

    // Each pack it wrote is indexed byte for byte as `git index-pack` indexes it.
    for (const pack of after) {
      const dir = tempDir("index");
      const key = (extension: string): string => `repos/repo-1/packs/pack-${pack.id}.${extension}`;
      const bytes = repo.bucket.objects.get(key("pack"));
      const idx = repo.bucket.objects.get(key("idx"));
      expect(bytes && idx).toBeTruthy();
      writeFileSync(join(dir, "p.pack"), bytes!);
      await git(["index-pack", "-o", join(dir, "p.idx"), join(dir, "p.pack")], { cwd: dir });
      expect(Buffer.from(idx!).equals(readFileSync(join(dir, "p.idx")))).toBe(true);
    }
  });

  it("is put aside by the alarm a while after a forced push", async () => {
    await history();
    const packs = live().length;
    // Not yet: a run of forced pushes is rewritten once.
    await repo.repository.maintain();
    expect(live().length).toBe(packs);
    now += 11 * 60_000;
    const done = await repo.repository.maintain();
    expect(done.repacked).toBe(true);
    expect(live().length).toBe(2);
    // Nothing more to do, and nothing asked.
    now += 60 * 60_000;
    expect((await repo.repository.maintain()).repacked).toBe(false);
    expect(live().length).toBe(2);
  });
});
