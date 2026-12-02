/**
 * Hosting's runs in CI (`hosting-runs.ts`): known by their dedupe key, they
 * say nothing on the commit (no check, no commit status, no job statuses, no
 * notes), are not retried from CI and are gated by hosting's plan.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const githubFetch = vi.fn(async () => new Response(JSON.stringify({ id: 4242 }), { status: 201 }));
const plan = vi.hoisted(() => ({ access: { paid: false, reason: "none" } as { paid: boolean } }));

vi.mock("../../github/app.js", () => ({ githubInstallationFetch: githubFetch }));
vi.mock("../../db/client.js", () => ({
  db: {
    update: () => ({ set: () => ({ where: async () => undefined }) }),
    select: () => {
      throw new Error("reached the database");
    },
  },
}));
vi.mock("../../entitlements.js", async (orig) => ({
  ...(await orig<typeof import("../../entitlements.js")>()),
  planAccess: async () => plan.access,
}));

const { upsertCheck } = await import("../checks");
const { abandonJobChecks, syncJobChecks } = await import("../job-checks");
const { gitStatusPublisher, setGitStatusWriter } = await import("../status");
const { landCiNotes, landRunNotes } = await import("../git-notes");
const { retryRefusal } = await import("../runs");
const {
  HOSTING_PLAN_REFUSAL,
  HOSTING_RUN_RETRY_REFUSAL,
  hostingRunPlanRefusal,
  isHostingMigrationRun,
  isHostingRun,
} = await import("../hosting-runs");
const { hostingBuildDedupeKey } = await import("../../hosting/build");
const { migrationDedupeKey } = await import("../../hosting/migrations");
type GitCommitStatus = import("../status").GitCommitStatus;

const RELEASE = "11111111-1111-4111-8111-111111111111";
const A = "a".repeat(40);
const written: GitCommitStatus[] = [];

const run = (dedupeKey: string, gitRepositoryId: string | null = "repo-1") => ({
  id: "run-1",
  event: "manual" as const,
  organizationId: "org-1",
  installationId: 0,
  gitRepositoryId,
  repoFullName: "acme/web",
  sha: A,
  checkRunId: null as number | null,
  jobChecks: { "Test|build": { id: 0, sent: "in_progress:1", context: "ci/build" } } as Record<
    string,
    { id: number; sent: string; context?: string }
  >,
  dedupeKey,
  terraformRunId: null,
  headRef: "main",
  pullNumber: null,
  fromFork: false,
});

const group = {
  pipeline: "Test",
  key: "build",
  name: "build",
  entries: [{ name: "build", status: "passed" as const, durationMs: 1200, cached: false }],
};

beforeEach(() => {
  written.length = 0;
  githubFetch.mockClear();
  process.env["APP_URL"] = "https://app.example.test";
  setGitStatusWriter(async (status) => {
    written.push(status);
  });
});

afterEach(() => {
  setGitStatusWriter(null);
  delete process.env["APP_URL"];
});

describe("which runs are hosting's", () => {
  it("knows the engine's build and migration keys, and nothing else", () => {
    const build = { dedupeKey: hostingBuildDedupeKey(RELEASE) };
    const expand = { dedupeKey: migrationDedupeKey(RELEASE, "expand") };
    const contract = { dedupeKey: migrationDedupeKey(RELEASE, "contract") };
    expect(isHostingRun(build)).toBe(true);
    expect(isHostingRun(expand)).toBe(true);
    expect(isHostingRun(contract)).toBe(true);
    expect(isHostingMigrationRun(build)).toBe(false);
    expect(isHostingMigrationRun(expand)).toBe(true);
    expect(isHostingMigrationRun(contract)).toBe(true);
    for (const key of [
      `manual:${RELEASE}`,
      `git-push:repo:main:${A}`,
      `retry:${RELEASE}:1`,
      "hostingx:1",
      "",
    ]) {
      expect(isHostingRun({ dedupeKey: key })).toBe(false);
      expect(isHostingMigrationRun({ dedupeKey: key })).toBe(false);
    }
    expect(isHostingRun({})).toBe(false);
    expect(isHostingRun({ dedupeKey: null })).toBe(false);
  });
});

describe("a hosting run on its commit", () => {
  for (const key of [hostingBuildDedupeKey(RELEASE), migrationDedupeKey(RELEASE, "expand")]) {
    it(`writes no commit status, job status or GitHub check (${key.split(":")[0]})`, async () => {
      const forge = run(key);
      await upsertCheck(forge, { status: "in_progress", title: "Running", summary: "Running." });
      await syncJobChecks(forge, [group]);
      await abandonJobChecks(forge, "Lost");
      await gitStatusPublisher.run(forge, { status: "completed", title: "Done", summary: "" });
      await gitStatusPublisher.jobs(forge, [group]);
      await gitStatusPublisher.abandonJobs(forge, "Lost");
      expect(written).toEqual([]);

      const github = { ...run(key, null), installationId: 7 };
      await upsertCheck(github, { status: "in_progress", title: "Running", summary: "Running." });
      await syncJobChecks(github, [group]);
      await abandonJobChecks(github, "Lost");
      expect(githubFetch).not.toHaveBeenCalled();
    });
  }

  it("still writes the status of the repository's own run", async () => {
    await upsertCheck(run(`git-push:repo-1:main:${A}`), {
      status: "in_progress",
      title: "Running",
      summary: "Running.",
    });
    expect(written).toHaveLength(1);
  });

  it("leaves no notes on the branch page", async () => {
    const outcome = await landCiNotes(run(hostingBuildDedupeKey(RELEASE)), [
      { pipeline: "p", id: "build", status: "passed", cached: false, stdout: "::must-fix::x" },
    ] as never);
    expect(outcome.skipped).toBe("hosting");
    // Reaching the database (the branch page lookup) would throw here.
    await expect(
      landRunNotes(run(migrationDedupeKey(RELEASE, "expand")), { state: "finished" } as never),
    ).resolves.toBeUndefined();
  });

  it("is not retried from CI", () => {
    expect(retryRefusal({ status: "failed", dedupeKey: hostingBuildDedupeKey(RELEASE) })).toBe(
      HOSTING_RUN_RETRY_REFUSAL,
    );
    expect(retryRefusal({ status: "failed", dedupeKey: `manual:${RELEASE}` })).toBeNull();
  });
});

describe("hosting's plan gate", () => {
  it("lets a hosting run through on any plan that includes hosting", async () => {
    plan.access = { paid: false };
    expect(await hostingRunPlanRefusal("org-1")).toBeNull();
    plan.access = { paid: true };
    expect(await hostingRunPlanRefusal("org-1")).toBeNull();
  });

  it("refuses when the plan's limits allow no project", async () => {
    vi.resetModules();
    vi.doMock("@infrawrench/client-core", async (orig) => ({
      ...(await orig<typeof import("@infrawrench/client-core")>()),
      hostingLimitsForPlan: () => ({ maxProjects: 0 }),
    }));
    const fresh = await import("../hosting-runs");
    expect(await fresh.hostingRunPlanRefusal("org-1")).toBe(HOSTING_PLAN_REFUSAL);
    vi.doUnmock("@infrawrench/client-core");
  });
});
