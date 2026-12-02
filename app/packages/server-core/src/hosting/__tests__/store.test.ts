/**
 * The hosting store's checks and shapes that need no database: input rules
 * (repository, branch, location, names), a secret's masking and sealing, and
 * what a branch push asks of Hosting. The rest is the db suite
 * (`src/__tests__/db/hosting-store.test.ts`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../db/client.js", () => ({ db: {} }));

beforeAll(() => {
  process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 3).toString("base64");
});

const { HostingError } = await import("../errors.js");
const {
  checkBranch,
  checkLocation,
  checkName,
  checkRepository,
  checkServiceName,
  locationFromId,
  openHostingSecret,
  sealHostingSecret,
  toHostingVariable,
} = await import("../store.js");
const { hostingPushOf } = await import("../../ci/git-events.js");

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof HostingError ? `${err.kind}: ${err.message}` : `other: ${String(err)}`;
  }
  return null;
};

describe("input checks", () => {
  it("takes a forge repository as owner/name and refuses anything else", () => {
    expect(checkRepository("acme/shop")).toBe("acme/shop");
    expect(checkRepository("  acme/shop  ")).toBe("acme/shop");
    expect(checkRepository(null)).toBeNull();
    expect(checkRepository("   ")).toBeNull();
    expect(refusal(() => checkRepository("acme"))).toMatch(/^bad-request: Repository must be/);
    expect(refusal(() => checkRepository("acme/shop/extra"))).toMatch(/^bad-request/);
    expect(refusal(() => checkRepository("-acme/shop"))).toMatch(/^bad-request: Repository owner/);
  });

  it("takes a branch by git's ref rules", () => {
    expect(checkBranch("feature/new-checkout")).toBe("feature/new-checkout");
    expect(refusal(() => checkBranch("bad..name"))).toMatch(/^bad-request/);
    expect(refusal(() => checkBranch(" "))).toMatch(/^bad-request/);
  });

  it("takes a metro or an area that exists", () => {
    const metro = { kind: "metro" as const, metro: "london", jurisdiction: "UK" as const };
    expect(checkLocation(metro)).toEqual(metro);
    expect(
      refusal(() => checkLocation({ kind: "metro", metro: "atlantis", jurisdiction: null })),
    ).toBe("bad-request: Unknown metro: atlantis");
    expect(
      refusal(() => checkLocation({ kind: "area", area: "western-europe", jurisdiction: null })),
    ).toBeNull();
  });

  it("reads app.yml's location words", () => {
    expect(locationFromId("london", null)).toEqual({
      kind: "metro",
      metro: "london",
      jurisdiction: null,
    });
    expect(locationFromId("western-europe", "EU")).toEqual({
      kind: "area",
      area: "western-europe",
      jurisdiction: "EU",
    });
    expect(locationFromId("nowhere", null)).toBeNull();
  });

  it("trims names and bounds them", () => {
    expect(checkName("  Shop ", "Name")).toBe("Shop");
    expect(refusal(() => checkName("", "Name"))).toBe("bad-request: Name is required");
    expect(refusal(() => checkName("x".repeat(101), "Name"))).toMatch(/longer than 100/);
  });
});

describe("service names", () => {
  it("agree with app.yml's rule (client-core's validateHostingServiceName)", async () => {
    const { validateHostingServiceName } = await import("@infrawrench/client-core");
    for (const name of ["web", "api", "www", "static", "my-api-2"]) {
      expect(validateHostingServiceName(name)).toBeNull();
      expect(checkServiceName(`  ${name} `)).toBe(name);
    }
    for (const name of ["Web", "a--b", "-a", "a_b", "a".repeat(41)]) {
      const problem = validateHostingServiceName(name);
      expect(problem).not.toBeNull();
      expect(refusal(() => checkServiceName(name))).toBe(`bad-request: Name: ${problem}`);
    }
    expect(refusal(() => checkServiceName(undefined))).toBe("bad-request: Name is required");
    expect(refusal(() => checkServiceName("  "))).toBe("bad-request: Name is required");
  });
});

describe("secrets", () => {
  const row = {
    id: "var-1",
    organizationId: "org-1",
    projectId: "p-1",
    environmentId: null,
    serviceId: null,
    name: "API_KEY",
    kind: "secret",
    plainValue: null,
    databaseId: null,
    databaseOutput: null,
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };

  it("are shown as set, never as their value", async () => {
    const sealedValue = await sealHostingSecret("var-1", "sk_live_value");
    const shown = toHostingVariable({ ...row, sealedValue } as never);
    expect(shown.value).toEqual({ kind: "secret", set: true });
    expect(JSON.stringify(shown)).not.toContain("sk_live_value");
    expect(JSON.stringify(shown)).not.toContain(sealedValue);
  });

  it("seal to their own row and open only there", async () => {
    const sealed = await sealHostingSecret("var-1", "sk_live_value");
    expect(sealed).not.toContain("sk_live_value");
    expect(await openHostingSecret("var-1", sealed)).toBe("sk_live_value");
    await expect(openHostingSecret("var-2", sealed)).rejects.toThrow();
  });
});

describe("what a push asks of Hosting", () => {
  const repository = {
    id: "repo-1",
    namespace: "acme",
    name: "shop",
    defaultBranch: "main",
    organizationId: "org-1",
  };
  const sha = "a".repeat(40);

  it("names the repository, the branch and its new commit", () => {
    expect(
      hostingPushOf({
        kind: "push",
        repository,
        ref: "refs/heads/feature/x",
        before: null,
        after: sha,
        forced: false,
        pusher: "astrid",
      }),
    ).toEqual({
      repository: "acme/shop",
      branch: "feature/x",
      commitSha: sha,
      commitMessage: null,
      pusher: "astrid",
    });
  });

  it("passes a deleted branch as a null commit", () => {
    expect(
      hostingPushOf({
        kind: "push",
        repository,
        ref: "refs/heads/feature/x",
        before: sha,
        after: "0".repeat(40),
        forced: false,
        deleted: true,
        pusher: null,
      }),
    ).toMatchObject({ branch: "feature/x", commitSha: null });
  });

  it("asks nothing of a tag", () => {
    expect(
      hostingPushOf({
        kind: "push",
        repository,
        ref: "refs/tags/v1",
        before: null,
        after: sha,
        forced: false,
        pusher: null,
      }),
    ).toBeNull();
  });
});
