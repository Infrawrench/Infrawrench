import { describe, expect, it } from "vitest";
import {
  hostingAppConfigFromProject,
  parseHostingAppConfig,
  serializeHostingAppConfig,
} from "../hosting-app-config";
import {
  defaultHostingScaling,
  type HostingDatabase,
  type HostingEnvironment,
  type HostingProject,
  type HostingRoute,
  type HostingService,
} from "../index";

const PLAN_EXAMPLE = `
# .infrawrench/app.yml
location: london # every placement below resolves its region from this
services:
  web:
    build: .
routes:
  - path: /api/reports/*
    service: web
    on: aws/prod # their account; resolves to eu-west-2
  - path: /api/live
    service: web # ours: needs WebSockets
  - path: /*
    service: web # ours
`;

const FULL = `
location: Western Europe
jurisdiction: eu
services:
  web:
    build: apps/web
    shape: request
    command: pnpm build
    start: node server.js
    outputDir: dist
    dockerfile: Dockerfile
    port: 8080
    healthCheck: /healthz
    scaling: { policy: persistent, min: 1, max: 4, concurrency: 80, memory: 1Gi, cpus: 1 }
    on: aws/prod
    location: frankfurt
    migrate: pnpm db:migrate
    contract: pnpm db:contract
  nightly:
    build: jobs
    shape: cron
    schedule: "0 3 * * *"
routes:
  - path: /api/*
    host: shop.example.com
    methods: [GET, POST]
    service: web
    on: aws/prod
    weight: 90
    fallback: infrawrench
    websockets: true
    streaming: true
  - path: /api/*
    host: shop.example.com
    methods: [POST, GET]
    service: web
    weight: 10
databases:
  main:
    kind: postgres
    source: provisioned
    env: DATABASE_URL
`;

function problemPaths(yaml: string): string[] {
  const { config, problems } = parseHostingAppConfig(yaml);
  if (problems.length > 0) expect(config).toBeNull();
  return problems.map((p) => p.path);
}

describe("parseHostingAppConfig", () => {
  it("parses the plan's example", () => {
    const { config, problems } = parseHostingAppConfig(PLAN_EXAMPLE);
    expect(problems).toEqual([]);
    expect(config).toEqual({
      location: "london",
      jurisdiction: null,
      services: {
        web: {
          build: ".",
          shape: null,
          command: null,
          start: null,
          outputDir: null,
          dockerfile: null,
          port: null,
          healthCheck: null,
          schedule: null,
          scaling: null,
          on: null,
          location: null,
        },
      },
      routes: [
        {
          path: "/api/reports/*",
          host: null,
          methods: null,
          service: "web",
          on: "aws/prod",
          weight: null,
          fallback: null,
        },
        {
          path: "/api/live",
          host: null,
          methods: null,
          service: "web",
          on: null,
          weight: null,
          fallback: null,
        },
        {
          path: "/*",
          host: null,
          methods: null,
          service: "web",
          on: null,
          weight: null,
          fallback: null,
        },
      ],
      databases: {},
    });
  });

  it("parses every field", () => {
    const { config, problems } = parseHostingAppConfig(FULL);
    expect(problems).toEqual([]);
    expect(config?.location).toBe("western-europe");
    expect(config?.jurisdiction).toBe("EU");
    expect(config?.services.web).toEqual({
      build: "apps/web",
      shape: "request",
      command: "pnpm build",
      start: "node server.js",
      outputDir: "dist",
      dockerfile: "Dockerfile",
      port: 8080,
      healthCheck: "/healthz",
      schedule: null,
      scaling: {
        policy: "persistent",
        minInstances: 1,
        maxInstances: 4,
        targetConcurrency: 80,
        memoryMb: 1024,
        cpus: 1,
      },
      on: "aws/prod",
      location: "frankfurt",
      migrate: "pnpm db:migrate",
      contract: "pnpm db:contract",
    });
    expect(config?.services.nightly?.schedule).toBe("0 3 * * *");
    // Absent, not null: a service without migrations has neither key.
    expect(config?.services.nightly).not.toHaveProperty("migrate");
    expect(config?.services.nightly).not.toHaveProperty("contract");
    expect(config?.routes[0]).toEqual({
      path: "/api/*",
      host: "shop.example.com",
      methods: ["GET", "POST"],
      service: "web",
      on: "aws/prod",
      weight: 90,
      fallback: "infrawrench",
      websockets: true,
      streaming: true,
    });
    expect(config?.databases).toEqual({
      main: { kind: "postgres", source: "provisioned", env: "DATABASE_URL" },
    });
  });

  it("treats `on: infrawrench` as ours", () => {
    const { config } = parseHostingAppConfig(`services:\n  web:\n    on: infrawrench\n`);
    expect(config?.services.web?.on).toBeNull();
  });

  it("reports syntax errors by line", () => {
    const { config, problems } = parseHostingAppConfig("services:\n  web: [\n");
    expect(config).toBeNull();
    expect(problems[0]?.path).toMatch(/^line \d+$/);
  });

  it("reports an empty or non-mapping document", () => {
    expect(problemPaths("")).toEqual([""]);
    expect(problemPaths("- a\n- b\n")).toEqual([""]);
    expect(problemPaths("a: 1\n---\nb: 2\n")).toEqual([""]);
  });

  it("reports each problem with its path", () => {
    const yaml = `
location: atlantis
jurisdiction: XX
colour: blue
services:
  Web!:
    build: /abs
  api:
    shape: rocket
    port: 70000
    healthCheck: healthz
    scaling: { policy: fluid, min: 2, max: 1, memory: lots, cpus: 64, extra: 1 }
    on: a/b/c
    location: mars
    flavour: x
  job:
    shape: cron
  tick:
    shape: request
    schedule: "0 * * * *"
  bad-cron:
    schedule: "every day"
  up:
    build: ../outside
routes:
  - service: api
  - path: api
    service: nope
    methods: [get]
    host: Shop.Example.com
  - path: /x
    service: job
  - path: /y
    service: api
    weight: 101
    websockets: yes
  - path: /dup
    service: api
  - path: /dup
    service: api
  - "not a mapping"
databases:
  main:
    kind: oracle
    env: lower
  cache:
    source: provisioned
`;
    const paths = problemPaths(yaml);
    for (const path of [
      "location",
      "jurisdiction",
      "colour",
      'services."Web!"',
      'services."Web!".build',
      "services.api.shape",
      "services.api.port",
      "services.api.healthCheck",
      "services.api.scaling.extra",
      "services.api.scaling.memory",
      "services.api.scaling.cpus",
      "services.api.scaling.max",
      "services.api.scaling.min",
      "services.api.on",
      "services.api.location",
      "services.api.flavour",
      "services.job.schedule",
      "services.tick.schedule",
      "services.bad-cron.schedule",
      "services.up.build",
      "routes[0].path",
      "routes[1].path",
      "routes[1].service",
      "routes[1].methods",
      "routes[1].host",
      "routes[2].service",
      "routes[3].weight",
      "routes[3].websockets",
      "routes[5]",
      "routes[6]",
      "databases.main.kind",
      "databases.main.env",
      "databases.cache.kind",
    ]) {
      expect(paths, path).toContain(path);
    }
  });

  it("refuses a migration command the generated pipeline could not carry", () => {
    expect(problemPaths("services:\n  web:\n    migrate: 'echo ${{ secrets.X }}'\n")).toEqual([
      "services.web.migrate",
    ]);
    expect(problemPaths('services:\n  web:\n    contract: "a\\u0007b"\n')).toEqual([
      "services.web.contract",
    ]);
    expect(problemPaths("services:\n  web:\n    migrate: [a]\n")).toEqual(["services.web.migrate"]);
    expect(problemPaths("services:\n  web:\n    contract: ''\n")).toEqual([
      "services.web.contract",
    ]);
  });

  it("names services by the service rule, which keeps no reserved words", () => {
    expect(parseHostingAppConfig("services:\n  api: {}\n  www: {}\n").problems).toEqual([]);
    expect(problemPaths("services:\n  Web: {}\n")).toEqual(["services.Web"]);
    // Databases keep the slug's reserved words.
    expect(problemPaths("services:\n  web: {}\ndatabases:\n  api: { kind: postgres }\n")).toEqual([
      "databases.api",
    ]);
  });

  it("requires at least one service", () => {
    expect(problemPaths("location: london\n")).toContain("services");
    expect(problemPaths("services: {}\n")).toContain("services");
  });

  it("accepts weighted splits and refuses ones that sum to zero", () => {
    const ok = `services: { web: {} }\nroutes:\n  - { path: /a, service: web, weight: 50 }\n  - { path: /a, service: web, on: aws, weight: 50 }\n`;
    expect(parseHostingAppConfig(ok).problems).toEqual([]);
    const zero = `services: { web: {} }\nroutes:\n  - { path: /a, service: web, weight: 0 }\n  - { path: /a, service: web, on: aws, weight: 0 }\n`;
    expect(problemPaths(zero)).toContain("routes[0].weight");
    const same = `services: { web: {} }\nroutes:\n  - { path: /a, service: web, weight: 50 }\n  - { path: /a, service: web, weight: 50 }\n`;
    expect(problemPaths(same)).toContain("routes[1]");
  });
});

describe("serializeHostingAppConfig", () => {
  it("round-trips", () => {
    for (const yaml of [PLAN_EXAMPLE, FULL]) {
      const first = parseHostingAppConfig(yaml).config!;
      const text = serializeHostingAppConfig(first);
      const second = parseHostingAppConfig(text);
      expect(second.problems).toEqual([]);
      expect(second.config).toEqual(first);
    }
  });

  it("leaves absent values out", () => {
    const text = serializeHostingAppConfig(parseHostingAppConfig(PLAN_EXAMPLE).config!);
    expect(text).not.toMatch(/null/);
    expect(text).toMatch(/^location: london$/m);
    expect(text).toMatch(/on: aws\/prod/);
  });
});

describe("hostingAppConfigFromProject", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const project: HostingProject = {
    id: "p1",
    organizationId: "o1",
    name: "Shop",
    slug: "shop",
    repository: null,
    productionBranch: "main",
    canvas: {},
    createdAt: at,
    updatedAt: at,
  };
  const environment: HostingEnvironment = {
    id: "e1",
    projectId: "p1",
    name: "main",
    branch: "main",
    kind: "production",
    location: { kind: "metro", metro: "london", jurisdiction: "UK" },
    currentReleaseId: null,
    url: "https://shop.example.app",
    skewWindowHours: 24,
    createdAt: at,
    updatedAt: at,
  };
  const web: HostingService = {
    id: "s1",
    projectId: "p1",
    name: "web",
    shape: "request",
    build: { path: ".", command: null },
    scaling: { ...defaultHostingScaling("request"), maxInstances: 20 },
    port: 3000,
    healthCheck: { path: "/healthz", timeoutSeconds: 30 },
    schedule: null,
    placement: { kind: "infrawrench" },
    location: null,
    createdAt: at,
    updatedAt: at,
  };
  const lambda = { kind: "account", accountId: "acc1", pluginId: "aws", target: "lambda" } as const;
  const routes: HostingRoute[] = [
    {
      id: "r2",
      environmentId: "e1",
      host: null,
      path: "/*",
      methods: null,
      targets: [{ serviceId: "s1", placement: { kind: "infrawrench" }, weight: 100 }],
      fallback: null,
      order: 2,
      requirements: null,
    },
    {
      id: "r1",
      environmentId: "e1",
      host: null,
      path: "/api/*",
      methods: ["GET"],
      targets: [
        { serviceId: "s1", placement: lambda, weight: 90 },
        { serviceId: "s1", placement: { kind: "infrawrench" }, weight: 10 },
      ],
      fallback: { kind: "infrawrench" },
      order: 1,
      requirements: {
        websockets: true,
        streaming: false,
        maxRequestBodyBytes: null,
        maxDurationSeconds: null,
      },
    },
    {
      id: "other",
      environmentId: "e2",
      host: null,
      path: "/other",
      methods: null,
      targets: [{ serviceId: "s1", placement: { kind: "infrawrench" }, weight: 100 }],
      fallback: null,
      order: 0,
      requirements: null,
    },
  ];
  const databases: HostingDatabase[] = [
    {
      id: "d1",
      projectId: "p1",
      name: "main",
      kind: "postgres",
      source: "provisioned",
      pluginId: "neon",
      accountId: null,
      resourceTypeId: "neon-project",
      resourceId: null,
      region: null,
      previewStrategy: "branch",
      status: "ready",
      statusMessage: null,
      createdAt: at,
    },
  ];

  it("maps the model back to an app.yml that parses to itself", () => {
    const config = hostingAppConfigFromProject({
      project,
      services: [web],
      environment,
      routes,
      databases,
      accountNames: { acc1: "prod" },
    });
    expect(config.location).toBe("london");
    expect(config.jurisdiction).toBe("UK");
    expect(config.services.web).toMatchObject({
      build: ".",
      shape: "request",
      port: 3000,
      healthCheck: "/healthz",
      scaling: { maxInstances: 20 },
      on: null,
    });
    expect(config.routes).toEqual([
      {
        path: "/api/*",
        host: null,
        methods: ["GET"],
        service: "web",
        on: "prod/lambda",
        weight: 90,
        fallback: "infrawrench",
        websockets: true,
      },
      {
        path: "/api/*",
        host: null,
        methods: ["GET"],
        service: "web",
        on: null,
        weight: 10,
        fallback: "infrawrench",
        websockets: true,
      },
      {
        path: "/*",
        host: null,
        methods: null,
        service: "web",
        on: null,
        weight: null,
        fallback: null,
      },
    ]);
    expect(config.databases).toEqual({
      main: { kind: "postgres", source: "provisioned", env: null },
    });

    const reparsed = parseHostingAppConfig(serializeHostingAppConfig(config));
    expect(reparsed.problems).toEqual([]);
    expect(reparsed.config).toEqual(config);
  });
});
