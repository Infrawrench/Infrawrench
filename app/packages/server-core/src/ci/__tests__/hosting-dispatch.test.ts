/**
 * `dispatchRun` for hosting's runs: a migration run carries the engine's
 * secrets and no other run does, a hosting run is gated by hosting's plan
 * rather than CI's, and none of them writes a status on its commit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  sets: [] as Record<string, unknown>[],
  bodies: [] as Record<string, unknown>[],
  paid: false,
  secretsAsked: [] as string[],
}));

vi.mock("../../db/client.js", () => {
  const where = () => {
    const done = Promise.resolve(undefined);
    return Object.assign(done, {
      returning: async () => (state.row ? [{ ...state.row }] : []),
    });
  };
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => (state.row ? [{ ...state.row }] : []),
  };
  return {
    db: {
      select: () => chain,
      update: () => ({
        set: (values: Record<string, unknown>) => {
          state.sets.push(values);
          return { where };
        },
      }),
    },
  };
});
vi.mock("../../entitlements.js", async (orig) => ({
  ...(await orig<typeof import("../../entitlements.js")>()),
  planAccess: async () => ({ paid: state.paid, reason: state.paid ? "subscription" : "none" }),
}));
vi.mock("../../git/workspace.js", () => ({
  gitCiHome: async () => ({ organizationId: "org-1", personal: false }),
}));
vi.mock("../source.js", async (orig) => ({
  ...(await orig<typeof import("../source.js")>()),
  cloneToken: async () => "clone-token",
}));
vi.mock("../concurrency.js", async (orig) => ({
  ...(await orig<typeof import("../concurrency.js")>()),
  resolveConcurrency: async () => ({ entries: [], access: [], nothing: false }),
  resendCancels: async () => undefined,
}));
vi.mock("../github-token.js", () => ({ lendGithubTokens: async () => null }));
vi.mock("../proxy.js", async (orig) => ({
  ...(await orig<typeof import("../proxy.js")>()),
  proxyFetch: async (_path: string, init: { body: string }) => {
    state.bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response(JSON.stringify({ id: "proxy-run-1" }), { status: 201 });
  },
}));
vi.mock("../../hosting/migrations.js", async (orig) => ({
  ...(await orig<typeof import("../../hosting/migrations.js")>()),
  hostingDispatchSecrets: async (run: { dedupeKey: string }) => {
    state.secretsAsked.push(run.dedupeKey);
    return { DATABASE_URL: "postgres://secret" };
  },
}));

const { cancelRun, dispatchRun } = await import("../runs");
const { setGitStatusWriter } = await import("../status");
const { hostingBuildDedupeKey } = await import("../../hosting/build");
const { migrationDedupeKey } = await import("../../hosting/migrations");

const RELEASE = "11111111-1111-4111-8111-111111111111";
const written: unknown[] = [];

function queuedRun(dedupeKey: string): Record<string, unknown> {
  return {
    id: "run-1",
    organizationId: "org-1",
    installationId: 0,
    gitRepositoryId: "repo-1",
    repoFullName: "acme/web",
    ownerKey: "git-acme",
    repoKey: "web",
    event: "manual",
    pipelineText: "jobs: {}\n",
    pipelineFile: null,
    inputs: null,
    branch: "main",
    headRef: "main",
    defaultBranch: "main",
    sha: "a".repeat(40),
    baseSha: null,
    pullNumber: null,
    fromFork: false,
    noTaskCache: true,
    status: "queued",
    attempts: 0,
    access: null,
    concurrency: null,
    terraformRunId: null,
    checkRunId: null,
    jobChecks: {},
    dedupeKey,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

beforeEach(() => {
  state.sets.length = 0;
  state.bodies.length = 0;
  state.secretsAsked.length = 0;
  state.paid = false;
  written.length = 0;
  setGitStatusWriter(async (status) => {
    written.push(status);
  });
});

describe("dispatching hosting's runs", () => {
  it("sends a migration run with the engine's secrets, on the free plan, writing no status", async () => {
    const key = migrationDedupeKey(RELEASE, "expand");
    state.row = queuedRun(key);
    await dispatchRun("run-1");
    expect(state.bodies).toHaveLength(1);
    expect(state.bodies[0]!["secrets"]).toEqual({ DATABASE_URL: "postgres://secret" });
    expect(state.secretsAsked).toEqual([key]);
    expect(state.sets.some((s) => s["status"] === "running")).toBe(true);
    expect(written).toEqual([]);
  });

  it("sends a build run without secrets", async () => {
    state.row = queuedRun(hostingBuildDedupeKey(RELEASE));
    await dispatchRun("run-1");
    expect(state.bodies).toHaveLength(1);
    expect(state.bodies[0]!["secrets"]).toBeUndefined();
    expect(state.secretsAsked).toEqual([]);
    expect(written).toEqual([]);
  });

  it("never asks for the engine's secrets for the repository's own run", async () => {
    state.paid = true;
    state.row = queuedRun("manual:22222222-2222-4222-8222-222222222222");
    await dispatchRun("run-1");
    expect(state.bodies).toHaveLength(1);
    expect(state.bodies[0]!["secrets"]).toBeUndefined();
    expect(state.secretsAsked).toEqual([]);
    // The repository's own run still says it is running.
    expect(written).toHaveLength(1);
  });

  it("still refuses the repository's own run on the free plan", async () => {
    state.row = queuedRun("manual:22222222-2222-4222-8222-222222222222");
    await dispatchRun("run-1");
    expect(state.bodies).toEqual([]);
    expect(state.sets.some((s) => s["statusReason"] === "CI needs a paid plan.")).toBe(true);
  });

  it("cancels a hosting run by its id, as the engine's cancelRelease does, writing no status", async () => {
    state.row = queuedRun(hostingBuildDedupeKey(RELEASE));
    const cancelled = await cancelRun("org-1", "run-1");
    expect(cancelled.id).toBe("run-1");
    expect(state.sets.some((s) => s["status"] === "cancelled")).toBe(true);
    expect(written).toEqual([]);
  });
});
