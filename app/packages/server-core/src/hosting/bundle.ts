/**
 * The router's bundle for an environment: the live release's route table
 * plus every retained one still in its window, the hostnames, the canary
 * weights and the pin cut-off. Built from one snapshot of the rows
 * (`BundleSnapshot`), so the flip, a rollback and the publish pass build it
 * the same way, and tests build it without a database.
 */
import { and, eq, inArray } from "drizzle-orm";
import {
  buildHostingRouterBundle,
  compileHostingRouteTable,
  hostingBackendKey,
  type HostingBackend,
  type HostingPlanIssue,
  type HostingRouteTable,
  type HostingRouterBundle,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { hostingDomains, hostingEnvironments, hostingReleases } from "../db/hosting-schema.js";
import type { EngineState } from "./state.js";
import { asModelService } from "./scope.js";
import {
  hostingLimitsForOrganization,
  type HostingEnvironmentRow,
  type HostingReleaseRow,
} from "./store-shared.js";

export type BundleEnvironment = Pick<
  HostingEnvironmentRow,
  | "id"
  | "projectId"
  | "organizationId"
  | "currentReleaseId"
  | "skewWindowHours"
  | "releaseWeights"
  | "pinsRevokedBefore"
  | "routerVersion"
  | "publishedRouterVersion"
>;

export type BundleRelease = Pick<
  HostingReleaseRow,
  "id" | "number" | "status" | "routeTable" | "retainedUntil"
>;

/** Everything a bundle is built from, read at one moment. */
export interface BundleSnapshot {
  environment: BundleEnvironment;
  hosts: string[];
  workerLimits: { cpuMs: number; subrequests: number };
  /** The environment's live and retained releases. */
  releases: BundleRelease[];
}

/** Read the snapshot of an environment; null when it is gone. */
export async function bundleSnapshot(environmentId: string): Promise<BundleSnapshot | null> {
  const [environment] = await db
    .select()
    .from(hostingEnvironments)
    .where(eq(hostingEnvironments.id, environmentId))
    .limit(1);
  if (!environment) return null;
  const domains = await db
    .select({ hostname: hostingDomains.hostname })
    .from(hostingDomains)
    .where(
      and(eq(hostingDomains.environmentId, environmentId), eq(hostingDomains.status, "active")),
    );
  const releases = await db
    .select({
      id: hostingReleases.id,
      number: hostingReleases.number,
      status: hostingReleases.status,
      routeTable: hostingReleases.routeTable,
      retainedUntil: hostingReleases.retainedUntil,
    })
    .from(hostingReleases)
    .where(
      and(
        eq(hostingReleases.environmentId, environmentId),
        inArray(hostingReleases.status, ["live", "retained"]),
      ),
    );
  const limits = await hostingLimitsForOrganization(environment.organizationId);
  return {
    environment,
    hosts: [environment.hostname, ...domains.map((d) => d.hostname)],
    workerLimits: { cpuMs: limits.workerCpuMs, subrequests: limits.workerSubrequests },
    releases,
  };
}

/**
 * The bundle with `current` live. Retained tables come from the snapshot's
 * retained releases (and, when `previousRetainedUntil` is given, the release
 * that was live until now, kept that long). A window at or before `now`
 * (revoked pins) leaves a release out.
 */
export function bundleFor(
  snapshot: BundleSnapshot,
  input: {
    current: HostingRouteTable;
    /** The window of the release that stops being live, when one does. */
    previousRetainedUntil?: number | null;
    /** Canary weights to publish; the snapshot's when omitted. */
    releaseWeights?: Readonly<Record<string, number>>;
    pinsRevokedBefore?: number | null;
    now: number;
  },
): HostingRouterBundle {
  const env = snapshot.environment;
  const pinsRevokedBefore =
    input.pinsRevokedBefore !== undefined
      ? input.pinsRevokedBefore
      : env.pinsRevokedBefore
        ? env.pinsRevokedBefore.getTime()
        : null;
  const retained: { table: HostingRouteTable; retainedUntil: number }[] = [];
  for (const release of snapshot.releases) {
    if (!release.routeTable || release.id === input.current.releaseId) continue;
    if (release.status === "live") {
      if (input.previousRetainedUntil != null) {
        retained.push({ table: release.routeTable, retainedUntil: input.previousRetainedUntil });
      }
      continue;
    }
    if (release.status === "retained" && release.retainedUntil) {
      retained.push({ table: release.routeTable, retainedUntil: release.retainedUntil.getTime() });
    }
  }
  return buildHostingRouterBundle({
    environmentId: env.id,
    projectId: env.projectId,
    organizationId: env.organizationId,
    workerLimits: snapshot.workerLimits,
    hosts: snapshot.hosts,
    current: input.current,
    retained,
    releaseWeights: input.releaseWeights ?? env.releaseWeights,
    skewWindowSeconds: env.skewWindowHours * 3600,
    pinsRevokedBefore,
    now: input.now,
  });
}

/** The bundle of the environment as it stands (the publish pass); null with nothing live. */
export function currentBundle(snapshot: BundleSnapshot, now: number): HostingRouterBundle | null {
  const live = snapshot.releases.find(
    (r) => r.id === snapshot.environment.currentReleaseId && r.routeTable,
  );
  if (!live?.routeTable) return null;
  return bundleFor(snapshot, { current: live.routeTable, now });
}

/** The most restrictive of several limits; null when none is known. */
export function intersectTargetLimits(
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
 * The release's route table over its real backends. A route's limits are
 * those of the backends it reaches (one placement of ours carries several
 * runtimes, so the limits go by service and placement, not placement alone).
 */
export function releaseRouteTable(input: {
  projectId: string;
  environmentId: string;
  releaseId: string;
  engine: EngineState;
  backends: Readonly<Record<string, HostingBackend>>;
  at: Date;
}): { table: HostingRouteTable; issues: HostingPlanIssue[] } {
  const services = input.engine.desired.services.map((s) =>
    asModelService(input.projectId, s, input.at),
  );
  const compiled = compileHostingRouteTable({
    environmentId: input.environmentId,
    releaseId: input.releaseId,
    routes: input.engine.desired.routes,
    services,
    backends: input.backends,
    limits: {},
  });
  const idByName = new Map(services.map((s) => [s.name, s.id]));
  const limitOf = (serviceName: string, placementKey: string) => {
    const id = idByName.get(serviceName);
    return id ? input.engine.limits[hostingBackendKey(id, placementKey)] : undefined;
  };
  return {
    table: {
      ...compiled.table,
      routes: compiled.table.routes.map((route) => ({
        ...route,
        limits: intersectTargetLimits(
          route.targets.map((t) => limitOf(t.serviceName, t.placementKey)),
        ),
      })),
    },
    issues: compiled.issues,
  };
}
