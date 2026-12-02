/**
 * Hosting services: create with the shape's default scaling, update, delete.
 * Every change takes effect on the next deploy; a scaling policy change
 * needs no rebuild.
 */
import { and, count, eq } from "drizzle-orm";
import {
  HOSTING_SERVICE_SHAPES,
  defaultHostingScaling,
  validateHostingScaling,
  HOSTING_SLUG_MAX_LENGTH,
  type HostingBuildConfig,
  type HostingHealthCheck,
  type HostingLocation,
  type HostingPlacement,
  type HostingPlanLimits,
  type HostingScaling,
  type HostingService,
  type HostingServiceShape,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { hostingRoutes, hostingServices } from "../db/hosting-schema.js";
import type { HostingActor } from "./engine.js";
import { requireUsablePlacement } from "./store-placements.js";
import {
  badRequest,
  checkLocation,
  conflict,
  forbidden,
  hostingLimitsForOrganization,
  newHostingId,
  requireProject,
  requireService,
  toHostingService,
  type HostingServiceRow,
  type HostingTx,
} from "./store-shared.js";

export interface HostingServiceInput {
  name?: string;
  shape?: HostingServiceShape;
  build?: HostingBuildConfig;
  scaling?: HostingScaling;
  port?: number | null;
  healthCheck?: HostingHealthCheck | null;
  schedule?: string | null;
  placement?: HostingPlacement;
  location?: HostingLocation | null;
}

const CRON_FIELD = /^[0-9*,/\-A-Za-z?LW#]+$/;

/** A five-field cron expression, in shape (the deploy checks what it means). */
function checkSchedule(schedule: string | null): string | null {
  if (schedule === null) return null;
  const trimmed = schedule.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  const fields = trimmed.split(" ");
  if (fields.length !== 5 || !fields.every((f) => CRON_FIELD.test(f))) {
    throw badRequest("Schedule must be a five-field cron expression, like `0 3 * * *`");
  }
  return trimmed;
}

/** A directory in the repository: relative, without `..`. */
function checkRelativePath(path: string, what: string): string {
  const trimmed = path.trim().replace(/^\.\/+/, "") || ".";
  if (trimmed.startsWith("/") || trimmed.split("/").includes("..")) {
    throw badRequest(`${what} must be a path inside the repository`);
  }
  if (trimmed.length > 500) throw badRequest(`${what} is longer than 500 characters`);
  return trimmed;
}

function checkBuild(build: HostingBuildConfig): HostingBuildConfig {
  const text = (v: string | null | undefined, what: string, max = 2000) => {
    const t = v?.trim() ?? "";
    if (t.length > max) throw badRequest(`${what} is longer than ${max} characters`);
    return t ? t : null;
  };
  const outputDir = text(build.outputDir, "Output directory");
  const dockerfile = text(build.dockerfile, "Dockerfile");
  return {
    path: checkRelativePath(build.path, "Build path"),
    command: text(build.command, "Build command"),
    outputDir: outputDir === null ? null : checkRelativePath(outputDir, "Output directory"),
    dockerfile: dockerfile === null ? null : checkRelativePath(dockerfile, "Dockerfile"),
    start: text(build.start, "Start command"),
  };
}

function checkPort(port: number | null): number | null {
  if (port === null) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw badRequest("Port must be between 1 and 65535");
  }
  return port;
}

function checkHealthCheck(check: HostingHealthCheck | null): HostingHealthCheck | null {
  if (check === null) return null;
  if (!check.path.startsWith("/") || check.path.length > 500) {
    throw badRequest("The health check path must start with /");
  }
  if (!Number.isInteger(check.timeoutSeconds) || check.timeoutSeconds < 1) {
    throw badRequest("The health check timeout must be at least one second");
  }
  if (check.timeoutSeconds > 600) {
    throw badRequest("The health check timeout is at most 600 seconds");
  }
  return { path: check.path, timeoutSeconds: check.timeoutSeconds };
}

function checkScaling(scaling: HostingScaling, limits: HostingPlanLimits): HostingScaling {
  const problem = validateHostingScaling(scaling, limits);
  if (problem) {
    // Persistent compute is the plan's to grant; the rest is a bad value.
    throw scaling.policy === "persistent" && !limits.persistentAllowed
      ? forbidden(problem)
      : badRequest(problem);
  }
  return scaling;
}

function checkShape(shape: HostingServiceShape): HostingServiceShape {
  if (!(HOSTING_SERVICE_SHAPES as readonly string[]).includes(shape)) {
    throw badRequest(`Unknown shape: ${String(shape)}`);
  }
  return shape;
}

/** A service row's values from input over `base` (an existing row, or the shape's defaults). */
async function serviceValues(
  organizationId: string,
  input: HostingServiceInput,
  base: Pick<
    HostingServiceRow,
    "shape" | "build" | "scaling" | "port" | "healthCheck" | "schedule" | "placement" | "location"
  >,
  limits: HostingPlanLimits,
  tx: HostingTx,
) {
  const shape = input.shape !== undefined ? checkShape(input.shape) : base.shape;
  const schedule =
    input.schedule !== undefined ? checkSchedule(input.schedule) : (base.schedule ?? null);
  if (shape === "cron" && schedule === null) {
    throw badRequest("A cron service needs a schedule");
  }
  const placement = input.placement ?? base.placement;
  if (input.placement !== undefined) await requireUsablePlacement(organizationId, placement, tx);
  return {
    shape,
    build: input.build !== undefined ? checkBuild(input.build) : base.build,
    scaling: input.scaling !== undefined ? checkScaling(input.scaling, limits) : base.scaling,
    port: input.port !== undefined ? checkPort(input.port) : base.port,
    healthCheck:
      input.healthCheck !== undefined ? checkHealthCheck(input.healthCheck) : base.healthCheck,
    schedule,
    placement,
    location:
      input.location !== undefined
        ? input.location === null
          ? null
          : checkLocation(input.location)
        : (base.location ?? null),
  };
}

/** The slug's spelling (`validateHostingSlug`), without its reserved words. */
const SERVICE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A service name follows the slug's spelling but not its reserved words:
 * those keep project hostnames free for the platform, and a service is never
 * a hostname of its own, so `api` and `www` are fine service names.
 */
function checkServiceName(name: string | undefined): string {
  if (name === undefined) throw badRequest("Name is required");
  const trimmed = name.trim();
  if (!trimmed) throw badRequest("Name is required");
  if (trimmed.length > HOSTING_SLUG_MAX_LENGTH) {
    throw badRequest(`Name: use at most ${HOSTING_SLUG_MAX_LENGTH} characters`);
  }
  if (!SERVICE_NAME.test(trimmed)) {
    throw badRequest(
      "Name: use lowercase letters, digits and single dashes, starting and ending with a letter or digit",
    );
  }
  return trimmed;
}

/** Insert one service in `tx`, checking the plan's limits. Used by the API and `app.yml`. */
export async function insertService(
  tx: HostingTx,
  organizationId: string,
  projectId: string,
  input: HostingServiceInput,
  limits: HostingPlanLimits,
): Promise<HostingServiceRow> {
  const name = checkServiceName(input.name);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(hostingServices)
    .where(eq(hostingServices.projectId, projectId));
  if (Number(n) >= limits.maxServicesPerProject) {
    throw forbidden(`This plan allows ${limits.maxServicesPerProject} services per project`);
  }
  const shape = input.shape !== undefined ? checkShape(input.shape) : "request";
  const values = await serviceValues(
    organizationId,
    input,
    {
      shape,
      build: { path: "." },
      // A new service's default scaling must itself fit the plan; the shape's
      // default is chosen so it does (fluid on a free plan).
      scaling: defaultHostingScaling(shape),
      port: null,
      healthCheck: null,
      schedule: null,
      placement: { kind: "infrawrench" },
      location: null,
    },
    limits,
    tx,
  );
  if (input.scaling === undefined) checkScaling(values.scaling, limits);
  try {
    const [row] = await tx
      .insert(hostingServices)
      .values({ id: newHostingId(), projectId, organizationId, name, ...values })
      .returning();
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`A service named ${name} already exists`);
    throw err;
  }
}

/** Update one service in `tx`. */
export async function patchService(
  tx: HostingTx,
  organizationId: string,
  current: HostingServiceRow,
  input: HostingServiceInput,
  limits: HostingPlanLimits,
): Promise<HostingServiceRow> {
  const name = input.name !== undefined ? checkServiceName(input.name) : current.name;
  const values = await serviceValues(organizationId, input, current, limits, tx);
  try {
    const [row] = await tx
      .update(hostingServices)
      .set({ name, ...values, updatedAt: new Date() })
      .where(eq(hostingServices.id, current.id))
      .returning();
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`A service named ${name} already exists`);
    throw err;
  }
}

export async function createHostingService(
  actor: HostingActor,
  projectId: string,
  input: HostingServiceInput,
): Promise<HostingService> {
  await requireProject(actor.organizationId, projectId);
  const limits = await hostingLimitsForOrganization(actor.organizationId);
  const row = await db.transaction((tx) =>
    insertService(tx, actor.organizationId, projectId, input, limits),
  );
  return toHostingService(row);
}

export async function updateHostingService(
  actor: HostingActor,
  projectId: string,
  serviceId: string,
  input: HostingServiceInput,
): Promise<HostingService> {
  await requireProject(actor.organizationId, projectId);
  const current = await requireService(projectId, serviceId);
  const limits = await hostingLimitsForOrganization(actor.organizationId);
  const row = await db.transaction((tx) =>
    patchService(tx, actor.organizationId, current, input, limits),
  );
  return toHostingService(row);
}

/** The names of the environments whose routes point at a service; empty when none do. */
export async function environmentsRoutingTo(
  tx: HostingTx,
  projectId: string,
  serviceId: string,
): Promise<string[]> {
  const routes = await tx
    .select({ environmentId: hostingRoutes.environmentId, targets: hostingRoutes.targets })
    .from(hostingRoutes)
    .where(eq(hostingRoutes.projectId, projectId));
  return [
    ...new Set(
      routes
        .filter((r) => r.targets.some((t) => t.serviceId === serviceId))
        .map((r) => r.environmentId),
    ),
  ];
}

/** Remove a service; refused while a route of any environment points at it. */
export async function deleteHostingService(
  actor: HostingActor,
  projectId: string,
  serviceId: string,
): Promise<HostingService> {
  await requireProject(actor.organizationId, projectId);
  return db.transaction(async (tx) => {
    const current = await requireService(projectId, serviceId, tx);
    const routed = await environmentsRoutingTo(tx, projectId, serviceId);
    if (routed.length > 0) {
      throw conflict(
        `Routes still point at ${current.name}; change them before removing the service`,
      );
    }
    await tx
      .delete(hostingServices)
      .where(and(eq(hostingServices.id, serviceId), eq(hostingServices.projectId, projectId)));
    return toHostingService(current);
  });
}
