/** The deploy plan: the whole diff between what serves now and what would. */
import { hostingRouteKey } from "./compile";
import type {
  HostingCompiledRoute,
  HostingDeployPlan,
  HostingLocationResolution,
  HostingPlanChange,
  HostingPlanIssue,
  HostingRelease,
  HostingRouteTable,
  HostingRuntime,
} from "./types";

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

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type PlanServices = Mutable<HostingDeployPlan["services"][number]>;

function byKey<T>(items: readonly T[], key: (item: T) => string): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) out.set(key(item), item);
  return out;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A compiled route in words, ignoring backends (which are new every release). */
function describeRoute(route: HostingCompiledRoute): string {
  const targets = route.targets
    .map(
      (t) =>
        `${t.serviceName} on ${t.placementKey}${route.targets.length > 1 ? ` ${t.weight}%` : ""}`,
    )
    .join(", ");
  return route.fallback ? `${targets}, falling back to ${route.fallback.placementKey}` : targets;
}

/** What makes two compiled routes the same route, backends aside. */
function routeSignature(route: HostingCompiledRoute): string {
  return JSON.stringify({
    t: route.targets
      .map((t) => [t.serviceName, t.placementKey, t.weight])
      .sort((a, b) => compare(String(a[0]) + a[1], String(b[0]) + b[1])),
    f: route.fallback ? [route.fallback.serviceName, route.fallback.placementKey] : null,
    l: route.limits,
  });
}

/**
 * Diff `next` against `previous` (null: first deploy). `previousServiceDigests`
 * and friends come from the previous release's record. Contract migrations are
 * `held` while `pinnedOlderReleases` is non-zero.
 *
 * Every list keeps unchanged entries as `same`, sorted by name (routes by
 * key). Services match by id; a changed digest, runtime or set of placements
 * is a change, and `detail` says which. Routes match by `hostingRouteKey` and
 * compare targets, weights, fallback and limits, never backends. Variables
 * match by name and service. Migrations listed are the ones `previous` did
 * not have (each runs once); a held contract step is not in a release's
 * record, so it is listed again by the next plan until it runs.
 *
 * Issues are the caller's, plus a refusal per placement the location refused
 * and a warning per held contract migration.
 */
export function diffHostingPlan(input: {
  previous: HostingPlanInput | null;
  next: HostingPlanInput;
  location: HostingLocationResolution | null;
  issues: readonly HostingPlanIssue[];
  pinnedOlderReleases: number;
}): HostingDeployPlan {
  const prev = input.previous;
  const next = input.next;

  // Services
  const prevServices = byKey(prev?.services ?? [], (s) => s.serviceId);
  const services: PlanServices[] = [];
  for (const service of next.services) {
    const before = prevServices.get(service.serviceId);
    prevServices.delete(service.serviceId);
    if (!before) {
      services.push({ ...pickService(service), change: "add", detail: null });
      continue;
    }
    const details: string[] = [];
    if (before.digest !== service.digest) details.push("new build");
    if (before.runtime !== service.runtime)
      details.push(`runtime ${before.runtime} → ${service.runtime}`);
    if (!sameList(before.placements, service.placements)) {
      details.push(
        `placements ${before.placements.join(", ") || "none"} → ${service.placements.join(", ") || "none"}`,
      );
    }
    if (before.name !== service.name) details.push(`renamed from ${before.name}`);
    services.push({
      ...pickService(service),
      change: details.length > 0 ? "change" : "same",
      detail: details.length > 0 ? details.join("; ") : null,
    });
  }
  for (const removed of prevServices.values()) {
    services.push({ ...pickService(removed), change: "remove", detail: null });
  }
  services.sort((a, b) => compare(a.name, b.name) || compare(a.serviceId, b.serviceId));

  // Routes
  const prevRoutes = byKey(prev?.routeTable?.routes ?? [], (r) => hostingRouteKey(r));
  const routes: { routeKey: string; change: HostingPlanChange; detail: string | null }[] = [];
  for (const route of next.routeTable?.routes ?? []) {
    const routeKey = hostingRouteKey(route);
    const before = prevRoutes.get(routeKey);
    prevRoutes.delete(routeKey);
    if (!before) routes.push({ routeKey, change: "add", detail: describeRoute(route) });
    else if (routeSignature(before) !== routeSignature(route)) {
      routes.push({
        routeKey,
        change: "change",
        detail: `${describeRoute(before)} → ${describeRoute(route)}`,
      });
    } else routes.push({ routeKey, change: "same", detail: null });
  }
  for (const [routeKey, route] of prevRoutes) {
    routes.push({ routeKey, change: "remove", detail: describeRoute(route) });
  }
  routes.sort((a, b) => compare(a.routeKey, b.routeKey));

  // Variables
  const varKey = (v: { name: string; serviceId: string | null }) =>
    `${v.name}|${v.serviceId ?? ""}`;
  const prevVars = byKey(prev?.variables ?? [], varKey);
  const variables: { name: string; change: HostingPlanChange; key: string }[] = [];
  for (const variable of next.variables) {
    const before = prevVars.get(varKey(variable));
    prevVars.delete(varKey(variable));
    const change: HostingPlanChange = !before
      ? "add"
      : before.digest !== variable.digest
        ? "change"
        : "same";
    variables.push({ name: variable.name, change, key: varKey(variable) });
  }
  for (const [key, removed] of prevVars)
    variables.push({ name: removed.name, change: "remove", key });
  variables.sort((a, b) => compare(a.key, b.key));

  // Domains
  const prevDomains = new Set((prev?.domains ?? []).map((d) => d.toLowerCase()));
  const nextDomains = new Set(next.domains.map((d) => d.toLowerCase()));
  const domains: { hostname: string; change: HostingPlanChange }[] = [];
  for (const hostname of nextDomains) {
    domains.push({ hostname, change: prevDomains.has(hostname) ? "same" : "add" });
  }
  for (const hostname of prevDomains) {
    if (!nextDomains.has(hostname)) domains.push({ hostname, change: "remove" });
  }
  domains.sort((a, b) => compare(a.hostname, b.hostname));

  // Resources
  const resKey = (r: { name: string; pluginId: string }) => `${r.pluginId}|${r.name}`;
  const prevResources = byKey(prev?.resources ?? [], resKey);
  const resources: Mutable<HostingDeployPlan["resources"][number]>[] = [];
  for (const resource of next.resources) {
    const before = prevResources.get(resKey(resource));
    prevResources.delete(resKey(resource));
    const change: HostingPlanChange = !before
      ? "add"
      : before.digest !== resource.digest
        ? "change"
        : "same";
    resources.push({
      name: resource.name,
      pluginId: resource.pluginId,
      change,
      detail: null,
      digest: resource.digest,
    });
  }
  for (const removed of prevResources.values()) {
    resources.push({
      name: removed.name,
      pluginId: removed.pluginId,
      change: "remove",
      detail: null,
    });
  }
  resources.sort((a, b) => compare(a.name, b.name) || compare(a.pluginId, b.pluginId));

  // Migrations
  const ran = new Set((prev?.migrations ?? []).map((m) => `${m.phase}|${m.name}`));
  const hold = input.pinnedOlderReleases > 0;
  const migrations = next.migrations
    .filter((m) => !ran.has(`${m.phase}|${m.name}`))
    .map((m) => ({ name: m.name, phase: m.phase, held: m.phase === "contract" && hold }));

  // Issues
  const issues: HostingPlanIssue[] = [...input.issues];
  for (const placement of input.location?.placements ?? []) {
    if (placement.refused) {
      issues.push({
        severity: "refusal",
        subject: placement.placementKey,
        message: placement.refused,
      });
    }
  }
  for (const migration of migrations) {
    if (!migration.held) continue;
    const n = input.pinnedOlderReleases;
    issues.push({
      severity: "warning",
      subject: migration.name,
      message:
        `This contract migration is held while ${n} older release${n === 1 ? " is" : "s are"} still ` +
        "pinned, and runs once their window closes. It is destructive for code that still reads what it removes.",
    });
  }

  return {
    services,
    routes,
    variables: variables.map(({ name, change }) => ({ name, change })),
    domains,
    resources,
    migrations,
    location: input.location,
    issues,
  };
}

function pickService(
  service: HostingPlanInput["services"][number],
): Omit<PlanServices, "change" | "detail"> {
  return {
    serviceId: service.serviceId,
    name: service.name,
    runtime: service.runtime,
    placements: [...service.placements],
  };
}

/** A plan with any `refusal` issue never deploys. */
export function hostingPlanRefused(plan: HostingDeployPlan): boolean {
  return (
    plan.issues.some((i) => i.severity === "refusal") ||
    (plan.location?.placements.some((p) => p.refused !== null) ?? false)
  );
}

const CHANGE_VERBS: Readonly<Record<Exclude<HostingPlanChange, "same">, string>> = {
  add: "added",
  change: "changed",
  remove: "removed",
};

/** `3 services changed, 1 route added, 2 variables changed`. */
export function summarizeHostingPlan(plan: HostingDeployPlan): string {
  const parts: string[] = [];
  const count = (
    items: readonly { change: HostingPlanChange }[],
    singular: string,
    plural: string,
  ) => {
    for (const change of ["change", "add", "remove"] as const) {
      const n = items.filter((i) => i.change === change).length;
      if (n > 0) parts.push(`${n} ${n === 1 ? singular : plural} ${CHANGE_VERBS[change]}`);
    }
  };
  count(plan.services, "service", "services");
  count(plan.routes, "route", "routes");
  count(plan.variables, "variable", "variables");
  count(plan.domains, "domain", "domains");
  count(plan.resources, "resource", "resources");
  const toRun = plan.migrations.filter((m) => !m.held).length;
  const held = plan.migrations.length - toRun;
  if (toRun > 0) parts.push(`${toRun} migration${toRun === 1 ? "" : "s"} to run`);
  if (held > 0) parts.push(`${held} migration${held === 1 ? "" : "s"} held`);
  const refusals = plan.issues.filter((i) => i.severity === "refusal").length;
  if (refusals > 0) parts.push(`${refusals} refusal${refusals === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(", ") : "No changes";
}

/**
 * The plan input a release recorded, for the next diff. Null for a release with no record.
 *
 * Services come from the release's targets (a target without a `digest`
 * reads as changed next time), routes from its route table, variables from
 * its references (a reference is its own digest), and domains, resources
 * and migrations from its plan (a removed domain or resource is not part of
 * it; a held migration did not run, so it is left out and planned again).
 */
export function hostingPlanInputOf(release: HostingRelease): HostingPlanInput | null {
  if (!release.plan && !release.routeTable && release.targets.length === 0) return null;
  const services = new Map<
    string,
    HostingPlanInput["services"][number] & { placements: string[] }
  >();
  for (const target of release.targets) {
    const prior = services.get(target.serviceId);
    if (prior) {
      if (!prior.placements.includes(target.placementKey))
        prior.placements.push(target.placementKey);
      continue;
    }
    services.set(target.serviceId, {
      serviceId: target.serviceId,
      name: target.serviceName,
      runtime: target.runtime,
      digest: target.digest ?? `release:${release.id}`,
      placements: [target.placementKey],
    });
  }
  const plan = release.plan;
  return {
    services: [...services.values()],
    routeTable: release.routeTable,
    variables: release.variables.map((v) => ({
      name: v.name,
      serviceId: v.serviceId,
      digest: v.ref,
    })),
    domains: (plan?.domains ?? []).filter((d) => d.change !== "remove").map((d) => d.hostname),
    resources: (plan?.resources ?? [])
      .filter((r) => r.change !== "remove")
      .map((r) => ({
        name: r.name,
        pluginId: r.pluginId,
        digest: r.digest ?? `release:${release.id}`,
      })),
    migrations: (plan?.migrations ?? [])
      .filter((m) => !m.held)
      .map((m) => ({ name: m.name, phase: m.phase })),
  };
}
