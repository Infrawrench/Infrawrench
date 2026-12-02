/** Hosting limits per plan, default scaling per shape, and our tiers' declared limits. */
import type {
  HostingPlanLimits,
  HostingRuntime,
  HostingScaling,
  HostingServiceShape,
  HostingTargetLimits,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** Keyed by the billing plan ids `products.ts` uses. */
export const HOSTING_PLAN_LIMITS: Readonly<Record<string, HostingPlanLimits>> = {};

/** The plan's limits; an unknown plan gets the free plan's. */
export function hostingLimitsForPlan(plan: string | null | undefined): HostingPlanLimits {
  return TODO();
}

export function defaultHostingScaling(shape: HostingServiceShape): HostingScaling {
  return TODO();
}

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
  return TODO();
}
