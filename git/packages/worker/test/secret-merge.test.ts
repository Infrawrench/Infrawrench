/**
 * Server-side merges of secret files (`src/repo/do/secret-merge.ts` through
 * git-ops' `secretMerger`), with the real `git` building the history and
 * the storage code on the Node stand-ins.
 */
import { cleanSecretFile, importSecretKey } from "@infrawrench/client-core/git-secret-files";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import type { RepoReader } from "../src/repo/reader";
import { cleanupTempDirs, commitFile, git, gitOut, hasGit, initRepo } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MERGER = { name: "Mo Merger", email: "mo@example.com" };

describe.skipIf(!hasGit)("server-side merges of secret files", () => {
  let repo: NodeRepo;
  let reader: RepoReader;
  let key: CryptoKey;
  let work: string;

  beforeEach(async () => {
    repo = await startNodeRepo("repo-1");
    await repo.repository.init({ defaultBranch: "main" });
    reader = localRepoReader(repo.repository, new ReaderState(), {
      id: "repo-1",
      owner: "o",
      name: "r",
    });
    key = await importSecretKey(await reader.secretKey());
    work = await initRepo("secret-merge");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(
      work,
      ".gitattributes",
      "*.yaml filter=iwsecret\nkey.txt filter=iwsecret\n",
      "marks",
    );
  });
  afterEach(async () => {
    await repo.close();
  });
  afterAll(() => cleanupTempDirs());

  /** Cleans and uploads, as the filter and the pre-push hook do. */
  const blob = async (path: string, text: string): Promise<Uint8Array> => {
    const cleaned = await cleanSecretFile(key, path, encoder.encode(text));
    await reader.putSecrets({ objects: cleaned.objects, createdBy: null });
    return cleaned.blob;
  };

  /** main, a branch `ours` and a branch `theirs` off it, each changing `path`. */
  const fork = async (
    path: string,
    base: string,
    ours: string,
    theirs: string,
  ): Promise<string> => {
    await commitFile(work, path, await blob(path, base), "base");
    await git(["checkout", "-q", "-b", "theirs"], { cwd: work });
    await commitFile(work, path, await blob(path, theirs), "theirs");
    await git(["checkout", "-q", "main"], { cwd: work });
    await commitFile(work, path, await blob(path, ours), "ours");
    await git(["push", "-q", "-f", "origin", "main", "theirs"], { cwd: work });
    return gitOut(["rev-parse", "theirs"], { cwd: work });
  };

  const fileAt = async (ref: string, path: string): Promise<string> => {
    const [file] = await reader.revealSecrets({ commit: ref, paths: [path] });
    return decoder.decode(file!.content!);
  };

  it("merges keys changed on different sides of a skeleton without reading a value", async () => {
    const head = await fork(
      "config.yaml",
      "a: one\nb: two\nc: three\n",
      "a: ONE\nb: two\nc: three\n",
      "a: one\nb: two\nc: THREE\n",
    );
    const reads: string[][] = [];
    const get = repo.repository.secrets.get.bind(repo.repository.secrets);
    repo.repository.secrets.get = async (ids) => {
      reads.push([...ids]);
      return get(ids);
    };
    const mergeability = await reader.mergeability({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head,
    });
    expect(mergeability.conflictFiles).toEqual([]);
    const merged = await reader.merge({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head,
      method: "merge",
      title: "Merge",
      message: "",
      committer: MERGER,
      actor: null,
    });
    expect(merged).toMatchObject({ merged: true });
    expect(reads).toEqual([]);
    repo.repository.secrets.get = get;
    expect(await fileAt("main", "config.yaml")).toBe("a: ONE\nb: two\nc: THREE\n");
  });

  it("merges two changes to one value's lines, and to a whole file, through the plaintext", async () => {
    const head = await fork(
      "key.txt",
      "line 1\nline 2\nline 3\nline 4\n",
      "LINE 1\nline 2\nline 3\nline 4\n",
      "line 1\nline 2\nline 3\nLINE 4\n",
    );
    for (const method of ["squash", "rebase"] as const) {
      const outcome = await reader.mergeability({
        baseRef: "main",
        headRepositoryId: "repo-1",
        headOid: head,
      });
      expect(outcome.conflictFiles, method).toEqual([]);
    }
    const merged = await reader.merge({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head,
      method: "squash",
      title: "Squash",
      message: "",
      committer: MERGER,
      actor: null,
    });
    expect(merged).toMatchObject({ merged: true });
    expect(await fileAt("main", "key.txt")).toBe("LINE 1\nline 2\nline 3\nLINE 4\n");
    // What main holds is a pointer, and the store has what it names, kept.
    const [version] = await reader.secretVersions({ commit: "main", paths: ["key.txt"] });
    expect(version).toMatchObject({ mode: "file", missing: [], purged: [] });
    const reached = repo.storage.sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM secret_objects WHERE id = ? AND reached_at IS NOT NULL",
        version!.ids[0]!,
      )
      .toArray()[0]!.n;
    expect(reached).toBe(1);

    // A multi-line value changed on both sides.
    await git(["fetch", "-q", "origin"], { cwd: work });
    await git(["reset", "-q", "--hard", "origin/main"], { cwd: work });
    await git(["branch", "-q", "-D", "theirs"], { cwd: work });
    const head2 = await fork(
      "notes.yaml",
      "note: |\n  a\n  b\n  c\n  d\n",
      "note: |\n  A\n  b\n  c\n  d\n",
      "note: |\n  a\n  b\n  c\n  D\n",
    );
    const merged2 = await reader.merge({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head2,
      method: "merge",
      title: "Merge",
      message: "",
      committer: MERGER,
      actor: null,
    });
    expect(merged2).toMatchObject({ merged: true });
    expect(await fileAt("main", "notes.yaml")).toBe("note: |\n  A\n  b\n  c\n  D\n");
  });

  it("calls a real conflict in a secret file a secret conflict, naming only its path", async () => {
    const head = await fork("key.txt", "value one\n", "value OURS\n", "value THEIRS\n");
    const mergeability = await reader.mergeability({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head,
    });
    expect(mergeability.conflictFiles).toEqual(["key.txt"]);
    const merged = await reader.merge({
      baseRef: "main",
      headRepositoryId: "repo-1",
      headOid: head,
      method: "merge",
      title: "Merge",
      message: "",
      committer: MERGER,
      actor: null,
    });
    expect(merged).toEqual({ merged: false, reason: "conflicts", conflictFiles: ["key.txt"] });
    expect(JSON.stringify(merged)).not.toContain("OURS");
    // main did not move and still holds a pointer.
    const [file] = await reader.revealSecrets({ commit: "main", paths: ["key.txt"] });
    expect(decoder.decode(file!.content!)).toBe("value OURS\n");
  });
});
