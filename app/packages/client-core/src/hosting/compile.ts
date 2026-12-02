/** Route table compilation and validation against each placement's declared limits. */
import type {
  HostingBackend,
  HostingPlanIssue,
  HostingRoute,
  HostingRouteTable,
  HostingRouterBundle,
  HostingService,
  HostingTargetLimits,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** `GET POST /api/*` on `shop.example.com` → a stable key for diffs and metrics. */
export function hostingRouteKey(route: Pick<HostingRoute, "host" | "path" | "methods">): string {
  return TODO();
}

/** Null when the path pattern is valid (`/x`, `/x/*`, `/*`), otherwise why not. */
export function validateHostingPath(path: string): string | null {
  return TODO();
}

/**
 * Every problem with a route table before anything deploys: bad paths,
 * duplicate routes, unknown services, weights that sum to zero, a route whose
 * requirements a target's limits do not cover, a fallback on a route with no
 * safe method, a `worker`/`cron` service routed to.
 */
export function validateHostingRoutes(input: {
  routes: readonly HostingRoute[];
  services: readonly HostingService[];
  /** Placement key to its declared limits. */
  limits: Readonly<Record<string, HostingTargetLimits>>;
}): HostingPlanIssue[] {
  return TODO();
}

/** `${serviceId}|${placementKey}`: how a compiled target finds its backend. */
export function hostingBackendKey(serviceId: string, placementKey: string): string {
  return `${serviceId}|${placementKey}`;
}

/**
 * The table the router reads for one release. Routes are sorted most
 * specific first; a target with no backend is dropped with an issue.
 */
export function compileHostingRouteTable(input: {
  environmentId: string;
  releaseId: string;
  routes: readonly HostingRoute[];
  services: readonly HostingService[];
  /** `hostingBackendKey` to the backend the release uploaded. */
  backends: Readonly<Record<string, HostingBackend>>;
  limits: Readonly<Record<string, HostingTargetLimits>>;
}): { table: HostingRouteTable; issues: HostingPlanIssue[] } {
  return TODO();
}

/** The bundle published to the router: the live table and every retained one. */
export function buildHostingRouterBundle(input: {
  environmentId: string;
  projectId: string;
  organizationId: string;
  workerLimits: { cpuMs: number; subrequests: number };
  hosts: readonly string[];
  current: HostingRouteTable;
  retained: readonly { table: HostingRouteTable; retainedUntil: number }[];
  releaseWeights: Readonly<Record<string, number>>;
  skewWindowSeconds: number;
  pinsRevokedBefore: number | null;
  now: number;
}): HostingRouterBundle {
  return TODO();
}
