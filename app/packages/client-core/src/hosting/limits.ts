/** Hosting limits per plan, default scaling per shape, and our tiers' declared limits. */
import type {
  HostingPlanLimits,
  HostingRuntime,
  HostingScaling,
  HostingServiceShape,
  HostingTargetLimits,
} from "./types";

/**
 * Keyed by the billing plan ids `products.ts` uses.
 *
 * An organization is on one of two plans: `free`, or `paid` (a subscription,
 * a trial, a capacity slot or complimentary access; server-core's
 * `planAccess(...).paid`), the same split `GIT_FORGE_LIMITS` uses. The
 * numbers are placeholders the business sets; the docs' plan table quotes
 * them, so a change here changes that page.
 *
 * Workers custom limits are per request: CPU milliseconds and subrequests
 * (https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/custom-limits/).
 */
export const HOSTING_PLAN_LIMITS: Readonly<Record<string, HostingPlanLimits>> = {
  free: {
    maxProjects: 3,
    maxServicesPerProject: 5,
    maxPreviewEnvironments: 3,
    maxCustomDomains: 1,
    persistentAllowed: false,
    workerCpuMs: 50,
    workerSubrequests: 50,
    maxRetainedReleases: 3,
    maxSkewWindowHours: 24,
    maxProvisionedDatabases: 1,
  },
  paid: {
    maxProjects: 100,
    maxServicesPerProject: 50,
    maxPreviewEnvironments: 50,
    maxCustomDomains: 50,
    persistentAllowed: true,
    workerCpuMs: 30_000,
    workerSubrequests: 1_000,
    maxRetainedReleases: 20,
    maxSkewWindowHours: 168,
    maxProvisionedDatabases: 20,
  },
};

/** The plan's limits; an unknown plan gets the free plan's. */
export function hostingLimitsForPlan(plan: string | null | undefined): HostingPlanLimits {
  return (
    (plan ? HOSTING_PLAN_LIMITS[plan] : undefined) ??
    (HOSTING_PLAN_LIMITS.free as HostingPlanLimits)
  );
}

const BASE_SCALING = { targetConcurrency: 50, memoryMb: 512, cpus: 0.5 } as const;

const DEFAULT_SCALING: Readonly<Record<HostingServiceShape, HostingScaling>> = {
  request: { policy: "fluid", minInstances: 0, maxInstances: 10, ...BASE_SCALING },
  "always-on": { policy: "persistent", minInstances: 1, maxInstances: 3, ...BASE_SCALING },
  worker: { policy: "persistent", minInstances: 1, maxInstances: 1, ...BASE_SCALING },
  cron: { policy: "fluid", minInstances: 0, maxInstances: 1, ...BASE_SCALING },
  static: { policy: "fluid", minInstances: 0, maxInstances: 0, ...BASE_SCALING },
};

export function defaultHostingScaling(shape: HostingServiceShape): HostingScaling {
  return { ...DEFAULT_SCALING[shape] };
}

/** The bounds `validateHostingScaling` holds every plan to. */
export const HOSTING_SCALING_BOUNDS = {
  maxInstances: 100,
  minConcurrency: 1,
  maxConcurrency: 1000,
  minMemoryMb: 128,
  maxMemoryMb: 32_768,
  minCpus: 0.125,
  maxCpus: 16,
} as const;

/** What our own tiers can carry, as a deploy target declares its limits. */
export const HOSTING_RUNTIME_LIMITS: Readonly<Record<HostingRuntime, HostingTargetLimits>> = {
  workers: {
    websockets: true,
    streaming: true,
    maxRequestBodyBytes: null,
    maxDurationSeconds: null,
  },
  vm: { websockets: true, streaming: true, maxRequestBodyBytes: null, maxDurationSeconds: null },
  static: { websockets: false, streaming: false, maxRequestBodyBytes: 0, maxDurationSeconds: null },
};

/** Null when the scaling is allowed on the plan, otherwise why not. */
export function validateHostingScaling(
  scaling: HostingScaling,
  limits: HostingPlanLimits,
): string | null {
  const b = HOSTING_SCALING_BOUNDS;
  const { minInstances: min, maxInstances: max } = scaling;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 0) {
    return "Instance counts are whole numbers, zero or more.";
  }
  if (max < min) return "The maximum instances is below the minimum.";
  if (max > b.maxInstances) return `At most ${b.maxInstances} instances.`;
  if (scaling.policy === "fluid" && min !== 0) {
    return "Fluid scaling starts from zero; use persistent to keep instances running.";
  }
  if (scaling.policy === "persistent") {
    if (min < 1) return "Persistent scaling keeps at least one instance running.";
    if (!limits.persistentAllowed) return "Persistent compute needs a paid plan.";
  }
  const c = scaling.targetConcurrency;
  if (!Number.isInteger(c) || c < b.minConcurrency || c > b.maxConcurrency) {
    return `Concurrency is a whole number from ${b.minConcurrency} to ${b.maxConcurrency}.`;
  }
  const m = scaling.memoryMb;
  if (!Number.isInteger(m) || m < b.minMemoryMb || m > b.maxMemoryMb) {
    return `Memory is a whole number of MiB from ${b.minMemoryMb} to ${b.maxMemoryMb}.`;
  }
  if (!Number.isFinite(scaling.cpus) || scaling.cpus < b.minCpus || scaling.cpus > b.maxCpus) {
    return `CPUs are from ${b.minCpus} to ${b.maxCpus}.`;
  }
  return null;
}
