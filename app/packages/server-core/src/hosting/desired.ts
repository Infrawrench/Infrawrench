/**
 * What a release deploys: the project's configuration rows, overlaid by the
 * commit's `.infrawrench/app.yml` when it has one. The overlay is the
 * release's alone (kept in its `planInput`); the project's rows are never
 * changed by a deploy, so a commit on a preview branch cannot reconfigure
 * production. `infrawrench config apply` is how a document changes the rows.
 *
 * Services match by name. A document that lists services is the whole list
 * (a service it leaves out is not deployed by this release); one that lists
 * none deploys the rows' services. Routes are the document's when it has
 * any, else the environment's rows; with none at all, `/*` goes to the first
 * service that serves requests.
 */
import {
  defaultHostingScaling,
  hostingRouteKey,
  parseHostingAppConfig,
  type HostingAppConfig,
  type HostingBuildConfig,
  type HostingHealthCheck,
  type HostingLocation,
  type HostingPlacement,
  type HostingRoute,
  type HostingScaling,
  type HostingServiceShape,
} from "@infrawrench/client-core";
import { locationFromId, type HostingRouteRow, type HostingServiceRow } from "./store-shared.js";

export interface DesiredService {
  id: string;
  name: string;
  shape: HostingServiceShape;
  build: HostingBuildConfig;
  scaling: HostingScaling;
  port: number | null;
  healthCheck: HostingHealthCheck | null;
  schedule: string | null;
  placement: HostingPlacement;
  location: HostingLocation | null;
  /**
   * The service's expand migration, run once per release before upload
   * (`migrate:` in `app.yml`, once client-core's parser takes it).
   */
  migrate: string | null;
  /** Its contract migration, held until no older release is pinned (`contract:`). */
  contract: string | null;
}

export interface DesiredConfig {
  /** Whether the commit's `app.yml` shaped this release. */
  source: "project" | "app.yml";
  location: HostingLocation;
  services: DesiredService[];
  routes: HostingRoute[];
  /** Problems in the document: each refuses the plan. */
  problems: string[];
}

/** A service id for a service only the document names (no row yet). */
export const documentServiceId = (name: string): string => `yml-${name}`;

/** `on:` to a placement, or why it names nothing usable (the store's rule). */
export type PlacementResolver = (on: string | null) => Promise<HostingPlacement | string>;

const SERVES_REQUESTS: readonly HostingServiceShape[] = ["request", "static", "always-on"];

function fromRow(row: HostingServiceRow): DesiredService {
  return {
    id: row.id,
    name: row.name,
    shape: row.shape,
    build: row.build,
    scaling: row.scaling,
    port: row.port,
    healthCheck: row.healthCheck ?? null,
    schedule: row.schedule,
    placement: row.placement,
    location: row.location ?? null,
    migrate: null,
    contract: null,
  };
}

function routeFromRow(row: HostingRouteRow): HostingRoute {
  return {
    id: row.id,
    environmentId: row.environmentId,
    host: row.host,
    path: row.path,
    methods: row.methods ?? null,
    targets: row.targets,
    fallback: row.fallback ?? null,
    order: row.order,
    requirements: row.requirements ?? null,
  };
}

/** `migrate:` or `contract:` from a service's spec, when the parser carries it. */
function commandOf(
  spec: HostingAppConfig["services"][string],
  key: "migrate" | "contract",
): string | null {
  const value = (spec as { migrate?: unknown; contract?: unknown })[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A default route when nothing routes: `/*` to the first service that serves requests. */
function defaultRoutes(environmentId: string, services: readonly DesiredService[]): HostingRoute[] {
  const first = services.find((s) => SERVES_REQUESTS.includes(s.shape));
  if (!first) return [];
  return [
    {
      id: `default-${first.id}`,
      environmentId,
      host: null,
      path: "/*",
      methods: null,
      targets: [{ serviceId: first.id, placement: first.placement, weight: 100 }],
      fallback: null,
      order: 0,
      requirements: null,
    },
  ];
}

export async function desiredConfig(input: {
  environmentId: string;
  environmentLocation: HostingLocation;
  services: readonly HostingServiceRow[];
  routes: readonly HostingRouteRow[];
  /** The commit's `app.yml`, or null when it has none. */
  appYml: string | null;
  resolvePlacement: PlacementResolver;
}): Promise<DesiredConfig> {
  const rowServices = input.services.map(fromRow);
  const rowRoutes = input.routes.map(routeFromRow);
  const fromRows = (problems: string[], source: DesiredConfig["source"]): DesiredConfig => ({
    source,
    location: input.environmentLocation,
    services: rowServices,
    routes: rowRoutes.length > 0 ? rowRoutes : defaultRoutes(input.environmentId, rowServices),
    problems,
  });
  if (input.appYml === null) return fromRows([], "project");

  const parsed = parseHostingAppConfig(input.appYml);
  const problems = parsed.problems.map((p) => `app.yml ${p.path}: ${p.message}`);
  const config = parsed.config;
  if (!config) return fromRows(problems, "app.yml");

  const location =
    config.location === null
      ? input.environmentLocation
      : locationFromId(config.location, config.jurisdiction);
  if (location === null) problems.push(`app.yml location: unknown location ${config.location}`);

  const byName = new Map(input.services.map((s) => [s.name, s]));
  let services: DesiredService[] = rowServices;
  if (Object.keys(config.services).length > 0) {
    services = [];
    for (const [name, spec] of Object.entries(config.services)) {
      const row = byName.get(name);
      const placement = await input.resolvePlacement(spec.on);
      if (typeof placement === "string") {
        problems.push(`app.yml services.${name}.on: ${placement}`);
        continue;
      }
      const serviceLocation =
        spec.location === null ? null : locationFromId(spec.location, config.jurisdiction);
      if (spec.location !== null && serviceLocation === null) {
        problems.push(`app.yml services.${name}.location: unknown location ${spec.location}`);
      }
      const shape = spec.shape ?? row?.shape ?? "request";
      services.push({
        id: row?.id ?? documentServiceId(name),
        name,
        shape,
        build: {
          path: spec.build ?? row?.build.path ?? ".",
          command: spec.command ?? row?.build.command ?? null,
          outputDir: spec.outputDir ?? row?.build.outputDir ?? null,
          dockerfile: spec.dockerfile ?? row?.build.dockerfile ?? null,
          start: spec.start ?? row?.build.start ?? null,
        },
        scaling: { ...(row?.scaling ?? defaultHostingScaling(shape)), ...(spec.scaling ?? {}) },
        port: spec.port ?? row?.port ?? null,
        healthCheck:
          spec.healthCheck !== null
            ? { path: spec.healthCheck, timeoutSeconds: row?.healthCheck?.timeoutSeconds ?? 60 }
            : (row?.healthCheck ?? null),
        schedule: spec.schedule ?? row?.schedule ?? null,
        placement: spec.on === null && row ? row.placement : placement,
        location: serviceLocation ?? row?.location ?? null,
        migrate: commandOf(spec, "migrate"),
        contract: commandOf(spec, "contract"),
      });
    }
  }

  let routes: HostingRoute[];
  if (config.routes.length > 0) {
    routes = [];
    const existing = new Map(rowRoutes.map((r) => [hostingRouteKey(r), r]));
    for (const [index, route] of config.routes.entries()) {
      const service = services.find((s) => s.name === route.service);
      if (!service) {
        problems.push(`app.yml routes[${index}].service: no service named ${route.service}`);
        continue;
      }
      const on = route.on === null ? service.placement : await input.resolvePlacement(route.on);
      const fallback =
        route.fallback === null ? null : await input.resolvePlacement(route.fallback);
      if (typeof on === "string") {
        problems.push(`app.yml routes[${index}].on: ${on}`);
        continue;
      }
      if (typeof fallback === "string") {
        problems.push(`app.yml routes[${index}].fallback: ${fallback}`);
        continue;
      }
      const shape = { host: route.host, path: route.path, methods: route.methods };
      const needs = route.websockets === true || route.streaming === true;
      routes.push({
        id: existing.get(hostingRouteKey(shape))?.id ?? `yml-route-${index}`,
        environmentId: input.environmentId,
        host: route.host,
        path: route.path,
        methods: route.methods,
        targets: [{ serviceId: service.id, placement: on, weight: route.weight ?? 100 }],
        fallback,
        order: index,
        requirements: needs
          ? {
              websockets: route.websockets === true,
              streaming: route.streaming === true,
              maxRequestBodyBytes: null,
              maxDurationSeconds: null,
            }
          : null,
      });
    }
  } else if (services === rowServices) {
    routes = rowRoutes;
  } else {
    // Rows' routes that still point at a deployed service.
    const ids = new Set(services.map((s) => s.id));
    routes = rowRoutes.filter((r) => r.targets.every((t) => ids.has(t.serviceId)));
  }
  if (routes.length === 0) routes = defaultRoutes(input.environmentId, services);

  return {
    source: "app.yml",
    location: location ?? input.environmentLocation,
    services,
    routes,
    problems,
  };
}
