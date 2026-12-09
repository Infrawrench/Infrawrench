import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyGitJobToken } from "@infrawrench/client-core";

// `runs.ts` imports the database client and the GitHub App at load; nothing
// here touches the first, and the second only to prove a GitHub run still
// gets its installation's token.
vi.mock("../../db/client.js", () => ({ db: {} }));
vi.mock("../../github/app.js", () => ({
  getInstallationToken: async (id: number) => `installation-token-for-${id}`,
  getBranchHeadSha: async () => null,
}));

const { dispatchBody, toWire } = await import("../runs");
const source = await import("../source");
const { cleanRepos } = await import("../access");
const { scopeRefusal } = await import("../lend");

const KEY = "k".repeat(48);
const A = "a".repeat(40);
const B = "b".repeat(40);
// Obviously fake, and in no real token format.
const TOKEN = "clone-token-for-tests";

const gitRun = {
  repoFullName: "Acme/web",
  gitRepositoryId: "repo-1",
  sha: A,
  ownerKey: "ombud.io-acme",
  repoKey: "web",
  defaultBranch: "main",
  baseSha: B,
  noTaskCache: false,
  pipelineText: null,
  pipelineFile: null,
  inputs: null,
};

afterEach(() => {
  delete process.env["GIT_BASE_URL"];
  delete process.env["GIT_JOB_TOKEN_KEY"];
});

describe("a run's source", () => {
  it("is the forge's with a repository id, and GitHub's without one", () => {
    expect(source.sourceKind({ gitRepositoryId: "repo-1" })).toBe("git");
    expect(source.sourceKind({ gitRepositoryId: null })).toBe("github");
    expect(source.sourceKind({})).toBe("github");
    expect(source.sourceKind({ gitRepositoryId: "" })).toBe("github");
  });

  it("clones from the forge, at the configured base URL, without a credential", () => {
    expect(source.cloneUrl(gitRun)).toBe("https://ombud.io/Acme/web.git");
    process.env["GIT_BASE_URL"] = "https://git.example.test/";
    expect(source.cloneUrl(gitRun)).toBe("https://git.example.test/Acme/web.git");
    expect(source.cloneUrl({ repoFullName: "acme/web" })).toBe("https://github.com/acme/web.git");
  });

  it("links to the commit, the pull request and the branch page on the right forge", () => {
    expect(source.commitUrl(gitRun, A)).toBe(`https://ombud.io/Acme/web/commit/${A}`);
    // The forge's numbered address of a page, which it redirects to the page.
    expect(source.pullUrl(gitRun, 7)).toBe("https://ombud.io/Acme/web/pulls/7");
    expect(source.pullUrl({ repoFullName: "a/b" }, 7)).toBe("https://github.com/a/b/pull/7");
    expect(source.gitBranchPageUrl("Acme/web", "feature/a~2")).toBe(
      "https://ombud.io/Acme/web/branches/feature/a~2",
    );
    expect(
      source.gitRunPageKey({ headRef: "feature/a", headRepoFullName: "Acme/web", fromFork: false }),
    ).toBe("feature/a");
    expect(
      source.gitRunPageKey({ headRef: "main", headRepoFullName: "bob/web", fromFork: true }),
    ).toBe("bob/web:main");
    expect(source.gitRunPageKey({ headRef: "main", headRepoFullName: null, fromFork: true })).toBe(
      "-:main",
    );
    expect(source.commitUrl({ repoFullName: "acme/web" }, A)).toBe(
      `https://github.com/acme/web/commit/${A}`,
    );
  });

  it("names the runner's owner the way the runner reads it from the clone URL", () => {
    expect(source.gitOwnerKey("Acme")).toBe("ombud.io-acme");
    expect(source.sourceOwnerKey(gitRun)).toBe("ombud.io-acme");
    expect(source.sourceOwnerKey({ repoFullName: "Acme/web" })).toBe("github.com-acme");
    process.env["GIT_BASE_URL"] = "https://Git.Example.test:8443";
    // Host only, lowercased: the runner drops the port too.
    expect(source.gitOwnerKey("Acme")).toBe("git.example.test-acme");
  });
});

describe("cloneToken", () => {
  it("is a read-only job token for that one repository, naming the run", async () => {
    process.env["GIT_JOB_TOKEN_KEY"] = KEY;
    const token = await source.cloneToken({ ...gitRun, installationId: 0 }, "run-42");
    const checked = await verifyGitJobToken(KEY, token, {
      repositoryId: "repo-1",
      access: "read",
    });
    expect(checked).toMatchObject({
      ok: true,
      claims: { repositoryId: "repo-1", access: "read", runId: "run-42" },
    });
    // It cannot push, and it is no good for another repository.
    expect(await verifyGitJobToken(KEY, token, { access: "write" })).toEqual({
      ok: false,
      reason: "access",
    });
    expect(await verifyGitJobToken(KEY, token, { repositoryId: "repo-2" })).toEqual({
      ok: false,
      reason: "repository",
    });
  });

  it("lasts about as long as an installation token, and no longer", async () => {
    process.env["GIT_JOB_TOKEN_KEY"] = KEY;
    const now = Date.now();
    const token = await source.cloneToken({ ...gitRun, installationId: 0 }, "run-42");
    expect((await verifyGitJobToken(KEY, token, {}, now + 59 * 60_000)).ok).toBe(true);
    expect(await verifyGitJobToken(KEY, token, {}, now + 61 * 60_000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("says so when the server has no key, rather than sending a run that cannot clone", async () => {
    const run = { ...gitRun, installationId: 0 };
    await expect(source.cloneToken(run, "run-42")).rejects.toThrow(/GIT_JOB_TOKEN_KEY/);
    process.env["GIT_JOB_TOKEN_KEY"] = "too-short";
    await expect(source.cloneToken(run, "run-42")).rejects.toThrow(/GIT_JOB_TOKEN_KEY/);
    expect(source.gitJobTokenConfigured()).toBe(false);
  });

  it("is still the installation's token for a GitHub run", async () => {
    process.env["GIT_JOB_TOKEN_KEY"] = KEY;
    const run = { repoFullName: "acme/web", gitRepositoryId: null, installationId: 99 };
    expect(await source.cloneToken(run, "run-42")).toBe("installation-token-for-99");
  });
});

describe("dispatchBody for a repository on ombud.io", () => {
  it("sends a push with the forge's clone URL, owner and base", () => {
    const body = dispatchBody(
      { ...gitRun, event: "push", branch: "main", pullNumber: null, fromFork: false },
      TOKEN,
    );
    expect(body).toEqual({
      repo: "https://ombud.io/Acme/web.git",
      sha: A,
      branch: "main",
      event: "push",
      owner: "ombud.io-acme",
      "repo-id": "web",
      "default-branch": "main",
      token: TOKEN,
      base: B,
    });
  });

  it("sends a pull request of the repository itself trusted, by its pull ref", () => {
    const body = dispatchBody(
      { ...gitRun, event: "pull-request", branch: "pull/7", pullNumber: 7, fromFork: false },
      TOKEN,
    );
    expect(body).toMatchObject({
      repo: "https://ombud.io/Acme/web.git",
      ref: "refs/pull/7/head",
      branch: "pull/7",
      base: B,
      trusted: true,
    });
  });

  it("never sends a fork's pull request trusted", () => {
    const body = dispatchBody(
      { ...gitRun, event: "pull-request", branch: "pull/7", pullNumber: 7, fromFork: true },
      TOKEN,
    );
    expect(body).not.toHaveProperty("trusted");
    expect(body).not.toHaveProperty("secrets");
    expect(body).not.toHaveProperty("lent");
    expect(body["ref"]).toBe("refs/pull/7/head");
  });

  it("leaves a GitHub run's body as it was", () => {
    const body = dispatchBody(
      {
        ...gitRun,
        gitRepositoryId: null,
        repoFullName: "acme/web",
        ownerKey: "github.com-acme",
        event: "push",
        branch: "main",
        pullNumber: null,
        fromFork: false,
      },
      TOKEN,
    );
    expect(body["repo"]).toBe("https://github.com/acme/web.git");
    expect(body["owner"]).toBe("github.com-acme");
  });
});

describe("toWire", () => {
  const row = {
    id: "run-1",
    installationId: 0,
    gitRepositoryId: "repo-1" as string | null,
    repoFullName: "Acme/web",
    event: "push",
    headRef: "main",
    sha: A,
    pullNumber: null as number | null,
    headRepoFullName: null,
    fromFork: false,
    actorLogin: "octo",
    status: "passed",
    statusReason: null,
    createdAt: new Date(0),
    startedAt: null,
    finishedAt: null,
    jobs: null,
    vcpuSeconds: null,
    memoryGibSeconds: null,
    retryOfRunId: null,
    noTaskCache: false,
    pipelineFile: null,
    inputs: null,
    concurrency: null,
    cancelRequestedAt: null,
  } as unknown as Parameters<typeof toWire>[0];

  it("links a forge run to its commit there, under both names", () => {
    const wire = toWire(row);
    const url = `https://ombud.io/Acme/web/commit/${A}`;
    expect(wire.source).toBe("git");
    expect(wire.sourceUrl).toBe(url);
    // What a client from before `sourceUrl` opens.
    expect(wire.githubUrl).toBe(url);
  });

  it("links a forge branch page's run to the branch page", () => {
    const wire = toWire({ ...row, pullNumber: 7, headRef: "feature/login" });
    expect(wire.sourceUrl).toBe("https://ombud.io/Acme/web/branches/feature/login");
    const forked = toWire({
      ...row,
      pullNumber: 8,
      headRef: "main",
      fromFork: true,
      headRepoFullName: "bob/web",
    });
    expect(forked.sourceUrl).toBe("https://ombud.io/Acme/web/branches/bob/web%3Amain");
  });

  it("answers a GitHub run as before, and says it is GitHub's", () => {
    const wire = toWire({ ...row, gitRepositoryId: null, installationId: 5, repoFullName: "a/b" });
    expect(wire.githubUrl).toBe(`https://github.com/a/b/commit/${A}`);
    expect(wire.sourceUrl).toBe(wire.githubUrl);
    expect(wire.source).toBe("github");
    expect(
      toWire({ ...row, gitRepositoryId: null, repoFullName: "a/b", pullNumber: 3 }).githubUrl,
    ).toBe("https://github.com/a/b/pull/3");
  });
});

describe("what is lent to a repository by name", () => {
  const lending = {
    id: "run-1",
    organizationId: "org-1",
    event: "push" as const,
    headRef: "main",
    fromFork: false,
  };
  const github = { ...lending, repoFullName: "acme/web" };
  const forge = { ...lending, repoFullName: "acme/web", gitRepositoryId: "repo-1" };

  it("does not reach the forge's repository of the same name", () => {
    const scope = { repos: ["acme/web"], branchPattern: null };
    expect(scopeRefusal("Production", github, scope)).toBeNull();
    expect(scopeRefusal("Production", forge, scope)).toMatch(/not lent to CI for acme\/web/);
  });

  it("reaches the forge's repository by its qualified name, and not GitHub's by it", () => {
    const scope = { repos: ["ombud.io/acme/web"], branchPattern: null };
    expect(scopeRefusal("Production", forge, scope)).toBeNull();
    expect(scopeRefusal("Production", github, scope)).not.toBeNull();
  });

  it("reaches both when lent to every repository", () => {
    const scope = { repos: null, branchPattern: null };
    expect(scopeRefusal("Production", github, scope)).toBeNull();
    expect(scopeRefusal("Production", forge, scope)).toBeNull();
  });

  it("lends a person's own repository only what names it, never what every repository gets", () => {
    // A person's namespace connected to the organization (`git/workspace.ts`).
    const personal = { ...lending, repoFullName: "mara/dotfiles", gitRepositoryId: "repo-2" };
    const mine = { ...personal, personal: true };
    const everywhere = { repos: null, branchPattern: null };
    expect(scopeRefusal("Production", mine, everywhere)).toBe(
      "Production is lent to the organization's own repositories; a person's repository is lent it by name (ombud.io/mara/dotfiles)",
    );
    expect(source.grantCoversRepo(null, mine)).toBe(false);
    expect(source.grantCoversRepo(undefined, mine)).toBe(false);
    // Named, it is lent like any other, within the branch pattern.
    const named = { repos: ["ombud.io/mara/dotfiles"], branchPattern: "main" };
    expect(scopeRefusal("Production", mine, named)).toBeNull();
    expect(scopeRefusal("Production", { ...mine, headRef: "wip" }, named)).toMatch(
      /not lent to CI for mara\/dotfiles on wip/,
    );
    // Another list does not reach it, and the same repository of an
    // organization's namespace is still covered by "every repository".
    expect(source.grantCoversRepo(["ombud.io/acme/web"], mine)).toBe(false);
    expect(scopeRefusal("Production", personal, everywhere)).toBeNull();
    expect(source.grantCoversRepo(null, { ...personal, personal: false })).toBe(true);
  });

  it("accepts the qualified name in a repository list, and nothing else with a host", () => {
    expect(cleanRepos(["acme/web", "ombud.io/acme/web"])).toEqual([
      "acme/web",
      "ombud.io/acme/web",
    ]);
    expect(() => cleanRepos(["example.com/acme/web"])).toThrow(/Not a repository/);
    expect(() => cleanRepos(["ombud.io/acme/web/extra"])).toThrow(/Not a repository/);
  });

  it("still matches and normalizes legacy git.infrawrench.com repository entries", () => {
    const legacyScope = { repos: ["git.infrawrench.com/acme/web"], branchPattern: "main" };
    expect(scopeRefusal("Production", forge, legacyScope)).toBeNull();
    // Never matches a GitHub repository of the same name.
    expect(scopeRefusal("Production", github, legacyScope)).not.toBeNull();
    // Also covers a personal repository named with the legacy host.
    const mine = {
      ...lending,
      repoFullName: "mara/dotfiles",
      gitRepositoryId: "repo-2",
      personal: true,
    };
    expect(
      scopeRefusal("Production", mine, {
        repos: ["git.infrawrench.com/mara/dotfiles"],
        branchPattern: "main",
      }),
    ).toBeNull();
    // Cleaning and normalizing rewrites the legacy host to the current one and deduplicates.
    expect(
      cleanRepos([
        "acme/web",
        "git.infrawrench.com/Infrawrench/Infrawrench",
        "ombud.io/infrawrench/infrawrench",
      ]),
    ).toEqual(["acme/web", "ombud.io/Infrawrench/Infrawrench"]);
    expect(
      source.normalizeGrantRepos([
        "git.infrawrench.com/Infrawrench/Infrawrench",
        "ombud.io/Infrawrench/Infrawrench",
      ]),
    ).toEqual(["ombud.io/Infrawrench/Infrawrench"]);
    expect(source.normalizeGrantRepos(null)).toBeNull();
    expect(() => cleanRepos(["git.infrawrench.com/acme/web/extra"])).toThrow(/Not a repository/);
  });

  it("recognizes forge repository URLs on both the current and legacy hosts", () => {
    expect(source.isForgeRepoUrl("https://ombud.io/Infrawrench/Infrawrench.git")).toBe(true);
    expect(source.isForgeRepoUrl("https://git.infrawrench.com/Infrawrench/Infrawrench.git")).toBe(
      true,
    );
    expect(source.isForgeRepoUrl("https://github.com/Infrawrench/Infrawrench.git")).toBe(false);
    expect(source.isForgeRepoUrl("https://ombud.io.evil.example/a/b.git")).toBe(false);
  });
});
