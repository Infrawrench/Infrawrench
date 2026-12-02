/**
 * The engine's pure parts and its edges with fakes: which releases are
 * pruned, what a push does, ingest's upserts, custom hostname answers,
 * the Workers upload body, and the upload step's record-first order.
 */
import { describe, expect, it, vi } from "vitest";
import {
  hostingUsageMinutes,
  hostingLogLines,
  hostingInstanceUsage,
} from "../../db/hosting-schema.js";

/** A database fake that answers selects from a queue and records writes. */
const writes: { table: unknown; op: string; values?: unknown; config?: unknown }[] = [];
const selectAnswers: unknown[][] = [];
vi.mock("../../db/client.js", () => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "where", "orderBy", "limit", "innerJoin", "groupBy"]) c[m] = () => c;
    c["then"] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject);
    return c;
  };
  return {
    db: {
      select: () => chain(selectAnswers.shift() ?? []),
      insert: (table: unknown) => ({
        values: (values: unknown) => {
          const write = { table, op: "insert", values } as (typeof writes)[number];
          writes.push(write);
          const done = Promise.resolve();
          return Object.assign(done, {
            onConflictDoUpdate: (config: unknown) => {
              write.op = "upsert";
              write.config = config;
              return Promise.resolve();
            },
            onConflictDoNothing: () => {
              write.op = "insert-or-skip";
              return Promise.resolve();
            },
          });
        },
      }),
    },
  };
});

const { pruneSelection } = await import("../retain.js");
const { pushAction } = await import("../push.js");
const { ingestHostingBatch, logCursor, logLineId, mergeUsage, minuteOf, parseLogCursor } =
  await import("../telemetry.js");
const { customHostnameProblem } = await import("../domains.js");
const { parseCustomHostname, workerTags, workerUploadForm, workerUploadMetadata } =
  await import("../cloudflare.js");
const { backendOf, hostingDeploymentId, uploadPairs, variableBindings } =
  await import("../upload.js");
const { reportableDays, storageGbOf, usageIdentifier } = await import("../billing.js");
const {
  connectionOutputKey,
  databaseKindsOf,
  databaseResourceName,
  defaultConnectionVariable,
  provisionedFields,
} = await import("../databases.js");

const NOW = new Date("2026-12-01T12:00:00.000Z");
const HOUR = 3_600_000;

describe("pruning", () => {
  const r = (id: string, number: number, until: number | null, status = "retained") => ({
    id,
    number,
    status: status as "retained",
    retainedUntil: until === null ? null : new Date(NOW.getTime() + until),
  });

  it("prunes releases past their window and the oldest beyond the plan's count, never the live one", () => {
    const releases = [
      r("live", 9, null, "live"),
      r("a", 8, 5 * HOUR),
      r("b", 7, 4 * HOUR),
      r("c", 6, 3 * HOUR),
      r("d", 5, -HOUR),
      r("e", 4, null),
    ];
    expect(pruneSelection(releases, NOW, 2)).toEqual(["e", "d", "c"]);
    expect(pruneSelection(releases, NOW, 10)).toEqual(["e", "d"]);
    expect(pruneSelection(releases, NOW, 0)).toEqual(["e", "d", "c", "b", "a"]);
  });
});

describe("push deploys", () => {
  const base = {
    productionBranch: "main",
    preview: null,
    previewCount: 0,
    maxPreviewEnvironments: 3,
  };
  const sha = "b".repeat(40);

  it("deploys production from its branch and leaves it serving when the branch is deleted", () => {
    expect(pushAction({ ...base, branch: "main", commitSha: sha })).toEqual({
      kind: "deploy",
      environment: "production",
    });
    expect(pushAction({ ...base, branch: "main", commitSha: null }).kind).toBe("none");
  });

  it("creates a preview for a new branch within the plan, reuses an existing one, refuses past the limit", () => {
    expect(pushAction({ ...base, branch: "feat", commitSha: sha })).toEqual({
      kind: "deploy",
      environment: "preview",
      create: true,
    });
    expect(pushAction({ ...base, branch: "feat", commitSha: sha, preview: { id: "e" } })).toEqual({
      kind: "deploy",
      environment: "preview",
      create: false,
    });
    expect(pushAction({ ...base, branch: "feat", commitSha: sha, previewCount: 3 }).kind).toBe(
      "none",
    );
  });

  it("tears a preview down when its branch is deleted", () => {
    expect(pushAction({ ...base, branch: "feat", commitSha: null, preview: { id: "e" } })).toEqual({
      kind: "teardown",
      environmentId: "e",
    });
    expect(pushAction({ ...base, branch: "feat", commitSha: null }).kind).toBe("none");
  });
});

describe("ingest", () => {
  const usage = (
    over: Partial<{
      environmentId: string;
      minute: string;
      requests: number;
      p95Ms: number | null;
      routeId: string | null;
    }>,
  ) => ({
    environmentId: "env",
    releaseId: "r",
    routeId: "route" as string | null,
    placementKey: "infrawrench",
    minute: "2026-12-01T11:59:30.000Z",
    requests: 1,
    errors: 0,
    durationMsTotal: 10,
    p50Ms: 5,
    p95Ms: 9 as number | null,
    cpuMs: 2,
    egressBytes: 100,
    ...over,
  });

  it("sums rows of one minute, keeps the larger percentile and drops unknown environments", () => {
    const rows = mergeUsage(
      [
        usage({ requests: 2, p95Ms: 9 }),
        usage({ minute: "2026-12-01T11:59:01.000Z", requests: 3, p95Ms: 20 }),
        usage({ environmentId: "nope" }),
      ],
      new Map([["env", "org"]]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      organizationId: "org",
      requests: 5,
      p95Ms: 20,
      routeId: "route",
      cpuMs: 4,
    });
    expect((rows[0]!.minute as Date).toISOString()).toBe("2026-12-01T11:59:00.000Z");
  });

  it("bills what a site's Workers fetched as egress, and takes a router that sends none", () => {
    const rows = mergeUsage(
      [
        { ...usage({}), outboundBytes: 700 },
        { ...usage({ minute: "2026-12-01T11:59:40.000Z" }), outboundBytes: 50 },
        usage({ environmentId: "env2" }),
      ],
      new Map([
        ["env", "org"],
        ["env2", "org"],
      ]),
    );
    expect(rows.find((r) => r.environmentId === "env")!.egressBytes).toBe(100 + 700 + 100 + 50);
    expect(rows.find((r) => r.environmentId === "env2")!.egressBytes).toBe(100);
  });

  it("files a request that matched no route under the empty route id", () => {
    const rows = mergeUsage([usage({ routeId: null })], new Map([["env", "org"]]));
    expect(rows[0]!.routeId).toBe("");
  });

  it("upserts usage summing on conflict, inserts log lines once and instance usage", async () => {
    writes.length = 0;
    selectAnswers.push([{ id: "env", organizationId: "org" }]);
    await ingestHostingBatch({
      usage: [usage({})],
      logs: [
        {
          environmentId: "env",
          line: {
            at: NOW.toISOString(),
            releaseId: "r",
            serviceName: "web",
            placementKey: "infrawrench",
            level: "info",
            source: "app",
            message: "hello",
          },
        },
        {
          environmentId: "other",
          line: {
            at: NOW.toISOString(),
            releaseId: null,
            serviceName: null,
            placementKey: null,
            level: "info",
            source: "app",
            message: "dropped",
          },
        },
      ],
      instances: [
        {
          environmentId: "env",
          releaseId: "r",
          serviceId: "s",
          site: "lhr",
          instances: 2,
          cpuMs: 10,
          memoryGbSeconds: 1,
          at: NOW.toISOString(),
        },
      ],
    });
    const usageWrite = writes.find((w) => w.table === hostingUsageMinutes);
    expect(usageWrite?.op).toBe("upsert");
    const config = usageWrite?.config as { target: unknown[]; set: Record<string, unknown> };
    expect(config.target).toHaveLength(4);
    expect(Object.keys(config.set)).toEqual(
      expect.arrayContaining([
        "requests",
        "errors",
        "durationMsTotal",
        "cpuMs",
        "egressBytes",
        "p50Ms",
        "p95Ms",
      ]),
    );
    const logWrite = writes.find((w) => w.table === hostingLogLines);
    expect(logWrite?.op).toBe("insert-or-skip");
    expect((logWrite?.values as unknown[]).length).toBe(1);
    expect(writes.find((w) => w.table === hostingInstanceUsage)?.values).toHaveLength(1);
  });

  it("gives log lines ids that sort by time, and a cursor that round-trips", () => {
    const a = logLineId(new Date(1_000), () => "zz");
    const b = logLineId(new Date(20_000), () => "aa");
    expect([b, a].sort()).toEqual([a, b]);
    const cursor = logCursor({ at: NOW, id: a });
    expect(parseLogCursor(cursor)).toEqual({ at: NOW, id: a });
    expect(parseLogCursor("nonsense")).toBeNull();
    expect(minuteOf("not a time")).toBeNull();
  });
});

describe("custom domains", () => {
  const platform = ["infrawrench.com", "infrawrench.dev", "iw.app"];

  it("refuses the platform's own domains and wildcards", () => {
    expect(customHostnameProblem("shop.example.com", platform)).toBeNull();
    expect(customHostnameProblem("evil.infrawrench.com", platform)).toMatch(/platform/);
    expect(customHostnameProblem("x.iw.app", platform)).toMatch(/platform/);
    expect(customHostnameProblem("*.example.com", platform)).not.toBeNull();
    expect(customHostnameProblem("localhost", platform)).not.toBeNull();
  });

  it("reads a pending hostname with its ownership and certificate records", () => {
    const state = parseCustomHostname(
      {
        id: "ch1",
        hostname: "shop.example.com",
        status: "pending",
        ownership_verification: {
          type: "txt",
          name: "_cf-custom-hostname.shop.example.com",
          value: "uuid",
        },
        ssl: {
          status: "pending_validation",
          validation_records: [
            { txt_name: "_acme-challenge.shop.example.com", txt_value: "token" },
          ],
        },
      },
      "edge.iw.app",
    );
    expect(state?.status).toBe("pending");
    expect(state?.records).toEqual([
      { type: "CNAME", name: "shop.example.com", value: "edge.iw.app" },
      { type: "TXT", name: "_cf-custom-hostname.shop.example.com", value: "uuid" },
      { type: "TXT", name: "_acme-challenge.shop.example.com", value: "token" },
    ]);
  });

  it("is active only when the hostname and its certificate both are", () => {
    const active = parseCustomHostname(
      { id: "1", hostname: "a.b.com", status: "active", ssl: { status: "active" } },
      "t",
    );
    expect(active?.status).toBe("active");
    expect(active?.message).toBeNull();
    const certPending = parseCustomHostname(
      { id: "1", hostname: "a.b.com", status: "active", ssl: { status: "pending_validation" } },
      "t",
    );
    expect(certPending?.status).toBe("pending");
    const failed = parseCustomHostname(
      { id: "1", hostname: "a.b.com", status: "pending", ssl: { status: "validation_timed_out" } },
      "t",
    );
    expect(failed?.status).toBe("failed");
    expect(failed?.message).toMatch(/certificate/);
    expect(parseCustomHostname({ hostname: "no id" }, "t")).toBeNull();
  });
});

describe("Workers uploads", () => {
  const upload = {
    mainModule: "index.js",
    modules: [
      { name: "index.js", type: "esm" as const, content: "export default {}" },
      { name: "lib.wasm", type: "wasm" as const, content: new Uint8Array([0, 97, 115, 109]) },
    ],
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    bindings: variableBindings({
      API_URL: { value: "https://x", secret: false },
      TOKEN: { value: "s3", secret: true },
    }),
    tags: workerTags({
      organizationId: "o",
      projectId: "p",
      environmentId: "e",
      releaseId: "r",
      serviceName: "web",
    }),
    tailConsumers: ["iw-tail"],
    placement: { mode: "smart" as const },
  };

  it("sends metadata first, then one part per module with its content type", async () => {
    const form = workerUploadForm(upload);
    const names = [...form.keys()];
    expect(names).toEqual(["metadata", "index.js", "lib.wasm"]);
    const metadata = form.get("metadata") as Blob;
    expect(metadata.type).toBe("application/json");
    expect(JSON.parse(await metadata.text())).toEqual({
      main_module: "index.js",
      compatibility_date: "2026-11-01",
      compatibility_flags: ["nodejs_compat"],
      bindings: [
        { type: "plain_text", name: "API_URL", text: "https://x" },
        { type: "secret_text", name: "TOKEN", text: "s3" },
      ],
      tags: ["infrawrench-hosting", "org-o", "project-p", "env-e", "release-r", "service-web"],
      tail_consumers: [{ service: "iw-tail" }],
      placement: { mode: "smart" },
    });
    expect((form.get("index.js") as Blob).type).toBe("application/javascript+module");
    expect((form.get("lib.wasm") as Blob).type).toBe("application/wasm");
  });

  it("refuses an upload Cloudflare would refuse", () => {
    expect(() => workerUploadForm({ ...upload, mainModule: "missing.js" })).toThrow(/main module/);
    expect(() => workerUploadForm({ ...upload, tags: ["a,b"] })).toThrow(/comma/);
    expect(() =>
      workerUploadForm({ ...upload, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }),
    ).toThrow(/at most 8/);
    expect(
      workerUploadMetadata({
        ...upload,
        tailConsumers: [],
        placement: null,
        compatibilityFlags: [],
      }),
    ).not.toHaveProperty("placement");
  });
});

describe("the upload step", () => {
  const pair = (serviceId: string, runtime: "workers" | "vm") => ({
    service: { id: serviceId, name: serviceId } as never,
    placement: { kind: "infrawrench" as const },
    placementKey: "infrawrench",
    runtime,
    kind: runtime === "workers" ? ("worker-bundle" as const) : ("container-image" as const),
  });
  const release = {
    id: "rel",
    environmentId: "env",
    organizationId: "org",
    artifacts: [
      { serviceId: "web", kind: "worker-bundle", key: "k1", sha256: "a", sizeBytes: 1 },
      { serviceId: "api", kind: "container-image", key: "k2", sha256: "b", sizeBytes: 2 },
    ],
  } as never;
  const engine = { regions: {} } as never;

  function store() {
    const rows: Record<string, unknown>[] = [];
    const log: string[] = [];
    return {
      rows,
      log,
      store: {
        list: async () => rows.map((r) => ({ ...r })) as never,
        record: async (row: Record<string, unknown>) => {
          log.push(`record ${String(row["serviceId"])}`);
          if (!rows.some((r) => r["id"] === row["id"])) rows.push({ ...row, statusMessage: null });
        },
        update: async (id: string, patch: Record<string, unknown>) => {
          const row = rows.find((r) => r["id"] === id)!;
          Object.assign(row, patch);
        },
      },
    };
  }

  it("records every deployment before its upload, and does not upload a ready one again", async () => {
    const s = store();
    const calls: string[] = [];
    const uploaders = {
      workers: async ({ row }: { row: { id: string } }) => {
        calls.push("workers");
        s.log.push(
          `upload web (row ${s.rows.some((r) => r["id"] === row.id) ? "present" : "missing"})`,
        );
        return { kind: "ready" as const, handle: { script: "s" } };
      },
      vm: async () => {
        calls.push("vm");
        return {
          kind: "pending" as const,
          handle: { service: "api", release: "rel", origin: "o" },
          message: "booting",
        };
      },
      static: async () => ({ kind: "failed" as const, message: "unused" }),
      target: async () => ({ kind: "failed" as const, message: "unused" }),
    };
    const input = {
      release,
      scope: {} as never,
      engine,
      pairs: [pair("web", "workers"), pair("api", "vm")],
      store: s.store as never,
      uploaders: uploaders as never,
    };
    const first = await uploadPairs(input);
    expect(first.kind).toBe("wait");
    expect(s.log.slice(0, 2)).toEqual(["record web", "upload web (row present)"]);
    expect(s.rows.find((r) => r["serviceId"] === "web")?.["status"]).toBe("ready");
    expect(s.rows.find((r) => r["serviceId"] === "api")?.["status"]).toBe("uploading");

    const again = await uploadPairs(input);
    expect(again.kind).toBe("wait");
    expect(calls).toEqual(["workers", "vm", "vm"]);
    expect(s.rows).toHaveLength(2);
  });

  it("fails the step with the pair's reason and keeps the failed row", async () => {
    const s = store();
    const uploaders = {
      workers: async () => ({ kind: "failed" as const, message: "script too large" }),
      vm: async () => ({ kind: "ready" as const, handle: {} }),
      static: async () => ({ kind: "ready" as const, handle: {} }),
      target: async () => ({ kind: "ready" as const, handle: {} }),
    };
    const outcome = await uploadPairs({
      release,
      scope: {} as never,
      engine,
      pairs: [pair("web", "workers")],
      store: s.store as never,
      uploaders: uploaders as never,
    });
    expect(outcome.kind).toBe("fail");
    expect((outcome as { message: string }).message).toMatch(/script too large/);
    expect(s.rows[0]?.["status"]).toBe("failed");
  });

  it("names deployments the same on every retry and reads each runtime's backend from its handle", () => {
    expect(hostingDeploymentId("r", "s", "infrawrench")).toBe(
      hostingDeploymentId("r", "s", "infrawrench"),
    );
    expect(hostingDeploymentId("r", "s", "infrawrench")).not.toBe(
      hostingDeploymentId("r", "s", "account:a:t"),
    );
    expect(backendOf({ runtime: "workers", status: "ready", handle: { script: "x" } })).toEqual({
      kind: "worker",
      script: "x",
    });
    expect(
      backendOf({ runtime: "workers", status: "uploading", handle: { script: "x" } }),
    ).toBeNull();
    // A Worker with assets: the router reads them from the release's prefix first.
    expect(
      backendOf({
        runtime: "workers",
        status: "ready",
        handle: { script: "x", assets: true, assetsPrefix: "p/p1/r/r1/", assetsSpa: true },
      }),
    ).toEqual({ kind: "worker", script: "x", assets: { prefix: "p/p1/r/r1/", spa: true } });
    expect(
      backendOf({
        runtime: "workers",
        status: "ready",
        handle: { script: "x", assets: true, assetsPrefix: "p/p1/r/r1/" },
      }),
    ).toEqual({ kind: "worker", script: "x", assets: { prefix: "p/p1/r/r1/", spa: false } });
    expect(
      backendOf({
        runtime: "target",
        status: "ready",
        handle: {
          invoke: {
            protocol: "aws-lambda",
            endpoint: "https://lambda.eu-west-2.amazonaws.com",
            region: "eu-west-2",
            resource: "fn",
            qualifier: "3",
          },
          credentialKey: "d_x",
        },
      }),
    ).toEqual({
      kind: "invoke",
      protocol: "aws-lambda",
      endpoint: "https://lambda.eu-west-2.amazonaws.com",
      region: "eu-west-2",
      resource: "fn",
      qualifier: "3",
      credentialKey: "d_x",
    });
  });
});

describe("databases", () => {
  it("reads a node's kinds from the type's equivalence, with each engine's create fields", () => {
    expect(databaseKindsOf({ equivalence: "managed-postgres" })).toEqual([
      { kind: "postgres", createFields: {} },
    ]);
    expect(
      databaseKindsOf({
        equivalence: [
          {
            category: "managed-postgres",
            when: { fieldKey: "engine", oneOf: ["pg"] },
            createFields: { engine: "pg" },
          },
          {
            category: "managed-redis",
            when: { fieldKey: "engine", oneOf: ["redis"] },
            createFields: { engine: "redis" },
          },
        ],
      }).map((k) => k.kind),
    ).toEqual(["postgres", "redis"]);
    expect(databaseKindsOf({ equivalence: "vm" })).toEqual([]);
  });

  it("finds the connection output from the SQL driver declaration, else one sensitive connection output", () => {
    const out = (key: string, sensitive = true) => ({ key, label: key, sensitive });
    expect(
      connectionOutputKey({
        outputs: [],
        resourceSqlDriver: { driver: "postgres", connectionStringOutputKey: "dsn" },
      }),
    ).toBe("dsn");
    expect(connectionOutputKey({ outputs: [out("host", false), out("connection_uri")] })).toBe(
      "connection_uri",
    );
    expect(connectionOutputKey({ outputs: [out("private_url"), out("public_url")] })).toBeNull();
  });

  it("fills a provisioned node's form and names what it cannot fill", () => {
    const config = {
      fields: [
        { key: "name", label: "Name", kind: "text", required: true },
        { key: "region", label: "Region", kind: "region-picker", required: true },
        {
          key: "size",
          label: "Size",
          kind: "size-picker",
          required: true,
          sizes: [{ id: "small" }, { id: "large" }],
        },
        { key: "version", label: "Version", kind: "select", required: true, defaultValue: "16" },
      ],
    } as never;
    const filled = provisionedFields({
      config,
      createFields: { engine: "pg" },
      resourceName: "iw-shop-db",
      region: { fieldKey: "region", value: "lon1" },
    });
    expect(filled).toEqual({
      fields: { name: "iw-shop-db", region: "lon1", size: "small", version: "16", engine: "pg" },
      problem: null,
    });
    const missing = provisionedFields({
      config,
      createFields: {},
      resourceName: "x",
      region: null,
    });
    expect(missing.problem).toMatch(/Region/);
  });

  it("names resources and variables predictably", () => {
    expect(databaseResourceName("shop", "Orders DB")).toBe("iw-shop-orders-db");
    expect(defaultConnectionVariable("orders-db")).toBe("ORDERS_DB_URL");
    expect(defaultConnectionVariable("1st")).toBe("DB_1ST_URL");
  });
});

describe("billing", () => {
  it("reports a day only once it is over and settled", () => {
    expect(reportableDays(new Date("2026-12-04T01:00:00.000Z"))).toEqual([
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(reportableDays(new Date("2026-12-04T03:00:00.000Z"))).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ]);
    expect(usageIdentifier("o", "cpu-ms", "2026-12-01")).toBe("hosting-o-cpu-ms-2026-12-01");
  });

  it("reads storage from the flagged sizing field", () => {
    expect(storageGbOf({ disk: 20 }, { "disk-gb": "disk" })).toBe(20);
    expect(storageGbOf({ mb: 2048 }, { "disk-mb": "mb" })).toBe(2);
    expect(storageGbOf({}, {})).toBeNull();
  });
});
