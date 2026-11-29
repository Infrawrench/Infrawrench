/**
 * The push check for secret files (`src/repo/do/secret-push.ts`) with the
 * real `git` pushing to the storage code on the Node stand-ins.
 */
import { cleanSecretFile, importSecretKey } from "@infrawrench/client-core/git-secret-files";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import type { RepoReader } from "../src/repo/reader";
import { cleanupTempDirs, commitFile, git, gitOut, hasGit, initRepo } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const encoder = new TextEncoder();
const ATTRIBUTES =
  "*.yaml filter=iwsecret diff=iwsecret merge=iwsecret\nsecret.txt filter=iwsecret\n";

const readerOf = (repo: NodeRepo, id: string): RepoReader =>
  localRepoReader(repo.repository, new ReaderState(), { id, owner: "o", name: id });

async function push(work: string): Promise<{ ok: boolean; stderr: string }> {
  const result = await git(["push", "-q", "origin", "main"], { cwd: work, allowFailure: true });
  return { ok: result.status === 0, stderr: result.stderr };
}

describe.skipIf(!hasGit)("the push check for secret files", () => {
  let repo: NodeRepo;
  let reader: RepoReader;
  let key: CryptoKey;
  let work: string;

  beforeEach(async () => {
    repo = await startNodeRepo("repo-1");
    await repo.repository.init({ defaultBranch: "main" });
    reader = readerOf(repo, "repo-1");
    key = await importSecretKey(await reader.secretKey());
    work = await initRepo("secret-push");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(work, ".gitattributes", ATTRIBUTES, "mark secrets");
    expect((await push(work)).ok).toBe(true);
  });
  afterEach(async () => {
    await repo.close();
  });
  afterAll(() => cleanupTempDirs());

  const cleaned = async (path: string, text: string, store = true) => {
    const result = await cleanSecretFile(key, path, encoder.encode(text));
    if (store) await reader.putSecrets({ objects: result.objects, createdBy: null });
    return result;
  };

  it("refuses plaintext at a marked path, with how to fix it", async () => {
    await commitFile(work, "config/prod.yaml", "password: hunter2-plaintext\n", "oops");
    const result = await push(work);
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain(
      "config/prod.yaml is a secret file but was pushed in plaintext; run infrawrench git secret install",
    );
    expect(repo.repository.listRefs().find((ref) => ref.name === "refs/heads/main")?.oid).not.toBe(
      await gitOut(["rev-parse", "HEAD"], { cwd: work }),
    );
  });

  it("refuses plaintext an earlier commit of the push carried, even when a later one fixed it", async () => {
    await commitFile(work, "secret.txt", "plaintext\n", "oops");
    const pointer = await cleaned("secret.txt", "plaintext\n");
    await commitFile(work, "secret.txt", pointer.blob, "fixed");
    expect((await push(work)).stderr).toContain(
      "secret.txt is a secret file but was pushed in plaintext",
    );
  });

  it("takes pointers and skeletons whose ids the store holds, and keeps them", async () => {
    const yaml = await cleaned("config/prod.yaml", "db:\n  password: s3cret\n  port: 5432\n");
    const file = await cleaned("secret.txt", "whole file\n");
    await commitFile(work, "config/prod.yaml", yaml.blob, "yaml");
    await commitFile(work, "secret.txt", file.blob, "file");
    expect((await push(work)).ok).toBe(true);
    const ids = [...yaml.objects, ...file.objects].map((o) => o.id);
    const reached = repo.storage.sql
      .exec<{ id: string }>("SELECT id FROM secret_objects WHERE reached_at IS NOT NULL")
      .toArray()
      .map((row) => row.id);
    expect(reached.sort()).toEqual([...ids].sort());
  });

  it("refuses a skeleton with one value left in plaintext", async () => {
    const yaml = await cleaned("a.yaml", "a: 1\n");
    await commitFile(work, "a.yaml", `${new TextDecoder().decode(yaml.blob)}b: visible\n`, "half");
    expect((await push(work)).stderr).toContain(
      "a.yaml is a secret file but was pushed in plaintext",
    );
  });

  it("refuses ids the store does not hold, has purged, or that belong to another repository", async () => {
    const unknown = await cleaned("secret.txt", "never uploaded\n", false);
    await commitFile(work, "secret.txt", unknown.blob, "unknown");
    const refusal =
      "secret.txt refers to a secret version this repository does not have; push with the filter installed so it is uploaded first";
    expect((await push(work)).stderr).toContain(refusal);

    // Another repository's id, uploaded there: unknown here.
    const other = await startNodeRepo("repo-2", { bucket: repo.bucket });
    try {
      await other.repository.init({ defaultBranch: "main" });
      const otherReader = readerOf(other, "repo-2");
      const otherKey = await importSecretKey(await otherReader.secretKey());
      const foreign = await cleanSecretFile(otherKey, "secret.txt", encoder.encode("theirs\n"));
      await otherReader.putSecrets({ objects: foreign.objects, createdBy: null });
      await git(["reset", "-q", "--hard", "HEAD~1"], { cwd: work });
      await commitFile(work, "secret.txt", foreign.blob, "foreign");
      expect((await push(work)).stderr).toContain(refusal);
    } finally {
      await other.close();
    }

    // Purged.
    await git(["reset", "-q", "--hard", "HEAD~1"], { cwd: work });
    const purged = await cleaned("secret.txt", "purged later\n");
    await repo.repository.secrets.purge(purged.objects.map((o) => o.id));
    await commitFile(work, "secret.txt", purged.blob, "purged");
    expect((await push(work)).stderr).toContain(refusal);
  });

  it("allows a pointer at a path nobody marked, and plaintext where a deeper file unmarks it", async () => {
    const pointer = await cleaned("notes/pointer.txt", "x\n", false);
    await commitFile(work, "notes/pointer.txt", pointer.blob, "pointer");
    await commitFile(work, "plain/.gitattributes", "*.yaml -filter\n", "unmark");
    await commitFile(work, "plain/ok.yaml", "public: true\n", "public yaml");
    expect((await push(work)).ok).toBe(true);
  });

  it("refuses an agent's push that copies a secret value into a file that is not secret", async () => {
    const yaml = await cleaned("config/prod.yaml", "db:\n  password: hunter2-in-a-secret\n");
    await commitFile(work, "config/prod.yaml", yaml.blob, "yaml");
    expect((await push(work)).ok).toBe(true);
    repo.policy = { rules: [], userId: null, admin: false, onlyRef: "refs/heads/main" } as never;
    await commitFile(work, "notes.md", "the password is hunter2-in-a-secret\n", "oops");
    const refused = await push(work);
    expect(refused.ok).toBe(false);
    expect(refused.stderr).toContain(
      "notes.md contains a value from one of this repository's secret files; an agent may not copy secret values into a file that is not secret",
    );
    expect(refused.stderr).not.toContain("hunter2-in-a-secret");
    // Anyone else's push is not held to this.
    repo.policy = null;
    expect((await push(work)).ok).toBe(true);
  });

  it("checks a long push at its tip, within the push's time", async () => {
    // Over the per-commit bound: the tip is checked against the old tips.
    for (let i = 0; i < 30; i++) await commitFile(work, `f${i}.txt`, `${i}\n`, `c${i}`);
    const plain = await gitOut(["rev-parse", "HEAD"], { cwd: work });
    expect(plain).toMatch(/^[0-9a-f]{40}$/);
    const started = Date.now();
    const result = await git(["push", "-q", "origin", "main"], { cwd: work, allowFailure: true });
    expect(result.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
