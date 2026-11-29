import { describe, expect, it, vi } from "vitest";

// These modules import the database client at load; every read here goes
// through the seams instead.
vi.mock("../../db/client.js", () => ({ db: {} }));

const { lendSecretFiles, readFromForge, secretFileRequests } = await import("../secret-files");
const { accessFrom } = await import("../concurrency");
const { namesSomethingLent } = await import("../runs");
const { fitLent, needsLending } = await import("../lend");

type Deps = NonNullable<Parameters<typeof lendSecretFiles>[2]>;

const SHA = "a".repeat(40);
const CANARY = "pw-canary-0123456789";
const run = {
  id: "run-1",
  organizationId: "org-1",
  repoFullName: "acme/infra",
  gitRepositoryId: "repo-1",
  event: "push" as const,
  headRef: "main",
  fromFork: false,
  sha: SHA,
};
const access = [
  { pipeline: "deploy.yml", job: "deploy", secretFiles: ["config/prod.yaml", "deploy/id_ed25519"] },
  { pipeline: "deploy.yml", job: "smoke", secretFiles: ["config/prod.yaml"] },
  { pipeline: "test.yml", job: "test" },
];

function deps(over: Partial<Deps> = {}) {
  const read = vi.fn<Deps["read"]>(async ({ paths }) =>
    paths.map((path) =>
      path === "deploy/id_ed25519"
        ? { path, refused: "the contents of `deploy/id_ed25519` at aaaaaaa were purged" }
        : { path, mode: "structured" as const, content: btoa(`password: ${CANARY}\n`) },
    ),
  );
  const lends = vi.fn<Deps["lends"]>(async () => [
    { pattern: "release/*", addedByUserId: "user-2" },
    { pattern: "main", addedByUserId: "user-1" },
  ]);
  return { read, lends, ...over };
}

describe("secret files lent to CI", () => {
  it("reads every path the jobs name once, from the forge, and audits who allowed it", async () => {
    const d = deps();
    const out = await lendSecretFiles(run, access, d);
    expect(d.read).toHaveBeenCalledTimes(1);
    expect(d.read).toHaveBeenCalledWith({
      gitRepositoryId: "repo-1",
      runId: "run-1",
      sha: SHA,
      branch: "main",
      paths: ["config/prod.yaml", "deploy/id_ed25519"],
    });
    expect(out?.entries).toEqual({
      "config/prod.yaml": { mode: "structured", content: btoa(`password: ${CANARY}\n`) },
      "deploy/id_ed25519": {
        refused: "the contents of `deploy/id_ed25519` at aaaaaaa were purged",
      },
    });
    expect(out?.records).toEqual([
      {
        kind: "secret-files",
        name: "main",
        entityId: "repo-1",
        allowedBy: "user-1",
        summary: "1 secret file at aaaaaaa under the pattern main: config/prod.yaml",
      },
    ]);
    // The audit record names paths, never a value.
    expect(JSON.stringify(out?.records)).not.toContain(CANARY);
  });

  it("never asks the forge for a fork's run", async () => {
    const d = deps();
    expect(await lendSecretFiles({ ...run, fromFork: true }, access, d)).toBeNull();
    expect(d.lends).not.toHaveBeenCalled();
    expect(d.read).not.toHaveBeenCalled();
  });

  it("refuses every file, naming the setting, and reads nothing when lending is off for the branch", async () => {
    const d = deps();
    const out = await lendSecretFiles({ ...run, headRef: "feature/x" }, access, d);
    expect(d.read).not.toHaveBeenCalled();
    expect(out?.records).toEqual([]);
    for (const path of ["config/prod.yaml", "deploy/id_ed25519"]) {
      const entry = out?.entries[path];
      expect(entry && "refused" in entry ? entry.refused : null).toContain(
        "Lend secret files to CI",
      );
    }
    // No pattern at all is off too.
    const none = deps({ lends: async () => [] });
    await lendSecretFiles(run, access, none);
    expect(none.read).not.toHaveBeenCalled();
  });

  it("refuses a repository that is not on the forge, and says why the forge could not be read", async () => {
    const d = deps();
    const github = await lendSecretFiles({ ...run, gitRepositoryId: null }, access, d);
    expect(d.read).not.toHaveBeenCalled();
    expect(github?.entries["config/prod.yaml"]).toMatchObject({
      refused: expect.stringContaining("git.infrawrench.com"),
    });
    const down = deps({
      read: async () => {
        throw new Error("git.infrawrench.com answered 503");
      },
    });
    const out = await lendSecretFiles(run, access, down);
    expect(out?.entries["config/prod.yaml"]).toEqual({
      refused:
        "`config/prod.yaml` could not be read from git.infrawrench.com: git.infrawrench.com answered 503",
    });
    expect(out?.records).toEqual([]);
  });

  it("is nothing for a run whose jobs name no file", async () => {
    const d = deps();
    expect(await lendSecretFiles(run, [{ pipeline: "a", job: "b" }], d)).toBeNull();
    expect(secretFileRequests(null)).toEqual([]);
  });

  it("is read from the runner's answer, and counts as something lent", () => {
    const parsed = accessFrom({
      pipelines: [
        {
          file: "deploy.yml",
          jobs: [
            { key: "deploy", "secret-files": ["config/prod.yaml", 3, "", "config/prod.yaml"] },
            { key: "test" },
          ],
        },
      ],
    });
    expect(parsed).toEqual([
      { pipeline: "deploy.yml", job: "deploy", secretFiles: ["config/prod.yaml"] },
      { pipeline: "deploy.yml", job: "test" },
    ]);
    expect(namesSomethingLent(parsed)).toBe(true);
    expect(needsLending(parsed)).toBe(true);
    expect(namesSomethingLent([{ pipeline: "a", job: "b" }])).toBe(false);
  });

  it("refuses the largest file rather than sending a body over 1 MiB", () => {
    const big = "A".repeat(600 * 1024);
    const fitted = fitLent(
      {
        "secret-files": {
          "a.bin": { mode: "file", content: big },
          "b.bin": { mode: "file", content: big },
        },
      },
      1000,
    );
    const entries = Object.values(fitted["secret-files"] ?? {});
    expect(entries.filter((e) => "refused" in e)).toHaveLength(1);
  });
});

describe("reading from the forge", () => {
  const env = { GIT_JOB_TOKEN_KEY: "k".repeat(40), GIT_BASE_URL: "https://git.example.test" };

  it("asks the internal route with a token for the commit's secret files, and keeps only what it asked for", async () => {
    vi.stubEnv("GIT_JOB_TOKEN_KEY", env.GIT_JOB_TOKEN_KEY);
    vi.stubEnv("GIT_BASE_URL", env.GIT_BASE_URL);
    const { verifyGitJobToken } = await import("@infrawrench/client-core");
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://git.example.test/-/ci/secret-files");
      const token = String((init?.headers as Record<string, string>)["Authorization"]).slice(7);
      // Good for this commit's secret files, and refused by everything else.
      expect((await verifyGitJobToken(env.GIT_JOB_TOKEN_KEY, token, { secretFiles: SHA })).ok).toBe(
        true,
      );
      expect((await verifyGitJobToken(env.GIT_JOB_TOKEN_KEY, token, {})).ok).toBe(false);
      expect(JSON.parse(String(init?.body))).toEqual({
        commit: SHA,
        branch: "main",
        paths: ["a.yaml"],
      });
      return new Response(
        JSON.stringify({
          files: [
            { path: "a.yaml", mode: "structured", content: btoa("k: v\n") },
            { path: "not-asked", mode: "file", content: "" },
          ],
        }),
      );
    });
    const files = await readFromForge(
      { gitRepositoryId: "repo-1", runId: "run-1", sha: SHA, branch: "main", paths: ["a.yaml"] },
      fetcher as unknown as typeof fetch,
    );
    expect(files).toEqual([{ path: "a.yaml", mode: "structured", content: btoa("k: v\n") }]);
    vi.unstubAllEnvs();
  });

  it("says the forge's own sentence when it refuses the request", async () => {
    vi.stubEnv("GIT_JOB_TOKEN_KEY", env.GIT_JOB_TOKEN_KEY);
    const fetcher = async () =>
      new Response(JSON.stringify({ error: "Lending secret files to CI is off for main" }), {
        status: 403,
      });
    await expect(
      readFromForge(
        { gitRepositoryId: "r", runId: "x", sha: SHA, branch: "main", paths: ["a"] },
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toThrow("Lending secret files to CI is off for main");
    vi.unstubAllEnvs();
  });
});
