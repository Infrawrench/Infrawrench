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

const dates = ["--from", "2026-11-01", "--to", "2026-11-30"];
const period = "from=2026-11-01&to=2026-11-30";
const lastBody = () => JSON.parse(fetch.mock.calls.at(-1)[1].body);

describe("AI spend attribution", () => {
  const dimensions = [{ key: "team id", future: true }];
  const stats = {
    providers: [
      {
        provider: "test",
        currency: "USD",
        billedAmount: 10,
        attributedAmount: 9,
        unattributedAmount: 1,
      },
    ],
    sources: [
      {
        name: "api",
        requests: 3,
        matchedRequests: 2,
        ambiguousRequests: 1,
        unmatchedRequests: 0,
        coveragePercent: null,
      },
    ],
  };
  const spend = {
    tagKey: "caller",
    rows: [{ value: "Infrastructure", amount: 9, currency: "USD" }],
  };
  const routes = {
    "GET /ai-attribution/dimensions": { dimensions },
    ["GET /ai-attribution/stats?" + period]: stats,
    ["GET /ai-attribution/spend?" + period + "&dimension=team%20id"]: spend,
  };
  it("selects the first dimension and prints match rates and a cost chart", async () => {
    serveRoutes(out, routes);
    expect(await run("ai-spend", ...dates)).toBe(0);
    expect(out.stdout).toContain("66.7%");
    expect(out.stdout).toContain("Infrastructure");
    expect(out.stdout).toContain("$9.00");
  });
  it("retains raw dimension fields and escapes the spend request", async () => {
    serveRoutes(out, routes);
    expect(await run("ai-spend", "team id", ...dates, "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      from: dates[1],
      to: dates[3],
      dimensions,
      stats,
      spend,
    });
  });
  it("keeps spend null without a dimension and skips the spend request", async () => {
    serveRoutes(out, { ...routes, "GET /ai-attribution/dimensions": { dimensions: [] } });
    expect(await run("ai-spend", ...dates, "--json")).toBe(0);
    expect(out.requests).toHaveLength(2);
    expect(JSON.parse(out.stdout).spend).toBeNull();
  });
  it("rejects unknown dimensions before requesting spend", async () => {
    serveRoutes(out, routes);
    expect(await run("ai-spend", "typo")).toBe(1);
    expect(out.stderr).toContain("Known: team id.");
    expect(out.requests).toHaveLength(1);
  });
  it("lists paused sources with collection errors", async () => {
    serveRoutes(out, {
      "GET /ai-attribution/sources": {
        sources: [
          {
            name: "Log",
            enabled: false,
            sourceKindId: "ai",
            accountName: null,
            collectedThrough: null,
            lastError: "fetch failed",
          },
        ],
      },
    });
    expect(await run("ai-spend", "sources")).toBe(0);
    expect(out.stdout).toContain("Log (paused)");
    expect(out.stdout).toContain("fetch failed");
  });
});
describe("scenario models", () => {
  const model = {
    id: "sc1",
    name: "Winter sale",
    currency: "USD",
    description: null,
    adjustments: [
      {
        kind: "rate_change",
        label: "Rate",
        startDate: "2026-12-01",
        endDate: null,
        percent: 10,
        period: null,
        amountCents: null,
        currency: null,
        scope: [{ dimension: "provider", op: "in", values: ["a", "b"] }],
      },
    ],
  };
  const forecast = [
    { bucket: "2026-12-01", amount: 10 },
    { bucket: "2026-12-02", amount: 20 },
  ];
  const routes = {
    "GET /cost-scenarios": { models: [model] },
    "POST /costs/query": {
      currencies: ["USD"],
      forecast,
      scenario: {
        points: forecast.map((p) => ({ ...p, amount: p.amount * 1.1 })),
        contributions: [{ label: "Rate", kind: "rate_change", amount: 3 }],
        outOfScope: [],
        convertedFrom: "GBP",
      },
    },
  };
  it("describes the scope and rate adjustment", async () => {
    serveRoutes(out, routes);
    expect(await run("scenarios")).toBe(0);
    expect(out.stdout).toContain("+10% from 2026-12-01");
    expect(out.stdout).toContain("provider ∈ a|b");
  });
  it("compares a projection with the trend using a named scenario", async () => {
    serveRoutes(out, routes);
    expect(await run("scenarios", "winter", "sale", ...dates)).toBe(0);
    expect(lastBody()).toEqual({
      from: dates[1],
      to: dates[3],
      binning: "daily",
      groupBy: "none",
      filters: [],
      topN: 1,
      comparePreviousPeriod: false,
      forecast: true,
      scenarioModelId: model.id,
    });
    expect(out.stdout).toContain("$30.00");
    expect(out.stdout).toContain("+$3.00");
    expect(out.stdout).toContain("rate change");
    expect(out.stdout).toContain("converted from GBP");
  });
  it("returns the raw scenario points for JSON consumers", async () => {
    serveRoutes(out, routes);
    expect(await run("scenarios", "sc1", ...dates, "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      from: dates[1],
      to: dates[3],
      ...routes["POST /costs/query"],
    });
  });
  it("rejects an unknown scenario without submitting a query", async () => {
    serveRoutes(out, routes);
    expect(await run("scenarios", "Winter")).toBe(2);
    expect(out.stderr).toContain('Scenario models: "Winter sale"');
    expect(out.requests).toHaveLength(1);
  });
});
describe("billing rule previews", () => {
  const rule = {
    id: "r",
    name: "Volume rate",
    description: null,
    enabled: true,
    priority: 2,
    match: { tagKey: "env", tagValue: "prod" },
    adjustment: {
      kind: "tiered",
      tierMode: "volume",
      tiers: [
        { upTo: 100, percent: 10 },
        { upTo: null, percent: -1 },
      ],
      currency: "EUR",
    },
    managedAccountIds: ["c"],
    createdAt: "2026",
    updatedAt: "2026",
  };
  const preview = {
    from: "2026-11-01",
    to: "2026-11-30",
    collected: { EUR: 20 },
    before: { EUR: 20 },
    after: { EUR: 22 },
    warnings: ["cap applied"],
    expressionFailures: [],
    changes: [
      { pluginId: "p", service: "VM", accountName: "dev", currency: "EUR", before: 20, after: 22 },
    ],
  };
  const routes = {
    "GET /billing-rules": [rule],
    "GET /managed-accounts": [{ name: "North", id: "c" }],
    "POST /billing-rules/preview": preview,
  };
  it("prints the invoice scope, tier boundaries and tag selector", async () => {
    serveRoutes(out, routes);
    expect(await run("billing-rules", "volume", "rate")).toBe(0);
    expect(out.stdout).toContain(
      "whole-volume tiers on monthly EUR spend: <100 +10%, above -1% on tag env=prod",
    );
    expect(out.stdout).toContain("invoices of c");
  });
  it("previews a customer month without writing a rule", async () => {
    serveRoutes(out, routes);
    expect(
      await run("billing-rules", "preview", "r", "--customer", "north", "--month", "2026-11"),
    ).toBe(0);
    expect(lastBody()).toEqual({ ruleId: "r", managedAccountId: "c", month: "2026-11" });
    expect(out.stdout).toContain("+2.00 EUR");
    expect(out.stdout).toContain("cap applied");
    expect(out.requests).toEqual(Object.keys(routes));
  });
  it("includes the resolved rule alongside the unmodified preview", async () => {
    serveRoutes(out, routes);
    expect(await run("billing-rules", "preview", "vol", "--json")).toBe(0);
    expect(lastBody()).toEqual({ ruleId: "r" });
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      rule: { id: "r", name: "Volume rate" },
      ...preview,
    });
  });
});
