/**
 * An archive read through the repository's `archiveReader`, which fetches
 * ahead what the next files need (`EntryPrefetch`), over a bucket that
 * costs a round trip a read: the same bytes as reading one object after
 * another, with the reads overlapping.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { tarArchive } from "../src/repo/do/archive";
import { Repository } from "../src/repo/do/repository";
import { cleanupTempDirs, commitFile, git, hasGit, initRepo, resetClock } from "./support/git";

import { type NodeRepo, startNodeRepo } from "./support/node-server";
import { INSTANT, SlowBucket } from "./support/slow-bucket";

afterAll(cleanupTempDirs);

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

describe.skipIf(!hasGit)("an archive read ahead", () => {
  const bucket = new SlowBucket();
  let repo: NodeRepo;
  let head: string;

  beforeAll(async () => {
    resetClock();
    repo = await startNodeRepo("repo-1", { bucket });
    const work = await initRepo("work");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    // Files changed push after push: many packs, and chains of deltas across them.
    const text = (n: number, round: number) =>
      `${`line ${n} of a file that changes a little each time\n`.repeat(40)}round ${round}\n`;
    for (let n = 0; n < 60; n++) {
      await commitFile(work, `dir-${n % 6}/sub-${n % 4}/file-${n}.txt`, text(n, 0), `add ${n}`);
    }
    await git(["push", "-q", "origin", "main"], { cwd: work });
    for (let round = 1; round <= 8; round++) {
      for (let n = round; n < 60; n += 7) {
        head = await commitFile(
          work,
          `dir-${n % 6}/sub-${n % 4}/file-${n}.txt`,
          text(n, round),
          `r${round}`,
        );
      }
      await git(["push", "-q", "origin", "main"], { cwd: work });
    }
  });
  afterEach(() => {
    bucket.profile = INSTANT;
  });
  afterAll(async () => {
    expect(repo.errors).toEqual([]);
    await repo.close();
  });

  /** A repository object that has just woken over the same storage: nothing cached. */
  const woken = (): Repository => {
    const repository = new Repository({ bucket, storage: repo.storage, events: null });
    repository.open("repo-1");
    return repository;
  };

  const archive = async (reader: Parameters<typeof tarArchive>[0]) => {
    bucket.profile = { firstByteMs: 5, bytesPerSecond: Infinity };
    bucket.resetRead();
    const chunks: Uint8Array[] = [];
    for await (const chunk of tarArchive(reader, head, "repo")) chunks.push(chunk);
    return { tar: concat(chunks), ...bucket.read };
  };

  it("writes the same archive as reading one object after another, with reads overlapping", async () => {
    expect(repo.repository.stats().livePacks).toBeGreaterThan(5);
    const plain = await archive(woken().backend());
    const ahead = await archive(await woken().archiveReader());
    expect(ahead.tar).toEqual(plain.tar);
    // Every block of every pack at most once, several at a time.
    let blocks = 0;
    for (const [key, bytes] of bucket.objects) {
      if (key.endsWith(".pack")) blocks += Math.ceil(bytes.length / (256 * 1024));
    }
    expect(ahead.gets).toBeLessThanOrEqual(blocks);
    expect(ahead.gets).toBeLessThan(plain.gets);
    expect(ahead.inFlightPeak).toBeGreaterThan(1);
  });

  it("lets go of an archive left unread halfway", async () => {
    const reader = await woken().archiveReader();
    let taken = 0;
    for await (const chunk of tarArchive(reader, head, "repo")) {
      taken += chunk.length;
      if (taken > 4096) break;
    }
    // What was asked for ahead still arrives and is dropped; reading on works.
    expect(await reader.read(head)).not.toBeNull();
  });

  it("reads an object it was never told of, and one that is not there", async () => {
    const reader = await woken().archiveReader();
    expect((await reader.read(head))?.type).toBe("commit");
    expect(await reader.read("0".repeat(40))).toBeNull();
    reader.prefetch?.("1".repeat(40));
    expect(await reader.read("1".repeat(40))).toBeNull();
  });
});
