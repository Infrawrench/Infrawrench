/**
 * Objects a fetch has to rebuild because their stored base stays behind
 * (#1447): they go out whole at the end of the pack, from chains read by
 * one pass down each pack (`ChainSweep`), and a delta sent resting on one
 * of them names it by id. The packs here are written entry by entry, so
 * the chains are exactly the ones described; the real `git` takes the
 * result.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  type ObjectId,
  type ObjectType,
  type PackInput,
  buildPack,
  createDelta,
} from "@infrawrench/git-core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChainSweep } from "../src/repo/do/chain-sweep";
import type { PackStore } from "../src/repo/do/pack-store";
import { Repository } from "../src/repo/do/repository";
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
import { SlowBucket } from "./support/slow-bucket";

afterAll(cleanupTempDirs);

const describeGit = describe.skipIf(!hasGit);

/** A file of many lines, the `round`th of every fifty changed. */
const text = (name: string, round: number): string =>
  Array.from({ length: 400 }, (_, line) =>
    line % 50 === round ? `${name} changed in round ${round}\n` : `${name} line ${line}\n`,
  ).join("");

describeGit("objects rebuilt for a fetch", () => {
  let repo: NodeRepo;
  let bucket: SlowBucket;
  let work: string;

  beforeEach(async () => {
    resetClock();
    bucket = new SlowBucket();
    repo = await startNodeRepo("repo-1", { bucket });
    work = await initRepo("work");
  });
  afterEach(async () => {
    expect(repo.errors).toEqual([]);
    await repo.close();
  });

  const raw = (oid: string): { type: ObjectType; data: Uint8Array } => {
    const type = spawnSync("git", ["cat-file", "-t", oid], {
      cwd: work,
      encoding: "utf8",
    }).stdout.trim() as ObjectType;
    const data = spawnSync("git", ["cat-file", type, oid], { cwd: work }).stdout;
    return { type, data: new Uint8Array(data) };
  };
  const blob = async (commit: string, path: string): Promise<string> =>
    gitOut(["rev-parse", `${commit}:${path}`], { cwd: work });
  /** The commit and its root tree, whole. */
  const commitAndTree = async (commit: string): Promise<PackInput[]> => {
    const tree = await gitOut(["rev-parse", `${commit}^{tree}`], { cwd: work });
    return [commit, tree].map((oid) => ({ ...raw(oid), oid }));
  };
  /** `oid` as a delta on `base`, which must be written earlier in the same pack. */
  const ofsDelta = (oid: ObjectId, base: ObjectId): PackInput => ({
    type: "ofs-delta",
    base,
    oid,
    data: createDelta(raw(base).data, raw(oid).data),
  });
  const store = async (inputs: PackInput[], oldOid: string, newOid: string): Promise<void> => {
    const { pack } = await buildPack(inputs);
    const staged = await repo.repository.ingest(
      new ReadableStream({
        start(controller) {
          controller.enqueue(pack);
          controller.close();
        },
      }),
    );
    const [result] = await repo.repository.updateRefs(
      [{ name: "refs/heads/main", oldOid, newOid }],
      { atomic: false, pack: staged },
    );
    expect(result?.error).toBeNull();
  };
  const shallowClone = async (): Promise<string> => {
    const dir = join(tempDir("clone"), "clone");
    await git(["clone", "-q", "--depth", "1", repo.url, dir]);
    await git(["fsck", "--strict"], { cwd: dir });
    expect(await gitOut(["status", "--porcelain"], { cwd: dir })).toBe("");
    return dir;
  };
  /** Each object of the clone's pack with the base it is stored on, or null when whole. */
  const stored = async (dir: string): Promise<Map<string, string | null>> => {
    const packDir = join(dir, ".git", "objects", "pack");
    const idx = readdirSync(packDir).find((file) => file.endsWith(".idx"))!;
    const lines = await gitOut(["verify-pack", "-v", join(packDir, idx)], { cwd: dir });
    const bases = new Map<string, string | null>();
    for (const line of lines.split("\n")) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5 || !/^[0-9a-f]{40}$/.test(parts[0]!)) continue;
      bases.set(parts[0]!, parts[6] ?? null);
    }
    return bases;
  };

  it("sends them whole at the end, and a delta on one of them by its id", async () => {
    // a.txt in three versions, stored a1 <- a2 <- a3; b.txt is a3 with a line more, stored on a3.
    const first = await commitFile(work, "a.txt", text("a", 0), "first");
    const second = await commitFile(work, "a.txt", text("a", 1), "second");
    await commitFile(work, "a.txt", text("a", 2), "third, a");
    const head = await commitFile(work, "b.txt", `${text("a", 2)}and b\n`, "third, b");
    const [a1, a2, a3, b] = await Promise.all([
      blob(first, "a.txt"),
      blob(second, "a.txt"),
      blob(head, "a.txt"),
      blob(head, "b.txt"),
    ]);
    const commits = await gitOut(["rev-list", "--reverse", head], { cwd: work });
    await store(
      [
        ...(await Promise.all(commits.split("\n").map(commitAndTree))).flat(),
        { ...raw(a1), oid: a1 },
        ofsDelta(a2, a1),
        ofsDelta(a3, a2),
        ofsDelta(b, a3),
      ],
      "0".repeat(40),
      head,
    );

    const clone = await shallowClone();
    expect(await gitOut(["rev-parse", "HEAD"], { cwd: clone })).toBe(head);
    // The commit, its tree, a3 and b: nothing the client would need a base for.
    expect(repo.requests.at(-1)?.objectsSent).toBe(4);
    const bases = await stored(clone);
    // a3 rests on a2, which stays behind: it went out whole. b rests on a3 and went out as a delta on it.
    expect(bases.get(a3)).toBeNull();
    expect(bases.get(b)).toBe(a3);
  });

  it("follows a chain from a pushed pack into the one before it", async () => {
    const first = await commitFile(work, "a.txt", text("a", 0), "first");
    const second = await commitFile(work, "a.txt", text("a", 1), "second");
    const [a1, a2] = await Promise.all([blob(first, "a.txt"), blob(second, "a.txt")]);
    await store(
      [
        ...(await commitAndTree(first)),
        ...(await commitAndTree(second)),
        { ...raw(a1), oid: a1 },
        ofsDelta(a2, a1),
      ],
      "0".repeat(40),
      second,
    );
    // A push of a thin pack: a3 on a2, which is in the pack before.
    const head = await commitFile(work, "a.txt", text("a", 2), "third");
    const a3 = await blob(head, "a.txt");
    await store(
      [
        ...(await commitAndTree(head)),
        { type: "ref-delta", base: a2, data: createDelta(raw(a2).data, raw(a3).data) },
      ],
      second,
      head,
    );
    expect(repo.repository.stats().livePacks).toBe(2);

    const clone = await shallowClone();
    expect(await gitOut(["rev-parse", "HEAD:a.txt"], { cwd: clone })).toBe(a3);
    expect((await stored(clone)).get(a3)).toBeNull();
  });

  // `ref-delta`: what a push brings, which keeps its header through a repack.
  it.each(["ofs-delta", "ref-delta"] as const)(
    "reads chains of %s once, and rebuilds the same holding nothing",
    async (kind) => {
      // Twenty files, each stored as a chain of five versions; only the newest go out.
      const files = Array.from({ length: 20 }, (_, file) => `f${file}.txt`);
      const versions: string[][] = files.map(() => []);
      const commits: string[] = [];
      for (let round = 0; round < 5; round++) {
        for (const [file, name] of files.entries()) {
          await commitFile(work, name, text(name, round), `${name} round ${round}`);
          versions[file]!.push(await blob("HEAD", name));
        }
        commits.push(await gitOut(["rev-parse", "HEAD"], { cwd: work }));
      }
      const all = await gitOut(["rev-list", "--reverse", "HEAD"], { cwd: work });
      const inputs: PackInput[] = (await Promise.all(all.split("\n").map(commitAndTree))).flat();
      for (const chain of versions) {
        inputs.push({ ...raw(chain[0]!), oid: chain[0]! });
        for (let version = 1; version < chain.length; version++) {
          const [oid, base] = [chain[version]!, chain[version - 1]!];
          inputs.push(
            kind === "ofs-delta"
              ? ofsDelta(oid, base)
              : { type: "ref-delta", base, oid, data: createDelta(raw(base).data, raw(oid).data) },
          );
        }
      }
      await store(inputs, "0".repeat(40), commits.at(-1)!);

      // An object that has just woken: the one that took the push holds a pack this small in memory.
      const woken = new Repository({ bucket, storage: repo.storage, events: null });
      woken.open("repo-1");
      const packs = (woken as unknown as { packs: PackStore }).packs;
      const live = await packs.live();
      const pack = live[0]!;
      const newest = versions.map((chain) => {
        const position = pack.index.find(chain.at(-1)!);
        return pack.index.offsetAt(position);
      });
      const expected = versions.map((chain) => raw(chain.at(-1)!).data);

      // Held: the chains are a few KiB of the pack apart, so the sweep reads them in one request.
      bucket.resetRead();
      const sweep = new ChainSweep(packs, live);
      for (const offset of newest) sweep.add(pack, offset, null);
      await sweep.run();
      expect(bucket.read.gets).toBe(1);
      expect(sweep.holding).toBeGreaterThan(0);
      for (const [file, offset] of newest.entries()) {
        const object = await packs.readAt(live, pack, offset, 0, sweep.entries);
        expect(object.data).toEqual(expected[file]);
      }
      expect(bucket.read.gets).toBe(1);

      // Nothing held: `readAt` reads every entry itself, and the objects are the same.
      packs.clearCaches();
      const empty = new ChainSweep(packs, await packs.live(), 0);
      const again = await packs.live();
      for (const offset of newest) empty.add(again[0]!, offset, null);
      await empty.run();
      expect(empty.holding).toBe(0);
      for (const [file, offset] of newest.entries()) {
        const object = await packs.readAt(again, again[0]!, offset, 0, empty.entries);
        expect(object.data).toEqual(expected[file]);
      }

      // And the fetch itself: the twenty newest files, the tree and the commit.
      const clone = await shallowClone();
      expect(repo.requests.at(-1)?.objectsSent).toBe(22);
      const bases = await stored(clone);
      for (const chain of versions) expect(bases.get(chain.at(-1)!)).toBeNull();
    },
  );
});
