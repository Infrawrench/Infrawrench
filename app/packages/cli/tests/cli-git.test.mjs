import { describe, expect, it, vi } from "vitest";
import { run, serveRoutes, useCliCapture } from "./cli-harness.mjs";

vi.mock("@cli/session.ts", async () =>
  (await import("./bindings.mjs")).mockSession({
    getAccessToken: async () => "test-access",
    forceRefreshAccessToken: async () => null,
    fetchCloudOrgs: async () => [{ id: "org_1", displayName: "Acme", role: "admin" }],
  }),
);

const out = useCliCapture();

describe("git", () => {
  const overview = {
    forgeUrl: "https://ombud.io",
    namespace: { slug: "example", url: "https://ombud.io/example", defaultVisibility: "private" },
    plan: "team",
    limits: { privateRepositories: 8, privateStorageBytes: 2 ** 30, includedStorageBytes: 2 ** 20 },
    usage: {
      repositories: 3,
      publicRepositories: 2,
      privateRepositories: 1,
      storageBytes: 2 ** 28,
      privateStorageBytes: 1536,
    },
  };
  const repositories = [
    {
      fullName: "example/one",
      url: "https://ombud.io/example/one",
      visibility: "private",
      archived: true,
      pushedAt: null,
      openPullRequests: 2,
      sizeBytes: 2 ** 20,
      ci: { status: "future" },
    },
  ];
  it("shows allowances and binary units", async () => {
    serveRoutes(out, { "GET /git": overview });
    expect(await run("git")).toBe(0);
    expect(out.stdout).toContain("1 of 8");
    expect(out.stdout).toContain("1.5 KiB of 1 GiB (1 MiB included, then metered)");
  });
  it("accepts legacy open pull request counts and new CI labels", async () => {
    serveRoutes(out, { "GET /git/repositories": { repositories } });
    expect(await run("git", "repos")).toBe(0);
    expect(out.stdout).toMatch(/example\/one archived\s+private\s+future\s+2\s+never\s+1 MiB/);
  });
  it("keeps extra fields in machine output", async () => {
    serveRoutes(out, { "GET /git/repositories": { repositories, more: false } });
    expect(await run("git", "repos", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", repositories, more: false });
  });
});
