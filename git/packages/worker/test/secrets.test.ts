/**
 * The secret file store in a repository's storage (`src/repo/do/secrets.ts`)
 * and the reader methods over it, on the Node stand-ins, with the real `git`
 * pushing the pointers and skeletons the store answers for.
 */
import { cleanSecretFile, importSecretKey } from "@infrawrench/client-core/git-secret-files";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import type { RepoReader } from "../src/repo/reader";
import { SECRET_STORE_LIMITS, secretObjectKey } from "../src/repo/do/secrets";
import { cleanupTempDirs, commitFile, git, hasGit, initRepo } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CANARY = "s3cret-CANARY-value";

const readerOf = (repo: NodeRepo): RepoReader =>
  localRepoReader(repo.repository, new ReaderState(), { id: "repo-1", owner: "o", name: "r" });

describe("the secret store", () => {
  let repo: NodeRepo;
  let now = 1_800_000_000_000;

  beforeEach(async () => {
    now = 1_800_000_000_000;
    repo = await startNodeRepo("repo-1", { now: () => now });
    await repo.repository.init({ defaultBranch: "main" });
  });
  afterEach(async () => {
    await repo.close();
  });
  afterAll(() => cleanupTempDirs());

  it("keeps one key, sealed, and checks every id against it", async () => {
    const reader = readerOf(repo);
    const raw = await reader.secretKey();
    expect(raw).toHaveLength(32);
    expect(await reader.secretKey()).toEqual(raw);
    const sealed = repo.storage.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'secret_key'")
      .toArray()[0]!.value;
    expect(sealed).not.toContain(Buffer.from(raw).toString("base64"));

    const key = await importSecretKey(raw);
    const file = await cleanSecretFile(key, "a.txt", encoder.encode(CANARY));
    const value = await cleanSecretFile(key, "a.yaml", encoder.encode(`a: ${CANARY}\n`));
    const result = await reader.putSecrets({
      objects: [...file.objects, ...value.objects],
      createdBy: "user-1",
    });
    expect(result.refused).toEqual([]);
    expect(result.stored).toHaveLength(2);

    // An id computed under another key, or for other content, is refused.
    const other = await importSecretKey(new Uint8Array(32).fill(9));
    const foreign = await cleanSecretFile(other, "b.txt", encoder.encode("x"));
    const forged = { ...file.objects[0]!, content: encoder.encode("not what the id says") };
    const noPointer = { ...value.objects[0]!, pointer: "/b" };
    const refused = await reader.putSecrets({
      objects: [...foreign.objects, forged, noPointer],
      createdBy: null,
    });
    expect(refused.stored).toEqual([]);
    // A known id with other content is refused as firmly as an unknown one.
    expect(refused.refused.map((r) => r.reason)).toEqual([
      "id_mismatch",
      "id_mismatch",
      "id_mismatch",
    ]);

    const got = await reader.getSecrets([file.objects[0]!.id, "f".repeat(64)]);
    expect(got[0]).toMatchObject({ state: "stored", kind: "file" });
    expect(decoder.decode((got[0] as { content: Uint8Array }).content)).toBe(CANARY);
    expect(got[1]).toEqual({ id: "f".repeat(64), state: "missing" });

    // Nothing in the table is the plaintext.
    const rows = repo.storage.sql.exec("SELECT * FROM secret_objects").toArray();
    expect(JSON.stringify(rows)).not.toContain(CANARY);
  });

  it("puts large files in R2, sealed, and purges for good", async () => {
    const reader = readerOf(repo);
    const key = await importSecretKey(await reader.secretKey());
    const big = encoder.encode(`${CANARY}${"x".repeat(SECRET_STORE_LIMITS.inlineBytes)}`);
    const cleaned = await cleanSecretFile(key, "big.bin", big);
    const id = cleaned.objects[0]!.id;
    await reader.putSecrets({ objects: cleaned.objects, createdBy: null });
    const stored = await repo.bucket.get(secretObjectKey("repo-1", id));
    expect(stored).not.toBeNull();
    expect(decoder.decode(await stored!.arrayBuffer())).not.toContain(CANARY);
    expect((await reader.getSecrets([id]))[0]).toMatchObject({ state: "stored" });

    // Purge a version through its path at a commit.
    const work = await initRepo("secret-purge");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(work, "big.bin", cleaned.blob, "add");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    const purged = await reader.purgeSecrets({ commit: "main", path: "big.bin" });
    expect(purged).toEqual({ purged: [id], mode: "file" });
    expect(await repo.bucket.get(secretObjectKey("repo-1", id))).toBeNull();
    expect(await reader.hasSecrets([id])).toEqual({ [id]: "purged" });
    expect(
      (await reader.putSecrets({ objects: cleaned.objects, createdBy: null })).refused,
    ).toEqual([{ id, reason: "purged" }]);
    const [file] = await reader.revealSecrets({ commit: "main", paths: ["big.bin"] });
    expect(file).toMatchObject({ mode: "file", purged: [id], content: null });
  });

  it.skipIf(!hasGit)("reveals a commit's secret files, whole and structured", async () => {
    const reader = readerOf(repo);
    const key = await importSecretKey(await reader.secretKey());
    const yaml = `db:\n  password: ${CANARY}\n  port: 5432\n`;
    const structured = await cleanSecretFile(key, "config/prod.yaml", encoder.encode(yaml));
    const whole = await cleanSecretFile(key, "id_rsa", encoder.encode(`${CANARY}\n`));
    await reader.putSecrets({
      objects: [...structured.objects, ...whole.objects],
      createdBy: null,
    });
    const work = await initRepo("secret-reveal");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(work, "config/prod.yaml", structured.blob, "yaml");
    await commitFile(work, "id_rsa", whole.blob, "key");
    await commitFile(work, "README.md", `not ${CANARY.slice(0, 3)}\n`, "readme");
    await git(["push", "-q", "origin", "main"], { cwd: work });

    const files = await reader.revealSecrets({
      commit: "main",
      paths: ["config/prod.yaml", "id_rsa", "README.md", "missing"],
    });
    expect(files.map((f) => [f.path, f.mode])).toEqual([
      ["config/prod.yaml", "structured"],
      ["id_rsa", "file"],
      ["README.md", null],
      ["missing", null],
    ]);
    expect(decoder.decode(files[0]!.content!)).toBe(yaml);
    expect(decoder.decode(files[1]!.content!)).toBe(`${CANARY}\n`);
    expect(files[2]!.content).toBeNull();

    // The versions answer says what is there and holds no plaintext.
    const versions = await reader.secretVersions({ commit: "main", paths: ["config/prod.yaml"] });
    expect(JSON.stringify(versions)).not.toContain(CANARY);
    expect(versions[0]).toMatchObject({ mode: "structured", purged: [], missing: [] });

    // The write-without-read route cleans on the server and keeps existing tokens.
    const edited = `${decoder.decode(structured.blob)}  user: admin-${CANARY}\n`;
    const cleaned = await reader.cleanSecret({
      path: "config/prod.yaml",
      content: encoder.encode(edited),
      whole: false,
      createdBy: "writer",
    });
    expect(cleaned.mode).toBe("structured");
    expect(decoder.decode(cleaned.blob)).not.toContain(CANARY);
    expect(cleaned.stored.stored).toHaveLength(1);
  });

  it("deletes uploads no ref reached after a week, and keeps those one did", async () => {
    const reader = readerOf(repo);
    const key = await importSecretKey(await reader.secretKey());
    const a = await cleanSecretFile(key, "a", encoder.encode("a"));
    const b = await cleanSecretFile(key, "b", encoder.encode("b"));
    await reader.putSecrets({ objects: [...a.objects, ...b.objects], createdBy: null });
    repo.repository.secrets.markReached([b.objects[0]!.id]);
    now += SECRET_STORE_LIMITS.unreachedGraceMs - 1000;
    await repo.repository.maintain();
    expect(Object.values(await reader.hasSecrets([a.objects[0]!.id]))).toEqual(["stored"]);
    now += 2000;
    await repo.repository.maintain();
    expect(await reader.hasSecrets([a.objects[0]!.id, b.objects[0]!.id])).toEqual({
      [a.objects[0]!.id]: "missing",
      [b.objects[0]!.id]: "stored",
    });
  });

  it("goes with the repository, and a fork starts with none", async () => {
    const reader = readerOf(repo);
    const raw = await reader.secretKey();
    const key = await importSecretKey(raw);
    const big = await cleanSecretFile(
      key,
      "big",
      new Uint8Array(SECRET_STORE_LIMITS.inlineBytes + 1),
    );
    const small = await cleanSecretFile(key, "small", encoder.encode("s"));
    await reader.putSecrets({ objects: [...big.objects, ...small.objects], createdBy: null });
    const ids = [big.objects[0]!.id, small.objects[0]!.id];

    const fork = await startNodeRepo("repo-2", { bucket: repo.bucket });
    try {
      await fork.repository.importFork(repo.repository.forkManifest());
      const forkReader = localRepoReader(fork.repository, new ReaderState(), {
        id: "repo-2",
        owner: "o",
        name: "f",
      });
      expect(await forkReader.hasSecrets(ids)).toEqual({
        [ids[0]!]: "missing",
        [ids[1]!]: "missing",
      });
      expect(fork.repository.secrets.count()).toBe(0);
      // Its key is its own, so an id from the parent cannot be uploaded there either.
      expect(await forkReader.secretKey()).not.toEqual(raw);
      expect(
        (await forkReader.putSecrets({ objects: small.objects, createdBy: null })).refused,
      ).toEqual([{ id: ids[1], reason: "id_mismatch" }]);
    } finally {
      await fork.close();
    }

    await reader.destroy();
    expect((await repo.bucket.list({ prefix: "repos/repo-1/" })).objects).toEqual([]);
    repo.repository.open("repo-1");
    expect(repo.repository.secrets.count()).toBe(0);
    expect(await readerOf(repo).secretKey()).not.toEqual(raw);
  });
});
