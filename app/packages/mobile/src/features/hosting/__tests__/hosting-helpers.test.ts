import { describe, expect, it } from "vitest";
import {
  appendHostingLogPage,
  hostingLogLineText,
  hostingOutline,
  hostingPlanLines,
  hostingReleaseActions,
  sortHostingEnvironments,
  type HostingDeployPlan,
  type HostingEnvironment,
  type HostingLogLine,
  type HostingProjectDetail,
  type HostingRelease,
  type HostingService,
} from "@infrawrench/client-core";

const NOW = Date.parse("2026-12-02T12:00:00Z");

function environment(id: string, kind: "production" | "preview", name = id): HostingEnvironment {
  return {
    id,
    projectId: "p1",
    name,
    branch: kind === "preview" ? name : null,
    kind,
    location: { kind: "metro", metro: "london" } as HostingEnvironment["location"],
    currentReleaseId: null,
    url: `https://${id}.example.app`,
    skewWindowHours: 24,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
}

function release(over: Partial<HostingRelease>): HostingRelease {
  return {
    id: "r1",
    environmentId: "prod",
    number: 1,
    status: "live",
    trigger: "push",
    commitSha: "abcdef0123456789",
    commitMessage: "Ship it",
    branch: "main",
    createdBy: null,
    sourceReleaseId: null,
    steps: [],
    targets: [],
    plan: null,
    routeTable: null,
    variables: [],
    liveAt: "2026-12-02T11:00:00Z",
    retainedUntil: null,
    createdAt: "2026-12-02T10:59:00Z",
    updatedAt: "2026-12-02T11:00:00Z",
    ...over,
  };
}

function service(id: string, name: string, over: Partial<HostingService> = {}): HostingService {
  return {
    id,
    projectId: "p1",
    name,
    shape: "request",
    build: { path: "." },
    scaling: {
      policy: "fluid",
      minInstances: 0,
      maxInstances: 10,
      targetConcurrency: 50,
      memoryMb: 512,
      cpus: 0.5,
    },
    port: 8080,
    healthCheck: null,
    schedule: null,
    placement: { kind: "infrawrench" },
    location: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...over,
  };
}

describe("sortHostingEnvironments", () => {
  it("puts production first, then previews by name", () => {
    const sorted = sortHostingEnvironments([
      environment("b", "preview", "zeta"),
      environment("c", "preview", "alpha"),
      environment("prod", "production"),
    ]);
    expect(sorted.map((e) => e.id)).toEqual(["prod", "c", "b"]);
  });
});

describe("hostingReleaseActions", () => {
  const prod = environment("prod", "production");
  const preview = environment("pr", "preview");

  it("offers rollback only to a retained release inside its window", () => {
    const inside = release({ status: "retained", retainedUntil: "2026-12-02T13:00:00Z" });
    const past = release({ status: "retained", retainedUntil: "2026-12-02T11:00:00Z" });
    expect(hostingReleaseActions(inside, prod, NOW).rollback).toBe(true);
    expect(hostingReleaseActions(past, prod, NOW).rollback).toBe(false);
    expect(hostingReleaseActions(release({ status: "live" }), prod, NOW).rollback).toBe(false);
  });

  it("offers promotion for a preview's live release with a commit", () => {
    expect(hostingReleaseActions(release({}), preview, NOW).promote).toBe(true);
    expect(hostingReleaseActions(release({}), prod, NOW).promote).toBe(false);
    expect(hostingReleaseActions(release({ commitSha: null }), preview, NOW).promote).toBe(false);
    expect(hostingReleaseActions(release({ status: "failed" }), preview, NOW).promote).toBe(false);
  });
});

describe("hostingPlanLines", () => {
  const plan: HostingDeployPlan = {
    services: [
      {
        serviceId: "s1",
        name: "web",
        change: "change",
        runtime: "vm",
        placements: [],
        detail: "new build",
      },
      { serviceId: "s2", name: "api", change: "same", runtime: "vm", placements: [], detail: null },
    ],
    routes: [{ routeKey: "/api/*", change: "add", detail: null }],
    variables: [{ name: "DATABASE_URL", change: "change" }],
    domains: [],
    resources: [],
    migrations: [{ name: "0004_users", phase: "contract", held: true }],
    location: null,
    issues: [
      { severity: "warning", subject: "web", message: "cold starts" },
      { severity: "refusal", subject: "api", message: "needs WebSockets" },
    ],
  };

  it("lists refusals first and leaves unchanged items out", () => {
    expect(hostingPlanLines(plan)).toEqual([
      "Refused: api: needs WebSockets",
      "Warning: web: cold starts",
      "Service web changed: new build",
      "Route /api/* added",
      "Variable DATABASE_URL changed",
      "Migration 0004_users (contract) held until older releases are pruned",
    ]);
  });
});

describe("hostingOutline", () => {
  const web = service("s1", "web");
  const site = service("s2", "site", { shape: "static" });
  const detail: HostingProjectDetail = {
    project: {
      id: "p1",
      organizationId: "o1",
      name: "Shop",
      slug: "shop",
      repository: null,
      productionBranch: "main",
      canvas: {},
      createdAt: "",
      updatedAt: "",
    },
    services: [web, site],
    environments: [environment("prod", "production"), environment("pr", "preview")],
    routes: [
      {
        id: "rt1",
        environmentId: "prod",
        host: null,
        path: "/api/*",
        methods: null,
        targets: [{ serviceId: "s1", placement: { kind: "infrawrench" }, weight: 1 }],
        fallback: null,
        order: 0,
        requirements: null,
      },
      {
        id: "rt2",
        environmentId: "pr",
        host: null,
        path: "/*",
        methods: null,
        targets: [{ serviceId: "s2", placement: { kind: "infrawrench" }, weight: 1 }],
        fallback: null,
        order: 0,
        requirements: null,
      },
    ],
    variables: [
      {
        id: "v1",
        projectId: "p1",
        environmentId: null,
        serviceId: "s1",
        name: "DATABASE_URL",
        value: { kind: "database", databaseId: "d1", output: "url" },
        updatedAt: "",
      } as HostingProjectDetail["variables"][number],
    ],
    databases: [
      {
        id: "d1",
        projectId: "p1",
        name: "main-db",
        kind: "postgres",
        source: "provisioned",
        pluginId: "neon",
        accountId: null,
        resourceTypeId: "neon-project",
        resourceId: null,
        region: "eu-west-2",
        previewStrategy: "branch",
        status: "ready",
        statusMessage: null,
        createdAt: "",
      },
    ],
    domains: [],
    latestReleases: [
      release({
        targets: [
          {
            serviceId: "s1",
            serviceName: "web",
            placementKey: "infrawrench",
            placement: { kind: "infrawrench" },
            runtime: "vm",
            region: "lhr",
            version: "v1",
            status: "healthy",
            message: null,
          },
        ],
      }),
    ],
  };

  it("lists the environment's routes, each service's status and its databases", () => {
    const outline = hostingOutline(detail, "prod");
    expect(outline.internet.url).toBe("https://prod.example.app");
    expect(outline.internet.routes).toEqual(["/api/*"]);
    const byName = Object.fromEntries(outline.services.map((s) => [s.name, s]));
    expect(byName["web"]?.status).toEqual({ label: "Healthy", tone: "success" });
    expect(byName["web"]?.region).toBe("lhr");
    expect(byName["web"]?.routes).toEqual(["/api/*"]);
    expect(byName["web"]?.databases).toEqual(["main-db"]);
    expect(byName["web"]?.scaling).toContain("Fluid");
    expect(byName["site"]?.status.label).toBe("Not deployed");
    expect(byName["site"]?.scaling).toBe(null);
    expect(outline.databases[0]?.usedBy).toEqual(["web"]);
  });

  it("keeps another environment's routes out", () => {
    const outline = hostingOutline(detail, "pr");
    expect(outline.internet.routes).toEqual(["/*"]);
    expect(outline.release).toBe(null);
  });
});

describe("log lines", () => {
  const line = (message: string): HostingLogLine => ({
    at: "2026-12-02T12:00:00Z",
    releaseId: null,
    serviceName: "web",
    placementKey: null,
    level: "info",
    source: "app",
    message,
  });

  it("reads a request line as what the router reported", () => {
    expect(
      hostingLogLineText({
        ...line(""),
        source: "request",
        request: { method: "GET", path: "/", status: 200, durationMs: 12.4, traceId: null },
      }),
    ).toBe("GET / 200 12 ms");
    expect(hostingLogLineText(line("booted"))).toBe("booted");
  });

  it("appends a page and keeps the newest lines", () => {
    const held = [line("a"), line("b")];
    expect(appendHostingLogPage(held, [line("c")], 2).map((l) => l.message)).toEqual(["b", "c"]);
    expect(appendHostingLogPage(held, [], 5)).toHaveLength(2);
  });
});
