import { describe, it, expect, vi, beforeEach } from "vitest";

// --- mocks (must be declared before importing the loop) ---
const rows = vi.fn();
// Live GitHub App installations, as (organizationId, installationId) rows.
const installs = vi.fn();
const updates: Array<Record<string, unknown>> = [];
// The CAS update returns the claimed row ids; [] simulates losing the race.
const updateReturning = vi.fn().mockResolvedValue([{ id: "wf1" }]);
vi.mock("@infrawrench/server-core/db/client", () => ({
  db: {
    select: () => ({
      from: (table: { table?: string }) => ({
        where: () => (table.table === "github_installations" ? installs() : rows()),
      }),
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: () => {
          updates.push(v);
          return { returning: () => updateReturning() };
        },
      }),
    }),
  },
}));
vi.mock("@infrawrench/server-core/db/schema", () => ({
  workflows: { id: "id", organizationId: "org", trigger: "trigger", gitLastSha: "sha" },
  githubInstallations: {
    table: "github_installations",
    organizationId: "org",
    installationId: "inst",
    deletedAt: "deleted",
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...a: unknown[]) => ({ and: a }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  isNull: (a: unknown) => ({ isNull: a }),
}));
const runOrgWorkflow = vi.fn();
vi.mock("@infrawrench/server-core/workflows/runner", () => ({
  runOrgWorkflow: (a: unknown) => runOrgWorkflow(a),
}));
const getBranchHeadSha = vi.fn();
vi.mock("@infrawrench/server-core/github/app", () => ({
  isGithubAppConfigured: () => true,
  getBranchHeadSha: (...a: unknown[]) => getBranchHeadSha(...a),
}));

const runPrCheckPass = vi.fn().mockResolvedValue(undefined);
vi.mock("@infrawrench/server-core/pr-checks/pass", () => ({
  runPrCheckPass: () => runPrCheckPass(),
}));
vi.mock("@infrawrench/server-core/dora/github-pass", () => ({
  runDoraGithubPass: () => Promise.resolve(),
}));
const runCodeCryptoPass = vi.fn().mockResolvedValue({});
vi.mock("@infrawrench/server-core/code-crypto/pass", () => ({
  runCodeCryptoPass: () => runCodeCryptoPass(),
}));

const { GithubWatcher } = await import("./loop");

function gitRow(over: Partial<{ gitLastSha: string | null }> = {}) {
  return {
    id: "wf1",
    organizationId: "org1",
    trigger: { kind: "git", repo: "acme/app", branch: "main", installationId: 42 },
    gitLastSha: null,
    ...over,
  };
}

describe("GithubWatcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updates.length = 0;
    updateReturning.mockResolvedValue([{ id: "wf1" }]);
    rows.mockResolvedValue([]);
    installs.mockResolvedValue([{ organizationId: "org1", installationId: 42 }]);
    runCodeCryptoPass.mockResolvedValue({});
  });

  it("starts the cryptography pass after the others, without holding the tick for it", async () => {
    let finish!: () => void;
    runCodeCryptoPass.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const watcher = new GithubWatcher();
    // The tick returns while a repository is still being read.
    await watcher.tick();
    expect(runPrCheckPass).toHaveBeenCalledTimes(1);
    expect(runCodeCryptoPass).toHaveBeenCalledTimes(1);

    // A tick that finds the pass still going starts nothing.
    await watcher.tick();
    expect(runPrCheckPass).toHaveBeenCalledTimes(2);
    expect(runCodeCryptoPass).toHaveBeenCalledTimes(1);

    finish();
    await watcher.cryptoPassSettled();
    await watcher.tick();
    expect(runCodeCryptoPass).toHaveBeenCalledTimes(2);
    await watcher.cryptoPassSettled();
  });

  it("carries on when the cryptography pass fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    runCodeCryptoPass.mockRejectedValue(new Error("boom"));
    const watcher = new GithubWatcher();
    await watcher.tick();
    await watcher.cryptoPassSettled();
    expect(error).toHaveBeenCalledWith(
      "[github-watcher] cryptography pass failed:",
      expect.any(Error),
    );
    runCodeCryptoPass.mockResolvedValue({});
    await watcher.tick();
    expect(runCodeCryptoPass).toHaveBeenCalledTimes(2);
    await watcher.cryptoPassSettled();
    error.mockRestore();
  });

  it("never polls an installation the workflow's org has not connected", async () => {
    // Installation 42 belongs to another org (or was disconnected).
    installs.mockResolvedValue([{ organizationId: "org2", installationId: 42 }]);
    rows.mockResolvedValue([gitRow({ gitLastSha: "sha-1" })]);
    getBranchHeadSha.mockResolvedValue("sha-2");
    await new GithubWatcher().tick();
    expect(getBranchHeadSha).not.toHaveBeenCalled();
    expect(runOrgWorkflow).not.toHaveBeenCalled();
  });

  it("records the head SHA on first sight without running", async () => {
    rows.mockResolvedValue([gitRow({ gitLastSha: null })]);
    getBranchHeadSha.mockResolvedValue("sha-1");
    await new GithubWatcher().tick();
    expect(updates).toEqual([expect.objectContaining({ gitLastSha: "sha-1" })]);
    expect(runOrgWorkflow).not.toHaveBeenCalled();
  });

  it("runs the workflow when the SHA changes", async () => {
    rows.mockResolvedValue([gitRow({ gitLastSha: "sha-1" })]);
    getBranchHeadSha.mockResolvedValue("sha-2");
    await new GithubWatcher().tick();
    expect(updates).toEqual([expect.objectContaining({ gitLastSha: "sha-2" })]);
    expect(runOrgWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: "wf1", triggerSource: "git" }),
    );
  });

  it("does nothing when the SHA is unchanged", async () => {
    rows.mockResolvedValue([gitRow({ gitLastSha: "sha-1" })]);
    getBranchHeadSha.mockResolvedValue("sha-1");
    await new GithubWatcher().tick();
    expect(updates).toEqual([]);
    expect(runOrgWorkflow).not.toHaveBeenCalled();
  });

  it("skips the run when another instance claims the SHA transition first", async () => {
    rows.mockResolvedValue([gitRow({ gitLastSha: "sha-1" })]);
    getBranchHeadSha.mockResolvedValue("sha-2");
    updateReturning.mockResolvedValue([]); // CAS matched zero rows
    await new GithubWatcher().tick();
    expect(updates).toEqual([expect.objectContaining({ gitLastSha: "sha-2" })]);
    expect(runOrgWorkflow).not.toHaveBeenCalled();
  });

  it("stays quiet when losing the first-sight race", async () => {
    rows.mockResolvedValue([gitRow({ gitLastSha: null })]);
    getBranchHeadSha.mockResolvedValue("sha-1");
    updateReturning.mockResolvedValue([]);
    await new GithubWatcher().tick();
    expect(runOrgWorkflow).not.toHaveBeenCalled();
  });

  it("skips git triggers missing repo/branch/installation", async () => {
    rows.mockResolvedValue([
      {
        id: "x",
        organizationId: "o",
        trigger: { kind: "git", repo: "acme/app" },
        gitLastSha: null,
      },
      {
        id: "y",
        organizationId: "o",
        trigger: { kind: "cron", expression: "* * * * *" },
        gitLastSha: null,
      },
    ]);
    await new GithubWatcher().tick();
    expect(getBranchHeadSha).not.toHaveBeenCalled();
  });
});
