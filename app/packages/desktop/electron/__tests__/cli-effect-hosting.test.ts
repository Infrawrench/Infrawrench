import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `infrawrench hosting` (and the `deploy` / `up` shortcuts) on effect/cli:
// argument parsing, `--json` shapes, the text of a release and of routes, a
// deploy followed to the end, secrets never echoed, and `up` matching the
// checkout's origin to a project. Every request is answered from fixtures;
// nothing reaches a network, and `up` runs in a throwaway git repository.
vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", getVersion: () => "9.9.9" },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
}));

vi.mock("../cloud-tokens", () => ({
  getAccessToken: vi.fn(async () => "tok"),
  forceRefreshAccessToken: vi.fn(async () => null),
  fetchCloudOrgs: vi.fn(async () => [{ id: "org_1", displayName: "Acme", role: "admin" }]),
  getAuthStatus: vi.fn(async () => ({ authenticated: true, email: "ada@example.com" })),
  clearStoredTokens: vi.fn(),
  createPkceChallenge: vi.fn(),
  buildAuthorizeUrl: vi.fn(),
  exchangeAuthorizationCode: vi.fn(),
  setTokenStoreReadOnly: vi.fn(),
}));

import { setHostingPollIntervalForTesting } from "../cli/commands/hosting";
import { type Captured, RawResponse, run, useCliCapture } from "./cli-harness";

const out = useCliCapture();

const NOW = new Date("2026-11-08T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (msFromNow: number) => new Date(NOW.getTime() + msFromNow).toISOString();

/** A directory outside any git repository: no checkout picks the project. */
let elsewhere = "";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setHostingPollIntervalForTesting(0);
  elsewhere = mkdtempSync(join(tmpdir(), "iw-hosting-cli-"));
  vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(elsewhere, { recursive: true, force: true });
});

const cli = (...argv: string[]) => {
  out.stdout = "";
  out.stderr = "";
  return run(...argv);
};

const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Answers given in turn; the last one repeats (a release read while it deploys). */
class Sequence {
  constructor(readonly answers: unknown[]) {}
}

/** `serveRoutes`, plus {@link Sequence} answers. */
function serve(captured: Captured, routes: Record<string, unknown>): void {
  const turns = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname.replace(/^\/api\/org\/[^/]+/, "") + url.search;
      const key = `${init?.method ?? "GET"} ${path}`;
      captured.requests.push(key);
      if (!(key in routes)) return new Response(`no fixture for ${key}`, { status: 404 });
      let route = routes[key];
      if (route instanceof Sequence) {
        const turn = turns.get(key) ?? 0;
        turns.set(key, turn + 1);
        route = route.answers[Math.min(turn, route.answers.length - 1)];
      }
      if (route instanceof RawResponse) {
        return new Response(route.status === 204 ? null : route.body, { status: route.status });
      }
      return new Response(JSON.stringify(route), { status: 200 });
    }),
  );
}

/** The bodies sent with `method`, parsed. */
const sentBodies = (method: string) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body ?? "null")));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SHOP = {
  id: "prj_1",
  name: "Shop",
  slug: "shop",
  repository: "acme/shop",
  productionBranch: "main",
};
const BLOG = {
  id: "prj_2",
  name: "Blog",
  slug: "blog",
  repository: "acme/blog",
  productionBranch: "main",
};
const SUMMARIES = [
  {
    project: SHOP,
    serviceCount: 2,
    environmentCount: 2,
    production: {
      environmentId: "env_prod",
      url: "https://shop.acme.app",
      releaseStatus: "live",
      releaseNumber: 14,
      liveAt: iso(-2 * HOUR),
    },
  },
  { project: BLOG, serviceCount: 1, environmentCount: 1, production: null },
];

const AWS = {
  kind: "account",
  accountId: "acc_aws",
  pluginId: "aws",
  target: "ecs",
  region: "eu-west-2",
};
const INFRAWRENCH = { kind: "infrawrench", region: null };

const PROD = {
  id: "env_prod",
  name: "production",
  branch: "main",
  kind: "production",
  location: { kind: "metro", metro: "lon", jurisdiction: null },
  currentReleaseId: "rel_14",
  url: "https://shop.acme.app",
  skewWindowHours: 24,
};
const PREVIEW = {
  id: "env_feat",
  name: "feat-cart",
  branch: "feat-cart",
  kind: "preview",
  location: { kind: "metro", metro: "lon", jurisdiction: null },
  currentReleaseId: null,
  url: "https://feat-cart.shop.acme.app",
  skewWindowHours: 24,
};

const STEPS = ["build", "plan", "provision", "expand", "upload", "flip", "retain"] as const;
/** Steps up to `upTo` done, that one `at`, the rest pending. */
const steps = (upTo: number, at: string, message: string | null = null) =>
  STEPS.map((step, i) => ({
    step,
    status: i < upTo ? "done" : i === upTo ? at : "pending",
    startedAt: i <= upTo ? iso(-5 * MIN + i * 10_000) : null,
    finishedAt: i < upTo ? iso(-5 * MIN + i * 10_000 + 8_000) : null,
    message: i === upTo ? message : null,
  }));

const release = (number: number, status: string, over: Record<string, unknown> = {}) => ({
  id: `rel_${number}`,
  environmentId: "env_prod",
  number,
  status,
  trigger: "push",
  commitSha: "3f9a2c1d0e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c",
  commitMessage: "fix: empty cart\n\nThe cart was empty.",
  branch: "main",
  createdBy: "ada@example.com",
  sourceReleaseId: null,
  steps: steps(STEPS.length, "done"),
  targets: [],
  plan: null,
  liveAt: null,
  retainedUntil: null,
  createdAt: iso(-5 * MIN),
  ...over,
});

const ROUTE = {
  id: "rt_1",
  environmentId: "env_prod",
  host: null,
  path: "/api/*",
  methods: null,
  targets: [
    { serviceId: "svc_api", placement: AWS, weight: 90 },
    { serviceId: "svc_web", placement: INFRAWRENCH, weight: 10 },
  ],
  fallback: INFRAWRENCH,
  order: 0,
};

const DETAIL = {
  project: SHOP,
  services: [
    {
      id: "svc_web",
      name: "web",
      shape: "request",
      placement: INFRAWRENCH,
      scaling: {
        policy: "fluid",
        minInstances: 0,
        maxInstances: 10,
        targetConcurrency: 50,
        memoryMb: 512,
        cpus: 1,
      },
    },
    {
      id: "svc_api",
      name: "api",
      shape: "always-on",
      placement: AWS,
      scaling: {
        policy: "persistent",
        minInstances: 1,
        maxInstances: 3,
        targetConcurrency: 100,
        memoryMb: 1024,
        cpus: 1,
      },
    },
  ],
  environments: [PREVIEW, PROD],
  routes: [ROUTE, { ...ROUTE, id: "rt_2", environmentId: "env_feat" }],
  variables: [
    {
      id: "var_1",
      environmentId: null,
      serviceId: null,
      name: "LOG_LEVEL",
      value: { kind: "plain", value: "info" },
    },
    {
      id: "var_2",
      environmentId: "env_prod",
      serviceId: null,
      name: "LOG_LEVEL",
      value: { kind: "plain", value: "warn" },
    },
    {
      id: "var_3",
      environmentId: "env_prod",
      serviceId: null,
      name: "STRIPE_KEY",
      value: { kind: "secret", set: true },
    },
    {
      id: "var_4",
      environmentId: null,
      serviceId: null,
      name: "DATABASE_URL",
      value: { kind: "database", databaseId: "db_1", output: "connectionString" },
    },
  ],
  databases: [
    {
      id: "db_1",
      name: "db",
      kind: "postgres",
      source: "provisioned",
      region: "eu-west-2",
      status: "ready",
      statusMessage: null,
    },
  ],
  domains: [
    {
      id: "dom_1",
      environmentId: "env_prod",
      hostname: "shop.acme.app",
      kind: "platform",
      status: "active",
    },
  ],
  latestReleases: [release(14, "live", { liveAt: iso(-2 * HOUR) })],
};

const P = "/hosting/projects/prj_1";
const E = `${P}/environments/env_prod`;

const BASE = {
  "GET /hosting/projects": { projects: SUMMARIES },
  [`GET ${P}`]: DETAIL,
  "GET /hosting/placements": {
    placements: [
      { key: "infrawrench", label: "Infrawrench" },
      { key: "account:acc_aws:ecs", label: "AWS ECS (prod)" },
    ],
  },
};

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

describe("hosting projects / project", () => {
  it("prints the server's projects under --json", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "projects", "--json")).toBe(0);
    expect(out.stdout).toBe(pretty({ org: "org_1", projects: SUMMARIES }));
  });

  it("lists projects with production's release (bare `hosting` too)", async () => {
    serve(out, BASE);
    expect(await cli("hosting")).toBe(0);
    expect(out.stdout).toContain("shop");
    expect(out.stdout).toContain("acme/shop");
    expect(out.stdout).toContain("#14 live");
    expect(out.stdout).toMatch(/blog\s+Blog\s+acme\/blog\s+1\s+1\s+none/);
  });

  it("shows one project: environments, services, databases and domains", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "project", "shop")).toBe(0);
    const text = out.stdout;
    for (const word of ["environments", "production", "feat-cart", "services", "web", "api"]) {
      expect(text).toContain(word);
    }
    expect(text).toContain("AWS ECS (prod), eu-west-2");
    expect(text).toMatch(/db\s+Postgres\s+Provisioned by Infrawrench, eu-west-2\s+ready/);
    expect(text).toContain("shop.acme.app");
    // Production sorts first.
    expect(text.indexOf("production")).toBeLessThan(text.indexOf("feat-cart"));
  });

  it("asks which project when there are several and the checkout names none", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "routes")).toBe(1);
    expect(out.stderr).toContain("Which project? Pass --project <slug>");
    expect(out.stderr).toContain("blog");
  });

  it("refuses --local", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "projects", "--local")).toBe(1);
    expect(out.stderr).toContain("Hosting lives in Infrawrench Cloud");
  });
});

// ---------------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------------

describe("hosting deploy", () => {
  const started = release(15, "building", { steps: steps(0, "running"), createdAt: iso(0) });

  it("starts a release and says how to follow it", async () => {
    serve(out, { ...BASE, [`POST ${E}/deploy`]: started });
    expect(await cli("hosting", "deploy", "--project", "shop")).toBe(0);
    expect(sentBodies("POST")).toEqual([{}]);
    expect(out.stdout).toContain("#15");
    expect(out.stdout).toContain("hosting release 15 --project shop --env production");
  });

  it("follows with --wait, printing the step strip as it moves, until live", async () => {
    serve(out, {
      ...BASE,
      [`POST ${E}/deploy`]: started,
      [`GET ${P}/releases/rel_15`]: new Sequence([
        release(15, "deploying", { steps: steps(4, "running") }),
        release(15, "deploying", { steps: steps(4, "running") }),
        release(15, "live", { liveAt: iso(0) }),
      ]),
    });
    expect(await cli("hosting", "deploy", "--project", "shop", "--wait")).toBe(0);
    const lines = out.stdout.split("\n");
    // One strip per change, not per read.
    expect(lines.filter((l) => l.includes("●")).length).toBe(2);
    expect(out.stdout).toContain("✓ expand  ● upload  ○ flip");
    expect(out.stdout).toContain("✓ #15 is live at https://shop.acme.app");
  });

  it("is also `infrawrench deploy`, with --commit and --revoke-pins", async () => {
    serve(out, { ...BASE, [`POST ${E}/deploy`]: started });
    expect(
      await cli("deploy", "--project", "shop", "--commit", "abc1234", "--revoke-pins", "--json"),
    ).toBe(0);
    expect(sentBodies("POST")).toEqual([{ commitSha: "abc1234", revokePins: true }]);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      project: { id: "prj_1", slug: "shop", name: "Shop" },
      environment: { id: "env_prod", name: "production" },
      release: started,
    });
  });

  it("stops at the plan with --plan and prints it", async () => {
    const plan = {
      services: [
        {
          name: "api",
          change: "change",
          runtime: "vm",
          placements: ["account:acc_aws:ecs"],
          detail: "1 GB memory",
        },
        {
          name: "web",
          change: "same",
          runtime: "workers",
          placements: ["infrawrench"],
          detail: null,
        },
      ],
      routes: [],
      variables: [{ name: "STRIPE_KEY", change: "add" }],
      domains: [],
      resources: [],
      migrations: [],
      location: null,
      issues: [{ severity: "warning", subject: "api", message: "Runs 900 km from the database." }],
    };
    serve(out, {
      ...BASE,
      [`POST ${E}/deploy`]: started,
      [`GET ${P}/releases/rel_15`]: release(15, "planned", { plan, steps: steps(2, "pending") }),
    });
    expect(await cli("hosting", "deploy", "--project", "shop", "--plan")).toBe(0);
    expect(sentBodies("POST")).toEqual([{ planOnly: true }]);
    expect(out.stdout).toContain("Plan for #15");
    expect(out.stdout).toContain("Runs 900 km from the database.");
    expect(out.stdout).toContain("STRIPE_KEY");
    expect(out.stdout).toContain("infrawrench hosting apply 15 --project shop --env production");
  });

  it("exits 1 and names the step when the release fails", async () => {
    serve(out, {
      ...BASE,
      [`POST ${E}/deploy`]: started,
      [`GET ${P}/releases/rel_15`]: release(15, "failed", {
        steps: steps(0, "failed", "npm run build exited 1"),
      }),
    });
    expect(await cli("hosting", "deploy", "--project", "shop", "--wait")).toBe(1);
    expect(out.stdout).toMatch(/✗ #15 failed at .*: npm run build exited 1/);
  });

  it("prints the settled release under --json --wait", async () => {
    const live = release(15, "live", { liveAt: iso(0) });
    serve(out, { ...BASE, [`POST ${E}/deploy`]: started, [`GET ${P}/releases/rel_15`]: live });
    expect(await cli("hosting", "deploy", "--project", "shop", "--wait", "--json")).toBe(0);
    expect(JSON.parse(out.stdout).release).toEqual(live);
  });

  it("deploys a preview by --env name or branch", async () => {
    serve(out, {
      ...BASE,
      [`POST ${P}/environments/env_feat/deploy`]: { ...started, environmentId: "env_feat" },
    });
    expect(await cli("hosting", "deploy", "--project", "shop", "--env", "feat-cart")).toBe(0);
    expect(await cli("hosting", "deploy", "--project", "shop", "--env", "nope")).toBe(1);
    expect(out.stderr).toContain('has no environment "nope"');
  });
});

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

describe("hosting releases / release / rollback", () => {
  const RELEASES = [
    release(14, "live", { liveAt: iso(-2 * HOUR) }),
    release(13, "retained", {
      retainedUntil: iso(20 * HOUR),
      commitSha: "aaaaaaa1111",
      commitMessage: "feat: cart",
    }),
    release(12, "pruned"),
  ];

  it("renders one release: facts, steps with durations, targets and plan", async () => {
    const target = {
      serviceName: "api",
      placementKey: "account:acc_aws:ecs",
      placement: AWS,
      runtime: "vm",
      region: "eu-west-2",
      version: "v14",
      status: "healthy",
      message: null,
    };
    serve(out, {
      ...BASE,
      [`GET ${E}/releases?limit=200`]: {
        releases: [release(14, "live", { targets: [target], liveAt: iso(-2 * HOUR) })],
      },
    });
    expect(await cli("hosting", "release", "#14", "--project", "shop")).toBe(0);
    const text = out.stdout;
    expect(text).toContain("#14 live");
    expect(text).toContain("3f9a2c1d0e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c fix: empty cart");
    expect(text).toContain("ada@example.com");
    expect(text).toContain("steps");
    expect(text).toMatch(/✓ Build\s+8 s/);
    expect(text).toMatch(/api\s+AWS ECS \(prod\)\s+.*eu-west-2\s+v14\s+healthy/);
  });

  it("finds a release by id too, and prints it under --json", async () => {
    const one = release(14, "live");
    serve(out, { ...BASE, [`GET ${P}/releases/rel_14`]: one });
    expect(await cli("hosting", "release", "rel_14", "--project", "shop", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      project: { id: "prj_1", slug: "shop", name: "Shop" },
      release: one,
    });
  });

  it("lists releases newest first", async () => {
    serve(out, { ...BASE, [`GET ${E}/releases?limit=20`]: { releases: RELEASES } });
    expect(await cli("hosting", "releases", "--project", "shop")).toBe(0);
    expect(out.stdout).toMatch(/#14\s+live/);
    expect(out.stdout).toMatch(/#13\s+retained/);
    expect(out.stdout).toContain("feat: cart");
  });

  it("rolls back to the newest retained release with -y", async () => {
    serve(out, {
      ...BASE,
      [`GET ${E}/releases?limit=200`]: { releases: RELEASES },
      [`POST ${P}/releases/rel_13/rollback`]: release(15, "deploying", { trigger: "rollback" }),
    });
    expect(await cli("hosting", "rollback", "--project", "shop", "-y")).toBe(0);
    expect(out.requests).toContain(`POST ${P}/releases/rel_13/rollback`);
    expect(out.stdout).toContain("#15");
  });

  it("refuses to roll back unasked off a terminal", async () => {
    serve(out, { ...BASE, [`GET ${E}/releases?limit=200`]: { releases: RELEASES } });
    expect(await cli("hosting", "rollback", "13", "--project", "shop")).toBe(2);
    expect(out.stderr).toContain("Re-run with -y");
    expect(out.requests.some((r) => r.startsWith("POST"))).toBe(false);
  });

  it("says when nothing is retained", async () => {
    serve(out, { ...BASE, [`GET ${E}/releases?limit=200`]: { releases: [RELEASES[0]] } });
    expect(await cli("hosting", "rollback", "--project", "shop", "-y")).toBe(1);
    expect(out.stderr).toContain("no retained release to roll back to");
  });

  it("sets a canary and checks the percentage", async () => {
    serve(out, {
      ...BASE,
      [`GET ${E}/releases?limit=200`]: { releases: RELEASES },
      [`POST ${E}/canary`]: PROD,
    });
    expect(await cli("hosting", "canary", "13", "120", "--project", "shop")).toBe(2);
    expect(await cli("hosting", "canary", "13", "10", "--project", "shop")).toBe(0);
    expect(sentBodies("POST")).toEqual([{ releaseId: "rel_13", weight: 10 }]);
    expect(out.stdout).toContain("#13 gets 10% of new sessions on production");
  });

  it("asks promote which preview a number belongs to", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "promote", "3", "--project", "shop", "-y")).toBe(2);
    expect(out.stderr).toContain("Which preview?");
  });
});

// ---------------------------------------------------------------------------
// Routes, logs, usage, config
// ---------------------------------------------------------------------------

const COSTS = {
  currency: "USD",
  routes: [
    {
      routeId: "rt_1",
      placementKey: "account:acc_aws:ecs",
      requests: 120000,
      p50Ms: 20,
      p95Ms: 85.4,
      monthlyCost: 41.2,
    },
  ],
};

describe("hosting routes", () => {
  it("renders each target with placement, weight, traffic and cost", async () => {
    serve(out, { ...BASE, [`GET ${E}/route-costs`]: COSTS });
    expect(await cli("hosting", "routes", "--project", "shop")).toBe(0);
    const text = out.stdout;
    expect(text).toMatch(
      /\/api\/\*\s+api\s+90%\s+AWS ECS \(prod\), eu-west-2\s+\S+\s+85 ms\s+\$41\.20/,
    );
    expect(text).toMatch(/web\s+10%\s+Infrawrench\s+-\s+-\s+-/);
    expect(text).toMatch(/fallback\s+Infrawrench/);
    // Only production's routes.
    expect(text.match(/\/api\/\*/g)?.length).toBe(1);
  });

  it("prints the environment's routes and the costs under --json", async () => {
    serve(out, { ...BASE, [`GET ${E}/route-costs`]: COSTS });
    expect(await cli("hosting", "routes", "--project", "shop", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      project: { id: "prj_1", slug: "shop", name: "Shop" },
      environment: { id: "env_prod", name: "production" },
      routes: [ROUTE],
      costs: COSTS,
    });
  });

  it("still renders routes when costs cannot be read", async () => {
    serve(out, { ...BASE, [`GET ${E}/route-costs`]: new RawResponse(500, "{}") });
    expect(await cli("hosting", "routes", "--project", "shop")).toBe(0);
    expect(out.stdout).toContain("Costs are not available right now.");
  });
});

describe("hosting logs", () => {
  const LINES = [
    {
      at: iso(-2 * HOUR),
      releaseId: "rel_14",
      serviceName: "web",
      placementKey: "infrawrench",
      level: "info",
      source: "app",
      message: "old",
    },
    {
      at: iso(-1 * MIN),
      releaseId: "rel_14",
      serviceName: "web",
      placementKey: "infrawrench",
      level: "error",
      source: "app",
      message: "boom",
    },
    {
      at: iso(-30_000),
      releaseId: "rel_14",
      serviceName: "api",
      placementKey: "account:acc_aws:ecs",
      level: "info",
      source: "request",
      message: "GET /api/cart 502",
      request: { method: "GET", path: "/api/cart", status: 502, durationMs: 31.6, traceId: "t1" },
    },
  ];

  it("prints lines, filters --since and passes the server's filters", async () => {
    serve(out, {
      ...BASE,
      [`GET ${E}/logs?serviceId=svc_web&level=error&limit=200`]: { lines: LINES, cursor: "1:abc" },
    });
    expect(
      await cli(
        "hosting",
        "logs",
        "--project",
        "shop",
        "--service",
        "web",
        "--level",
        "error",
        "--since",
        "30m",
      ),
    ).toBe(0);
    expect(out.stdout).not.toContain("old");
    expect(out.stdout).toMatch(/error\s+web boom/);
    expect(out.stdout).toMatch(/api GET \/api\/cart 502 32 ms/);
  });

  it("refuses an unknown --level before fetching", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "logs", "--project", "shop", "--level", "loud")).toBe(2);
    expect(out.stderr).toContain("--level is one of debug, info, warn, error");
  });

  it("prints the page under --json", async () => {
    serve(out, { ...BASE, [`GET ${E}/logs?limit=200`]: { lines: LINES, cursor: "1:abc" } });
    expect(await cli("hosting", "logs", "--project", "shop", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      project: { id: "prj_1", slug: "shop", name: "Shop" },
      environment: { id: "env_prod", name: "production" },
      lines: LINES,
      cursor: "1:abc",
    });
  });
});

describe("hosting usage", () => {
  const USAGE = {
    month: "2026-11",
    currency: "USD",
    meters: [
      { meter: "requests", quantity: 1_250_000, included: 1_000_000, amount: 0.75 },
      { meter: "egress-bytes", quantity: 5e9, included: 0, amount: 0.25 },
      { meter: "gpu-seconds", quantity: 10, included: 0, amount: 1 },
    ],
  };

  it("prints meters, priced, and a total; a meter it does not know still shows", async () => {
    serve(out, { ...BASE, "GET /hosting/usage": USAGE });
    expect(await cli("hosting", "usage")).toBe(0);
    expect(out.stdout).toContain("2026-11 to date");
    expect(out.stdout).toContain("gpu-seconds");
    expect(out.stdout).toMatch(/total \$2\.00/);
    expect(await cli("hosting", "usage", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", ...USAGE });
  });
});

describe("hosting config", () => {
  it("exports app.yml and applies a file's text with --dry-run", async () => {
    const yml = join(elsewhere, "app.yml");
    writeFileSync(yml, "services:\n  web: {}\n");
    serve(out, {
      ...BASE,
      [`GET ${P}/config`]: { yaml: "services:\n  web: {}\n" },
      [`POST ${P}/config`]: {
        problems: [],
        applied: false,
        summary: ["service web: memory 512 MB to 1 GB"],
      },
    });
    expect(await cli("hosting", "config", "export", "--project", "shop")).toBe(0);
    expect(out.stdout).toBe("services:\n  web: {}\n");
    expect(
      await cli("hosting", "config", "apply", "--project", "shop", "--file", yml, "--dry-run"),
    ).toBe(0);
    expect(sentBodies("POST")).toEqual([{ yaml: "services:\n  web: {}\n", dryRun: true }]);
    expect(out.stdout).toContain("Would change shop:");
    expect(out.stdout).toContain("Nothing was changed.");
  });

  it("exits 1 on problems and names them", async () => {
    const yml = join(elsewhere, "app.yml");
    writeFileSync(yml, "services: 3\n");
    serve(out, {
      ...BASE,
      [`POST ${P}/config`]: {
        problems: [{ path: "services", message: "must be a mapping" }],
        applied: false,
        summary: [],
      },
    });
    expect(await cli("hosting", "config", "apply", "--project", "shop", "-f", yml)).toBe(1);
    expect(out.stdout).toContain("must be a mapping");
  });

  it("says where it looked when there is no app.yml", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "config", "apply", "--project", "shop")).toBe(1);
    expect(out.stderr).toContain(join(elsewhere, ".infrawrench/app.yml"));
  });
});

// ---------------------------------------------------------------------------
// Variables and secrets
// ---------------------------------------------------------------------------

describe("hosting env", () => {
  const SECRET = "s3cr3t-value-never-shown";
  const real = Object.getOwnPropertyDescriptor(process, "stdin");
  afterEach(() => {
    if (real) Object.defineProperty(process, "stdin", real);
  });

  const stored = {
    id: "var_9",
    environmentId: "env_prod",
    serviceId: null,
    name: "API_TOKEN",
    value: { kind: "secret", set: true },
  };

  it("lists what a service gets in an environment, secrets as set only", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "env", "list", "--project", "shop", "--env", "production")).toBe(0);
    expect(out.stdout).toMatch(/LOG_LEVEL\s+warn/);
    expect(out.stdout).not.toMatch(/LOG_LEVEL\s+info/);
    expect(out.stdout).toMatch(/STRIPE_KEY\s+\(secret, set\)/);
    expect(out.stdout).toMatch(/DATABASE_URL\s+db:connectionString/);
    expect(out.stdout).toContain("Secrets are write-only");
  });

  it("bare `env` lists every variable, and --json carries the server's rows", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "env", "--project", "shop", "--json")).toBe(0);
    const body = JSON.parse(out.stdout);
    expect(body.environment).toBeNull();
    expect(body.variables).toEqual(DETAIL.variables);
  });

  it("sets a plain value", async () => {
    serve(out, {
      ...BASE,
      [`POST ${P}/variables`]: {
        ...stored,
        name: "LOG_LEVEL",
        value: { kind: "plain", value: "debug" },
      },
    });
    expect(
      await cli(
        "hosting",
        "env",
        "set",
        "LOG_LEVEL=debug",
        "--project",
        "shop",
        "--env",
        "production",
      ),
    ).toBe(0);
    expect(sentBodies("POST")).toEqual([
      {
        name: "LOG_LEVEL",
        environmentId: "env_prod",
        serviceId: null,
        value: { kind: "plain", value: "debug" },
      },
    ]);
    expect(out.stdout).toContain("Set LOG_LEVEL for production, every service");
  });

  it("reads a secret from piped stdin and never prints it", async () => {
    Object.defineProperty(process, "stdin", {
      configurable: true,
      get: () => Readable.from([`${SECRET}\n`]),
    });
    serve(out, { ...BASE, [`POST ${P}/variables`]: stored });
    expect(
      await cli(
        "hosting",
        "env",
        "set",
        "API_TOKEN",
        "--secret",
        "--project",
        "shop",
        "--env",
        "production",
      ),
    ).toBe(0);
    expect(sentBodies("POST")).toEqual([
      {
        name: "API_TOKEN",
        environmentId: "env_prod",
        serviceId: null,
        value: { kind: "secret", value: SECRET },
      },
    ]);
    expect(out.stdout + out.stderr).not.toContain(SECRET);
    expect(out.stdout).toContain("Set API_TOKEN (secret)");
  });

  it("reads a typed secret with echo off and never prints it", async () => {
    const fake = Object.assign(new EventEmitter(), {
      isTTY: true,
      isRaw: false,
      setRawMode: vi.fn(function (this: { isRaw: boolean }, on: boolean) {
        this.isRaw = on;
      }),
      resume: vi.fn(() => {
        setTimeout(() => fake.emit("data", Buffer.from(`${SECRET}\r`)), 0);
      }),
      pause: vi.fn(),
    });
    Object.defineProperty(process, "stdin", { configurable: true, get: () => fake });
    serve(out, { ...BASE, [`POST ${P}/variables`]: stored });
    expect(
      await cli(
        "hosting",
        "env",
        "set",
        "API_TOKEN",
        "--secret",
        "--project",
        "shop",
        "--env",
        "production",
      ),
    ).toBe(0);
    expect(fake.setRawMode).toHaveBeenCalledWith(true);
    expect(fake.setRawMode).toHaveBeenLastCalledWith(false);
    expect(out.stderr).toBe("Value for API_TOKEN (input hidden, Enter to finish): \n");
    expect(out.stdout + out.stderr).not.toContain(SECRET);
    expect(sentBodies("POST")[0].value).toEqual({ kind: "secret", value: SECRET });
  });

  it("never takes a secret from the command line", async () => {
    serve(out, BASE);
    expect(
      await cli("hosting", "env", "set", `API_TOKEN=${SECRET}`, "--secret", "--project", "shop"),
    ).toBe(2);
    expect(out.stderr).toContain("never taken from the command line");
    expect(out.stdout + out.stderr).not.toContain(SECRET);
    expect(out.requests).toEqual([]);
  });

  it("refuses an empty secret", async () => {
    Object.defineProperty(process, "stdin", {
      configurable: true,
      get: () => Readable.from(["\n"]),
    });
    serve(out, BASE);
    expect(await cli("hosting", "env", "set", "API_TOKEN", "--secret", "--project", "shop")).toBe(
      2,
    );
    expect(out.requests.some((r) => r.startsWith("POST"))).toBe(false);
  });

  it("sets a database reference by the database's name", async () => {
    serve(out, { ...BASE, [`POST ${P}/variables`]: stored });
    expect(
      await cli(
        "hosting",
        "env",
        "set",
        "DATABASE_URL",
        "--from-database",
        "db:connectionString",
        "--project",
        "shop",
      ),
    ).toBe(0);
    expect(sentBodies("POST")[0]).toEqual({
      name: "DATABASE_URL",
      environmentId: null,
      serviceId: null,
      value: { kind: "database", databaseId: "db_1", output: "connectionString" },
    });
  });

  it("unsets one scope, and asks which when a name has several", async () => {
    serve(out, { ...BASE, [`DELETE ${P}/variables/var_2`]: new RawResponse(204, "") });
    expect(await cli("hosting", "env", "unset", "LOG_LEVEL", "--project", "shop")).toBe(1);
    expect(out.stderr).toContain("LOG_LEVEL is set at 2 scopes");
    expect(
      await cli("hosting", "env", "unset", "LOG_LEVEL", "--project", "shop", "--env", "production"),
    ).toBe(0);
    expect(out.requests).toContain(`DELETE ${P}/variables/var_2`);
  });
});

// ---------------------------------------------------------------------------
// run
// ---------------------------------------------------------------------------

describe("hosting run", () => {
  it("runs the command with plain variables and says what it left out", async () => {
    serve(out, BASE);
    const dump = join(elsewhere, "env.json");
    const script = `require("fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify({ LOG_LEVEL: process.env.LOG_LEVEL, STRIPE_KEY: process.env.STRIPE_KEY ?? null, DATABASE_URL: process.env.DATABASE_URL ?? null }))`;
    delete process.env.STRIPE_KEY;
    delete process.env.DATABASE_URL;
    expect(
      await cli("hosting", "run", "--project", "shop", "--", process.execPath, "-e", script),
    ).toBe(0);
    expect(JSON.parse(readFileSync(dump, "utf8"))).toEqual({
      LOG_LEVEL: "warn",
      STRIPE_KEY: null,
      DATABASE_URL: null,
    });
    expect(out.stderr).toContain(
      "Not set: DATABASE_URL (db:connectionString), STRIPE_KEY (secret)",
    );
    expect(out.stderr).toContain("Secrets are write-only");
  });

  it("exits with the command's status", async () => {
    serve(out, BASE);
    expect(
      await cli(
        "hosting",
        "run",
        "--project",
        "shop",
        "--",
        process.execPath,
        "-e",
        "process.exit(3)",
      ),
    ).toBe(3);
  });

  it("asks for a command", async () => {
    serve(out, BASE);
    expect(await cli("hosting", "run", "--project", "shop")).toBe(2);
    expect(out.stderr).toContain("Give the command after --");
  });
});

// ---------------------------------------------------------------------------
// up
// ---------------------------------------------------------------------------

describe("hosting up", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, stdio: "pipe" },
    ).toString();

  /** A clone of `origin` on `branch`, `ahead` commits past its remote-tracking branch. */
  const checkout = (origin: string, branch: string, ahead: number) => {
    const dir = join(elsewhere, "repo");
    execFileSync("mkdir", ["-p", dir]);
    git(dir, "init", "-q", "-b", branch);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
    git(dir, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    for (let i = 0; i < ahead; i++) git(dir, "commit", "-q", "--allow-empty", "-m", `local ${i}`);
    vi.mocked(process.cwd).mockReturnValue(dir);
    return dir;
  };

  const featRelease = release(16, "building", { environmentId: "env_feat", branch: "feat-cart" });

  it("matches origin to the project, deploys the branch's environment and follows it", async () => {
    checkout("git@git.infrawrench.com:acme/shop.git", "feat-cart", 0);
    serve(out, {
      ...BASE,
      [`POST ${P}/environments/env_feat/deploy`]: featRelease,
      [`GET ${P}/releases/rel_16`]: { ...featRelease, status: "live", liveAt: iso(0) },
    });
    expect(await cli("up")).toBe(0);
    expect(sentBodies("POST")).toEqual([{}]);
    expect(out.stderr).toBe("");
    expect(out.stdout).toContain("Deploying shop/feat-cart");
    expect(out.stdout).toContain("✓ #16 is live at https://feat-cart.shop.acme.app");
  });

  it("says plainly that unpushed commits are not deployed, and pushes nothing", async () => {
    const dir = checkout("https://git.infrawrench.com/acme/shop.git", "feat-cart", 2);
    serve(out, {
      ...BASE,
      [`POST ${P}/environments/env_feat/deploy`]: featRelease,
      [`GET ${P}/releases/rel_16`]: { ...featRelease, status: "live" },
    });
    expect(await cli("hosting", "up", "--json")).toBe(0);
    expect(out.stderr).toContain("2 commits on feat-cart are not pushed");
    expect(out.stderr).toContain("nothing is pushed for you");
    const body = JSON.parse(out.stdout);
    expect(body).toMatchObject({
      project: { slug: "shop" },
      environment: { id: "env_feat", name: "feat-cart" },
      branch: "feat-cart",
      ahead: 2,
      dirty: false,
    });
    // Still two commits ahead of the remote-tracking branch: nothing moved it.
    expect(git(dir, "rev-list", "--count", "origin/feat-cart..HEAD").trim()).toBe("2");
  });

  it("refuses a checkout whose origin no project deploys from", async () => {
    checkout("git@git.infrawrench.com:acme/other.git", "main", 0);
    serve(out, { ...BASE, "GET /hosting/projects": { projects: [SUMMARIES[0]] } });
    expect(await cli("up")).toBe(1);
    expect(out.stderr).toContain("No hosting project deploys from acme/other");
    expect(out.requests.some((r) => r.startsWith("POST"))).toBe(false);
  });

  it("says when the branch has no environment yet", async () => {
    checkout("git@git.infrawrench.com:acme/shop.git", "brand-new", 0);
    serve(out, BASE);
    expect(await cli("up")).toBe(1);
    expect(out.stderr).toContain("brand-new has no environment in shop yet");
    expect(out.stderr).toContain("Nothing was pushed for you.");
  });

  it("refuses outside a git checkout", async () => {
    serve(out, BASE);
    expect(await cli("up")).toBe(1);
    expect(out.stderr).toContain("not a git checkout");
  });
});

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

describe("hosting --help", () => {
  it("lists the subcommands and says secrets are write-only for run", async () => {
    expect(await cli("hosting", "--help")).toBe(0);
    for (const word of [
      "deploy",
      "up",
      "rollback",
      "canary",
      "routes",
      "logs",
      "env",
      "run",
      "config",
      "usage",
    ]) {
      expect(out.stdout).toContain(word);
    }
    expect(await cli("hosting", "run", "--help")).toBe(0);
    expect(out.stdout).toContain("secrets are write-only");
  });
});

// ---------------------------------------------------------------------------
// client-core's terminal lookups (`hosting/cli-helpers.ts`)
// ---------------------------------------------------------------------------

describe("hosting lookups", () => {
  it("reads owner/name from every remote form, and nothing else", async () => {
    const { hostingRepositoryOfRemote: of } = await import("@infrawrench/client-core");
    expect(of("git@git.infrawrench.com:Acme/Shop.git")).toBe("acme/shop");
    expect(of("https://git.infrawrench.com/acme/shop.git")).toBe("acme/shop");
    expect(of("https://git.infrawrench.com/acme/shop/")).toBe("acme/shop");
    expect(of("ssh://git@ssh.git.infrawrench.com:22/acme/shop.git")).toBe("acme/shop");
    expect(of("https://example.com/group/sub/shop.git")).toBeNull();
    expect(of("/srv/git/shop.git")).toBeNull();
    expect(of("file:///srv/acme/shop")).toBeNull();
  });

  it("matches a project by id, slug, name or a unique prefix", async () => {
    const { matchHostingProject: match } = await import("@infrawrench/client-core");
    const projects = [SHOP, BLOG, { ...BLOG, id: "prj_3", slug: "blogroll", name: "Roll" }];
    expect(match(projects, "prj_2").match?.slug).toBe("blog");
    expect(match(projects, "SHOP").match?.slug).toBe("shop");
    expect(match(projects, "sh").match?.slug).toBe("shop");
    expect(match(projects, "blog").match?.slug).toBe("blog");
    expect(match(projects, "bl")).toMatchObject({
      match: null,
      candidates: [{ slug: "blog" }, { slug: "blogroll" }],
    });
  });

  it("picks the newest retained release before live whose window is open", async () => {
    const { hostingRollbackTarget: target } = await import("@infrawrench/client-core");
    const now = NOW.getTime();
    const rows = [
      { number: 16, status: "retained", retainedUntil: iso(HOUR) },
      { number: 15, status: "live", retainedUntil: null },
      { number: 14, status: "retained", retainedUntil: iso(-HOUR) },
      { number: 13, status: "retained", retainedUntil: iso(HOUR) },
      { number: 12, status: "retained", retainedUntil: iso(2 * HOUR) },
    ];
    expect(target(rows, now)?.number).toBe(13);
    expect(target(rows.slice(0, 3), now)).toBeNull();
  });

  it("resolves variables the way the deploy engine does", async () => {
    const { hostingEffectiveVariables: effective } = await import("@infrawrench/client-core");
    const rows = [
      { name: "A", environmentId: null, serviceId: null, v: "project" },
      { name: "A", environmentId: "env_prod", serviceId: null, v: "env" },
      { name: "A", environmentId: null, serviceId: "svc_web", v: "service" },
      { name: "A", environmentId: "env_prod", serviceId: "svc_web", v: "both" },
      { name: "B", environmentId: "env_feat", serviceId: null, v: "other env" },
    ];
    expect(effective(rows, "env_prod", "svc_web").map((r) => r.v)).toEqual(["both"]);
    expect(effective(rows, "env_prod", "svc_api").map((r) => r.v)).toEqual(["env"]);
    expect(effective(rows, "env_feat", "svc_web").map((r) => r.v)).toEqual([
      "service",
      "other env",
    ]);
    expect(effective(rows, "env_feat", null).map((r) => r.v)).toEqual(["project", "other env"]);
  });
});
