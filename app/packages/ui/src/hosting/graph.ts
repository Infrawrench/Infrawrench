/**
 * What the canvas draws for one environment, derived from the project detail:
 * the nodes, the edges between them and what each node shows. Pure, so the
 * canvas component only positions and paints.
 */
import {
  hostingPlacementKey,
  type HostingDatabase,
  type HostingEnvironment,
  type HostingPlacement,
  type HostingRelease,
  type HostingReleaseTarget,
  type HostingRoute,
  type HostingService,
  type HostingVariable,
} from "@infrawrench/client-core";
import type { HostingProjectDetail } from "./client.js";
import { INTERNET_NODE_ID, databaseNodeId, serviceNodeId, type CanvasNodeSpec } from "./layout.js";

export type CanvasEdgeKind = "route" | "database";

export interface CanvasEdge {
  id: string;
  kind: CanvasEdgeKind;
  from: string;
  to: string;
  /** Paths (and weights) for a route edge; the variable name for a database edge. */
  label: string | null;
  /** The edge crosses from one placement to another (drawn dashed). */
  crossPlacement: boolean;
  /** The placement a cross-placement route edge runs on, by key. */
  placementKey: string | null;
}

export interface EnvironmentGraph {
  nodes: CanvasNodeSpec[];
  edges: CanvasEdge[];
  /** The environment's newest release, if it has one. */
  release: HostingRelease | null;
  /** Routes of the environment, most specific first as the server keeps them. */
  routes: HostingRoute[];
}

/** The variables a service gets in an environment: its own and the project-wide ones. */
export function variablesFor(
  variables: readonly HostingVariable[],
  environmentId: string | null,
  serviceId: string | null,
): HostingVariable[] {
  return variables.filter(
    (v) =>
      (v.environmentId === null || v.environmentId === environmentId) &&
      (serviceId === null || v.serviceId === null || v.serviceId === serviceId),
  );
}

/** The newest release of an environment, from the detail's `latestReleases`. */
export function latestReleaseOf(
  detail: Pick<HostingProjectDetail, "latestReleases">,
  environmentId: string,
): HostingRelease | null {
  let newest: HostingRelease | null = null;
  for (const release of detail.latestReleases) {
    if (release.environmentId !== environmentId) continue;
    if (!newest || release.number > newest.number) newest = release;
  }
  return newest;
}

/** A service's target in a release: the one on its own placement first. */
export function releaseTargetOf(
  release: HostingRelease | null,
  service: HostingService,
): HostingReleaseTarget | null {
  if (!release) return null;
  const own = hostingPlacementKey(service.placement);
  const targets = release.targets.filter((t) => t.serviceId === service.id);
  return targets.find((t) => t.placementKey === own) ?? targets[0] ?? null;
}

function sameAccount(a: HostingPlacement, accountId: string | null): boolean {
  if (a.kind === "infrawrench") return accountId === null;
  return a.accountId === accountId;
}

function routeLabel(route: HostingRoute, weight: number | null): string {
  const methods = route.methods && route.methods.length > 0 ? `${route.methods.join(",")} ` : "";
  const host = route.host ? `${route.host}` : "";
  const base = `${methods}${host}${route.path}`;
  return weight === null ? base : `${base} ${weight}%`;
}

export function buildEnvironmentGraph(
  detail: HostingProjectDetail,
  environment: HostingEnvironment | null,
): EnvironmentGraph {
  const environmentId = environment?.id ?? null;
  const nodes: CanvasNodeSpec[] = [{ id: INTERNET_NODE_ID, kind: "internet" }];
  for (const s of detail.services) nodes.push({ id: serviceNodeId(s.id), kind: "service" });
  for (const d of detail.databases) nodes.push({ id: databaseNodeId(d.id), kind: "database" });

  const routes = detail.routes
    .filter((r) => r.environmentId === environmentId)
    .slice()
    .sort((a, b) => a.order - b.order);
  const servicesById = new Map(detail.services.map((s) => [s.id, s]));

  // One edge per service and placement, carrying every route that reaches it.
  const routeEdges = new Map<string, CanvasEdge>();
  for (const route of routes) {
    const total = route.targets.reduce((sum, t) => sum + Math.max(0, t.weight), 0);
    for (const target of route.targets) {
      const service = servicesById.get(target.serviceId);
      if (!service) continue;
      const placementKey = hostingPlacementKey(target.placement);
      const cross = placementKey !== hostingPlacementKey(service.placement);
      const weight =
        route.targets.length > 1 && total > 0
          ? Math.round((Math.max(0, target.weight) / total) * 100)
          : null;
      const id = `route:${service.id}:${placementKey}`;
      const label = routeLabel(route, weight);
      const existing = routeEdges.get(id);
      if (existing) {
        existing.label = existing.label ? `${existing.label}  ${label}` : label;
      } else {
        routeEdges.set(id, {
          id,
          kind: "route",
          from: INTERNET_NODE_ID,
          to: serviceNodeId(service.id),
          label,
          crossPlacement: cross,
          placementKey: cross ? placementKey : null,
        });
      }
    }
  }

  // Services to the databases their variables reference.
  const databasesById = new Map<string, HostingDatabase>(detail.databases.map((d) => [d.id, d]));
  const databaseEdges = new Map<string, CanvasEdge>();
  for (const variable of detail.variables) {
    if (variable.value.kind !== "database") continue;
    if (variable.environmentId !== null && variable.environmentId !== environmentId) continue;
    const database = databasesById.get(variable.value.databaseId);
    if (!database) continue;
    const services =
      variable.serviceId === null
        ? detail.services
        : detail.services.filter((s) => s.id === variable.serviceId);
    for (const service of services) {
      const id = `db:${service.id}:${database.id}`;
      const existing = databaseEdges.get(id);
      if (existing) {
        if (existing.label && !existing.label.split(", ").includes(variable.name)) {
          existing.label = `${existing.label}, ${variable.name}`;
        }
        continue;
      }
      databaseEdges.set(id, {
        id,
        kind: "database",
        from: serviceNodeId(service.id),
        to: databaseNodeId(database.id),
        label: variable.name,
        // A database we provisioned sits with us; one in an account sits in
        // that account. Anything else is a hop between providers.
        crossPlacement: !sameAccount(service.placement, database.accountId),
        placementKey: null,
      });
    }
  }

  return {
    nodes,
    edges: [...routeEdges.values(), ...databaseEdges.values()],
    release: environmentId ? latestReleaseOf(detail, environmentId) : null,
    routes,
  };
}

/** A short commit id. */
export function shortSha(sha: string | null | undefined): string | null {
  return sha ? sha.slice(0, 7) : null;
}

/** Environments in the switcher's order: production first, then previews by name. */
export function sortEnvironments(
  environments: readonly HostingEnvironment[],
): HostingEnvironment[] {
  return environments.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "production" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** The hostname of a URL, or the text itself when it is not one. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Whether a release is still on its way to live (the status strip shows it). */
export function isReleaseInFlight(release: HostingRelease | null): boolean {
  return (
    release !== null &&
    (release.status === "building" ||
      release.status === "deploying" ||
      release.status === "planned")
  );
}
