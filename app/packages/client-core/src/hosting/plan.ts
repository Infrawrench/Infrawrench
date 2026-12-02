/** The deploy plan: the whole diff between what serves now and what would. */
import type {
  HostingDeployPlan,
  HostingLocationResolution,
  HostingPlanIssue,
  HostingRelease,
  HostingRouteTable,
  HostingRuntime,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** One side of the diff, as the control plane gathers it. */
export interface HostingPlanInput {
  services: readonly {
    serviceId: string;
    name: string;
    runtime: HostingRuntime;
    /** The artifact's digest; a changed digest is a changed service. */
    digest: string;
    placements: readonly string[];
  }[];
  routeTable: HostingRouteTable | null;
  /** Names with a digest of the reference or value (never the value). */
  variables: readonly { name: string; serviceId: string | null; digest: string }[];
  domains: readonly string[];
  resources: readonly { name: string; pluginId: string; digest: string }[];
  migrations: readonly { name: string; phase: "expand" | "contract" }[];
}

/**
 * Diff `next` against `previous` (null: first deploy). `previousServiceDigests`
 * and friends come from the previous release's record. Contract migrations are
 * `held` while `pinnedOlderReleases` is non-zero.
 */
export function diffHostingPlan(input: {
  previous: HostingPlanInput | null;
  next: HostingPlanInput;
  location: HostingLocationResolution | null;
  issues: readonly HostingPlanIssue[];
  pinnedOlderReleases: number;
}): HostingDeployPlan {
  return TODO();
}

/** A plan with any `refusal` issue never deploys. */
export function hostingPlanRefused(plan: HostingDeployPlan): boolean {
  return TODO();
}

/** `3 services changed, 1 route added, 2 variables changed`. */
export function summarizeHostingPlan(plan: HostingDeployPlan): string {
  return TODO();
}

/** The plan input a release recorded, for the next diff. Null for a release with no record. */
export function hostingPlanInputOf(release: HostingRelease): HostingPlanInput | null {
  return TODO();
}
