/**
 * Measures commit-information latency while walking around this repository
 * when every R2 read costs what production R2 costs (`issue`: 55 ms first
 * byte, 60 MiB/s), matching `pack-bench.test.ts` and `clone-bench.test.ts`.
 *
 * Opt-in: `GIT_WORKER_BENCH=1 pnpm --filter @infrawrench/git-worker exec vitest run test/commit-info-bench.test.ts`.
 */
import { spawnSync } from "node:child_process";
import { createReadStream, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ZERO_OID } from "@infrawrench/git-core";
import { afterAll, describe, expect, it } from "vitest";
import { Repository } from "../src/repo/do/repository";
import { localShards } from "../src/repo/do/shard-worker";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import type { RepoReader } from "../src/repo/reader";
import { cleanupTempDirs, git, gitOut, hasGit, tempDir } from "./support/git";
import { nodeStorage } from "./support/node-platform";
import { type BucketProfile, INSTANT, SlowBucket } from "./support/slow-bucket";

const local = (args: string[]): string =>
  spawnSync("git", args, { encoding: "utf8" }).stdout.trim();
const source = hasGit ? local(["rev-parse", "--show-toplevel"]) : "";
const enabled =
  process.env.GIT_WORKER_BENCH === "1" &&
  hasGit &&
  Number(local(["rev-list", "--count", "HEAD"])) >= 200;

const MIB = 1024 * 1024;
const ISSUE_PROFILE: BucketProfile = { firstByteMs: 55, bytesPerSecond: 60 * MIB };

afterAll(cleanupTempDirs);

describe.skipIf(!enabled)("commit info under production R2 latency", () => {
  it("measures cold sharded walks, sharded index build, and indexed/woken browsing", async () => {
    const mirror = join(tempDir("commit-bench"), "mirror.git");
    await git(["clone", "-q", "--bare", "--no-local", "--single-branch", source, mirror]);
    const head = await gitOut(["rev-parse", "HEAD"], { cwd: mirror });
    const packDir = join(mirror, "objects/pack");
    const packFile = join(
      packDir,
      readdirSync(packDir).find((file) => file.endsWith(".pack"))!,
    );

    const bucket = new SlowBucket();
    const storage = nodeStorage();
    const locator = { id: "repo-bench", owner: "infrawrench", name: "infrawrench" };

    {
      const repository = new Repository({ bucket, storage, events: null });
      repository.open(locator.id);
      const pack = Readable.toWeb(createReadStream(packFile, { highWaterMark: 65536 }));
      const staged = await repository.ingest(pack as unknown as ReadableStream<Uint8Array>);
      const [result] = await repository.updateRefs(
        [{ name: "refs/heads/main", oldOid: ZERO_OID, newOid: head }],
        { atomic: false, pack: staged },
      );
      expect(result?.error).toBeNull();
    }

    const shards = localShards(bucket, 8);
    const wake = (withShards = true): { repository: Repository; reader: RepoReader } => {
      const repository = new Repository({
        bucket,
        storage,
        events: null,
        ...(withShards ? { shards } : {}),
      });
      repository.open(locator.id);
      return { repository, reader: localRepoReader(repository, new ReaderState(), locator) };
    };

    /** Simulates the exact sequence TreePage runs when navigating to a folder. */
    const browseDir = async (
      reader: RepoReader,
      path: string,
    ): Promise<{
      totalMs: number;
      rounds: number;
      reads: number;
      entries: number;
      singleCall: boolean;
    }> => {
      bucket.resetRead();
      const started = performance.now();
      const listing = await reader.tree({ ref: "main", path, lastCommits: "cached" });
      let rounds = 0;
      let complete = listing.lastCommitsComplete;
      while (!complete) {
        rounds++;
        const more = await reader.treeLastCommits({ ref: listing.ref.commitOid, path });
        complete = more.complete;
        if (rounds > 100) break;
      }
      const neededLatest =
        listing.lastCommit === null || (path === "" && listing.commitCount === null);
      if (neededLatest) {
        await reader.latestCommit({ ref: listing.ref.commitOid, path });
      }
      const totalMs = performance.now() - started;
      return {
        totalMs,
        rounds,
        reads: bucket.read.gets,
        entries: listing.entries.length,
        singleCall: rounds === 0 && !neededLatest,
      };
    };

    const rows: string[] = [];
    const record = (label: string, ms: number, reads: number, extra = ""): void => {
      rows.push(
        `  ${label.padEnd(46)} ${ms.toFixed(0).padStart(6)} ms  ${String(reads).padStart(4)} reads${extra ? `  ${extra}` : ""}`,
      );
    };

    bucket.profile = ISSUE_PROFILE;

    // 1. Cold unindexed DO walking around 4 directories (parallel windowed walk, before index finishes).
    // Measured on a fresh storage copy without background indexing competing on the same bucket counter.
    {
      const coldStorage = nodeStorage();
      {
        const seed = new Repository({ bucket, storage: coldStorage, events: null });
        seed.open(locator.id);
        // Copy refs & live pack rows from the ingested storage.
        for (const row of storage.sql
          .exec<Record<string, string | number | null>>("SELECT * FROM meta")
          .toArray()) {
          coldStorage.sql.exec(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            row.key!,
            row.value!,
          );
        }
        for (const row of storage.sql
          .exec<Record<string, string | number | null>>("SELECT * FROM refs")
          .toArray()) {
          coldStorage.sql.exec(
            "INSERT OR REPLACE INTO refs (name, oid, peeled) VALUES (?, ?, ?)",
            row.name!,
            row.oid!,
            row.peeled ?? null,
          );
        }
        for (const row of storage.sql
          .exec<Record<string, string | number | null>>("SELECT * FROM packs")
          .toArray()) {
          coldStorage.sql.exec(
            "INSERT OR REPLACE INTO packs (id, seq, state, checksum, size, idx_size, objects, self_contained, upload_id, created_at, state_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            row.id!,
            row.seq!,
            row.state!,
            row.checksum ?? null,
            row.size!,
            row.idx_size!,
            row.objects!,
            row.self_contained!,
            row.upload_id ?? null,
            row.created_at!,
            row.state_at!,
          );
        }
      }
      const coldRepo = new Repository({ bucket, storage: coldStorage, events: null });
      coldRepo.open(locator.id);
      // Disable background indexing just for the cold-walk measurement so bucket counts reflect only the walk.
      coldRepo.ensureCommitIndexInBackground = () => {};
      const coldReader = localRepoReader(coldRepo, new ReaderState(), locator);
      // ci-reads-ignore: paths inside the synthetic test repository, not files this test reads
      for (const dir of ["", "app/packages", "app/packages/web/src", "git/packages/worker/src"]) {
        const res = await browseDir(coldReader, dir);
        record(
          `cold windowed browse ${dir || "/"}`,
          res.totalMs,
          res.reads,
          `(${res.rounds} rounds, ${res.entries} entries)`,
        );
      }
    }

    // 2. Build the sharded commit-change index + 32-shard R2 directory snapshot across 8 shards.
    const { repository: coldRepo, reader: cold } = wake(true);
    {
      bucket.resetRead();
      const started = performance.now();
      await coldRepo.indexCommitsNow(head);
      record(
        "sharded index + 32-shard snapshot build",
        performance.now() - started,
        bucket.read.gets,
      );
    }

    // 2. Indexed warm browsing across directories & files (single-call cached tree!)
    // ci-reads-ignore: paths inside the synthetic test repository, not files this test reads
    for (const dir of ["", "app/packages", "app/packages/web/src", "git/packages/worker/src"]) {
      const res = await browseDir(cold, dir);
      expect(res.singleCall).toBe(true);
      record(
        `indexed warm browse ${dir || "/"}`,
        res.totalMs,
        res.reads,
        `(${res.rounds} rounds, singleCall=${res.singleCall})`,
      );
    }

    // 3. Indexed file blob + latestCommit (analytics/package.json — 1000+ commits old!)
    {
      bucket.resetRead();
      const started = performance.now();
      const file = await cold.blob({
        ref: head,
        // ci-reads-ignore: a path inside the synthetic test repository, not a file this test reads
        path: "app/packages/analytics/package.json",
        lastCommit: "cached",
      });
      expect(file.lastCommit).not.toBeNull();
      record(
        "indexed blob analytics/package.json",
        performance.now() - started,
        bucket.read.gets,
        file.lastCommit!.oid.slice(0, 8),
      );
    }

    // 4. Indexed path-limited listCommits
    {
      bucket.resetRead();
      const started = performance.now();
      const page = await cold.listCommits({
        ref: head,
        // ci-reads-ignore: a path inside the synthetic test repository, not a file this test reads
        path: "app/packages/analytics",
        limit: 30,
      });
      record(
        "indexed listCommits app/packages/analytics",
        performance.now() - started,
        bucket.read.gets,
        `(${page.items.length} commits)`,
      );
    }

    // 5. Freshly woken DO (all in-memory caches cleared, only SQLite + R2 shards!)
    const { reader: woken } = wake();
    // ci-reads-ignore: paths inside the synthetic test repository, not files this test reads
    for (const dir of ["", "app/packages", "app/packages/web/src", "git/packages/worker/src"]) {
      const res = await browseDir(woken, dir);
      expect(res.singleCall).toBe(true);
      record(
        `woken indexed browse ${dir || "/"}`,
        res.totalMs,
        res.reads,
        `(${res.rounds} rounds, singleCall=${res.singleCall})`,
      );
    }

    bucket.profile = INSTANT;
    console.log(
      `\ncommit-info AFTER benchmark (issue profile: 55ms R2 RTT, 60 MiB/s, 8 shards):\n${rows.join("\n")}\n`,
    );
  }, 240_000);
});
