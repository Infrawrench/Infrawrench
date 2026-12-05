/**
 * What a linked GitHub repository's commits go through on the way in
 * (`Repository.takeFetched`, `applyFetched`): the checks a push here gets.
 * The pack is made by the real `git pack-objects`, as GitHub would send it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ZERO_OID } from "@infrawrench/git-core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  commitFile,
  git,
  gitOut,
  hasGit,
  initRepo,
  run,
  tempDir,
} from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const ATTRIBUTES = "*.yaml filter=iwsecret diff=iwsecret merge=iwsecret\n";

describe.skipIf(!hasGit)("taking a linked GitHub repository's commits", () => {
  let repo: NodeRepo;
  let work: string;
  let base: string;

  const main = (): string | undefined =>
    repo.repository.listRefs().find((ref) => ref.name === "refs/heads/main")?.oid;

  /** What `want` reaches and `have` does not, as one pack. */
  const packOf = async (want: string, have: string | null): Promise<ReadableStream<Uint8Array>> => {
    const file = join(tempDir("github-apply-pack"), "fetched.pack");
    const revs = have === null ? want : `${want}\\n^${have}`;
    await run("sh", ["-c", `printf '${revs}\\n' | git pack-objects --stdout --revs > '${file}'`], {
      cwd: work,
    });
    return new Blob([readFileSync(file)]).stream();
  };

  beforeEach(async () => {
    repo = await startNodeRepo("repo-1");
    await repo.repository.init({ defaultBranch: "main" });
    work = await initRepo("github-apply");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(work, ".gitattributes", ATTRIBUTES, "mark secrets");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    base = (await gitOut(["rev-parse", "HEAD"], { cwd: work })).trim();
    expect(main()).toBe(base);
    repo.events.length = 0;
  });
  afterEach(async () => {
    await repo.close();
  });
  afterAll(() => cleanupTempDirs());

  it("moves a branch as a push would, and announces it", async () => {
    await commitFile(work, "README.md", "hello\n", "from GitHub");
    const commit = (await gitOut(["rev-parse", "HEAD"], { cwd: work })).trim();
    const taken = await repo.repository.takeFetched(await packOf(commit, base));
    expect(taken.objects).toBeGreaterThan(0);
    // Stored, but no ref moved yet.
    expect(main()).toBe(base);

    const results = await repo.repository.applyFetched([
      { name: "refs/heads/main", oldOid: base, newOid: commit },
      { name: "refs/tags/v1", oldOid: ZERO_OID, newOid: commit },
    ]);
    expect(results).toEqual([
      { name: "refs/heads/main", error: null },
      { name: "refs/tags/v1", error: null },
    ]);
    expect(main()).toBe(commit);
    expect(repo.events).toHaveLength(1);
    expect(repo.events[0]).toMatchObject({ type: "push", actor: null });
    expect(repo.events[0]!.updates.map((update) => update.name).sort()).toEqual([
      "refs/heads/main",
      "refs/tags/v1",
    ]);
    // Recorded as a push's commits are, so a full clone chooses from records.
    await repo.repository.warmed();
    const recorded = repo.storage.sql
      .exec("SELECT oid FROM commit_adds")
      .toArray()
      .map((row) => row.oid);
    expect(recorded).toContain(commit);
  });

  it("refuses a plaintext secret file and moves nothing", async () => {
    await commitFile(work, "config/prod.yaml", "password: not-a-real-one\n", "plaintext");
    const commit = (await gitOut(["rev-parse", "HEAD"], { cwd: work })).trim();
    await repo.repository.takeFetched(await packOf(commit, base));
    const [result] = await repo.repository.applyFetched([
      { name: "refs/heads/main", oldOid: base, newOid: commit },
    ]);
    expect(result!.error).toContain(
      "config/prod.yaml is a secret file but was pushed in plaintext",
    );
    expect(main()).toBe(base);
    expect(repo.events).toEqual([]);
  });

  it("refuses anything but a branch or a tag, and a branch that moved since the plan", async () => {
    await commitFile(work, "a.txt", "a\n", "a");
    const commit = (await gitOut(["rev-parse", "HEAD"], { cwd: work })).trim();
    await repo.repository.takeFetched(await packOf(commit, base));
    const results = await repo.repository.applyFetched([
      { name: "refs/infrawrench/versions/x", oldOid: ZERO_OID, newOid: commit },
      { name: "refs/pull/1/head", oldOid: ZERO_OID, newOid: commit },
      { name: "refs/heads/main", oldOid: commit, newOid: base },
    ]);
    expect(results[0]!.error).toBe("only branches and tags are taken from GitHub");
    expect(results[1]!.error).toBe("only branches and tags are taken from GitHub");
    expect(results[2]!.error).toBe("stale info");
    expect(repo.repository.listRefs().map((ref) => ref.name)).toEqual(["refs/heads/main"]);
    expect(main()).toBe(base);
  });

  it("fails a pack that is not one, and keeps nothing of it", async () => {
    const garbage = new Blob([new TextEncoder().encode("PACK but not really")]).stream();
    await expect(repo.repository.takeFetched(garbage)).rejects.toThrow();
    expect(main()).toBe(base);
  });
});
