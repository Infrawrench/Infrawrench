/**
 * Switching what an environment serves, with a fake router and store: the
 * flip and a rollback each publish exactly one bundle and commit once; the
 * bundle carries the right tables; a commit that lost a race marks the
 * router dirty instead.
 */
import { describe, expect, it, vi } from "vitest";
import {
  hostingBackendKey,
  type HostingRouteTable,
  type HostingRouterBundle,
} from "@infrawrench/client-core";

vi.mock("../../db/client.js", () => ({ db: {} }));

const { switchEnvironment } = await import("../flip.js");
const { bundleFor, currentBundle, releaseRouteTable } = await import("../bundle.js");
type BundleSnapshot = import("../bundle.js").BundleSnapshot;
type SwitchCommit = import("../flip.js").SwitchCommit;

const NOW = new Date("2026-12-01T12:00:00.000Z");
const HOUR = 3_600_000;

const table = (releaseId: string): HostingRouteTable => ({
  version: 1,
  environmentId: "env",
  releaseId,
  routes: [
    {
      id: "route",
      host: null,
      path: "/*",
      methods: null,
      targets: [
        {
          backend: { kind: "worker", script: `s-${releaseId}` },
          weight: 100,
          placementKey: "infrawrench",
          serviceName: "web",
        },
      ],
      fallback: null,
      limits: null,
    },
  ],
});

function snapshot(over: Partial<BundleSnapshot["environment"]> = {}): BundleSnapshot {
  return {
    environment: {
      id: "env",
      projectId: "p",
      organizationId: "o",
      currentReleaseId: "r2",
      skewWindowHours: 24,
      releaseWeights: {},
      pinsRevokedBefore: null,
      routerVersion: 4,
      publishedRouterVersion: 4,
      ...over,
    },
    hosts: ["shop.example.app", "Shop.Example.App", "www.shop.com"],
    workerLimits: { cpuMs: 50, subrequests: 50 },
    releases: [
      {
        id: "r1",
        number: 1,
        status: "retained",
        routeTable: table("r1"),
        retainedUntil: new Date(NOW.getTime() + 2 * HOUR),
      },
      {
        id: "r0",
        number: 0,
        status: "retained",
        routeTable: table("r0"),
        retainedUntil: new Date(NOW.getTime() - HOUR),
      },
      { id: "r2", number: 2, status: "live", routeTable: table("r2"), retainedUntil: null },
    ],
  };
}

function fakes(snap: BundleSnapshot | null, commitOk = true) {
  const bundles: HostingRouterBundle[] = [];
  const commits: SwitchCommit[] = [];
  const dirty: string[] = [];
  return {
    bundles,
    commits,
    dirty,
    deps: {
      router: {
        putBundle: async (_env: string, bundle: HostingRouterBundle) => {
          bundles.push(bundle);
        },
      },
      store: {
        snapshot: async () => snap,
        commit: async (c: SwitchCommit) => {
          commits.push(c);
          return commitOk;
        },
        markDirty: async (id: string) => {
          dirty.push(id);
        },
      },
    },
  };
}

describe("the flip", () => {
  it("publishes one bundle with the new release current and the old one retained, then commits once", async () => {
    const f = fakes(snapshot());
    const result = await switchEnvironment(f.deps, {
      environmentId: "env",
      table: table("r3"),
      revokePins: false,
      now: NOW,
    });
    expect(result.kind).toBe("switched");
    expect(f.bundles).toHaveLength(1);
    expect(f.commits).toHaveLength(1);
    const bundle = f.bundles[0]!;
    expect(bundle.currentReleaseId).toBe("r3");
    // r2 (live until now) keeps the skew window; r1 is still in its window; r0's ended.
    expect(bundle.tables.map((t) => t.releaseId)).toEqual(["r3", "r2", "r1"]);
    expect(bundle.retainedUntil["r2"]).toBe(NOW.getTime() + 24 * HOUR);
    expect(bundle.hosts).toEqual(["shop.example.app", "www.shop.com"]);
    expect(bundle.releaseWeights).toEqual({});
    expect(f.commits[0]).toMatchObject({
      fromReleaseId: "r2",
      toReleaseId: "r3",
      revokePins: false,
      routerVersion: 4,
    });
    expect(f.commits[0]!.previousRetainedUntil?.getTime()).toBe(NOW.getTime() + 24 * HOUR);
  });

  it("publishes nothing when the release is already current", async () => {
    const f = fakes(snapshot());
    const result = await switchEnvironment(f.deps, {
      environmentId: "env",
      table: table("r2"),
      revokePins: false,
      now: NOW,
    });
    expect(result.kind).toBe("already");
    expect(f.bundles).toHaveLength(0);
    expect(f.commits).toHaveLength(0);
  });

  it("drops every retained release when the deploy revokes pins", async () => {
    const f = fakes(snapshot());
    await switchEnvironment(f.deps, {
      environmentId: "env",
      table: table("r3"),
      revokePins: true,
      now: NOW,
    });
    expect(f.bundles).toHaveLength(1);
    expect(f.bundles[0]!.tables.map((t) => t.releaseId)).toEqual(["r3"]);
    expect(f.bundles[0]!.pinsRevokedBefore).toBe(NOW.getTime());
  });

  it("marks the router dirty when the environment moved between publish and commit", async () => {
    const f = fakes(snapshot(), false);
    const result = await switchEnvironment(f.deps, {
      environmentId: "env",
      table: table("r3"),
      revokePins: false,
      now: NOW,
    });
    expect(result.kind).toBe("moved");
    expect(f.bundles).toHaveLength(1);
    expect(f.dirty).toEqual(["env"]);
  });

  it("does nothing for an environment that is gone", async () => {
    const f = fakes(null);
    expect(
      (
        await switchEnvironment(f.deps, {
          environmentId: "env",
          table: table("r3"),
          revokePins: false,
          now: NOW,
        })
      ).kind,
    ).toBe("gone");
    expect(f.bundles).toHaveLength(0);
  });
});

describe("rollback", () => {
  it("flips back to a retained release's stored table with one bundle and one commit", async () => {
    const f = fakes(snapshot());
    const result = await switchEnvironment(f.deps, {
      environmentId: "env",
      table: table("r1"),
      revokePins: false,
      now: NOW,
    });
    expect(result.kind).toBe("switched");
    expect(f.bundles).toHaveLength(1);
    expect(f.commits).toHaveLength(1);
    const bundle = f.bundles[0]!;
    expect(bundle.currentReleaseId).toBe("r1");
    // The release rolled back from stays addressable for the window.
    expect(bundle.tables.map((t) => t.releaseId)).toEqual(["r1", "r2"]);
    expect(f.commits[0]).toMatchObject({ fromReleaseId: "r2", toReleaseId: "r1" });
  });
});

describe("bundles", () => {
  it("publishes the environment as it stands, keeping canary weights only for releases in it", () => {
    const bundle = currentBundle(snapshot({ releaseWeights: { r1: 10, r0: 5 } }), NOW.getTime());
    expect(bundle?.currentReleaseId).toBe("r2");
    expect(bundle?.releaseWeights).toEqual({ r1: 10 });
  });

  it("has nothing to publish before anything went live", () => {
    expect(currentBundle(snapshot({ currentReleaseId: null }), NOW.getTime())).toBeNull();
  });

  it("puts a route's limits from the backends it reaches, not the whole placement", () => {
    const service = (id: string, name: string) => ({
      id,
      name,
      shape: "request" as const,
      build: { path: ".", command: null, output: null, dockerfile: null, start: null },
      scaling: {
        policy: "fluid" as const,
        minInstances: 0,
        maxInstances: 1,
        targetConcurrency: 50,
        memoryMb: 512,
        cpus: 0.5,
      },
      port: null,
      healthCheck: null,
      schedule: null,
      placement: { kind: "infrawrench" as const },
      location: null,
      migrate: null,
      contract: null,
    });
    const { table: compiled } = releaseRouteTable({
      projectId: "p",
      environmentId: "env",
      releaseId: "r3",
      at: NOW,
      backends: {
        [hostingBackendKey("web", "infrawrench")]: {
          kind: "static",
          prefix: "p/p/r/r3/",
          spa: true,
        },
        [hostingBackendKey("api", "infrawrench")]: {
          kind: "vm",
          origin: "https://site.example",
          service: "api",
          release: "r3",
        },
      },
      engine: {
        version: 1,
        desired: {
          source: "project",
          location: { kind: "metro", metro: "london", jurisdiction: null },
          services: [service("web", "web"), service("api", "api")] as never,
          routes: [
            {
              id: "a",
              environmentId: "env",
              host: null,
              path: "/api/*",
              methods: null,
              order: 0,
              targets: [{ serviceId: "api", placement: { kind: "infrawrench" }, weight: 100 }],
              fallback: null,
              requirements: null,
            },
            {
              id: "s",
              environmentId: "env",
              host: null,
              path: "/*",
              methods: null,
              order: 1,
              targets: [{ serviceId: "web", placement: { kind: "infrawrench" }, weight: 100 }],
              fallback: null,
              requirements: null,
            },
          ] as never,
          problems: [],
        },
        resolution: null,
        regions: {},
        limits: {
          [hostingBackendKey("web", "infrawrench")]: {
            websockets: false,
            streaming: false,
            maxRequestBodyBytes: 0,
            maxDurationSeconds: null,
          },
          [hostingBackendKey("api", "infrawrench")]: {
            websockets: true,
            streaming: true,
            maxRequestBodyBytes: null,
            maxDurationSeconds: null,
          },
        },
        migrations: [],
        expandRunId: null,
      },
    });
    const byId = Object.fromEntries(compiled.routes.map((r) => [r.id, r.limits]));
    expect(byId["a"]?.websockets).toBe(true);
    expect(byId["s"]?.websockets).toBe(false);
  });

  it("builds the same bundle for the same snapshot", () => {
    const a = bundleFor(snapshot(), { current: table("r2"), now: NOW.getTime() });
    const b = bundleFor(snapshot(), { current: table("r2"), now: NOW.getTime() });
    expect(a).toEqual(b);
  });
});
