import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePostgres } from "./helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../db/client", () => ({ db: pg.db }));

const {
  claimCryptoEndpointNow,
  claimDueCryptoEndpoints,
  createCryptoEndpoint,
  deleteCryptoEndpoint,
  readCryptoEndpointTarget,
  recordCryptoEndpointProbe,
  toWireEndpoint,
  updateCryptoEndpoint,
} = await import("../crypto/endpoints");
const { CryptoInputError } = await import("../crypto/errors");
type Row = import("../crypto/endpoints").CryptoEndpointRow;
type ProbeRow = import("../crypto/endpoints").CryptoEndpointProbeRow;

const ID = "5b0c5a53-55a3-4d8b-9d0a-3d2f6f1f7a10";

/** A `crypto_endpoints` row, keys in column order (the fake decodes positionally). */
const endpointRow = (over: Partial<Row> = {}): Row => ({
  id: ID,
  organizationId: "org-1",
  host: "api.example.com",
  port: 443,
  protocol: "tls",
  origin: "manual",
  enabled: true,
  resourcePluginId: null,
  resourceAccountId: null,
  resourceTypeId: null,
  resourceId: null,
  resourceField: null,
  resourceName: null,
  resourceCount: 0,
  createdBy: null,
  lastProbeStartedAt: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  ...over,
});

const settingsRow = (probingEnabled: boolean) => ({
  organizationId: "org-1",
  probingEnabled,
  defaultNewClassicalSeverity: "should-fix",
  lastDiscoveryAt: null,
  discoveredOmitted: 0,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
});

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CryptoInputError);
  return error as InstanceType<typeof CryptoInputError>;
};

beforeEach(() => pg.reset());

describe("readCryptoEndpointTarget", () => {
  it("reads a hostname, host:port and a URL, keeping only host and port", () => {
    expect(readCryptoEndpointTarget({ host: " API.example.com " })).toEqual({
      host: "api.example.com",
      port: 443,
      protocol: "tls",
    });
    expect(readCryptoEndpointTarget({ host: "example.com", protocol: "ssh" }).port).toBe(22);
    expect(readCryptoEndpointTarget({ host: "example.com", port: 8443 }).port).toBe(8443);
    expect(readCryptoEndpointTarget({ host: "https://user:pw@example.com:9443/x?y=1" })).toEqual({
      host: "example.com",
      port: 9443,
      protocol: "tls",
    });
  });

  it("refuses what is not one probeable host", () => {
    for (const input of [
      { host: "" },
      { host: "http://example.com" },
      { host: "*.example.com" },
      { host: "two hosts" },
      { host: "example.com", port: 0 },
      { host: "example.com", port: 70000 },
      { host: "example.com", protocol: "ftp" as never },
    ]) {
      expect(() => readCryptoEndpointTarget(input), JSON.stringify(input)).toThrow(
        CryptoInputError,
      );
    }
  });
});

describe("manual endpoints", () => {
  it("refuses a second manual endpoint for the same target", async () => {
    pg.queueRows([endpointRow()]);
    const error = await refusal(createCryptoEndpoint("org-1", { host: "api.example.com" }, "u1"));
    expect(error.status).toBe(409);
  });

  it("refuses past the organization's cap", async () => {
    pg.queueRows([]);
    pg.queueRows([{ count: 100 }]);
    const error = await refusal(createCryptoEndpoint("org-1", { host: "new.example.com" }, "u1"));
    expect(error.status).toBe(409);
    expect(pg.queries.some((q) => q.sql.startsWith("insert"))).toBe(false);
  });

  it("makes a discovered endpoint manual in place of adding a duplicate", async () => {
    pg.queueRows([endpointRow({ origin: "discovered" })]);
    pg.queueRows([{ count: 0 }]);
    pg.queueRows([]);
    pg.queueRows([
      { endpoint: endpointRow(), createdByName: "Ada", createdByEmail: "ada@example.com" },
    ]);
    pg.queueRows([]);
    await createCryptoEndpoint("org-1", { host: "api.example.com" }, "u1").catch(() => undefined);
    const update = pg.queries.find((q) => q.sql.startsWith("update"));
    expect(update?.sql).toContain('"origin" = $');
    expect(update?.params).toContain("manual");
    expect(pg.queries.some((q) => q.sql.startsWith("insert"))).toBe(false);
  });

  it("only lets a discovered endpoint be turned on or off", async () => {
    pg.queueRows([endpointRow({ origin: "discovered" })]);
    const error = await refusal(updateCryptoEndpoint("org-1", ID, { host: "other.example.com" }));
    expect(error.status).toBe(400);
    pg.queueRows([endpointRow({ origin: "discovered" })]);
    expect((await refusal(deleteCryptoEndpoint("org-1", ID))).status).toBe(409);
    expect(pg.queries.some((q) => q.sql.startsWith("delete"))).toBe(false);
  });

  it("answers 404 for another organization's endpoint", async () => {
    pg.queueRows([]);
    expect((await refusal(deleteCryptoEndpoint("org-2", ID))).status).toBe(404);
    expect(pg.lastQuery().params).toEqual(expect.arrayContaining(["org-2", ID]));
  });

  it("drops what was seen at the old address when a manual endpoint moves", async () => {
    pg.queueRows([endpointRow()]);
    pg.queueRows([]);
    await updateCryptoEndpoint("org-1", ID, { host: "moved.example.com" }).catch(() => undefined);
    const sqls = pg.queries.map((q) => q.sql);
    expect(sqls.some((s) => s.startsWith('delete from "crypto_endpoint_probes"'))).toBe(true);
    const update = pg.queries.find((q) => q.sql.startsWith("update"))!;
    expect(update.params).toContain("moved.example.com");
  });
});

describe("probe claims", () => {
  it("refuses probe now while probing is off or the endpoint is disabled", async () => {
    pg.queueRows([endpointRow()]);
    pg.queueRows([settingsRow(false)]);
    expect((await refusal(claimCryptoEndpointNow("org-1", ID))).message).toMatch(/turned off/);
    pg.queueRows([endpointRow({ enabled: false })]);
    pg.queueRows([settingsRow(true)]);
    expect((await refusal(claimCryptoEndpointNow("org-1", ID))).status).toBe(409);
    expect(pg.queries.some((q) => q.sql.startsWith("update"))).toBe(false);
  });

  it("claims with one conditional update, and refuses inside the cooldown", async () => {
    const now = new Date("2026-12-03T12:00:00Z");
    pg.queueRows([endpointRow()]);
    pg.queueRows([]);
    pg.queueRows([endpointRow({ lastProbeStartedAt: now })]);
    const claimed = await claimCryptoEndpointNow("org-1", ID, now);
    expect(claimed.lastProbeStartedAt).toEqual(now);
    const update = pg.lastQuery();
    expect(update.sql).toContain('"last_probe_started_at" is null or');
    expect(update.sql).toContain("returning");

    pg.queueRows([endpointRow()]);
    pg.queueRows([]);
    pg.queueRows([]);
    expect((await refusal(claimCryptoEndpointNow("org-1", ID, now))).status).toBe(409);
  });

  it("claims due endpoints of one organization, enabled only, skipping locked rows", async () => {
    pg.queueRows([endpointRow()]);
    const now = new Date("2026-12-03T12:00:00Z");
    const claimed = await claimDueCryptoEndpoints("org-1", 5, now);
    expect(claimed).toHaveLength(1);
    const { sql, params } = pg.lastQuery();
    expect(sql).toContain("for update skip locked");
    expect(sql).toContain('"enabled" = $');
    expect(sql).toContain("nulls first");
    expect(params).toEqual(expect.arrayContaining(["org-1", 5]));
    expect(await claimDueCryptoEndpoints("org-1", 0, now)).toEqual([]);
  });
});

describe("probe storage", () => {
  it("stores the named fields, capped, and prunes to the newest few", async () => {
    await recordCryptoEndpointProbe(
      { id: ID, organizationId: "org-1" },
      {
        checkedAt: new Date("2026-12-03T12:00:00Z"),
        tlsVersion: "TLSv1.3",
        negotiatedGroup: "X25519MLKEM768",
        hybridSupported: "yes",
        pqOnlySupported: false,
        certificate: { algorithm: "RSA", keySize: 2048 },
        ssh: { banner: "b".repeat(900), kexAlgorithms: ["a"], hostKeyAlgorithms: [] },
      },
    );
    const [insert, prune] = pg.queries;
    expect(insert!.sql).toContain('insert into "crypto_endpoint_probes"');
    expect(insert!.params).toContain("X25519MLKEM768");
    expect(insert!.params).toContain("b".repeat(200));
    expect(insert!.params).not.toContain("b".repeat(900));
    expect(prune!.sql).toContain('delete from "crypto_endpoint_probes"');
    expect(prune!.sql).toContain("not in");
    expect(prune!.params).toContain(5);
  });

  it("reads a failed probe as unreachable and an unprobed endpoint as not probed", () => {
    const failed: ProbeRow = {
      id: "p1",
      endpointId: ID,
      organizationId: "org-1",
      checkedAt: new Date("2026-12-03T12:00:00Z"),
      tlsVersion: null,
      negotiatedGroup: null,
      hybridSupported: null,
      pqOnlySupported: null,
      certificateAlgorithm: null,
      certificateKeySize: null,
      certificateCurve: null,
      sshBanner: null,
      sshKexAlgorithms: null,
      sshHostKeyAlgorithms: null,
      errorClass: "blocked-address",
    };
    expect(toWireEndpoint(endpointRow(), failed)).toMatchObject({
      status: "unreachable",
      latestProbe: { errorClass: "blocked-address", certificate: null, ssh: null },
    });
    expect(toWireEndpoint(endpointRow(), undefined)).toMatchObject({
      status: "not-probed",
      latestProbe: null,
      resource: null,
    });
    expect(
      toWireEndpoint(endpointRow(), { ...failed, errorClass: null, hybridSupported: "no" }).status,
    ).toBe("vulnerable");
  });
});
