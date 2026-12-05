/**
 * How long a full clone of a repository holding leftovers takes when every
 * read of the bucket costs what an R2 read costs. A repository that holds
 * objects no branch or tag reaches cannot be sent its stored packs, so the
 * clone is chosen object by object: that is every clone of a busy
 * repository on the forge.
 *
 * Opt-in, with a copy of a repository: `GIT_WORKER_CLONE_BENCH=<dir>` names
 * a directory holding `*.pack` files (stored in name order, the first as it
 * is, the rest each published by its own push), `base.txt` (a commit in the
 * first pack, which a ref points at while the rest arrive) and `refs.txt`
 * (`<oid> <name>` lines, the branches and tags the clone wants). Every ref
 * is created by the last push; the base ref is deleted, so whatever only
 * it reached is a leftover. `GIT_WORKER_BENCH_PROFILES` picks the bucket
 * profiles as in `pack-bench.test.ts`.
 */
import { appendFileSync, createReadStream, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ZERO_OID, encodePktLine } from "@infrawrench/git-core";
import { type RepositoryBackend, newServeStats, serve } from "@infrawrench/git-protocol";
import { describe, expect, it } from "vitest";
import { Repository } from "../src/repo/do/repository";
import { type NodeStorage, nodeStorage } from "./support/node-platform";
import { type BucketProfile, INSTANT, SlowBucket } from "./support/slow-bucket";

const dir = process.env.GIT_WORKER_CLONE_BENCH ?? "";
const MIB = 1024 * 1024;
const PROFILES: Record<string, BucketProfile> = {
  instant: INSTANT,
  issue: { firstByteMs: 55, bytesPerSecond: 60 * MIB },
};

interface Stored {
  readonly bucket: SlowBucket;
  readonly storage: NodeStorage;
}

async function build(): Promise<{ stored: Stored; wants: string[] }> {
  const bucket = new SlowBucket();
  const storage = nodeStorage();
  const repository = new Repository({ bucket, storage, events: null });
  repository.open("repo-1");
  const packs = readdirSync(dir)
    .filter((file) => /^\d.*\.pack$/.test(file))
    .sort();
  const base = readFileSync(join(dir, "base.txt"), "utf8").trim();
  const refs = readFileSync(join(dir, "refs.txt"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [oid, name] = line.split(" ");
      return { oid: oid!, name: name! };
    });
  for (const [index, file] of packs.entries()) {
    const stream = Readable.toWeb(createReadStream(join(dir, file), { highWaterMark: 1 << 20 }));
    const staged = await repository.ingest(stream as unknown as ReadableStream<Uint8Array>);
    const last = index === packs.length - 1;
    const updates =
      packs.length === 1
        ? refs.map((ref) => ({ name: ref.name, oldOid: ZERO_OID, newOid: ref.oid }))
        : index === 0
          ? [{ name: "refs/heads/bench-base", oldOid: ZERO_OID, newOid: base }]
          : last
            ? [
                { name: "refs/heads/bench-base", oldOid: base, newOid: ZERO_OID },
                ...refs.map((ref) => ({ name: ref.name, oldOid: ZERO_OID, newOid: ref.oid })),
              ]
            : [];
    const results = await repository.updateRefs(updates, { atomic: true, pack: staged });
    for (const result of results) expect(result.error).toBeNull();
  }
  await repository.maintain();
  return { stored: { bucket, storage }, wants: [...new Set(refs.map((ref) => ref.oid))] };
}

function wake(stored: Stored): Repository {
  const repository = new Repository({
    bucket: stored.bucket,
    storage: stored.storage,
    events: null,
  });
  repository.open("repo-1");
  return repository;
}

/** The backend, without the stored packs sent whole when `GIT_WORKER_BENCH_GENERIC` is set. */
function generic(repository: Repository): RepositoryBackend {
  const { packEverything, ...rest } = repository.backend();
  return process.env.GIT_WORKER_BENCH_GENERIC || !packEverything
    ? rest
    : { ...rest, packEverything };
}

async function clone(
  stored: Stored,
  profile: BucketProfile,
  wants: readonly string[],
  repository = wake(stored),
): Promise<string> {
  const { bucket } = stored;
  bucket.profile = profile;
  bucket.resetRead();
  const stats = newServeStats();
  const request = [
    encodePktLine("command=fetch\n"),
    encodePktLine("object-format=sha1\n"),
    new TextEncoder().encode("0001"),
    encodePktLine("thin-pack\n"),
    encodePktLine("ofs-delta\n"),
    ...wants.map((oid) => encodePktLine(`want ${oid}\n`)),
    encodePktLine("done\n"),
    new TextEncoder().encode("0000"),
  ];
  const started = performance.now();
  const output = serve({
    backend: generic(repository),
    request: { service: "git-upload-pack", version: 2, statelessRpc: true, advertiseOnly: false },
    input: request,
    stats,
  });
  let sent = 0;
  let first = 0;
  let firstGets = 0;
  const reader = output.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sent += value.length;
    if (first === 0 && value.length > 9 && value[4] === 1 && value[5] === 0x50) {
      first = performance.now();
      firstGets = bucket.read.gets;
    }
  }
  const ended = performance.now();
  bucket.profile = INSTANT;
  return [
    `chosen ${((first - started) / 1000).toFixed(2)} s (${firstGets} reads)`,
    `pack ${((ended - first) / 1000).toFixed(2)} s (${bucket.read.gets - firstGets} reads)`,
    `${(bucket.read.bytes / MIB).toFixed(1)} MiB read`,
    `${(sent / MIB).toFixed(1)} MiB sent`,
    `${stats.objectsSent} objects (${stats.packSource})`,
  ].join(", ");
}

describe.skipIf(dir === "")("a full clone of a repository holding leftovers", () => {
  it("measures it", { timeout: 1_800_000 }, async () => {
    const { stored, wants } = await build();
    const lines: string[] = [];
    for (const name of (process.env.GIT_WORKER_BENCH_PROFILES ?? "issue").split(",")) {
      const profile = PROFILES[name]!;
      const first = wake(stored);
      lines.push(`${name}, cold: ${await clone(stored, profile, wants, first)}`);
      // The history a clone found unrecorded is recorded in the background.
      stored.bucket.profile = profile;
      stored.bucket.resetRead();
      const started = performance.now();
      await first.warmed();
      expect(await first.recordPending({ force: true })).toBe(true);
      stored.bucket.profile = INSTANT;
      lines.push(
        `${name}, recording the history afterwards: ${((performance.now() - started) / 1000).toFixed(2)} s, ${stored.bucket.read.gets} reads`,
      );
      if (process.env.GIT_WORKER_BENCH_SEPARATE) {
        stored.bucket.profile = profile;
        stored.bucket.resetRead();
        const at = performance.now();
        const separated = await first.separateLeftovers({ force: true });
        stored.bucket.profile = INSTANT;
        lines.push(
          `${name}, leftovers separated (${separated}): ${((performance.now() - at) / 1000).toFixed(2)} s, ${stored.bucket.read.gets} reads`,
        );
      }
      // A second object that has just woken: what the first left written down is all it has.
      lines.push(`${name}, cold again: ${await clone(stored, profile, wants)}`);
      const warm = wake(stored);
      await clone(stored, INSTANT, wants, warm);
      lines.push(`${name}, again: ${await clone(stored, profile, wants, warm)}`);
    }
    const out = process.env.GIT_WORKER_BENCH_OUT;
    if (out) appendFileSync(out, `${lines.join("\n")}\n`);
    else console.log(lines.join("\n"));
  });
});
