import { describe, expect, it } from "vitest";
import {
  HOSTING_METER_PRICES,
  HOSTING_PLAN_LIMITS,
  HOSTING_SERVICE_SHAPES,
  HOSTING_USAGE_METERS,
  currentHostingStep,
  defaultHostingScaling,
  hostingDeployName,
  hostingEnvironmentHostname,
  hostingLimitsForPlan,
  hostingReleaseCanRollback,
  hostingReleaseSettled,
  hostingReleasesToPrune,
  hostingRetainedUntil,
  hostingRuntimeForArtifact,
  hostingSlug,
  hostingStableHash,
  hostingWorkerScriptName,
  initialHostingSteps,
  priceHostingUsage,
  setHostingStep,
  validateHostingScaling,
  validateHostingServiceName,
  validateHostingSlug,
  validateHostingVariableName,
  type HostingRelease,
} from "../index";

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

describe("names", () => {
  it("slugs names", () => {
    expect(hostingSlug("My Shop!")).toBe("my-shop");
    expect(hostingSlug("  Crème brûlée  ")).toBe("creme-brulee");
    expect(hostingSlug("a".repeat(60))).toHaveLength(40);
    expect(hostingSlug("www")).toBe("www-app");
    const empty = hostingSlug("!!!");
    expect(validateHostingSlug(empty)).toBeNull();
    expect(hostingSlug("!!!")).toBe(empty);
  });

  it("validates slugs", () => {
    expect(validateHostingSlug("shop")).toBeNull();
    expect(validateHostingSlug("my-shop-2")).toBeNull();
    expect(validateHostingSlug("")).not.toBeNull();
    expect(validateHostingSlug("Shop")).not.toBeNull();
    expect(validateHostingSlug("a--b")).not.toBeNull();
    expect(validateHostingSlug("-a")).not.toBeNull();
    expect(validateHostingSlug("a".repeat(41))).not.toBeNull();
    expect(validateHostingSlug("api")).not.toBeNull();
  });

  it("validates service names as slugs without the reserved words", () => {
    for (const name of ["web", "api", "www", "app", "admin", "static", "my-api-2"]) {
      expect(validateHostingServiceName(name)).toBeNull();
    }
    for (const name of ["", "Web", "a--b", "-a", "a-", "a_b", "a.b", "a".repeat(41)]) {
      expect(validateHostingServiceName(name)).not.toBeNull();
      // The slug refuses whatever the service name refuses, with the same words.
      expect(validateHostingSlug(name)).toBe(validateHostingServiceName(name));
    }
  });

  it("validates variable names", () => {
    expect(validateHostingVariableName("DATABASE_URL")).toBeNull();
    expect(validateHostingVariableName("_X1")).toBeNull();
    expect(validateHostingVariableName("1X")).not.toBeNull();
    expect(validateHostingVariableName("lower")).not.toBeNull();
    expect(validateHostingVariableName("PORT")).not.toBeNull();
    expect(validateHostingVariableName("IW_RELEASE")).not.toBeNull();
    expect(validateHostingVariableName("")).not.toBeNull();
  });

  it("hashes stably and DNS-safely", () => {
    expect(hostingStableHash("abc")).toBe(hostingStableHash("abc"));
    expect(hostingStableHash("abc")).not.toBe(hostingStableHash("abd"));
    expect(hostingStableHash("é")).toMatch(/^[0-9a-z]{7}$/);
  });

  it("builds environment hostnames with labels of at most 63 characters", () => {
    expect(
      hostingEnvironmentHostname({
        projectSlug: "shop",
        environmentName: "main",
        kind: "production",
        appDomain: "example.app",
      }),
    ).toBe("shop.example.app");
    expect(
      hostingEnvironmentHostname({
        projectSlug: "shop",
        environmentName: "feature/New Checkout",
        kind: "preview",
        appDomain: "example.app",
      }),
    ).toBe("shop--feature-new-checkout.example.app");

    const long = (branch: string) =>
      hostingEnvironmentHostname({
        projectSlug: "a".repeat(40),
        environmentName: branch,
        kind: "preview",
        appDomain: "example.app",
      });
    const a = long(`feature/${"x".repeat(80)}-one`);
    const b = long(`feature/${"x".repeat(80)}-two`);
    expect(a).not.toBe(b);
    for (const host of [a, b]) {
      const label = host.split(".")[0] as string;
      expect(label.length).toBeLessThanOrEqual(63);
      expect(label).toMatch(LABEL);
    }
    // A preview never equals another project's production hostname.
    expect(
      hostingEnvironmentHostname({
        projectSlug: "shop",
        environmentName: "dev",
        kind: "preview",
        appDomain: "x.app",
      }),
    ).not.toBe(
      hostingEnvironmentHostname({
        projectSlug: "shop-dev",
        environmentName: "main",
        kind: "production",
        appDomain: "x.app",
      }),
    );
  });

  it("names Worker scripts uniquely per release and service", () => {
    const releaseId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const name = hostingWorkerScriptName({ projectSlug: "shop", releaseId, serviceName: "web" });
    expect(name).toBe("shop-web-0f8fad5bd9cb469fa16570867728950e");
    const longA = hostingWorkerScriptName({
      projectSlug: "p".repeat(40),
      releaseId,
      serviceName: `${"s".repeat(40)}-a`,
    });
    const longB = hostingWorkerScriptName({
      projectSlug: "p".repeat(40),
      releaseId,
      serviceName: `${"s".repeat(40)}-b`,
    });
    expect(longA).not.toBe(longB);
    for (const n of [name, longA, longB]) {
      expect(n.length).toBeLessThanOrEqual(63);
      expect(n).toMatch(LABEL);
    }
  });

  it("names deploys deterministically, within the limit, without collisions", () => {
    const a = hostingDeployName({
      projectSlug: "shop",
      environmentName: "main",
      serviceName: "a-web",
    });
    const b = hostingDeployName({
      projectSlug: "shop",
      environmentName: "main-a",
      serviceName: "web",
    });
    expect(a).not.toBe(b);
    expect(a).toBe(
      hostingDeployName({ projectSlug: "shop", environmentName: "main", serviceName: "a-web" }),
    );
    expect(a.startsWith("iw-shop-main-a-web-")).toBe(true);
    const long = hostingDeployName({
      projectSlug: "p".repeat(40),
      environmentName: `feature/${"x".repeat(100)}`,
      serviceName: "s".repeat(40),
    });
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(LABEL);
    expect(
      hostingDeployName({
        projectSlug: "shop",
        environmentName: "main",
        serviceName: "web",
        maxLength: 32,
      }).length,
    ).toBeLessThanOrEqual(32);
  });
});

describe("limits", () => {
  it("has limits for the free and paid plans, free for anything unknown", () => {
    expect(Object.keys(HOSTING_PLAN_LIMITS).sort()).toEqual(["free", "paid"]);
    expect(hostingLimitsForPlan("paid").persistentAllowed).toBe(true);
    expect(hostingLimitsForPlan("free").persistentAllowed).toBe(false);
    expect(hostingLimitsForPlan("enterprise-2030")).toEqual(HOSTING_PLAN_LIMITS.free);
    expect(hostingLimitsForPlan(null)).toEqual(HOSTING_PLAN_LIMITS.free);
  });

  it("has a default scaling per shape", () => {
    expect(defaultHostingScaling("request")).toEqual({
      policy: "fluid",
      minInstances: 0,
      maxInstances: 10,
      targetConcurrency: 50,
      memoryMb: 512,
      cpus: 0.5,
    });
    expect(defaultHostingScaling("always-on")).toMatchObject({
      policy: "persistent",
      minInstances: 1,
      maxInstances: 3,
    });
    expect(defaultHostingScaling("worker")).toMatchObject({
      policy: "persistent",
      minInstances: 1,
      maxInstances: 1,
    });
    expect(defaultHostingScaling("cron")).toMatchObject({
      policy: "fluid",
      minInstances: 0,
      maxInstances: 1,
    });
    expect(defaultHostingScaling("static")).toMatchObject({
      policy: "fluid",
      minInstances: 0,
      maxInstances: 0,
    });
    // A copy each time.
    const s = defaultHostingScaling("request");
    s.maxInstances = 99;
    expect(defaultHostingScaling("request").maxInstances).toBe(10);
  });

  it("validates scaling against the plan", () => {
    const paid = hostingLimitsForPlan("paid");
    const free = hostingLimitsForPlan("free");
    for (const shape of HOSTING_SERVICE_SHAPES) {
      expect(validateHostingScaling(defaultHostingScaling(shape), paid), shape).toBeNull();
    }
    expect(validateHostingScaling(defaultHostingScaling("always-on"), free)).toMatch(/paid plan/);
    expect(
      validateHostingScaling({ ...defaultHostingScaling("request"), minInstances: 1 }, paid),
    ).toMatch(/zero/);
    expect(
      validateHostingScaling({ ...defaultHostingScaling("always-on"), minInstances: 0 }, paid),
    ).toMatch(/at least one/);
    expect(
      validateHostingScaling({ ...defaultHostingScaling("request"), maxInstances: -1 }, paid),
    ).not.toBeNull();
    expect(
      validateHostingScaling({ ...defaultHostingScaling("request"), memoryMb: 64 }, paid),
    ).not.toBeNull();
    expect(
      validateHostingScaling({ ...defaultHostingScaling("request"), cpus: 0 }, paid),
    ).not.toBeNull();
  });
});

describe("metering", () => {
  it("prices every meter with an allowance per plan", () => {
    expect(HOSTING_METER_PRICES.map((p) => p.meter).sort()).toEqual(
      [...HOSTING_USAGE_METERS].sort(),
    );
    for (const price of HOSTING_METER_PRICES) {
      expect(price.included.free).toBeGreaterThanOrEqual(0);
      expect(price.included.paid).toBeGreaterThanOrEqual(price.included.free as number);
    }
  });

  it("bills only beyond the allowance", () => {
    expect(priceHostingUsage("requests", 500_000, "free")).toEqual({
      included: 1_000_000,
      billable: 0,
      amount: 0,
    });
    const over = priceHostingUsage("requests", 3_000_000, "free");
    expect(over.billable).toBe(2_000_000);
    expect(over.amount).toBeCloseTo(0.6, 6);
    expect(priceHostingUsage("requests", 3_000_000, "unknown")).toEqual(over);
    expect(priceHostingUsage("requests", -5, "paid").billable).toBe(0);
  });
});

describe("releases", () => {
  it("tracks steps", () => {
    let steps = initialHostingSteps();
    expect(steps.map((s) => s.step)).toEqual([
      "build",
      "plan",
      "provision",
      "expand",
      "upload",
      "flip",
      "retain",
    ]);
    expect(currentHostingStep(steps)).toBe("build");
    steps = setHostingStep(steps, "build", "running", "2026-12-01T00:00:00Z");
    expect(steps[0]).toMatchObject({
      status: "running",
      startedAt: "2026-12-01T00:00:00Z",
      finishedAt: null,
    });
    expect(currentHostingStep(steps)).toBe("build");
    steps = setHostingStep(steps, "build", "done", "2026-12-01T00:01:00Z", "built");
    expect(steps[0]).toMatchObject({
      status: "done",
      finishedAt: "2026-12-01T00:01:00Z",
      message: "built",
    });
    expect(currentHostingStep(steps)).toBe("plan");
    steps = setHostingStep(steps, "provision", "skipped", "2026-12-01T00:02:00Z");
    expect(steps[2]).toMatchObject({ startedAt: null, finishedAt: "2026-12-01T00:02:00Z" });
    steps = setHostingStep(steps, "plan", "failed", "2026-12-01T00:03:00Z", "boom");
    expect(currentHostingStep(steps)).toBeNull();
    // Settled entirely: null.
    let all = initialHostingSteps();
    for (const s of all) all = setHostingStep(all, s.step, "done", "2026-12-01T00:00:00Z");
    expect(currentHostingStep(all)).toBeNull();
  });

  it("decides rollback by status and window", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    const base = { retainedUntil: null } as unknown as HostingRelease;
    expect(hostingReleaseCanRollback({ ...base, status: "live" }, now)).toBe(true);
    expect(
      hostingReleaseCanRollback(
        { ...base, status: "retained", retainedUntil: "2026-12-01T13:00:00Z" },
        now,
      ),
    ).toBe(true);
    expect(
      hostingReleaseCanRollback(
        { ...base, status: "retained", retainedUntil: "2026-12-01T11:00:00Z" },
        now,
      ),
    ).toBe(false);
    expect(hostingReleaseCanRollback({ ...base, status: "pruned" }, now)).toBe(false);
    expect(hostingRetainedUntil(now, 2)).toBe(now + 7_200_000);
  });

  it("prunes past their window or beyond the cap, oldest first, never the live one", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    const future = "2026-12-02T00:00:00Z";
    const past = "2026-12-01T00:00:00Z";
    const releases = [
      { id: "r1", number: 1, status: "retained" as const, retainedUntil: past },
      { id: "r2", number: 2, status: "retained" as const, retainedUntil: future },
      { id: "r3", number: 3, status: "retained" as const, retainedUntil: future },
      { id: "r4", number: 4, status: "retained" as const, retainedUntil: future },
      { id: "r5", number: 5, status: "live" as const, retainedUntil: null },
      { id: "r0", number: 0, status: "pruned" as const, retainedUntil: past },
      { id: "rx", number: 6, status: "retained" as const, retainedUntil: null },
    ];
    expect(hostingReleasesToPrune(releases, { now, maxRetained: 2 })).toEqual(["r1", "r2", "rx"]);
    expect(hostingReleasesToPrune(releases, { now, maxRetained: 10 })).toEqual(["r1", "rx"]);
    expect(hostingReleasesToPrune(releases, { now, maxRetained: 0 })).toEqual([
      "r1",
      "r2",
      "r3",
      "r4",
      "rx",
    ]);
  });

  it("maps artifacts to runtimes and knows terminal statuses", () => {
    expect(hostingRuntimeForArtifact("worker-bundle")).toBe("workers");
    expect(hostingRuntimeForArtifact("static-assets")).toBe("static");
    expect(hostingRuntimeForArtifact("container-image")).toBe("vm");
    expect(hostingRuntimeForArtifact("zip")).toBe("vm");
    expect(hostingReleaseSettled("failed")).toBe(true);
    expect(hostingReleaseSettled("pruned")).toBe(true);
    expect(hostingReleaseSettled("cancelled")).toBe(true);
    expect(hostingReleaseSettled("live")).toBe(false);
    expect(hostingReleaseSettled("retained")).toBe(false);
  });
});
