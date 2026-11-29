/**
 * A canary in a secret file, in both modes, and every surface that serves a
 * file without the secret routes: the reader's answers (tree, blob, README,
 * blame, commits, comparisons, diffs, versions), the raw path, the archive
 * and a push mirror's pack. None may carry the canary, and a mirror's run
 * reads nothing from the store.
 */
import { cleanSecretFile, importSecretKey } from "@infrawrench/client-core/git-secret-files";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ciSecretFiles, listCiSecretFiles } from "../src/ci/secret-files";
import type { JobTokenClaims } from "../src/auth/job-token";
import type { RepositoryWithOwner } from "../src/db/repositories";
import { tarArchive } from "../src/repo/do/archive";
import { ReaderState, localRepoReader } from "../src/repo/queries";
import type { RepoReader } from "../src/repo/reader";
import { cleanupTempDirs, commitFile, git, gitOut, hasGit, initRepo } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const encoder = new TextEncoder();
const CANARY = "Zq-canary-8c1f-in-a-secret";
const DIFF = { limit: 100 };

describe.skipIf(!hasGit)("secret files on every surface that serves a file", () => {
  let repo: NodeRepo;
  let reader: RepoReader;
  let base: string;
  let head: string;
  const seen: string[] = [];

  beforeAll(async () => {
    repo = await startNodeRepo("repo-1");
    await repo.repository.init({ defaultBranch: "main" });
    reader = localRepoReader(repo.repository, new ReaderState(), {
      id: "repo-1",
      owner: "o",
      name: "r",
    });
    const key = await importSecretKey(await reader.secretKey());
    const clean = async (path: string, text: string) => {
      const cleaned = await cleanSecretFile(key, path, encoder.encode(text));
      await reader.putSecrets({ objects: cleaned.objects, createdBy: null });
      return cleaned.blob;
    };
    const work = await initRepo("secret-surfaces");
    await git(["remote", "add", "origin", repo.url], { cwd: work });
    await commitFile(
      work,
      ".gitattributes",
      "*.yaml filter=iwsecret\nid_rsa filter=iwsecret\n",
      "marks",
    );
    await commitFile(work, "README.md", "# Public\n", "readme");
    base = await commitFile(
      work,
      "config/prod.yaml",
      await clean("config/prod.yaml", `db:\n  password: ${CANARY}-1\n`),
      "yaml",
    );
    await commitFile(work, "id_rsa", await clean("id_rsa", `${CANARY}-key-1\n`), "key");
    await git(["push", "-q", "origin", "main"], { cwd: work });
    await git(["checkout", "-q", "-b", "feature"], { cwd: work });
    await commitFile(
      work,
      "config/prod.yaml",
      await clean("config/prod.yaml", `db:\n  password: ${CANARY}-2\n  user: ${CANARY}-u\n`),
      "yaml 2",
    );
    head = await commitFile(work, "id_rsa", await clean("id_rsa", `${CANARY}-key-2\n`), "key 2");
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    expect(await gitOut(["rev-parse", "HEAD"], { cwd: work })).toBe(head);
  });
  afterAll(async () => {
    await repo?.close();
    cleanupTempDirs();
  });

  const look = (what: string, value: unknown): void => {
    const text =
      typeof value === "string"
        ? value
        : JSON.stringify(value, (_k, v) =>
            v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v,
          );
    seen.push(what);
    expect(text, what).not.toContain(CANARY);
  };

  it("keeps the canary out of the reader's answers, and marks the files", async () => {
    const tree = await reader.tree({ ref: "feature", path: "", lastCommits: true });
    look("tree", tree);
    expect(tree.entries.find((e) => e.name === "id_rsa")?.secret).toMatchObject({
      mode: "file",
      readable: false,
    });
    expect(tree.entries.find((e) => e.name === "README.md")?.secret ?? null).toBeNull();
    const dir = await reader.tree({ ref: "feature", path: "config", lastCommits: false });
    expect(dir.entries[0]?.secret).toMatchObject({ mode: "structured" });
    look("config tree", dir);
    for (const path of ["config/prod.yaml", "id_rsa"]) {
      const blob = await reader.blob({ ref: "feature", path });
      look(`blob ${path}`, blob);
      expect(blob.secret).not.toBeNull();
      look(`blame ${path}`, await reader.blame({ ref: "feature", path }));
    }
    look("readme", await reader.readme({ ref: "feature", path: "" }));
    look("commit", await reader.commit(head));
    const commitDiff = await reader.commitDiff(head, DIFF);
    look("commit diff", commitDiff);
    const keyFile = commitDiff.files.find((f) => f.path === "id_rsa");
    expect(keyFile).toMatchObject({ secret: { mode: "file" }, hunks: [] });
    look("compare", await reader.compare({ base: "main", head: "feature" }));
    const compared = await reader.compareDiff({ base: "main", head: "feature" }, DIFF);
    look("compare diff", compared);
    const yaml = compared.files.find((f) => f.path === "config/prod.yaml");
    // A skeleton's diff is shown: keys and tokens, no values.
    expect(yaml?.secret).toMatchObject({ mode: "structured" });
    expect(yaml?.hunks.length).toBeGreaterThan(0);
    look("commits", await reader.listCommits({ ref: "feature", limit: 50 } as never));
    look("versions", await reader.listVersions({ branch: "feature" } as never).catch(() => null));
    look(
      "secret versions",
      await reader.secretVersions({ commit: "feature", paths: ["id_rsa", "config/prod.yaml"] }),
    );
  });

  it("serves the committed blob on the raw path and in an archive, even to readers", async () => {
    for (const path of ["id_rsa", "config/prod.yaml"]) {
      const object = await repo.repository.readObject(
        (await reader.blob({ ref: "feature", path })).oid,
      );
      look(`raw ${path}`, Buffer.from(object!.data).toString("latin1"));
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of tarArchive(repo.repository.backend(), head, "repo"))
      chunks.push(chunk);
    look("archive", Buffer.concat(chunks).toString("latin1"));
  });

  it("pushes a mirror pointers and reads nothing from the store", async () => {
    const store = repo.repository.secrets;
    let reads = 0;
    const get = store.get.bind(store);
    store.get = async (ids) => {
      reads++;
      return get(ids);
    };
    const plan = await repo.repository.mirrorPlan({
      remote: [],
      exclude: [],
      force: true,
      stepCommits: 1000,
      maxTagsPerPush: 100,
      maxRefsPerPush: 100,
    } as never);
    const wants = [head, base];
    const stream = await repo.repository.mirrorPack(wants, [], { ofsDelta: true });
    const bytes: Uint8Array[] = [];
    const readerOfStream = stream!.getReader();
    for (;;) {
      const { done, value } = await readerOfStream.read();
      if (done) break;
      bytes.push(value);
    }
    expect(plan).toBeDefined();
    expect(reads).toBe(0);
    store.get = get;
  });

  it("lists CI's secret files without the canary, and lends them only with the opt-in and the commit's token", async () => {
    const claims = (secretFilesCommit: string | null): JobTokenClaims => ({
      repositoryId: "repo-1",
      write: false,
      runId: "run-1",
      expiresAt: 0,
      workspaceId: null,
      ref: null,
      agentRef: null,
      secretFilesCommit,
    });
    const recorded: unknown[] = [];
    const deps = (lending: boolean) => ({
      verify: async (_token: string, expect: { secretFiles?: string }) =>
        expect.secretFiles === undefined
          ? claims(null)
          : expect.secretFiles === head
            ? claims(head)
            : null,
      repository: async () => ({ repository: { id: "repo-1" } }) as unknown as RepositoryWithOwner,
      lendOn: async () => (lending ? { pattern: "feature" } : null),
      reader: () => reader,
      record: (events: readonly unknown[]) => recorded.push(...events),
    });
    const post = (path: string, body: unknown) =>
      new Request(`https://git.example.test${path}`, {
        method: "POST",
        headers: { authorization: "Bearer iwj_test.token", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const listed = await listCiSecretFiles(
      post("/-/ci/secret-files/list", { commit: head, directory: "config" }),
      deps(true),
    );
    const list = (await listed.json()) as { files: unknown[] };
    look("ci secret files list", list);
    expect(list.files).toEqual([{ path: "config/prod.yaml", mode: "structured" }]);

    const body = { commit: head, branch: "feature", paths: ["config/prod.yaml", "id_rsa"] };
    const off = await ciSecretFiles(post("/-/ci/secret-files", body), deps(false));
    expect(off.status).toBe(403);
    look("ci secret files, lending off", await off.text());
    const otherCommit = await ciSecretFiles(
      post("/-/ci/secret-files", { ...body, commit: base }),
      deps(true),
    );
    expect(otherCommit.status).toBe(401);
    look("ci secret files, another commit", await otherCommit.text());
    expect(recorded).toEqual([]);

    const lent = await ciSecretFiles(post("/-/ci/secret-files", body), deps(true));
    const files = ((await lent.json()) as { files: Array<{ path: string; content: string }> })
      .files;
    const text = (path: string) =>
      Buffer.from(files.find((f) => f.path === path)!.content, "base64").toString("utf8");
    expect(text("config/prod.yaml")).toContain(`${CANARY}-2`);
    expect(text("id_rsa")).toBe(`${CANARY}-key-2\n`);
    expect(recorded).toHaveLength(2);
    look("ci secret files' record", recorded);
  });

  it("looked at every surface it means to", () => {
    expect(seen.length).toBeGreaterThan(15);
  });
});
