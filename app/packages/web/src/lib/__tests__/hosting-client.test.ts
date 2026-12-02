import { beforeEach, describe, expect, it, vi } from "vitest";

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
const apiPut = vi.fn();
const apiDelete = vi.fn();
vi.mock("../api", () => ({
  apiGet: (...args: unknown[]) => apiGet(...args),
  apiPost: (...args: unknown[]) => apiPost(...args),
  apiPatch: (...args: unknown[]) => apiPatch(...args),
  apiPut: (...args: unknown[]) => apiPut(...args),
  apiDelete: (...args: unknown[]) => apiDelete(...args),
}));
const fetchPluginCatalog = vi.fn();
vi.mock("../plugin-catalog", () => ({
  fetchPluginCatalog: (...args: unknown[]) => fetchPluginCatalog(...args),
}));

import { createWebHostingClient } from "../hosting-client";

const BASE = "/api/org/org1/hosting";

beforeEach(() => {
  for (const fn of [apiGet, apiPost, apiPatch, apiPut, apiDelete, fetchPluginCatalog]) {
    fn.mockReset();
  }
});

describe("createWebHostingClient", () => {
  const client = createWebHostingClient("org1");

  it("lists projects and unwraps the list", async () => {
    apiGet.mockResolvedValue({ projects: [{ id: "p" }] });
    expect(await client.listProjects()).toEqual([{ id: "p" }]);
    expect(apiGet).toHaveBeenCalledWith(`${BASE}/projects`);
  });

  it("only sends query values that are set", async () => {
    apiGet.mockResolvedValue({ placements: [] });
    await client.placements();
    expect(apiGet).toHaveBeenLastCalledWith(`${BASE}/placements`);
    await client.placements("lon");
    expect(apiGet).toHaveBeenLastCalledWith(`${BASE}/placements?location=lon`);
  });

  it("encodes ids in paths", async () => {
    apiPatch.mockResolvedValue({});
    await client.updateService("p/1", "s 1", { name: "web" });
    expect(apiPatch).toHaveBeenCalledWith(`${BASE}/projects/p%2F1/services/s%201`, {
      name: "web",
    });
  });

  it("puts the whole route table and unwraps it", async () => {
    apiPut.mockResolvedValue({ routes: [] });
    expect(await client.replaceRoutes("p", "e", [])).toEqual([]);
    expect(apiPut).toHaveBeenCalledWith(`${BASE}/projects/p/environments/e/routes`, { routes: [] });
  });

  it("posts release actions to the release", async () => {
    apiPost.mockResolvedValue({});
    await client.applyRelease("p", "r");
    await client.cancelRelease("p", "r");
    await client.rollback("p", "r");
    await client.promote("p", "r");
    expect(apiPost.mock.calls.map((c) => c[0])).toEqual([
      `${BASE}/projects/p/releases/r/apply`,
      `${BASE}/projects/p/releases/r/cancel`,
      `${BASE}/projects/p/releases/r/rollback`,
      `${BASE}/projects/p/releases/r/promote`,
    ]);
  });

  it("deploys, canaries and ends the skew window on the environment", async () => {
    apiPost.mockResolvedValue({});
    await client.deploy("p", "e", { planOnly: true });
    await client.canary("p", "e", { releaseId: "r", weight: 10 });
    await client.revokePins("p", "e");
    await client.resolveLocation("p", "e", { kind: "inherit" } as never);
    expect(apiPost.mock.calls.map((c) => c[0])).toEqual([
      `${BASE}/projects/p/environments/e/deploy`,
      `${BASE}/projects/p/environments/e/canary`,
      `${BASE}/projects/p/environments/e/revoke-pins`,
      `${BASE}/projects/p/environments/e/resolve-location`,
    ]);
  });

  it("reads logs with only the filters given", async () => {
    apiGet.mockResolvedValue({ lines: [], cursor: null });
    await client.logs("p", "e", { level: "error", after: "c1", limit: 50 });
    expect(apiGet).toHaveBeenCalledWith(
      `${BASE}/projects/p/environments/e/logs?after=c1&level=error&limit=50`,
    );
  });

  it("deletes and moves databases", async () => {
    apiPost.mockResolvedValue({});
    await client.moveDatabase("p", "d", "acc");
    await client.deleteDatabase("p", "d");
    expect(apiPost).toHaveBeenCalledWith(`${BASE}/projects/p/databases/d/move`, {
      accountId: "acc",
    });
    expect(apiDelete).toHaveBeenCalledWith(`${BASE}/projects/p/databases/d`);
  });

  it("adds, verifies and removes domains", async () => {
    apiPost.mockResolvedValue({});
    await client.addDomain("p", "e", "shop.example.com");
    await client.verifyDomain("p", "e", "dom");
    await client.removeDomain("p", "e", "dom");
    expect(apiPost).toHaveBeenNthCalledWith(1, `${BASE}/projects/p/environments/e/domains`, {
      hostname: "shop.example.com",
    });
    expect(apiPost).toHaveBeenNthCalledWith(
      2,
      `${BASE}/projects/p/environments/e/domains/dom/verify`,
    );
    expect(apiDelete).toHaveBeenCalledWith(`${BASE}/projects/p/environments/e/domains/dom`);
  });

  it("lists account resources by their row id, which the engine reads them by", async () => {
    apiGet.mockResolvedValue([
      { id: "row1", externalId: "db-123", displayName: "orders", resourceTypeId: "rds" },
      { id: "row2", externalId: null, displayName: "cache", resourceTypeId: "redis" },
    ]);
    expect(await client.listAccountResources!("acc")).toEqual([
      { id: "row1", displayName: "orders", resourceTypeId: "rds" },
      { id: "row2", displayName: "cache", resourceTypeId: "redis" },
    ]);
    expect(apiGet).toHaveBeenCalledWith("/api/org/org1/accounts/acc/resources");
  });

  it("reads plugin logos from the catalog", async () => {
    fetchPluginCatalog.mockResolvedValue([{ id: "aws", logoSvg: "<svg/>" }]);
    expect(await client.pluginLogos!()).toEqual({ aws: "<svg/>" });
    expect(fetchPluginCatalog).toHaveBeenCalledWith("org1");
  });
});
