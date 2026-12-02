/** Route table compilation and validation against each placement's declared limits. */
import { hostingPathSpecificity } from "./routing";
import { hostingPlacementKey } from "./types";
import type {
  HostingBackend,
  HostingCompiledRoute,
  HostingCompiledTarget,
  HostingPlanIssue,
  HostingPlacement,
  HostingRoute,
  HostingRouteTable,
  HostingRouterBundle,
  HostingService,
  HostingTargetLimits,
} from "./types";

/** The methods a route may name. CONNECT and TRACE are never routed. */
export const HOSTING_ROUTE_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

/** Methods a fallback may retry: they change nothing on the server. */
export const HOSTING_SAFE_METHODS: readonly string[] = ["GET", "HEAD", "OPTIONS"];

/** Shapes that serve no HTTP, so no route may point at them. */
const UNROUTABLE_SHAPES = new Set(["worker", "cron"]);

function normalizedMethods(methods: readonly string[] | null): string[] | null {
  if (!methods) return null;
  return [...new Set(methods.map((m) => m.trim().toUpperCase()))].sort();
}

/** `GET POST /api/*` on `shop.example.com` → a stable key for diffs and metrics. */
export function hostingRouteKey(route: Pick<HostingRoute, "host" | "path" | "methods">): string {
  const methods = normalizedMethods(route.methods);
  const host = route.host ? route.host.trim().toLowerCase() : "";
  return `${methods ? methods.join(",") : "*"} ${host}${route.path}`;
}

/** Null when the path pattern is valid (`/x`, `/x/*`, `/*`), otherwise why not. */
export function validateHostingPath(path: string): string | null {
  if (path.length === 0) return "A path is required.";
  if (!path.startsWith("/")) return "A path starts with /.";
  if (path.length > 1024) return "Use at most 1024 characters.";
  const star = path.indexOf("*");
  if (star !== -1 && (star !== path.length - 1 || !path.endsWith("/*"))) {
    return "A * may only end a path, after a slash: /api/*.";
  }
  const literal = star === -1 ? path : path.slice(0, -1);
  if (literal.includes("//")) return "A path has no empty segments (//).";
  if (/[?#]/.test(literal)) return "A path has no query string or fragment.";
  if (!/^[A-Za-z0-9\-._~%!$&'()+,;=:@/]*$/.test(literal)) {
    return "Use letters, digits and URL-safe punctuation; percent-encode anything else.";
  }
  if (/%(?![0-9A-Fa-f]{2})/.test(literal)) return "A % starts a two-digit hex escape (%20).";
  const segments = literal.split("/");
  if (segments.some((s) => s === "." || s === "..")) return "A path has no . or .. segments.";
  return null;
}

/** Null when the method list is valid; `null` (every method) always is. */
export function validateHostingMethods(methods: readonly string[] | null): string | null {
  if (methods === null) return null;
  if (methods.length === 0) return "Leave methods out to match every method.";
  const known = HOSTING_ROUTE_METHODS as readonly string[];
  for (const method of methods) {
    if (!known.includes(method)) {
      const upper = method.toUpperCase();
      return known.includes(upper)
        ? `Write methods in uppercase: ${upper}.`
        : `Unknown method ${method}; use ${known.join(", ")}.`;
    }
  }
  if (new Set(methods).size !== methods.length) return "A method is listed twice.";
  return null;
}

/** Null when `host` is a hostname a route can match, otherwise why not. */
export function validateHostingHost(host: string): string | null {
  if (host.length === 0) return "A hostname is required.";
  if (host.length > 253) return "A hostname has at most 253 characters.";
  if (host !== host.toLowerCase()) return "Write the hostname in lowercase.";
  const labels = host.split(".");
  if (labels.length < 2) return "Use a full hostname (shop.example.com).";
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return `"${label}" is not a valid hostname label.`;
    }
  }
  return null;
}

/** True when the route takes at least one method a fallback may retry. */
export function hostingRouteAllowsSafeMethod(methods: readonly string[] | null): boolean {
  return methods === null || methods.some((m) => HOSTING_SAFE_METHODS.includes(m.toUpperCase()));
}

/**
 * What the requirements ask of a placement that its limits do not give, in
 * words; empty when the limits cover them.
 */
export function hostingLimitShortfalls(
  requirements: HostingTargetLimits,
  limits: HostingTargetLimits,
): string[] {
  const out: string[] = [];
  if (requirements.websockets && !limits.websockets) out.push("WebSockets");
  if (requirements.streaming && !limits.streaming) out.push("streaming responses");
  const body = requirements.maxRequestBodyBytes;
  if (body !== null && limits.maxRequestBodyBytes !== null && body > limits.maxRequestBodyBytes) {
    out.push(`request bodies of ${body} bytes (the limit is ${limits.maxRequestBodyBytes})`);
  }
  const duration = requirements.maxDurationSeconds;
  if (
    duration !== null &&
    limits.maxDurationSeconds !== null &&
    duration > limits.maxDurationSeconds
  ) {
    out.push(`requests of ${duration} s (the limit is ${limits.maxDurationSeconds} s)`);
  }
  return out;
}

/**
 * Every problem with a route table before anything deploys: bad paths,
 * duplicate routes, unknown services, weights that sum to zero, a route whose
 * requirements a target's limits do not cover, a fallback on a route with no
 * safe method, a `worker`/`cron` service routed to.
 *
 * Refusals stop the deploy; warnings are shown and let it go ahead (a
 * fallback that can never be used, a placement with no declared limits to
 * check against). The subject of each issue is the route's key.
 */
export function validateHostingRoutes(input: {
  routes: readonly HostingRoute[];
  services: readonly HostingService[];
  /** Placement key to its declared limits. */
  limits: Readonly<Record<string, HostingTargetLimits>>;
}): HostingPlanIssue[] {
  const issues: HostingPlanIssue[] = [];
  const services = new Map(input.services.map((s) => [s.id, s]));
  const seen = new Set<string>();

  for (const route of input.routes) {
    const subject = hostingRouteKey(route);
    const refuse = (message: string) => issues.push({ severity: "refusal", subject, message });
    const warn = (message: string) => issues.push({ severity: "warning", subject, message });

    const pathProblem = validateHostingPath(route.path);
    if (pathProblem) refuse(pathProblem);
    const methodProblem = validateHostingMethods(route.methods);
    if (methodProblem) refuse(methodProblem);
    if (route.host !== null) {
      const hostProblem = validateHostingHost(route.host);
      if (hostProblem) refuse(hostProblem);
    }
    if (seen.has(subject)) {
      refuse("Another route has the same host, path and methods; merge them into one route.");
    }
    seen.add(subject);

    if (route.targets.length === 0) refuse("The route has no target.");
    let weightTotal = 0;
    let badWeight = false;
    const placements = new Set<string>();
    for (const target of route.targets) {
      const service = services.get(target.serviceId);
      if (!service) {
        refuse(`The route points at a service that does not exist (${target.serviceId}).`);
      } else if (UNROUTABLE_SHAPES.has(service.shape)) {
        refuse(
          `${service.name} is a ${service.shape === "cron" ? "cron job" : "background worker"} and serves no HTTP; a route cannot point at it.`,
        );
      }
      if (!Number.isInteger(target.weight) || target.weight < 0 || target.weight > 100) {
        refuse("A target's weight is a whole number from 0 to 100.");
        badWeight = true;
      } else {
        weightTotal += target.weight;
      }
      const key = hostingPlacementKey(target.placement);
      if (placements.has(`${target.serviceId}|${key}`)) {
        refuse(
          "The same service and placement are listed twice; give one target the whole weight.",
        );
      }
      placements.add(`${target.serviceId}|${key}`);
      checkLimits(route, key, input.limits, refuse, warn);
    }
    if (route.targets.length > 0 && !badWeight && weightTotal === 0) {
      refuse("The targets' weights add up to zero, so nothing would serve the route.");
    }

    if (route.fallback) {
      const key = hostingPlacementKey(route.fallback);
      if (!hostingRouteAllowsSafeMethod(route.methods)) {
        warn("Fallback is only tried for GET, HEAD and OPTIONS, which this route does not take.");
      }
      if (route.targets.some((t) => hostingPlacementKey(t.placement) === key)) {
        warn("The fallback is one of the route's own placements, so it adds nothing.");
      }
      checkLimits(route, key, input.limits, refuse, warn);
    }
  }
  return issues;
}

function checkLimits(
  route: HostingRoute,
  placementKey: string,
  limits: Readonly<Record<string, HostingTargetLimits>>,
  refuse: (message: string) => void,
  warn: (message: string) => void,
): void {
  if (!route.requirements) return;
  const declared = limits[placementKey];
  if (!declared) {
    warn(`Placement ${placementKey} declares no limits, so the route's needs were not checked.`);
    return;
  }
  const shortfalls = hostingLimitShortfalls(route.requirements, declared);
  if (shortfalls.length > 0) {
    refuse(`Placement ${placementKey} does not support ${shortfalls.join(", ")}.`);
  }
}

/** `${serviceId}|${placementKey}`: how a compiled target finds its backend. */
export function hostingBackendKey(serviceId: string, placementKey: string): string {
  return `${serviceId}|${placementKey}`;
}

/**
 * Integer weights summing to exactly 100, in proportion to `weights`, by the
 * largest remainder (ties to the earlier entry). All zero: all zero.
 */
export function normalizeHostingWeights(weights: readonly number[]): number[] {
  const positive = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = positive.reduce((a, b) => a + b, 0);
  if (total === 0) return positive.map(() => 0);
  const exact = positive.map((w) => (w * 100) / total);
  const out = exact.map((x) => Math.floor(x));
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, rest: x - Math.floor(x) }))
    .filter(({ i }) => (positive[i] as number) > 0)
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] as number) + 1;
    left--;
  }
  return out;
}

/**
 * Most specific first: host-specific routes before host-less ones, then the
 * path's specificity, then routes naming methods before routes taking every
 * method, then the route's `order`, then its key (so equal inputs sort the
 * same).
 *
 * The first two keys are `matchHostingRoute`'s rank, from the same
 * `hostingPathSpecificity`, and the matcher keeps the earlier of two equal
 * routes, so the route it picks is always the first matching route of this
 * order: what the table shows is what the router does. An exact path beats
 * any prefix it overlaps (`/api` beats `/api/*` for `/api`).
 */
export function compareHostingRoutes(a: HostingRoute, b: HostingRoute): number {
  const hosts = Number(b.host !== null) - Number(a.host !== null);
  if (hosts !== 0) return hosts;
  const rank = hostingPathSpecificity(b.path) - hostingPathSpecificity(a.path);
  if (rank !== 0) return rank;
  const methods = Number(b.methods !== null) - Number(a.methods !== null);
  if (methods !== 0) return methods;
  if (a.order !== b.order) return a.order - b.order;
  const ka = hostingRouteKey(a);
  const kb = hostingRouteKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** The most restrictive of several placements' limits; null when none is known. */
function intersectLimits(
  all: readonly (HostingTargetLimits | undefined)[],
): HostingTargetLimits | null {
  const known = all.filter((l): l is HostingTargetLimits => l !== undefined);
  if (known.length === 0) return null;
  const min = (values: (number | null)[]): number | null => {
    const nums = values.filter((v): v is number => v !== null);
    return nums.length === 0 ? null : Math.min(...nums);
  };
  return {
    websockets: known.every((l) => l.websockets),
    streaming: known.every((l) => l.streaming),
    maxRequestBodyBytes: min(known.map((l) => l.maxRequestBodyBytes)),
    maxDurationSeconds: min(known.map((l) => l.maxDurationSeconds)),
  };
}

/**
 * The table the router reads for one release. Routes are sorted most
 * specific first; a target with no backend is dropped with an issue.
 *
 * Weights are normalised to whole numbers summing to 100 over the targets
 * that have a backend and a weight above zero. A route left with no target is
 * dropped with a refusal. The fallback serves the same service as the
 * heaviest target, at the fallback placement; when that has no backend the
 * fallback is dropped with a warning. A route's `limits` are the most
 * restrictive of its targets' placements.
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
  const issues: HostingPlanIssue[] = [];
  const names = new Map(input.services.map((s) => [s.id, s.name]));
  const routes: HostingCompiledRoute[] = [];

  for (const route of [...input.routes].sort(compareHostingRoutes)) {
    const subject = hostingRouteKey(route);
    const live: {
      serviceId: string;
      placement: HostingPlacement;
      weight: number;
      backend: HostingBackend;
    }[] = [];
    for (const target of route.targets) {
      const key = hostingPlacementKey(target.placement);
      const backend = input.backends[hostingBackendKey(target.serviceId, key)];
      if (!backend) {
        issues.push({
          severity: "warning",
          subject,
          message: `${names.get(target.serviceId) ?? target.serviceId} on ${key} has no version in this release, so it was left out of the route.`,
        });
        continue;
      }
      if (!(target.weight > 0)) continue;
      live.push({ ...target, backend });
    }
    if (live.length === 0) {
      issues.push({
        severity: "refusal",
        subject,
        message: "Nothing in this release can serve the route.",
      });
      continue;
    }
    const weights = normalizeHostingWeights(live.map((t) => t.weight));
    const targets: HostingCompiledTarget[] = live.map((t, i) => ({
      backend: t.backend,
      weight: weights[i] as number,
      placementKey: hostingPlacementKey(t.placement),
      serviceName: names.get(t.serviceId) ?? t.serviceId,
    }));

    let fallback: HostingCompiledTarget | null = null;
    if (route.fallback) {
      const key = hostingPlacementKey(route.fallback);
      const heaviest = live.reduce((a, b) => (b.weight > a.weight ? b : a));
      const backend = input.backends[hostingBackendKey(heaviest.serviceId, key)];
      if (backend) {
        fallback = {
          backend,
          weight: 100,
          placementKey: key,
          serviceName: names.get(heaviest.serviceId) ?? heaviest.serviceId,
        };
      } else {
        issues.push({
          severity: "warning",
          subject,
          message: `The fallback placement ${key} has no version of ${names.get(heaviest.serviceId) ?? heaviest.serviceId} in this release, so the route has no fallback.`,
        });
      }
    }

    routes.push({
      id: route.id,
      host: route.host ? route.host.toLowerCase() : null,
      path: route.path,
      methods: normalizedMethods(route.methods),
      targets,
      fallback,
      limits: intersectLimits(targets.map((t) => input.limits[t.placementKey])),
    });
  }

  return {
    table: {
      version: 1,
      environmentId: input.environmentId,
      releaseId: input.releaseId,
      routes,
    },
    issues,
  };
}

/**
 * The bundle published to the router: the live table and every retained one.
 *
 * Retained tables whose window has passed (`retainedUntil <= now`), or that
 * are the current release, are left out, newest window first. Hosts are
 * lowercased, deduplicated and sorted; release weights are kept only for
 * releases in the bundle and above zero.
 */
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
  const currentId = input.current.releaseId;
  const kept = new Map<string, { table: HostingRouteTable; retainedUntil: number }>();
  for (const entry of input.retained) {
    const id = entry.table.releaseId;
    if (id === currentId || entry.retainedUntil <= input.now) continue;
    const prior = kept.get(id);
    if (!prior || prior.retainedUntil < entry.retainedUntil) kept.set(id, entry);
  }
  const retained = [...kept.values()].sort(
    (a, b) => b.retainedUntil - a.retainedUntil || (a.table.releaseId < b.table.releaseId ? -1 : 1),
  );
  const tables = [input.current, ...retained.map((r) => r.table)];
  const ids = new Set(tables.map((t) => t.releaseId));
  const retainedUntil: Record<string, number> = {};
  for (const entry of retained) retainedUntil[entry.table.releaseId] = entry.retainedUntil;
  const releaseWeights: Record<string, number> = {};
  for (const [id, weight] of Object.entries(input.releaseWeights)) {
    if (ids.has(id) && weight > 0) releaseWeights[id] = weight;
  }
  return {
    version: 1,
    environmentId: input.environmentId,
    projectId: input.projectId,
    organizationId: input.organizationId,
    workerLimits: { ...input.workerLimits },
    hosts: [...new Set(input.hosts.map((h) => h.trim().toLowerCase()).filter(Boolean))].sort(),
    currentReleaseId: currentId,
    tables,
    retainedUntil,
    releaseWeights,
    skewWindowSeconds: input.skewWindowSeconds,
    pinsRevokedBefore: input.pinsRevokedBefore,
    publishedAt: input.now,
  };
}
