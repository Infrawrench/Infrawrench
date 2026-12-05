/**
 * The code half of a linked GitHub repository's run, end to end with the
 * real `git`: a forge `Repository` on the Node stand-ins is "here", a bare
 * repository behind `git http-backend` is "GitHub", and `syncCode` fetches
 * from one, plans, applies here and pushes there. One work tree has both as
 * remotes (`origin` is here, `github` is the bare repository's path), so a
 * test moves either side the way a person would.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HttpBackend, startHttpBackend } from "../../protocol/test/http-backend";
import {
  type CodeSource,
  type CodeSyncInput,
  type CodeSyncOutcome,
  syncCode,
} from "../src/github/code";
import { basicAuthorization } from "../src/mirror/address";
import type { Repository } from "../src/repo/do/repository";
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

const hasBackend = hasGit && spawnSync("git", ["http-backend"], { input: "" }).error === undefined;
const describeGit = describe.skipIf(!hasBackend);

const USER = "x-access-token";
const CREDENTIAL = "github-sync-test-credential-not-a-real-one";

/** The repository as the run reaches it: its Durable Object in production. */
const sourceOf = (repository: Repository): CodeSource => ({
  listRefs: async () => ({ refs: repository.listRefs(), head: repository.head() }),
  hasObjects: (oids) => Promise.all(oids.map((oid) => repository.hasObject(oid))),
  githubPlan: (options) => repository.githubPlan(options),
  takeFetched: (pack) => repository.takeFetched(pack),
  applyFetched: (updates) => repository.applyFetched(updates),
  mirrorPlan: (options) => repository.mirrorPlan(options),
  mirrorPack: (wants, haves, options) => repository.mirrorPack(wants, haves, options),
});

describeGit("a linked GitHub repository's branches and tags, both ways", () => {
  let repo: NodeRepo;
  let work: string;
  let backend: HttpBackend;
  let bare: string;
  /** What both sides last agreed on, carried from run to run as the link's row would. */
  let synced: Record<string, string>;

  const run = async (extra: Partial<CodeSyncInput> = {}): Promise<CodeSyncOutcome> => {
    const outcome = await syncCode(sourceOf(repo.repository), {
      remote: {
        url: `${backend.origin}/github.git`,
        authorization: basicAuthorization(USER, CREDENTIAL),
        fetch: (url, init) => fetch(url, init),
      },
      synced,
      exclude: [],
      mayPull: () => true,
      deadline: Date.now() + 120_000,
      now: Date.now,
      stillMine: async () => true,
      ...extra,
    });
    if (outcome.synced !== null) synced = outcome.synced;
    return outcome;
  };

  const refsOf = async (cwd: string): Promise<Record<string, string>> =>
    Object.fromEntries(
      (await gitOut(["for-each-ref", "--format=%(refname) %(objectname)"], { cwd }))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );
  const githubRefs = (): Promise<Record<string, string>> => refsOf(bare);
  const forgeRefs = (): Record<string, string> =>
    Object.fromEntries(
      repo.repository
        .listRefs()
        .filter((ref) => /^refs\/(heads|tags)\//.test(ref.name))
        .map((ref) => [ref.name, ref.oid]),
    );
  const pushes = (): number =>
    backend.requests.filter(
      (request) => request.method === "POST" && request.url.endsWith("/git-receive-pack"),
    ).length;
  const fetches = (): number =>
    backend.requests.filter(
      (request) => request.method === "POST" && request.url.endsWith("/git-upload-pack"),
    ).length;
  const rev = (name: string): Promise<string> => gitOut(["rev-parse", name], { cwd: work });
  /** Both sides equal, as the base of the tests that start from agreement. */
  const agree = async (): Promise<void> => {
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "ok", conflicts: [] });
    expect(await githubRefs()).toEqual(forgeRefs());
    expect(synced).toEqual(forgeRefs());
  };

  beforeEach(async () => {
    resetClock();
    synced = {};
    repo = await startNodeRepo();
    const root = tempDir("github-sync");
    bare = join(root, "github.git");
    await git(["init", "-q", "--bare", "-b", "main", bare]);
    backend = await startHttpBackend({ root, username: USER, password: CREDENTIAL });
    work = await initRepo("github-sync-work");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await git(["remote", "add", "github", bare], { cwd: work });
  });
  afterEach(async () => {
    expect(repo.errors).toEqual([]);
    await backend.close();
    await repo.close();
  });

  /** Three commits on main, a branch and an annotated and a lightweight tag. */
  const history = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      await commitFile(work, `src/file-${i}.txt`, `line ${i}\n`.repeat(50), `c${i}`);
    }
    await git(["branch", "topic", "HEAD~1"], { cwd: work });
    await git(["tag", "-a", "-m", "first release", "v1", "HEAD~1"], { cwd: work });
    await git(["tag", "light", "HEAD~2"], { cwd: work });
  };
  const pushAll = async (remote: "origin" | "github"): Promise<void> => {
    await git(["push", "-q", remote, "--all"], { cwd: work });
    await git(["push", "-q", remote, "--tags"], { cwd: work });
  };

  it("brings GitHub's history into an empty repository, then has nothing to do", async () => {
    await history();
    await pushAll("github");

    const outcome = await run();
    expect(outcome).toMatchObject({ status: "ok", error: null, pulled: 4, pushed: 0 });
    expect(outcome.conflicts).toEqual([]);
    expect(forgeRefs()).toEqual(await githubRefs());
    expect(outcome.synced).toEqual(await githubRefs());
    expect(Object.keys(forgeRefs()).sort()).toEqual([
      "refs/heads/main",
      "refs/heads/topic",
      "refs/tags/light",
      "refs/tags/v1",
    ]);
    // The pull is announced as a push here, so CI and branch pages follow.
    expect(repo.events.length).toBeGreaterThan(0);
    // The objects arrived whole: a clone from here checks out and is sound.
    const clone = join(tempDir("github-sync-clone"), "clone");
    await git(["clone", "-q", repo.url, clone]);
    await git(["fsck", "--strict", "--full"], { cwd: clone });
    expect(await gitOut(["rev-parse", "HEAD"], { cwd: clone })).toBe(await rev("main"));

    // A second run finds both sides equal: no fetch, no push.
    const [pushed, fetched] = [pushes(), fetches()];
    expect(await run()).toMatchObject({ status: "ok", pulled: 0, pushed: 0, conflicts: [] });
    expect(pushes()).toBe(pushed);
    expect(fetches()).toBe(fetched);
  });

  it("sends this repository's history to an empty GitHub repository with the same ids", async () => {
    await history();
    await pushAll("origin");

    const outcome = await run();
    expect(outcome).toMatchObject({ status: "ok", pulled: 0, pushed: 4, conflicts: [] });
    expect(await githubRefs()).toEqual(forgeRefs());
    expect(await githubRefs()).toEqual(await refsOf(work).then(withoutRemotes));
    await git(["fsck", "--strict", "--full"], { cwd: bare });
    expect(outcome.synced).toEqual(forgeRefs());
    expect(await run()).toMatchObject({ status: "ok", pulled: 0, pushed: 0, conflicts: [] });
  });

  it("brings a new commit on GitHub here, and sends one made here there", async () => {
    await history();
    await pushAll("origin");
    await agree();

    const theirs = await commitFile(work, "github.txt", "github\n", "made on GitHub");
    await git(["push", "-q", "github", "main"], { cwd: work });
    expect(await run()).toMatchObject({ status: "ok", pulled: 1, pushed: 0, conflicts: [] });
    expect(forgeRefs()["refs/heads/main"]).toBe(theirs);
    expect(await githubRefs()).toEqual(forgeRefs());

    const ours = await commitFile(work, "here.txt", "here\n", "made here");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    expect(await run()).toMatchObject({ status: "ok", pulled: 0, pushed: 1, conflicts: [] });
    expect((await githubRefs())["refs/heads/main"]).toBe(ours);
    expect(synced["refs/heads/main"]).toBe(ours);
    await git(["fsck", "--strict", "--full"], { cwd: bare });
  });

  it("fast-forwards whichever side is behind when both moved along one line", async () => {
    await history();
    await pushAll("origin");
    await agree();

    // Here at B, GitHub at C on top of it: here is fast-forwarded.
    const b = await commitFile(work, "b.txt", "b\n", "B");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    const c = await commitFile(work, "c.txt", "c\n", "C");
    await git(["push", "-q", "github", "main"], { cwd: work });
    expect(await run()).toMatchObject({ status: "ok", pulled: 1, pushed: 0, conflicts: [] });
    expect(forgeRefs()["refs/heads/main"]).toBe(c);
    expect((await githubRefs())["refs/heads/main"]).toBe(c);
    expect(b).not.toBe(c);

    // GitHub at D, here at E on top of it: GitHub is fast-forwarded.
    const d = await commitFile(work, "d.txt", "d\n", "D");
    await git(["push", "-q", "github", "main"], { cwd: work });
    const e = await commitFile(work, "e.txt", "e\n", "E");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    expect(await run()).toMatchObject({ status: "ok", pulled: 0, pushed: 1, conflicts: [] });
    expect((await githubRefs())["refs/heads/main"]).toBe(e);
    expect(forgeRefs()["refs/heads/main"]).toBe(e);
    expect(d).not.toBe(e);
    await git(["fsck", "--strict", "--full"], { cwd: bare });
  });

  it("leaves a branch that diverged alone on both sides, as a conflict, until they agree", async () => {
    await history();
    await pushAll("origin");
    await agree();
    const base = await rev("main");

    const ours = await commitFile(work, "here.txt", "here\n", "made here");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    await git(["reset", "-q", "--hard", base], { cwd: work });
    const theirs = await commitFile(work, "github.txt", "github\n", "made on GitHub");
    await git(["push", "-q", "github", "main"], { cwd: work });
    // Something else still goes through in the same run.
    const topic = await commitFile(work, "topic.txt", "topic\n", "on topic");
    await git(["push", "-q", "origin", "HEAD:topic"], { cwd: work });
    await git(["push", "-q", "--force", "github", "HEAD:topic"], { cwd: work });

    const outcome = await run();
    expect(outcome.status).toBe("ok");
    expect(outcome.conflicts).toEqual([
      { ref: "refs/heads/main", reason: expect.stringMatching(/changed here and on GitHub/) },
    ]);
    expect(forgeRefs()["refs/heads/main"]).toBe(ours);
    expect((await githubRefs())["refs/heads/main"]).toBe(theirs);
    expect(forgeRefs()["refs/heads/topic"]).toBe(topic);
    // The base is kept, so the next run still sees a conflict rather than a side to take.
    expect(synced["refs/heads/main"]).toBe(base);
    expect((await run()).conflicts.map((conflict) => conflict.ref)).toEqual(["refs/heads/main"]);
    expect(forgeRefs()["refs/heads/main"]).toBe(ours);
    expect((await githubRefs())["refs/heads/main"]).toBe(theirs);

    // Once a person makes them agree (here takes GitHub's), the conflict is gone.
    await git(["push", "-q", "--force", "origin", `${theirs}:refs/heads/main`], { cwd: work });
    expect(await run()).toMatchObject({ status: "ok", pulled: 0, pushed: 0, conflicts: [] });
    expect(synced["refs/heads/main"]).toBe(theirs);
  });

  it("deletes here what was deleted on GitHub, and there what was deleted here", async () => {
    await history();
    await git(["branch", "gone-there", "HEAD~1"], { cwd: work });
    await git(["branch", "gone-here", "HEAD~2"], { cwd: work });
    await pushAll("origin");
    await agree();

    await git(["push", "-q", "github", ":gone-there", ":refs/tags/light"], { cwd: work });
    await git(["push", "-q", "origin", ":gone-here"], { cwd: work });
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "ok", pulled: 2, pushed: 1, conflicts: [] });
    expect(Object.keys(forgeRefs()).sort()).toEqual([
      "refs/heads/main",
      "refs/heads/topic",
      "refs/tags/v1",
    ]);
    expect(await githubRefs()).toEqual(forgeRefs());
    expect(synced).toEqual(forgeRefs());
  });

  it("does not move a branch protected here, and keeps GitHub's change from being overwritten", async () => {
    await history();
    await pushAll("origin");
    await agree();
    const before = forgeRefs()["refs/heads/main"];

    const theirs = await commitFile(work, "github.txt", "github\n", "made on GitHub");
    await git(["push", "-q", "github", "main", "HEAD:topic"], { cwd: work });
    const outcome = await run({ mayPull: (branch) => branch !== "main" });
    expect(outcome.status).toBe("ok");
    expect(outcome.pulled).toBe(1);
    expect(outcome.conflicts).toEqual([
      { ref: "refs/heads/main", reason: expect.stringMatching(/protected here/) },
    ]);
    expect(forgeRefs()["refs/heads/main"]).toBe(before);
    expect(forgeRefs()["refs/heads/topic"]).toBe(theirs);
    expect((await githubRefs())["refs/heads/main"]).toBe(theirs);
    expect(synced["refs/heads/main"]).toBe(before);
  });

  it("lists a branch GitHub refuses and sends the rest, without failing the run", async () => {
    await history();
    await pushAll("origin");
    await agree();
    // GitHub's rulesets refuse in the push report, per ref, as this hook does.
    const hook = join(bare, "hooks", "update");
    writeFileSync(
      hook,
      '#!/bin/sh\ncase "$1" in refs/heads/blocked) echo "rule" >&2; exit 1;; esac\nexit 0\n',
    );
    chmodSync(hook, 0o755);

    await git(["push", "-q", "origin", "HEAD:refs/heads/blocked"], { cwd: work });
    const ours = await commitFile(work, "here.txt", "here\n", "made here");
    await git(["push", "-q", "origin", "main"], { cwd: work });

    const outcome = await run();
    expect(outcome).toMatchObject({ status: "ok", error: null, pushed: 1 });
    expect(outcome.conflicts).toEqual([
      { ref: "refs/heads/blocked", reason: expect.stringMatching(/^not sent to GitHub: /) },
    ]);
    expect((await githubRefs())["refs/heads/main"]).toBe(ours);
    expect(await githubRefs()).not.toHaveProperty("refs/heads/blocked");
    expect(synced["refs/heads/main"]).toBe(ours);
    expect(synced).not.toHaveProperty("refs/heads/blocked");
  });

  it("creates a tag made on either side on the other", async () => {
    await history();
    await pushAll("origin");
    await agree();

    await git(["tag", "-a", "-m", "made here", "here-tag", "HEAD"], { cwd: work });
    await git(["push", "-q", "origin", "refs/tags/here-tag"], { cwd: work });
    await git(["tag", "github-tag", "HEAD~1"], { cwd: work });
    await git(["push", "-q", "github", "refs/tags/github-tag"], { cwd: work });

    expect(await run()).toMatchObject({ status: "ok", pulled: 1, pushed: 1, conflicts: [] });
    expect(await githubRefs()).toEqual(forgeRefs());
    expect(forgeRefs()["refs/tags/here-tag"]).toBe(await rev("refs/tags/here-tag"));
    expect(forgeRefs()["refs/tags/github-tag"]).toBe(await rev("refs/tags/github-tag"));
    expect(await gitOut(["cat-file", "-t", "refs/tags/here-tag"], { cwd: bare })).toBe("tag");
    await git(["fsck", "--strict", "--full"], { cwd: bare });
  });
});

/** A work tree's refs without its remote-tracking ones. */
const withoutRemotes = (refs: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(refs).filter(([name]) => !name.startsWith("refs/remotes/")));
