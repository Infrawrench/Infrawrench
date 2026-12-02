/**
 * Hosting routes: an environment's whole route table, replaced at once and
 * validated before it is stored, against each placement's declared limits
 * (ours: `HOSTING_RUNTIME_LIMITS`; a connected account's: its plugin's
 * `deployTarget`). Routes are served from the next deploy.
 */
import { asc, eq } from "drizzle-orm";
import {
  validateHostingRoutes,
  type HostingPlacement,
  type HostingPlanIssue,
  type HostingRoute,
  type HostingRouteTarget,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { hostingDomains, hostingRoutes, hostingServices } from "../db/hosting-schema.js";
import type { HostingActor } from "./engine.js";
import { checkPlacements } from "./store-placements.js";
import {
  badRequest,
  newHostingId,
  requireEnvironment,
  requireProject,
  toHostingRoute,
  toHostingService,
  type HostingEnvironmentRow,
  type HostingTx,
} from "./store-shared.js";

/** More than any app needs; past it a table is a mistake or an abuse. */
export const MAX_HOSTING_ROUTES = 200;
const MAX_TARGETS = 10;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export interface HostingRouteInput {
  host?: string | null;
  path: string;
  methods?: readonly string[] | null;
  targets: readonly HostingRouteTarget[];
  fallback?: HostingPlacement | null;
  requirements?: HostingTargetLimits | null;
}

/**
 * Every problem with a candidate table, as sentences: the shape checks made
 * here (hosts the environment serves, methods, sizes) and client-core's
 * `validateHostingRoutes` refusals. Warnings and notes do not refuse.
 */
export async function routeTableProblems(
  tx: HostingTx,
  organizationId: string,
  environment: HostingEnvironmentRow,
  routes: readonly HostingRoute[],
): Promise<{ problems: string[]; issues: HostingPlanIssue[] }> {
  const problems: string[] = [];
  if (routes.length > MAX_HOSTING_ROUTES) {
    problems.push(`An environment has at most ${MAX_HOSTING_ROUTES} routes`);
  }
  const hosts = new Set(
    (
      await tx
        .select({ hostname: hostingDomains.hostname })
        .from(hostingDomains)
        .where(eq(hostingDomains.environmentId, environment.id))
    ).map((d) => d.hostname),
  );
  for (const route of routes) {
    const where = route.path;
    if (route.host !== null && !hosts.has(route.host)) {
      problems.push(`${where}: ${route.host} is not a domain of this environment`);
    }
    for (const method of route.methods ?? []) {
      if (!METHODS.has(method)) problems.push(`${where}: unknown method ${method}`);
    }
    if (route.targets.length === 0) problems.push(`${where}: a route needs a target`);
    if (route.targets.length > MAX_TARGETS) {
      problems.push(`${where}: a route has at most ${MAX_TARGETS} targets`);
    }
    for (const target of route.targets) {
      if (!Number.isInteger(target.weight) || target.weight < 0 || target.weight > 100) {
        problems.push(`${where}: weights are whole numbers from 0 to 100`);
      }
    }
  }

  const placements = routes.flatMap((r) => [
    ...r.targets.map((t) => t.placement),
    ...(r.fallback ? [r.fallback] : []),
  ]);
  const checked = await checkPlacements(organizationId, placements, tx);
  problems.push(...checked.problems);

  const services = (
    await tx
      .select()
      .from(hostingServices)
      .where(eq(hostingServices.projectId, environment.projectId))
  ).map(toHostingService);
  const issues = validateHostingRoutes({ routes, services, limits: checked.limits });
  problems.push(
    ...issues.filter((i) => i.severity === "refusal").map((i) => `${i.subject}: ${i.message}`),
  );
  return { problems, issues };
}

/** The candidate table as stored routes, with fresh ids, in the given order. */
export function routesFromInput(
  environmentId: string,
  input: readonly HostingRouteInput[],
): HostingRoute[] {
  return input.map((route, order) => ({
    id: newHostingId(),
    environmentId,
    host: route.host?.trim().toLowerCase().replace(/\.$/, "") || null,
    path: route.path.trim(),
    methods:
      route.methods && route.methods.length > 0
        ? [...new Set(route.methods.map((m) => m.trim().toUpperCase()))]
        : null,
    targets: route.targets.map((t) => ({
      serviceId: t.serviceId,
      placement: t.placement,
      weight: t.weight,
    })),
    fallback: route.fallback ?? null,
    order,
    requirements: route.requirements ?? null,
  }));
}

/** Replace an environment's routes in `tx` (already validated). */
export async function writeRoutes(
  tx: HostingTx,
  organizationId: string,
  environment: HostingEnvironmentRow,
  routes: readonly HostingRoute[],
): Promise<void> {
  await tx.delete(hostingRoutes).where(eq(hostingRoutes.environmentId, environment.id));
  if (routes.length === 0) return;
  await tx.insert(hostingRoutes).values(
    routes.map((r) => ({
      id: r.id,
      environmentId: environment.id,
      projectId: environment.projectId,
      organizationId,
      host: r.host,
      path: r.path,
      methods: r.methods ? [...r.methods] : null,
      targets: [...r.targets],
      fallback: r.fallback,
      requirements: r.requirements,
      order: r.order,
    })),
  );
}

/**
 * Replace the environment's route table. A refusal is a 400 naming every
 * problem at once, so a form can show them all.
 */
export async function replaceHostingRoutes(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  input: readonly HostingRouteInput[],
): Promise<HostingRoute[]> {
  await requireProject(actor.organizationId, projectId);
  return db.transaction(async (tx) => {
    const environment = await requireEnvironment(projectId, environmentId, tx);
    const routes = routesFromInput(environmentId, input);
    const { problems } = await routeTableProblems(tx, actor.organizationId, environment, routes);
    if (problems.length > 0) throw badRequest(problems.join("; "));
    await writeRoutes(tx, actor.organizationId, environment, routes);
    const rows = await tx
      .select()
      .from(hostingRoutes)
      .where(eq(hostingRoutes.environmentId, environmentId))
      .orderBy(asc(hostingRoutes.order));
    return rows.map(toHostingRoute);
  });
}
