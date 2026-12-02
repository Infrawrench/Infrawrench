import { describe, expect, it } from "vitest";
import type {
  HostingDatabase,
  HostingEnvironment,
  HostingPlacement,
  HostingRelease,
  HostingRoute,
  HostingRouteCost,
  HostingService,
  HostingVariable,
} from "@infrawrench/client-core";
import type { HostingProjectDetail } from "../hosting/client.js";
import {
  buildEnvironmentGraph,
  latestReleaseOf,
  releaseTargetOf,
  sortEnvironments,
  variablesFor,
} from "../hosting/graph.js";
import {
  CANVAS_COLUMN_X,
  CANVAS_GAP,
  INTERNET_NODE_ID,
  MAX_ZOOM,
  MIN_ZOOM,
  databaseNodeId,
  edgeEndpoints,
  edgePath,
  fitView,
  layoutCanvas,
  rectsOverlap,
  serviceNodeId,
  zoomAt,
  type CanvasNodeSpec,
} from "../hosting/layout.js";
import { cheapestAlternative } from "../hosting/RoutesView.js";
import { planRefused } from "../hosting/PlanView.js";

const AT = "2026-12-01T00:00:00.000Z";
const OURS: HostingPlacement = { kind: "infrawrench" };
const AWS: HostingPlacement = {
  kind: "account",
  accountId: "acc-aws",
  pluginId: "aws",
  target: "lambda",
};

function service(id: string, placement: HostingPlacement = OURS): HostingService {
  return {
    id,
    projectId: "p",
    name: id,
    shape: "request",
    build: { path: "." },
    scaling: {
      policy: "fluid",
      minInstances: 0,
      maxInstances: 3,
      targetConcurrency: 50,
      memoryMb: 512,
      cpus: 1,
    },
    port: null,
    healthCheck: null,
    schedule: null,
    placement,
    location: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

function environment(id: string, kind: "production" | "preview", name = id): HostingEnvironment {
  return {
    id,
    projectId: "p",
    name,
    branch: name,
    kind,
    location: { kind: "metro", metro: "lon", jurisdiction: null },
    currentReleaseId: null,
    url: `https://shop-${name}.example.app`,
    skewWindowHours: 24,
    createdAt: AT,
    updatedAt: AT,
  };
}

function database(id: string, accountId: string | null): HostingDatabase {
  return {
    id,
    projectId: "p",
    name: id,
    kind: "postgres",
    source: accountId ? "provider" : "provisioned",
    pluginId: accountId ? "aws" : "neon",
    accountId,
    resourceTypeId: "rds",
    resourceId: null,
    region: null,
    previewStrategy: "branch",
    status: "ready",
    statusMessage: null,
    createdAt: AT,
  };
}

function route(
  id: string,
  path: string,
  targets: HostingRoute["targets"],
  order = 0,
): HostingRoute {
  return {
    id,
    environmentId: "prod",
    host: null,
    path,
    methods: null,
    targets,
    fallback: null,
    order,
    requirements: null,
  };
}

function variable(
  id: string,
  name: string,
  value: HostingVariable["value"],
  scope: { serviceId?: string; environmentId?: string } = {},
): HostingVariable {
  return {
    id,
    projectId: "p",
    environmentId: scope.environmentId ?? null,
    serviceId: scope.serviceId ?? null,
    name,
    value,
    updatedAt: AT,
  };
}

function release(id: string, environmentId: string, number: number): HostingRelease {
  return {
    id,
    environmentId,
    number,
    status: "live",
    trigger: "push",
    commitSha: "abcdef0123456",
    commitMessage: null,
    branch: null,
    createdBy: null,
    sourceReleaseId: null,
    steps: [],
    targets: [
      {
        serviceId: "web",
        serviceName: "web",
        placementKey: "account:acc-aws:lambda",
        placement: AWS,
        runtime: "vm",
        region: "eu-west-2",
        version: null,
        status: "healthy",
        message: null,
      },
      {
        serviceId: "web",
        serviceName: "web",
        placementKey: "infrawrench",
        placement: OURS,
        runtime: "workers",
        region: null,
        version: null,
        status: "healthy",
        message: null,
      },
    ],
    plan: null,
    routeTable: null,
    variables: [],
    liveAt: AT,
    retainedUntil: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

function detail(partial: Partial<HostingProjectDetail>): HostingProjectDetail {
  return {
    project: {
      id: "p",
      organizationId: "o",
      name: "shop",
      slug: "shop",
      repository: null,
      productionBranch: "main",
      canvas: {},
      createdAt: AT,
      updatedAt: AT,
    },
    services: [],
    environments: [],
    routes: [],
    variables: [],
    databases: [],
    domains: [],
    latestReleases: [],
    ...partial,
  };
}

describe("layoutCanvas", () => {
  const nodes: CanvasNodeSpec[] = [
    { id: INTERNET_NODE_ID, kind: "internet" },
    { id: serviceNodeId("a"), kind: "service" },
    { id: serviceNodeId("b"), kind: "service" },
    { id: serviceNodeId("c"), kind: "service" },
    { id: databaseNodeId("d1"), kind: "database" },
    { id: databaseNodeId("d2"), kind: "database" },
  ];

  it("puts the Internet left, services in the middle and databases right", () => {
    const placed = layoutCanvas(nodes, {});
    for (const node of placed) expect(node.x).toBe(CANVAS_COLUMN_X[node.kind]);
    const xs = (kind: string) => placed.filter((n) => n.kind === kind).map((n) => n.x);
    expect(Math.max(...xs("internet"))).toBeLessThan(Math.min(...xs("service")));
    expect(Math.max(...xs("service"))).toBeLessThan(Math.min(...xs("database")));
  });

  it("keeps the input order and stacks each column without overlaps", () => {
    const placed = layoutCanvas(nodes, {});
    expect(placed.map((n) => n.id)).toEqual(nodes.map((n) => n.id));
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(rectsOverlap(placed[i]!, placed[j]!)).toBe(false);
      }
    }
    const services = placed.filter((n) => n.kind === "service");
    for (let i = 1; i < services.length; i++) {
      expect(services[i]!.y).toBeGreaterThanOrEqual(
        services[i - 1]!.y + services[i - 1]!.height + CANVAS_GAP,
      );
    }
  });

  it("keeps a saved position and steps the others past it", () => {
    const saved = { [serviceNodeId("b")]: { x: CANVAS_COLUMN_X.service, y: 40 } };
    const placed = layoutCanvas(nodes, saved);
    const b = placed.find((n) => n.id === serviceNodeId("b"))!;
    expect({ x: b.x, y: b.y }).toEqual(saved[serviceNodeId("b")]);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(rectsOverlap(placed[i]!, placed[j]!)).toBe(false);
      }
    }
  });

  it("ignores a saved position that is not a number", () => {
    const placed = layoutCanvas(nodes, { [serviceNodeId("a")]: { x: Number.NaN, y: 3 } });
    expect(placed.find((n) => n.id === serviceNodeId("a"))!.x).toBe(CANVAS_COLUMN_X.service);
  });
});

describe("canvas view", () => {
  const placed = layoutCanvas(
    [
      { id: INTERNET_NODE_ID, kind: "internet" },
      { id: serviceNodeId("a"), kind: "service" },
      { id: databaseNodeId("d"), kind: "database" },
    ],
    {},
  );

  it("fits every node inside the viewport", () => {
    const viewport = { width: 1200, height: 700 };
    const view = fitView(placed, viewport);
    for (const n of placed) {
      expect(n.x * view.k + view.x).toBeGreaterThanOrEqual(0);
      expect(n.y * view.k + view.y).toBeGreaterThanOrEqual(0);
      expect((n.x + n.width) * view.k + view.x).toBeLessThanOrEqual(viewport.width);
      expect((n.y + n.height) * view.k + view.y).toBeLessThanOrEqual(viewport.height);
    }
  });

  it("clamps the zoom and keeps the anchor still", () => {
    const view = { x: 10, y: 20, k: 1 };
    const zoomed = zoomAt(view, 1.5, { x: 300, y: 200 });
    const before = { x: (300 - view.x) / view.k, y: (200 - view.y) / view.k };
    const after = { x: (300 - zoomed.x) / zoomed.k, y: (200 - zoomed.y) / zoomed.k };
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomAt(view, 100, { x: 0, y: 0 }).k).toBe(MAX_ZOOM);
    expect(zoomAt(view, 0.001, { x: 0, y: 0 }).k).toBe(MIN_ZOOM);
  });

  it("joins the facing sides of two nodes", () => {
    const [internet, svc] = placed;
    const { start, end } = edgeEndpoints(internet!, svc!);
    expect(start.x).toBe(internet!.x + internet!.width);
    expect(end.x).toBe(svc!.x);
    expect(edgePath(start, end)).toMatch(/^M [\d.]+ [\d.]+ C /);
  });
});

describe("buildEnvironmentGraph", () => {
  const prod = environment("prod", "production", "main");
  const web = service("web", OURS);
  const api = service("api", AWS);

  it("draws one route edge per service and placement, with weights for a split", () => {
    const graph = buildEnvironmentGraph(
      detail({
        services: [web, api],
        environments: [prod],
        routes: [
          route("r1", "/*", [{ serviceId: "web", placement: OURS, weight: 100 }], 1),
          route(
            "r2",
            "/api/*",
            [
              { serviceId: "api", placement: AWS, weight: 90 },
              { serviceId: "api", placement: OURS, weight: 10 },
            ],
            0,
          ),
        ],
      }),
      prod,
    );
    const routes = graph.edges.filter((e) => e.kind === "route");
    expect(routes.map((e) => e.id).sort()).toEqual(
      ["route:api:account:acc-aws:lambda", "route:api:infrawrench", "route:web:infrawrench"].sort(),
    );
    const canary = routes.find((e) => e.id === "route:api:infrawrench")!;
    expect(canary.label).toBe("/api/* 10%");
    // The api service lives in AWS, so its share on our compute crosses placements.
    expect(canary.crossPlacement).toBe(true);
    expect(canary.placementKey).toBe("infrawrench");
    expect(routes.find((e) => e.id === "route:web:infrawrench")!.crossPlacement).toBe(false);
    expect(graph.routes.map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  it("only draws the routes of the environment shown", () => {
    const graph = buildEnvironmentGraph(
      detail({
        services: [web],
        environments: [prod],
        routes: [
          {
            ...route("r1", "/*", [{ serviceId: "web", placement: OURS, weight: 1 }]),
            environmentId: "other",
          },
        ],
      }),
      prod,
    );
    expect(graph.edges).toEqual([]);
  });

  it("joins services to the databases their variables reference", () => {
    const graph = buildEnvironmentGraph(
      detail({
        services: [web, api],
        environments: [prod],
        databases: [database("ours", null), database("theirs", "acc-aws")],
        variables: [
          variable("v1", "DATABASE_URL", { kind: "database", databaseId: "ours", output: "url" }),
          variable(
            "v2",
            "CACHE_URL",
            { kind: "database", databaseId: "theirs", output: "url" },
            { serviceId: "api" },
          ),
          variable("v3", "NODE_ENV", { kind: "plain", value: "production" }),
          variable(
            "v4",
            "OTHER",
            { kind: "database", databaseId: "theirs", output: "url" },
            { environmentId: "preview" },
          ),
        ],
      }),
      prod,
    );
    const db = graph.edges.filter((e) => e.kind === "database");
    expect(db.map((e) => `${e.from}>${e.to}:${e.label}:${e.crossPlacement}`).sort()).toEqual(
      [
        "service:web>database:ours:DATABASE_URL:false",
        "service:api>database:ours:DATABASE_URL:true",
        "service:api>database:theirs:CACHE_URL:false",
      ].sort(),
    );
  });

  it("puts every node in: the Internet, each service and each database", () => {
    const graph = buildEnvironmentGraph(
      detail({ services: [web], databases: [database("d", null)], environments: [prod] }),
      prod,
    );
    expect(graph.nodes.map((n) => n.id)).toEqual([
      INTERNET_NODE_ID,
      serviceNodeId("web"),
      databaseNodeId("d"),
    ]);
  });
});

describe("graph helpers", () => {
  it("orders production first, then previews by name", () => {
    const list = sortEnvironments([
      environment("b", "preview", "zeta"),
      environment("a", "preview", "alpha"),
      environment("p", "production", "main"),
    ]);
    expect(list.map((e) => e.id)).toEqual(["p", "a", "b"]);
  });

  it("finds an environment's newest release and a service's own target", () => {
    const d = detail({
      latestReleases: [
        release("r1", "prod", 1),
        release("r2", "prod", 2),
        release("x", "other", 9),
      ],
    });
    const newest = latestReleaseOf(d, "prod");
    expect(newest?.id).toBe("r2");
    expect(releaseTargetOf(newest, service("web", OURS))?.placementKey).toBe("infrawrench");
    expect(releaseTargetOf(newest, service("web", AWS))?.placementKey).toBe(
      "account:acc-aws:lambda",
    );
    expect(releaseTargetOf(null, service("web"))).toBeNull();
  });

  it("gives a service its own variables and the project-wide ones", () => {
    const vars = [
      variable("a", "A", { kind: "plain", value: "1" }),
      variable("b", "B", { kind: "plain", value: "1" }, { serviceId: "web" }),
      variable("c", "C", { kind: "plain", value: "1" }, { serviceId: "api" }),
      variable("d", "D", { kind: "plain", value: "1" }, { environmentId: "preview" }),
    ];
    expect(variablesFor(vars, "prod", "web").map((v) => v.id)).toEqual(["a", "b"]);
  });
});

describe("route costs and plans", () => {
  const cost = (monthlyCost: number | null, alternatives: HostingRouteCost["alternatives"]) =>
    ({
      routeId: "r",
      placementKey: "infrawrench",
      requests: 1000,
      p50Ms: null,
      p95Ms: null,
      monthlyCost,
      alternatives,
    }) satisfies HostingRouteCost;

  it("offers the cheapest priced alternative only when it is cheaper", () => {
    expect(
      cheapestAlternative(
        cost(10, [
          { placementKey: "a", monthlyCost: 8 },
          { placementKey: "b", monthlyCost: 4 },
          { placementKey: "c", monthlyCost: null },
        ]),
      ),
    ).toEqual({ placementKey: "b", monthlyCost: 4 });
    expect(cheapestAlternative(cost(3, [{ placementKey: "a", monthlyCost: 4 }]))).toBeNull();
    expect(cheapestAlternative(cost(3, [{ placementKey: "a", monthlyCost: null }]))).toBeNull();
    // Unpriced where it runs now: any priced alternative is worth showing.
    expect(cheapestAlternative(cost(null, [{ placementKey: "a", monthlyCost: 4 }]))).toEqual({
      placementKey: "a",
      monthlyCost: 4,
    });
  });

  it("refuses to apply a plan with a refusal in it", () => {
    const base = {
      services: [],
      routes: [],
      variables: [],
      domains: [],
      resources: [],
      migrations: [],
      location: null,
    };
    expect(planRefused(null)).toBe(false);
    expect(
      planRefused({ ...base, issues: [{ severity: "warning", subject: "web", message: "m" }] }),
    ).toBe(false);
    expect(
      planRefused({ ...base, issues: [{ severity: "refusal", subject: "web", message: "m" }] }),
    ).toBe(true);
  });
});
