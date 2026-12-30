import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@cli/session.ts", async () =>
  (await import("./bindings.mjs")).mockSession({
    getAccessToken: vi.fn(async () => "tok"),
    forceRefreshAccessToken: vi.fn(async () => null),
    fetchCloudOrgs: vi.fn(async () => [
      {
        id: "org-1",
        displayName: "Acme",
        role: "admin",
      },
    ]),
    getAuthStatus: vi.fn(async () => ({
      authenticated: true,
    })),
  }),
);
import { run, serveRoutes, useCliCapture } from "./cli-harness.mjs";
const out = useCliCapture();
import fixture from "./fixtures/network-report.json";
const { report, result } = fixture;
beforeEach(() => {
  serveRoutes(out, {
    "GET /network-flows/reports": [report],
    "POST /network-flows/reports/r1/run": result,
  });
});
describe("network-reports", () => {
  it("lists reports", async () => {
    expect(await run("network-reports")).toBe(0);
    expect(out.stdout).toContain("Egress by VPC");
  });
  it("runs a report by name, printing estimates and the group table", async () => {
    expect(await run("network-reports", "egress")).toBe(0);
    expect(out.requests).toEqual([
      "GET /network-flows/reports",
      "POST /network-flows/reports/r1/run",
    ]);
    expect(out.stdout).toContain("Estimated from flow logs");
    expect(out.stdout).toContain("vpc-1");
    expect(out.stdout).toContain("2.0 GB");
  });
  it("prints the server's result for --json", async () => {
    expect(await run("network-reports", "r1", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org-1",
      ...result,
    });
  });
  it("writes the series CSV and refuses an unknown format", async () => {
    expect(await run("network-reports", "r1", "--format", "csv")).toBe(0);
    expect(out.stdout).toContain('"bucket","group","currency","bytes","estimated_cost"');
    expect(await run("network-reports", "r1", "--format", "pdf")).toBe(2);
    expect(out.stderr).toMatch(/pairs-csv/);
  });
});
