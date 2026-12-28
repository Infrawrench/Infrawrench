import { hostClient, hostPlugin } from "@infrawrench/plugin-base/effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostServices } from "@infrawrench/plugin-base";
import { createMockResource } from "@infrawrench/plugin-base/test-harness";
import { billingChunks, CapellaClient } from "../client.js";
import { CapellaApiError, joinId, splitId } from "../api.js";
import { plugin } from "../plugin.js";
import { mapComponent, parseStatusFeed } from "../status-feed.js";
import { capellaTerraformExport } from "../terraform.js";
import { RESOURCE_TYPES, T } from "../resource-types.js";
import { mockFetch } from "./helpers.js";

const O = "/v4/organizations/org-1";
const P = `${O}/projects/p1`;
const page = (data: unknown[], last = 1, pageNo = 1) => ({
  data,
  cursor: { pages: { page: pageNo, last, perPage: 100, totalItems: data.length } },
});

const CLUSTER = {
  id: "c1",
  name: "prod",
  cloudProvider: { type: "aws", region: "us-east-1", cidr: "10.0.0.0/23" },
  couchbaseServer: { version: "7.6.2" },
  serviceGroups: [
    {
      node: { compute: { cpu: 4, ram: 16 }, disk: { type: "gp3", storage: 50, iops: 3000 } },
      numOfNodes: 3,
      services: ["data", "query"],
    },
    { node: { compute: { cpu: 8, ram: 32 } }, numOfNodes: 2, services: ["index"] },
  ],
  availability: { type: "multi" },
  support: { plan: "developer pro", timezone: "ET" },
  currentState: "healthy",
  deletionProtection: false,
  connectionString: "cb.abc.cloud.couchbase.com",
};
const FREE = { ...CLUSTER, id: "f1", name: "free", support: { plan: "free" }, serviceGroups: [] };

function secretsStore() {
  const store = new Map<string, string>();
  const secrets: NonNullable<HostServices["secrets"]> = {
    getPlaintext: async (id, key) => store.get(`${id}|${key}`) ?? null,
    setPlaintext: async (id, key, value) => {
      store.set(`${id}|${key}`, value);
    },
  };
  return { store, secrets };
}

afterEach(() => vi.unstubAllGlobals());

describe("CapellaClient", () => {
  it("walks pages and sends the bearer key", async () => {
    const { calls } = mockFetch({
      [`GET ${O}/projects`]: (url: URL) =>
        url.searchParams.get("page") === "1"
          ? page([{ id: "p1", name: "One" }], 2, 1)
          : page([{ id: "p2", name: "Two" }], 2, 2),
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    const projects = await client.listResources(T.project, "acc");
    expect(projects.map((p) => p.externalId)).toEqual(["p1", "p2"]);
    expect(calls[0]!.headers["Authorization"]).toBe("Bearer k");
    expect(projects[0]!.fields["organizationId"]).toBe("org-1");
  });

  it("maps clusters, totals nodes across service groups and spots the free tier", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER, FREE]),
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    const [prod, free] = await client.listResources(T.cluster, "acc");
    expect(prod!.fields).toMatchObject({
      compute: "4/16",
      nodes: 3,
      totalNodes: 5,
      vcpus: 4,
      freeTier: false,
      region: "us-east-1",
    });
    expect(free!.fields["freeTier"]).toBe(true);
  });

  it("uses the freeTier paths for a free cluster's buckets and turn-off", async () => {
    const { calls } = mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([FREE]),
      [`GET ${P}/clusters/f1/buckets/freeTier`]: {
        data: [{ id: "YjE=", name: "b1", stats: { itemCount: 0 } }],
      },
      [`DELETE ${P}/clusters/freeTier/f1/activationState`]: null,
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    const buckets = await client.listResources(T.bucket, "acc");
    expect(buckets[0]!.externalId).toBe("p1/f1/YjE%3D");
    expect(splitId(buckets[0]!.externalId!, 3)[2]).toBe("YjE=");
    await client.invokeAction(
      T.cluster,
      `acc:${T.cluster}:${joinId("p1", "f1")}`,
      "turn-off",
      "acc",
    );
    expect(calls.at(-1)!.url.pathname).toBe(`${P}/clusters/freeTier/f1/activationState`);
  });

  it("keeps a new credential's password and builds a couchbases:// URI", async () => {
    const { store, secrets } = secretsStore();
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${P}/clusters/c1`]: CLUSTER,
      [`POST ${P}/clusters/c1/users`]: { id: "u1", password: "Gen3rated!" },
      [`GET ${P}/clusters/c1/users`]: page([
        { id: "u1", name: "app", access: [{ privileges: ["data_reader"] }] },
      ]),
    });
    const client = hostClient(
      new CapellaClient({ apiKey: "k", organizationId: "org-1" }, { secrets }),
    );
    const r = await client.createResource(T.credential, "acc", {
      cluster: joinId("p1", "c1"),
      name: "app",
      access: "read",
      buckets: "",
    });
    const id = "resource" in r ? r.resource.id : r.id;
    expect([...store.values()]).toEqual(["Gen3rated!"]);
    expect(await client.resolveOutput(T.credential, id, "connectionString", "acc")).toBe(
      "couchbases://app:Gen3rated!@cb.abc.cloud.couchbase.com",
    );
  });

  it("puts the schedule and falls back to POST when none exists", async () => {
    const { calls } = mockFetch({
      [`PUT ${P}/clusters/c1/onOffSchedule`]: new Response('{"message":"not found"}', {
        status: 404,
      }),
      [`POST ${P}/clusters/c1/onOffSchedule`]: null,
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    await client.executeNoSqlCommand(T.cluster, `acc:${T.cluster}:p1/c1`, "acc", "set-schedule", [
      JSON.stringify({
        timezone: "US/Eastern",
        days: '["monday","tuesday"]',
        fromHour: "8",
        toHour: "20",
      }),
    ]);
    const body = calls.at(-1)!.body as { days: Array<{ day: string; state: string }> };
    expect(calls.at(-1)!.method).toBe("POST");
    expect(body.days.find((d) => d.day === "monday")).toMatchObject({
      state: "custom",
      from: { hour: 8 },
      to: { hour: 20 },
    });
    expect(body.days.find((d) => d.day === "sunday")).toEqual({ day: "sunday", state: "off" });
  });

  it("attributes cost to clusters and leaves only the remainder unattributed", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER, FREE]),
      [`POST ${P}/clusters/c1/billing`]: {
        data: {
          billingCurrency: "USD",
          periods: [
            {
              startDate: "2026-09-01",
              endDate: "2026-09-01",
              categories: [{ category: "operationalComputeAndStorage", currencySpend: 10 }],
            },
          ],
        },
      },
      [`POST ${O}/billing`]: {
        data: {
          billingCurrency: "USD",
          periods: [
            {
              startDate: "2026-09-01",
              endDate: "2026-09-01",
              categories: [
                { category: "operationalComputeAndStorage", currencySpend: 10 },
                { category: "appServicesComputeAndStorage", currencySpend: 2.5 },
              ],
            },
          ],
        },
      },
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    const rows = await client.fetchCostData("acc", {
      fromDate: "2026-09-01",
      toDate: "2026-09-01",
    });
    expect(rows).toEqual([
      {
        date: "2026-09-01",
        service: "Operational compute and storage",
        region: "us-east-1",
        resourceId: "c1",
        tags: { project: "p1", cluster: "prod" },
        currency: "USD",
        amount: 10,
      },
      { date: "2026-09-01", service: "App Services", currency: "USD", amount: 2.5 },
    ]);
  });

  it("never asks for a whole month, whose answer the document disagrees with itself about", () => {
    expect(billingChunks("2026-08-30", "2026-10-02")).toEqual([
      { start: "2026-08-30", end: "2026-08-31" },
      { start: "2026-09-01", end: "2026-09-15" },
      { start: "2026-09-16", end: "2026-09-30" },
      { start: "2026-10-01", end: "2026-10-02" },
    ]);
    expect(billingChunks("2026-02-10", "2026-02-20")).toEqual([
      { start: "2026-02-10", end: "2026-02-15" },
      { start: "2026-02-16", end: "2026-02-20" },
    ]);
    expect(billingChunks("2026-09-16", "2026-09-16")).toEqual([
      { start: "2026-09-16", end: "2026-09-16" },
    ]);
  });

  describe("billing periods", () => {
    /** Spends 10 on each day asked for, or, for a whole month, what the document's examples show. */
    const billing =
      (wholeMonthIsOnePeriod: boolean) =>
      (_url: URL, init: RequestInit): unknown => {
        const asked: { startDate: string; endDate: string } = JSON.parse(String(init.body));
        const { startDate, endDate } = asked;
        const start = Number(startDate.slice(8));
        const end = Number(endDate.slice(8));
        const categories = (amount: number) => [
          { category: "operationalComputeAndStorage", currencySpend: amount },
        ];
        const periods =
          wholeMonthIsOnePeriod && start === 1 && end === 30
            ? [{ startDate, endDate, categories: categories(10 * end) }]
            : Array.from({ length: end - start + 1 }, (_, i) => {
                const date = `${startDate.slice(0, 8)}${String(start + i).padStart(2, "0")}`;
                return { startDate: date, endDate: date, categories: categories(10) };
              });
        return { data: { billingCurrency: "USD", periods } };
      };

    it.each([
      ["answers a whole month with one period", true],
      ["answers a whole month day by day", false],
    ])("costs a complete month when the API %s", async (_name, wholeMonthIsOnePeriod) => {
      mockFetch({
        [`GET ${O}/projects`]: page([{ id: "p1" }]),
        [`GET ${P}/clusters`]: page([CLUSTER]),
        [`POST ${P}/clusters/c1/billing`]: billing(wholeMonthIsOnePeriod),
        [`POST ${O}/billing`]: billing(wholeMonthIsOnePeriod),
      });
      const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
      const rows = await client.fetchCostData("acc", {
        fromDate: "2026-09-01",
        toDate: "2026-09-30",
      });
      expect(new Set(rows.map((r) => r.date)).size).toBe(30);
      expect(rows.reduce((sum, r) => sum + r.amount, 0)).toBe(300);
      // Everything is the cluster's, so nothing is left over as unattributed.
      expect(rows.every((r) => r.resourceId === "c1")).toBe(true);
    });

    it("refuses billing answered with no periods rather than read it as no spend", async () => {
      const noPeriods = { data: { billingCurrency: "USD" } };
      const routes = (cluster: unknown, org: unknown) => ({
        [`GET ${O}/projects`]: page([{ id: "p1" }]),
        [`GET ${P}/clusters`]: page([CLUSTER]),
        [`POST ${P}/clusters/c1/billing`]: cluster,
        [`POST ${O}/billing`]: org,
      });
      const range = { fromDate: "2026-09-01", toDate: "2026-09-02" };
      const fine = { data: { billingCurrency: "USD", periods: [] } };

      mockFetch(routes(noPeriods, fine));
      await expect(
        hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" })).fetchCostData(
          "acc",
          range,
        ),
      ).rejects.toThrow("is not a list");

      mockFetch(routes(fine, noPeriods));
      await expect(
        hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" })).fetchCostData(
          "acc",
          range,
        ),
      ).rejects.toThrow("is not a list");
    });

    it("still leaves a cluster the key may not read to the unattributed remainder", async () => {
      mockFetch({
        [`GET ${O}/projects`]: page([{ id: "p1" }]),
        [`GET ${P}/clusters`]: page([CLUSTER]),
        [`POST ${P}/clusters/c1/billing`]: new Response('{"message":"no"}', { status: 403 }),
        [`POST ${O}/billing`]: {
          data: {
            billingCurrency: "USD",
            periods: [
              {
                startDate: "2026-09-01",
                endDate: "2026-09-01",
                categories: [{ category: "operationalComputeAndStorage", currencySpend: 7 }],
              },
            ],
          },
        },
      });
      const rows = await hostClient(
        new CapellaClient({ apiKey: "k", organizationId: "org-1" }),
      ).fetchCostData("acc", { fromDate: "2026-09-01", toDate: "2026-09-01" });
      expect(rows.map((r) => [r.resourceId, r.amount])).toEqual([[undefined, 7]]);
    });

    it("refuses a period that is not a single day rather than read it as no spend", async () => {
      const span = {
        data: {
          billingCurrency: "USD",
          periods: [
            {
              startDate: "2026-09-01",
              endDate: "2026-09-02",
              categories: [{ category: "operationalComputeAndStorage", currencySpend: 20 }],
            },
          ],
        },
      };
      mockFetch({
        [`GET ${O}/projects`]: page([{ id: "p1" }]),
        [`GET ${P}/clusters`]: page([]),
        [`POST ${O}/billing`]: span,
      });
      const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
      await expect(
        client.fetchCostData("acc", { fromDate: "2026-09-01", toDate: "2026-09-02" }),
      ).rejects.toThrow(/2026-09-01 to 2026-09-02/);
    });
  });

  it("reads prepaid credits and surfaces a 403 as an access error", async () => {
    mockFetch({
      [`GET ${O}/billing/prePaidCredits`]: {
        data: [
          {
            id: "cr1",
            creditName: "Annual",
            total: 1000,
            remaining: 400,
            expirationDate: "2027-01-01T00:00:00Z",
          },
        ],
      },
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    expect(await client.fetchCreditBalance("acc")).toEqual([
      {
        key: "cr1",
        label: "Annual",
        remaining: 400,
        currency: "USD",
        granted: 1000,
        expiresAt: "2027-01-01T00:00:00Z",
      },
    ]);
    mockFetch({
      [`GET ${O}/billing/prePaidCredits`]: new Response('{"message":"forbidden"}', { status: 403 }),
    });
    await expect(client.fetchCreditBalance("acc")).rejects.toThrow(/Organization Owner/);
  });

  it("reads every page of prepaid credits", async () => {
    const credit = (id: string) => ({ id, creditName: id, total: 100, remaining: 50 });
    const { calls } = mockFetch({
      [`GET ${O}/billing/prePaidCredits`]: (url: URL) =>
        url.searchParams.get("page") === "1"
          ? page([credit("cr1")], 2, 1)
          : page([credit("cr2")], 2, 2),
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    const credits = await client.fetchCreditBalance("acc");
    expect(credits.map((c) => c.key)).toEqual(["cr1", "cr2"]);
    expect(calls.map((c) => c.url.searchParams.get("page"))).toEqual(["1", "2"]);
  });

  it("refuses a page of prepaid credits with no list rather than report no credits", async () => {
    mockFetch({ [`GET ${O}/billing/prePaidCredits`]: { items: [] } });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    await expect(client.fetchCreditBalance("acc")).rejects.toThrow("is not a list");
  });

  it("sets flush on a new bucket through flushEnabled, not the deprecated flush", async () => {
    const { calls } = mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`POST ${P}/clusters/c1/buckets`]: { id: "YjE=" },
    });
    const client = hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
    await client.createResource(T.bucket, "acc", {
      cluster: joinId("p1", "c1"),
      name: "b1",
      flushEnabled: "true",
    });
    const body = calls.at(-1)!.body as Record<string, unknown>;
    expect(body["flushEnabled"]).toBe(true);
    expect(body).not.toHaveProperty("flush");
  });

  it("maps 401 to a status-carrying error", async () => {
    mockFetch({ [`GET ${O}/projects`]: new Response('{"message":"bad key"}', { status: 401 }) });
    const err = await hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }))
      .listResources(T.project, "acc")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CapellaApiError);
    expect((err as CapellaApiError).status).toBe(401);
  });

  it("lists organizations for the credential picker", async () => {
    mockFetch({ "GET /v4/organizations": { data: [{ id: "org-1", name: "Acme" }] } });
    expect(
      await hostPlugin(plugin).listCredentialOptions!("organizationId", { apiKey: "k" }),
    ).toEqual([{ id: "org-1", label: "Acme", description: "org-1" }]);
  });
});

describe("list reads the host prunes on", () => {
  const client = () => hostClient(new CapellaClient({ apiKey: "k", organizationId: "org-1" }));
  const OLD_CAP = 50;

  it("reads past the old 50 page cap", async () => {
    const { calls } = mockFetch({
      [`GET ${O}/projects`]: (url: URL) => {
        const n = Number(url.searchParams.get("page"));
        return page([{ id: `p${n}` }], OLD_CAP + 1, n);
      },
    });
    const projects = await client().listResources(T.project, "acc");
    expect(projects).toHaveLength(OLD_CAP + 1);
    expect(calls).toHaveLength(OLD_CAP + 1);
  });

  it("refuses a list that never ends, after exactly 100 pages", async () => {
    const { calls } = mockFetch({
      [`GET ${O}/projects`]: (url: URL) => {
        const n = Number(url.searchParams.get("page"));
        return page([{ id: `p${n}` }], n + 1, n);
      },
    });
    await expect(client().listResources(T.project, "acc")).rejects.toThrow(
      "has more than Infrawrench reads",
    );
    expect(calls).toHaveLength(100);
  });

  it("refuses a first page with its key renamed", async () => {
    mockFetch({ [`GET ${O}/projects`]: { items: [{ id: "p1" }] } });
    await expect(client().listResources(T.project, "acc")).rejects.toThrow("is not a list");
  });

  it("refuses a later page with its key renamed", async () => {
    mockFetch({
      [`GET ${O}/projects`]: (url: URL) =>
        url.searchParams.get("page") === "1" ? page([{ id: "p1" }], 2, 1) : { items: [] },
    });
    await expect(client().listResources(T.project, "acc")).rejects.toThrow("is not a list");
  });

  it("carries the refusal through the catches around a cluster's lists", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${P}/clusters/c1/users`]: { items: [] },
    });
    await expect(client().listResources(T.credential, "acc")).rejects.toThrow("is not a list");
  });

  it("carries the refusal through the catch around a project's clusters", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: { items: [] },
    });
    await expect(client().listResources(T.cluster, "acc")).rejects.toThrow("is not a list");
  });

  it.each([
    ["buckets", T.bucket, `${P}/clusters/c1/buckets`],
    ["backups", T.backup, `${P}/clusters/c1/backups`],
    ["private endpoints", T.privateEndpoint, `${P}/clusters/c1/privateEndpointService/endpoints`],
  ])("refuses %s answered without their list", async (_name, typeId, route) => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${route}`]: { items: [] },
    });
    await expect(client().listResources(typeId, "acc")).rejects.toThrow("is not a list");
  });

  it("refuses a free cluster's buckets answered without their list", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([FREE]),
      [`GET ${P}/clusters/f1/buckets/freeTier`]: { items: [] },
    });
    await expect(client().listResources(T.bucket, "acc")).rejects.toThrow("is not a list");
  });

  it("refuses a bucket's scopes answered without their list", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${P}/clusters/c1/buckets`]: { data: [{ id: "YjE=", name: "b1" }] },
      [`GET ${P}/clusters/c1/buckets/YjE%3D/scopes`]: { items: [] },
    });
    await expect(client().listResources(T.scope, "acc")).rejects.toThrow("is not a list");
  });

  it("still reads a list the key may not see as empty", async () => {
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${P}/clusters/c1/buckets`]: new Response('{"message":"forbidden"}', { status: 403 }),
    });
    expect(await client().listResources(T.bucket, "acc")).toEqual([]);
  });

  it("lists a cluster's backups past the old 50", async () => {
    const data = Array.from({ length: 60 }, (_, i) => ({
      id: `b${i}`,
      bucketName: `bucket-${i}`,
      date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
    }));
    mockFetch({
      [`GET ${O}/projects`]: page([{ id: "p1" }]),
      [`GET ${P}/clusters`]: page([CLUSTER]),
      [`GET ${P}/clusters/c1/backups`]: { data },
    });
    expect(await client().listResources(T.backup, "acc")).toHaveLength(60);
  });
});

describe("status and terraform", () => {
  it("maps AWS components to regions and products to types", () => {
    expect(mapComponent("AWS ec2-us-east-1")).toMatchObject({ regions: ["us-east-1"] });
    expect(mapComponent("Couchbase Capella Management API")).toMatchObject({ providerWide: true });
    expect(mapComponent("Couchbase Capella App Services")!.resourceTypes).toEqual([T.appService]);
    expect(mapComponent("Capella Notifications")).toBeNull();
  });

  it("exports a bucket with the provider's key=value import id", () => {
    const r = createMockResource(
      "couchbase-capella",
      RESOURCE_TYPES.find((t) => t.id === T.bucket)!,
    );
    r.externalId = joinId("p1", "c1", "YjE=");
    r.fields = { name: "b1", memoryAllocationInMb: 100, replicas: "1", organizationId: "org-1" };
    const out = capellaTerraformExport.mapResource(r)!;
    expect(out.resource.importId).toBe("id=YjE=,cluster_id=c1,project_id=p1,organization_id=org-1");
    expect(out.resource.attributes["memory_allocation_in_mb"]).toEqual({
      kind: "number",
      value: 100,
    });
  });
});

it("reads the latest Instatus update and its affected AWS component", () => {
  const body = `<rss><channel><item><guid>test</guid><title>Cluster issues</title>
    <pubDate>Sat, 7 Nov 2026 00:43:08 +0000</pubDate>
    <description>Type: Incident
    Affected Components: AWS ec2-us-east-1
    Nov 7, 01:43:26 GMT+0 - Monitoring - Recovering
    Nov 7, 00:43:26 GMT+0 - Investigating - Failure
    </description></item></channel></rss>`;
  expect(parseStatusFeed(body)[0]).toMatchObject({ state: "monitoring", regions: ["us-east-1"] });
  expect(parseStatusFeed(body.replace("Monitoring", "Resolved"))).toEqual([]);
});
