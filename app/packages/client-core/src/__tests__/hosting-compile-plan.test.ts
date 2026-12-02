import { describe, expect, it } from "vitest";
import {
  HOSTING_RUNTIME_LIMITS,
  buildHostingRouterBundle,
  compileHostingRouteTable,
  defaultHostingScaling,
  diffHostingPlan,
  hostingBackendKey,
  hostingPlanInputOf,
  hostingPlanRefused,
  hostingRouteKey,
  matchHostingRoute,
  normalizeHostingWeights,
  summarizeHostingPlan,
  validateHostingPath,
  validateHostingRoutes,
  type HostingBackend,
  type HostingPlanInput,
  type HostingPlacement,
  type HostingRelease,
  type HostingRoute,
  type HostingRouteTable,
  type HostingService,
  type HostingServiceShape,
  type HostingTargetLimits,
} from "../index";

const at = "2026-12-01T00:00:00.000Z";
const OURS: HostingPlacement = { kind: "infrawrench" };
const LAMBDA: HostingPlacement = {
  kind: "account",
  accountId: "acc1",
  pluginId: "aws",
  target: "lambda",
};
const LAMBDA_KEY = "account:acc1:lambda";

function service(id: string, name: string, shape: HostingServiceShape = "request"): HostingService {
  return {
    id,
    projectId: "p1",
    name,
    shape,
    build: { path: "." },
    scaling: defaultHostingScaling(shape),
    port: null,
    healthCheck: null,
    schedule: null,
    placement: OURS,
    location: null,
    createdAt: at,
    updatedAt: at,
  };
}

let seq = 0;
function route(partial: Partial<HostingRoute> & Pick<HostingRoute, "path">): HostingRoute {
  seq++;
  return {
    id: `r${seq}`,
    environmentId: "e1",
    host: null,
    methods: null,
    targets: [{ serviceId: "web", placement: OURS, weight: 100 }],
    fallback: null,
    order: 0,
    requirements: null,
    ...partial,
  };
}

const SERVICES = [
  service("web", "web"),
  service("jobs", "jobs", "worker"),
  service("tick", "tick", "cron"),
];
const LAMBDA_LIMITS: HostingTargetLimits = {
  websockets: false,
  streaming: true,
  maxRequestBodyBytes: 6_291_456,
  maxDurationSeconds: 900,
};
const LIMITS = { infrawrench: HOSTING_RUNTIME_LIMITS.vm, [LAMBDA_KEY]: LAMBDA_LIMITS };

describe("paths and keys", () => {
  it("validates path patterns", () => {
    for (const ok of ["/", "/*", "/api", "/api/*", "/api/v1/users", "/a/b/", "/%20x", "/a:b@c"]) {
      expect(validateHostingPath(ok), ok).toBeNull();
    }
    for (const bad of [
      "",
      "api",
      "/api*",
      "/a/*/b",
      "/*/x",
      "//x",
      "/x?y=1",
      "/x#y",
      "/a/../b",
      "/a b",
      "/%zz",
    ]) {
      expect(validateHostingPath(bad), bad).not.toBeNull();
    }
  });

  it("keys routes by methods, host and path", () => {
    expect(
      hostingRouteKey({ host: "Shop.Example.com", path: "/api/*", methods: ["POST", "get"] }),
    ).toBe("GET,POST shop.example.com/api/*");
    expect(hostingRouteKey({ host: null, path: "/*", methods: null })).toBe("* /*");
  });

  it("normalises weights to whole numbers summing to 100", () => {
    expect(normalizeHostingWeights([1, 1, 1])).toEqual([34, 33, 33]);
    expect(normalizeHostingWeights([90, 10])).toEqual([90, 10]);
    expect(normalizeHostingWeights([3, 0, 1])).toEqual([75, 0, 25]);
    expect(normalizeHostingWeights([0, 0])).toEqual([0, 0]);
  });
});

describe("validateHostingRoutes", () => {
  const refusals = (routes: HostingRoute[]) =>
    validateHostingRoutes({ routes, services: SERVICES, limits: LIMITS })
      .filter((i) => i.severity === "refusal")
      .map((i) => i.message);
  const warnings = (routes: HostingRoute[]) =>
    validateHostingRoutes({ routes, services: SERVICES, limits: LIMITS })
      .filter((i) => i.severity === "warning")
      .map((i) => i.message);

  it("accepts a good table", () => {
    expect(
      validateHostingRoutes({
        routes: [
          route({ path: "/*" }),
          route({
            path: "/api/*",
            methods: ["GET", "POST"],
            targets: [{ serviceId: "web", placement: LAMBDA, weight: 100 }],
          }),
        ],
        services: SERVICES,
        limits: LIMITS,
      }),
    ).toEqual([]);
  });

  it("refuses bad paths, methods and hosts", () => {
    expect(refusals([route({ path: "api" })])).toHaveLength(1);
    expect(refusals([route({ path: "/a", methods: ["get"] })])[0]).toMatch(/uppercase/);
    expect(refusals([route({ path: "/a", methods: ["BREW"] })])[0]).toMatch(/Unknown method/);
    expect(refusals([route({ path: "/a", methods: [] })])).toHaveLength(1);
    expect(refusals([route({ path: "/a", host: "not a host" })])).toHaveLength(1);
  });

  it("refuses duplicates by key", () => {
    expect(
      refusals([
        route({ path: "/a", methods: ["GET", "POST"] }),
        route({ path: "/a", methods: ["POST", "GET"] }),
      ]),
    ).toHaveLength(1);
    expect(
      refusals([route({ path: "/a" }), route({ path: "/a", host: "shop.example.com" })]),
    ).toEqual([]);
  });

  it("refuses unknown services and services that serve no HTTP", () => {
    expect(
      refusals([
        route({ path: "/a", targets: [{ serviceId: "ghost", placement: OURS, weight: 100 }] }),
      ]),
    ).toHaveLength(1);
    expect(
      refusals([
        route({ path: "/a", targets: [{ serviceId: "jobs", placement: OURS, weight: 100 }] }),
      ])[0],
    ).toMatch(/background worker/);
    expect(
      refusals([
        route({ path: "/a", targets: [{ serviceId: "tick", placement: OURS, weight: 100 }] }),
      ])[0],
    ).toMatch(/cron job/);
  });

  it("refuses bad weights", () => {
    expect(refusals([route({ path: "/a", targets: [] })])).toHaveLength(1);
    expect(
      refusals([
        route({
          path: "/a",
          targets: [
            { serviceId: "web", placement: OURS, weight: 0 },
            { serviceId: "web", placement: LAMBDA, weight: 0 },
          ],
        }),
      ])[0],
    ).toMatch(/zero/);
    expect(
      refusals([
        route({ path: "/a", targets: [{ serviceId: "web", placement: OURS, weight: 150 }] }),
      ]),
    ).toHaveLength(1);
  });

  it("checks requirements against each placement's limits", () => {
    const ws = {
      websockets: true,
      streaming: false,
      maxRequestBodyBytes: null,
      maxDurationSeconds: null,
    };
    expect(refusals([route({ path: "/live", requirements: ws })])).toEqual([]);
    expect(
      refusals([
        route({
          path: "/live",
          requirements: ws,
          targets: [{ serviceId: "web", placement: LAMBDA, weight: 100 }],
        }),
      ])[0],
    ).toMatch(/WebSockets/);
    const big = {
      websockets: false,
      streaming: false,
      maxRequestBodyBytes: 10_000_000,
      maxDurationSeconds: 1200,
    };
    const msg = refusals([
      route({
        path: "/up",
        requirements: big,
        targets: [{ serviceId: "web", placement: LAMBDA, weight: 100 }],
      }),
    ])[0];
    expect(msg).toMatch(/request bodies/);
    expect(msg).toMatch(/1200 s/);
    // A placement with no declared limits is a warning, not a refusal.
    const other: HostingPlacement = { kind: "account", accountId: "x", pluginId: "y", target: "z" };
    expect(
      warnings([
        route({
          path: "/w",
          requirements: ws,
          targets: [{ serviceId: "web", placement: other, weight: 100 }],
        }),
      ])[0],
    ).toMatch(/declares no limits/);
  });

  it("warns about a fallback that can never be used", () => {
    expect(warnings([route({ path: "/a", methods: ["POST"], fallback: LAMBDA })])[0]).toMatch(
      /GET, HEAD and OPTIONS/,
    );
    expect(warnings([route({ path: "/a", methods: ["GET", "POST"], fallback: LAMBDA })])).toEqual(
      [],
    );
    expect(warnings([route({ path: "/a", fallback: OURS })])[0]).toMatch(/own placements/);
  });
});

describe("compileHostingRouteTable", () => {
  const backends: Record<string, HostingBackend> = {
    [hostingBackendKey("web", "infrawrench")]: {
      kind: "vm",
      origin: "https://fra.fleet",
      service: "svc",
      release: "rel",
    },
    [hostingBackendKey("web", LAMBDA_KEY)]: {
      kind: "invoke",
      protocol: "aws-lambda",
      endpoint: "https://lambda.eu-west-2.amazonaws.com",
      region: "eu-west-2",
      resource: "iw-shop-main-web",
      qualifier: "7",
      credentialKey: "acc1",
    },
  };

  it("sorts most specific first, host-specific before host-less", () => {
    const routes = [
      route({ path: "/*", order: 0 }),
      route({ path: "/api/*" }),
      route({ path: "/api/live" }),
      route({ path: "/api" }),
      route({ path: "/" }),
      route({ path: "/*", host: "admin.example.com" }),
      route({ path: "/api/*", methods: ["POST"] }),
    ];
    const { table, issues } = compileHostingRouteTable({
      environmentId: "e1",
      releaseId: "rel",
      routes,
      services: SERVICES,
      backends,
      limits: LIMITS,
    });
    expect(issues).toEqual([]);
    expect(
      table.routes.map(
        (r) => `${r.host ?? ""}${r.path}${r.methods ? ` ${r.methods.join(",")}` : ""}`,
      ),
    ).toEqual(["admin.example.com/*", "/api/live", "/api", "/", "/api/* POST", "/api/*", "/*"]);
    expect(table).toMatchObject({ version: 1, environmentId: "e1", releaseId: "rel" });
  });

  it("orders the table so the router's choice is always the first route that matches", () => {
    // Overlapping routes on every key the two rank by: host, exact against
    // prefix (including `/api` against `/api/*`, which both answer `/api`),
    // prefix length, methods and order.
    const routes = [
      route({ path: "/*", order: 0 }),
      route({ path: "/*", order: 1 }),
      route({ path: "/api/*" }),
      route({ path: "/api/*", methods: ["POST"] }),
      route({ path: "/api" }),
      route({ path: "/api/" }),
      route({ path: "/api/v1/*" }),
      route({ path: "/api/v1/users" }),
      route({ path: "/" }),
      route({ path: "/api/*", host: "admin.example.com" }),
      route({ path: "/*", host: "admin.example.com", methods: ["GET"] }),
      route({ path: "/admin", host: "admin.example.com" }),
    ];
    const { table } = compileHostingRouteTable({
      environmentId: "e1",
      releaseId: "rel",
      routes,
      services: SERVICES,
      backends,
      limits: LIMITS,
    });
    expect(table.routes).toHaveLength(routes.length);
    const hosts = ["example.com", "admin.example.com", "ADMIN.example.com:443"];
    const paths = [
      "/",
      "/api",
      "/api/",
      "/api/x",
      "/api/v1",
      "/api/v1/",
      "/api/v1/users",
      "/admin",
      "/x",
    ];
    let checked = 0;
    for (const host of hosts) {
      for (const path of paths) {
        for (const method of ["GET", "POST", "delete"]) {
          const request = { host, path, method };
          const first = table.routes.find((r) => matchHostingRoute([r], request) !== null) ?? null;
          expect(
            matchHostingRoute(table.routes, request)?.id ?? null,
            `${method} ${host}${path}`,
          ).toBe(first?.id ?? null);
          if (first) checked++;
        }
      }
    }
    expect(checked).toBe(hosts.length * paths.length * 3);
    // An exact path beats the prefix that also answers it.
    const api = matchHostingRoute(table.routes, {
      host: "example.com",
      path: "/api",
      method: "POST",
    });
    expect(api?.path).toBe("/api");
  });

  it("normalises weights, drops targets with no backend, and compiles the fallback and limits", () => {
    const missing: HostingPlacement = {
      kind: "account",
      accountId: "gone",
      pluginId: "aws",
      target: "lambda",
    };
    const { table, issues } = compileHostingRouteTable({
      environmentId: "e1",
      releaseId: "rel",
      routes: [
        route({
          path: "/api/*",
          targets: [
            { serviceId: "web", placement: LAMBDA, weight: 3 },
            { serviceId: "web", placement: OURS, weight: 1 },
            { serviceId: "web", placement: missing, weight: 50 },
          ],
          fallback: OURS,
        }),
        route({
          path: "/nothing",
          targets: [{ serviceId: "web", placement: missing, weight: 100 }],
        }),
        route({ path: "/nofallback", fallback: missing }),
      ],
      services: SERVICES,
      backends,
      limits: LIMITS,
    });
    const api = table.routes.find((r) => r.path === "/api/*")!;
    expect(api.targets.map((t) => [t.placementKey, t.weight, t.serviceName])).toEqual([
      [LAMBDA_KEY, 75, "web"],
      ["infrawrench", 25, "web"],
    ]);
    expect(api.fallback?.placementKey).toBe("infrawrench");
    expect(api.limits).toEqual({
      websockets: false,
      streaming: true,
      maxRequestBodyBytes: 6_291_456,
      maxDurationSeconds: 900,
    });
    expect(table.routes.find((r) => r.path === "/nothing")).toBeUndefined();
    expect(table.routes.find((r) => r.path === "/nofallback")?.fallback).toBeNull();
    expect(issues.filter((i) => i.severity === "refusal").map((i) => i.subject)).toEqual([
      "* /nothing",
    ]);
    expect(issues.filter((i) => i.severity === "warning")).toHaveLength(3);
  });
});

describe("buildHostingRouterBundle", () => {
  const table = (releaseId: string): HostingRouteTable => ({
    version: 1,
    environmentId: "e1",
    releaseId,
    routes: [],
  });

  it("keeps the live table first and only retained tables inside their window", () => {
    const now = 1_000_000;
    const bundle = buildHostingRouterBundle({
      environmentId: "e1",
      projectId: "p1",
      organizationId: "o1",
      workerLimits: { cpuMs: 50, subrequests: 50 },
      hosts: ["Shop.Example.com", "shop.example.com", "shop.example.app"],
      current: table("r3"),
      retained: [
        { table: table("r1"), retainedUntil: now - 1 },
        { table: table("r2"), retainedUntil: now + 10 },
        { table: table("r0"), retainedUntil: now + 20 },
        { table: table("r3"), retainedUntil: now + 30 },
      ],
      releaseWeights: { r2: 10, r1: 5, r0: 0 },
      skewWindowSeconds: 3600,
      pinsRevokedBefore: null,
      now,
    });
    expect(bundle.tables.map((t) => t.releaseId)).toEqual(["r3", "r0", "r2"]);
    expect(bundle.retainedUntil).toEqual({ r0: now + 20, r2: now + 10 });
    expect(bundle.releaseWeights).toEqual({ r2: 10 });
    expect(bundle.hosts).toEqual(["shop.example.app", "shop.example.com"]);
    expect(bundle).toMatchObject({
      version: 1,
      currentReleaseId: "r3",
      publishedAt: now,
      skewWindowSeconds: 3600,
    });
  });
});

describe("plans", () => {
  const compiled = (weights: [string, number][]): HostingRouteTable => ({
    version: 1,
    environmentId: "e1",
    releaseId: "x",
    routes: [
      {
        id: "r",
        host: null,
        path: "/*",
        methods: null,
        targets: weights.map(([placementKey, weight]) => ({
          backend: { kind: "worker", script: `script-${placementKey}` },
          weight,
          placementKey,
          serviceName: "web",
        })),
        fallback: null,
        limits: null,
      },
    ],
  });

  const previous: HostingPlanInput = {
    services: [
      {
        serviceId: "web",
        name: "web",
        runtime: "workers",
        digest: "a",
        placements: ["infrawrench"],
      },
      { serviceId: "old", name: "old", runtime: "vm", digest: "o", placements: ["infrawrench"] },
      { serviceId: "same", name: "same", runtime: "vm", digest: "s", placements: ["infrawrench"] },
    ],
    routeTable: compiled([["infrawrench", 100]]),
    variables: [
      { name: "A", serviceId: null, digest: "1" },
      { name: "B", serviceId: null, digest: "1" },
    ],
    domains: ["shop.example.com"],
    resources: [{ name: "main", pluginId: "neon", digest: "x" }],
    migrations: [{ name: "001_init", phase: "expand" }],
  };
  const next: HostingPlanInput = {
    services: [
      {
        serviceId: "web",
        name: "web",
        runtime: "workers",
        digest: "b",
        placements: ["infrawrench", LAMBDA_KEY],
      },
      { serviceId: "same", name: "same", runtime: "vm", digest: "s", placements: ["infrawrench"] },
      {
        serviceId: "new",
        name: "new",
        runtime: "static",
        digest: "n",
        placements: ["infrawrench"],
      },
    ],
    routeTable: compiled([
      ["infrawrench", 90],
      [LAMBDA_KEY, 10],
    ]),
    variables: [
      { name: "A", serviceId: null, digest: "2" },
      { name: "C", serviceId: null, digest: "1" },
    ],
    domains: ["shop.example.com", "www.example.com"],
    resources: [{ name: "main", pluginId: "neon", digest: "x" }],
    migrations: [
      { name: "001_init", phase: "expand" },
      { name: "002_add_col", phase: "expand" },
      { name: "003_drop_col", phase: "contract" },
    ],
  };

  it("diffs every part", () => {
    const plan = diffHostingPlan({
      previous,
      next,
      location: null,
      issues: [],
      pinnedOlderReleases: 0,
    });
    expect(plan.services.map((s) => [s.name, s.change])).toEqual([
      ["new", "add"],
      ["old", "remove"],
      ["same", "same"],
      ["web", "change"],
    ]);
    expect(plan.services.find((s) => s.name === "web")?.detail).toMatch(/new build; placements/);
    expect(plan.routes).toHaveLength(1);
    expect(plan.routes[0]).toMatchObject({ routeKey: "* /*", change: "change" });
    expect(plan.variables).toEqual([
      { name: "A", change: "change" },
      { name: "B", change: "remove" },
      { name: "C", change: "add" },
    ]);
    expect(plan.domains).toEqual([
      { hostname: "shop.example.com", change: "same" },
      { hostname: "www.example.com", change: "add" },
    ]);
    expect(plan.resources.map((r) => r.change)).toEqual(["same"]);
    expect(plan.migrations).toEqual([
      { name: "002_add_col", phase: "expand", held: false },
      { name: "003_drop_col", phase: "contract", held: false },
    ]);
    expect(hostingPlanRefused(plan)).toBe(false);
    expect(summarizeHostingPlan(plan)).toBe(
      "1 service changed, 1 service added, 1 service removed, 1 route changed, 1 variable changed, " +
        "1 variable added, 1 variable removed, 1 domain added, 2 migrations to run",
    );
  });

  it("treats a first deploy as all added", () => {
    const plan = diffHostingPlan({
      previous: null,
      next,
      location: null,
      issues: [],
      pinnedOlderReleases: 0,
    });
    expect(plan.services.every((s) => s.change === "add")).toBe(true);
    expect(plan.routes[0]?.change).toBe("add");
    expect(plan.migrations).toHaveLength(3);
  });

  it("ignores backends: a redeploy of the same routes is the same", () => {
    const again = compiled([["infrawrench", 100]]);
    (again.routes[0]!.targets[0] as { backend: HostingBackend }).backend = {
      kind: "worker",
      script: "other",
    };
    const plan = diffHostingPlan({
      previous,
      next: { ...previous, routeTable: again },
      location: null,
      issues: [],
      pinnedOlderReleases: 0,
    });
    expect(plan.routes[0]?.change).toBe("same");
    expect(summarizeHostingPlan(plan)).toBe("No changes");
  });

  it("holds contract migrations while older releases are pinned", () => {
    const plan = diffHostingPlan({
      previous,
      next,
      location: null,
      issues: [],
      pinnedOlderReleases: 2,
    });
    expect(plan.migrations.find((m) => m.phase === "contract")?.held).toBe(true);
    expect(plan.migrations.find((m) => m.phase === "expand")?.held).toBe(false);
    expect(
      plan.issues.some((i) => i.severity === "warning" && /2 older releases/.test(i.message)),
    ).toBe(true);
    expect(summarizeHostingPlan(plan)).toMatch(/1 migration to run, 1 migration held/);
  });

  it("refuses with any refusal, including a refused placement", () => {
    const plan = diffHostingPlan({
      previous,
      next,
      location: {
        metro: { id: "london", name: "London", country: "GB", lat: 51.5, lon: -0.1 },
        anchorReason: "metro",
        jurisdiction: "UK",
        placements: [
          {
            placementKey: LAMBDA_KEY,
            region: null,
            regionLabel: null,
            distanceKm: null,
            reason: "none",
            refused: "No region inside the UK.",
          },
        ],
      },
      issues: [{ severity: "warning", subject: "x", message: "y" }],
      pinnedOlderReleases: 0,
    });
    expect(hostingPlanRefused(plan)).toBe(true);
    expect(plan.issues.find((i) => i.severity === "refusal")?.subject).toBe(LAMBDA_KEY);
    expect(summarizeHostingPlan(plan)).toMatch(/1 refusal$/);
  });

  it("reads a release's record back as the next plan's previous side", () => {
    const plan = diffHostingPlan({
      previous: null,
      next,
      location: null,
      issues: [],
      pinnedOlderReleases: 1,
    });
    const release = {
      id: "rel-1",
      plan,
      routeTable: next.routeTable,
      targets: [
        {
          serviceId: "web",
          serviceName: "web",
          placementKey: "infrawrench",
          placement: OURS,
          runtime: "workers",
          region: null,
          version: "v1",
          digest: "b",
          status: "healthy",
          message: null,
        },
        {
          serviceId: "web",
          serviceName: "web",
          placementKey: LAMBDA_KEY,
          placement: LAMBDA,
          runtime: "workers",
          region: null,
          version: "7",
          digest: "b",
          status: "healthy",
          message: null,
        },
        {
          serviceId: "same",
          serviceName: "same",
          placementKey: "infrawrench",
          placement: OURS,
          runtime: "vm",
          region: null,
          version: "v1",
          status: "healthy",
          message: null,
        },
      ],
      variables: [{ name: "A", serviceId: null, ref: "2" }],
    } as unknown as HostingRelease;
    const input = hostingPlanInputOf(release)!;
    expect(input.services).toEqual([
      {
        serviceId: "web",
        name: "web",
        runtime: "workers",
        digest: "b",
        placements: ["infrawrench", LAMBDA_KEY],
      },
      {
        serviceId: "same",
        name: "same",
        runtime: "vm",
        digest: "release:rel-1",
        placements: ["infrawrench"],
      },
    ]);
    expect(input.domains).toEqual(["shop.example.com", "www.example.com"]);
    expect(input.resources).toEqual([{ name: "main", pluginId: "neon", digest: "x" }]);
    // The held contract step did not run, so it is planned again.
    expect(input.migrations.map((m) => m.name)).toEqual(["001_init", "002_add_col"]);
    expect(input.variables).toEqual([{ name: "A", serviceId: null, digest: "2" }]);

    const again = diffHostingPlan({
      previous: input,
      next,
      location: null,
      issues: [],
      pinnedOlderReleases: 0,
    });
    expect(again.services.find((s) => s.name === "web")?.change).toBe("same");
    expect(again.services.find((s) => s.name === "same")?.change).toBe("change");
    expect(again.migrations).toEqual([{ name: "003_drop_col", phase: "contract", held: false }]);

    expect(
      hostingPlanInputOf({
        plan: null,
        routeTable: null,
        targets: [],
      } as unknown as HostingRelease),
    ).toBeNull();
  });
});
