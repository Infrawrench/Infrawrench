import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePostgres } from "./helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../db/client", () => ({ db: pg.db }));

const mockDiscover = vi.fn();
vi.mock("../crypto/discovery", () => ({
  discoverCryptoEndpoints: (...a: unknown[]) => mockDiscover(...a),
}));
const mockClaimDue = vi.fn();
const mockStarted = vi.fn();
vi.mock("../crypto/endpoints", () => ({
  claimDueCryptoEndpoints: (...a: unknown[]) => mockClaimDue(...a),
  countCryptoProbesStartedSince: (...a: unknown[]) => mockStarted(...a),
}));
const mockProbe = vi.fn();
vi.mock("../crypto/probe-now", () => ({
  probeAndRecordCryptoEndpoint: (...a: unknown[]) => mockProbe(...a),
}));

const { claimCryptoDiscoveries, organizationsWithDueCryptoProbes, runCryptoEndpointPass } =
  await import("../crypto/pass");

const now = new Date("2026-12-03T12:00:00Z");

beforeEach(() => {
  pg.reset();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockDiscover.mockResolvedValue({ added: 0, updated: 0, removed: 0, omitted: 0 });
  mockStarted.mockResolvedValue(0);
  mockClaimDue.mockResolvedValue([]);
  mockProbe.mockResolvedValue(undefined);
});

describe("claimCryptoDiscoveries", () => {
  it("claims an organization only when its statement moves the timestamp", async () => {
    pg.queueRows([{ id: "org-1" }, { id: "org-2" }]);
    pg.queueRows([{ organizationId: "org-1" }]);
    pg.queueRows([]);
    expect(await claimCryptoDiscoveries(5, now)).toEqual(["org-1"]);
    const [candidates, claim] = pg.queries;
    expect(candidates!.sql).toContain('left join "crypto_settings"');
    expect(candidates!.sql).toContain("nulls first");
    expect(claim!.sql).toContain('on conflict ("organization_id") do update');
    expect(claim!.sql).toMatch(/where .*"last_discovery_at" is null or/);
    // postgres.js relies on Drizzle to encode the timestamp in the conflict
    // predicate too. A raw Date gets as far as Bind, then fails before execution.
    expect(claim!.params.at(-1)).toBe("2026-12-03T06:00:00.000Z");
    expect(claim!.params).not.toContainEqual(expect.any(Date));
  });
});

describe("organizationsWithDueCryptoProbes", () => {
  it("asks only for enabled endpoints of organizations that have not turned probing off", async () => {
    pg.queueRows([{ organizationId: "org-1" }]);
    expect(await organizationsWithDueCryptoProbes(3, now)).toEqual(["org-1"]);
    const { sql } = pg.lastQuery();
    expect(sql).toContain('"crypto_endpoints"."enabled" = $');
    expect(sql).toContain('"crypto_settings"."probing_enabled" is null or');
    expect(sql).toContain("random()");
  });
});

describe("runCryptoEndpointPass", () => {
  const endpoint = (id: string) => ({ id, organizationId: "org-1", host: `${id}.example.com` });

  it("discovers for claimed organizations and probes what is due", async () => {
    pg.queueRows([{ id: "org-1" }]);
    pg.queueRows([{ organizationId: "org-1" }]);
    pg.queueRows([{ organizationId: "org-1" }]);
    mockClaimDue.mockResolvedValue([endpoint("a"), endpoint("b"), endpoint("c")]);
    const outcome = await runCryptoEndpointPass({ now, concurrency: 2 });
    expect(outcome).toEqual({ discovered: 1, probed: 3, errors: 0 });
    expect(mockDiscover).toHaveBeenCalledWith("org-1");
    expect(mockProbe).toHaveBeenCalledTimes(3);
  });

  it("claims no more endpoints than the organization's daily budget has left", async () => {
    pg.queueRows([]);
    pg.queueRows([{ organizationId: "org-1" }]);
    mockStarted.mockResolvedValue(297);
    await runCryptoEndpointPass({ now });
    expect(mockClaimDue).toHaveBeenCalledWith("org-1", 3, now);

    pg.queueRows([]);
    pg.queueRows([{ organizationId: "org-1" }]);
    mockStarted.mockResolvedValue(300);
    await runCryptoEndpointPass({ now });
    expect(mockClaimDue).toHaveBeenLastCalledWith("org-1", 0, now);
  });

  it("never throws: a failed discovery or probe is counted and the rest goes on", async () => {
    pg.queueRows([{ id: "org-1" }, { id: "org-2" }]);
    pg.queueRows([{ organizationId: "org-1" }]);
    pg.queueRows([{ organizationId: "org-2" }]);
    pg.queueRows([{ organizationId: "org-1" }]);
    mockDiscover.mockRejectedValueOnce(new Error("boom"));
    mockClaimDue.mockResolvedValue([endpoint("a"), endpoint("b")]);
    mockProbe.mockRejectedValueOnce(new Error("db down"));
    const outcome = await runCryptoEndpointPass({ now });
    expect(outcome).toEqual({ discovered: 1, probed: 1, errors: 2 });
  });
});
