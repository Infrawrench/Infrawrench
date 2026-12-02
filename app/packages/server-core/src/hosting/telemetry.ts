/**
 * What the router, the tail Worker and the VM fleet report, and the reads
 * over it: logs, metrics, per-route costs and the month's usage.
 *
 * Only rows and SQL (no plugin, no provider), so it runs wherever the API
 * does. Ingest is idempotent where it can be: usage minutes are summed into
 * one row per environment, route, placement and minute (a router instance
 * reports its own counts, so the sum over instances is the total); log
 * lines carry time-sortable ids. Logs are kept 7 days and usage minutes 90
 * (`runTelemetryPrunePass`).
 */
import { and, asc, desc, eq, gt, gte, ilike, inArray, lt, or, sql } from "drizzle-orm";
import {
  HOSTING_METER_PRICES,
  HOSTING_USAGE_METERS,
  priceHostingUsage,
  type HostingLogLine,
  type HostingRouteCost,
  type HostingUsageMeter,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import {
  hostingDatabaseUsage,
  hostingEnvironments,
  hostingInstanceUsage,
  hostingLogLines,
  hostingReleases,
  hostingRoutes,
  hostingUsageMinutes,
} from "../db/hosting-schema.js";
import { planAccess } from "../entitlements.js";
import type { HostingLogQuery, HostingMetricsResult, HostingUsageResult } from "./engine.js";
import { projectServices } from "./scope.js";
import {
  badRequest,
  hostingLimitsForOrganization,
  requireEnvironment,
  requireProject,
} from "./store-shared.js";

export const LOG_RETENTION_MS = 7 * 86_400_000;
export const USAGE_RETENTION_MS = 90 * 86_400_000;
const MAX_MESSAGE = 8_192;

// ---------------------------------------------------------------------------
// Ingest
// ---------------------------------------------------------------------------

export type HostingBatch = Parameters<typeof import("./engine.js").ingestHostingBatch>[0];

/** The start of the minute `at` falls in; null when it does not parse. */
export function minuteOf(at: string): Date | null {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  return new Date(Math.floor(t / 60_000) * 60_000);
}

/** A log line id that sorts by time: 13 digits of epoch ms, then randomness. */
export function logLineId(
  at: Date,
  random: () => string = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16),
): string {
  return `${String(at.getTime()).padStart(13, "0")}-${random()}`;
}

const finite = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/**
 * A usage record's bytes to the internet: what the router answered with plus
 * what the site's Workers fetched through the outbound Worker (`outboundBytes`,
 * absent from a router that predates it). Both are the `egress-bytes` meter.
 */
const egressOf = (u: { egressBytes: number; outboundBytes?: number | undefined }) =>
  finite(u.egressBytes) + finite(u.outboundBytes ?? 0);

/** Usage rows merged by their key, so one insert never names a row twice (Postgres refuses that). */
export function mergeUsage(
  usage: NonNullable<HostingBatch["usage"]>,
  organizationOf: ReadonlyMap<string, string>,
): (typeof hostingUsageMinutes.$inferInsert)[] {
  const rows = new Map<string, typeof hostingUsageMinutes.$inferInsert>();
  for (const u of usage) {
    const organizationId = organizationOf.get(u.environmentId);
    const minute = minuteOf(u.minute);
    if (!organizationId || !minute) continue;
    const routeId = u.routeId ?? "";
    const key = `${u.environmentId}\u0000${routeId}\u0000${u.placementKey}\u0000${minute.getTime()}`;
    const prior = rows.get(key);
    if (!prior) {
      rows.set(key, {
        organizationId,
        environmentId: u.environmentId,
        releaseId: u.releaseId,
        routeId,
        placementKey: u.placementKey,
        minute,
        requests: finite(u.requests),
        errors: finite(u.errors),
        durationMsTotal: finite(u.durationMsTotal),
        p50Ms: u.p50Ms,
        p95Ms: u.p95Ms,
        cpuMs: finite(u.cpuMs),
        egressBytes: egressOf(u),
      });
      continue;
    }
    const max = (a: number | null | undefined, b: number | null) =>
      a == null ? b : b == null ? a : Math.max(a, b);
    prior.requests = (prior.requests ?? 0) + finite(u.requests);
    prior.errors = (prior.errors ?? 0) + finite(u.errors);
    prior.durationMsTotal = (prior.durationMsTotal ?? 0) + finite(u.durationMsTotal);
    prior.cpuMs = (prior.cpuMs ?? 0) + finite(u.cpuMs);
    prior.egressBytes = (prior.egressBytes ?? 0) + egressOf(u);
    prior.p50Ms = max(prior.p50Ms, u.p50Ms);
    prior.p95Ms = max(prior.p95Ms, u.p95Ms);
    if (u.releaseId) prior.releaseId = u.releaseId;
  }
  return [...rows.values()];
}

export async function ingestHostingBatch(batch: HostingBatch): Promise<void> {
  const environmentIds = [
    ...new Set([
      ...(batch.usage ?? []).map((u) => u.environmentId),
      ...(batch.logs ?? []).map((l) => l.environmentId),
      ...(batch.instances ?? []).map((i) => i.environmentId),
    ]),
  ];
  if (environmentIds.length === 0) return;
  const envs = await db
    .select({ id: hostingEnvironments.id, organizationId: hostingEnvironments.organizationId })
    .from(hostingEnvironments)
    .where(inArray(hostingEnvironments.id, environmentIds));
  // Rows for environments we do not know are dropped: a deleted one, or a forged id.
  const organizationOf = new Map(envs.map((e) => [e.id, e.organizationId]));

  const usage = mergeUsage(batch.usage ?? [], organizationOf);
  if (usage.length > 0) {
    // Percentiles cannot be summed; across router instances the larger is kept.
    await db
      .insert(hostingUsageMinutes)
      .values(usage)
      .onConflictDoUpdate({
        target: [
          hostingUsageMinutes.environmentId,
          hostingUsageMinutes.routeId,
          hostingUsageMinutes.placementKey,
          hostingUsageMinutes.minute,
        ],
        set: {
          requests: sql`${hostingUsageMinutes.requests} + excluded.requests`,
          errors: sql`${hostingUsageMinutes.errors} + excluded.errors`,
          durationMsTotal: sql`${hostingUsageMinutes.durationMsTotal} + excluded.duration_ms_total`,
          cpuMs: sql`${hostingUsageMinutes.cpuMs} + excluded.cpu_ms`,
          egressBytes: sql`${hostingUsageMinutes.egressBytes} + excluded.egress_bytes`,
          p50Ms: sql`greatest(${hostingUsageMinutes.p50Ms}, excluded.p50_ms)`,
          p95Ms: sql`greatest(${hostingUsageMinutes.p95Ms}, excluded.p95_ms)`,
          releaseId: sql`coalesce(excluded.release_id, ${hostingUsageMinutes.releaseId})`,
        },
      });
  }

  const logs = (batch.logs ?? []).flatMap(({ environmentId, line }) => {
    const organizationId = organizationOf.get(environmentId);
    const at = new Date(line.at);
    if (!organizationId || !Number.isFinite(at.getTime())) return [];
    return [
      {
        id: logLineId(at),
        organizationId,
        environmentId,
        releaseId: line.releaseId,
        serviceName: line.serviceName,
        placementKey: line.placementKey,
        level: line.level,
        source: line.source,
        message: line.message.slice(0, MAX_MESSAGE),
        request: line.request ?? null,
        at,
      },
    ];
  });
  if (logs.length > 0) await db.insert(hostingLogLines).values(logs).onConflictDoNothing();

  const instances = (batch.instances ?? []).flatMap((i) => {
    const organizationId = organizationOf.get(i.environmentId);
    const at = new Date(i.at);
    if (!organizationId || !Number.isFinite(at.getTime())) return [];
    return [
      {
        id: crypto.randomUUID(),
        organizationId,
        environmentId: i.environmentId,
        releaseId: i.releaseId,
        serviceId: i.serviceId,
        site: i.site,
        at,
        instances: Math.max(0, Math.round(i.instances)),
        cpuMs: finite(i.cpuMs),
        memoryGbSeconds: finite(i.memoryGbSeconds),
      },
    ];
  });
  if (instances.length > 0) await db.insert(hostingInstanceUsage).values(instances);
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

/** `<epoch ms>:<id>`, the position after one line. */
export function logCursor(line: { at: Date; id: string }): string {
  return `${line.at.getTime()}:${line.id}`;
}

export function parseLogCursor(cursor: string): { at: Date; id: string } | null {
  const i = cursor.indexOf(":");
  if (i <= 0) return null;
  const ms = Number(cursor.slice(0, i));
  const id = cursor.slice(i + 1);
  if (!Number.isFinite(ms) || !id) return null;
  return { at: new Date(ms), id };
}

/**
 * Lines oldest first. Without `after`, the newest `limit`; with it, the
 * lines after that cursor. The cursor returned continues from the last line
 * (or stays where it was when there is nothing new), so a client polls with it.
 */
export async function readHostingLogs(
  organizationId: string,
  projectId: string,
  environmentId: string,
  query: HostingLogQuery,
): Promise<{ lines: HostingLogLine[]; cursor: string | null }> {
  const project = await requireProject(organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? 200)), 1000);
  const conditions = [eq(hostingLogLines.environmentId, environment.id)];
  if (query.releaseId) conditions.push(eq(hostingLogLines.releaseId, query.releaseId));
  if (query.source) conditions.push(eq(hostingLogLines.source, query.source));
  if (query.level) conditions.push(eq(hostingLogLines.level, query.level));
  if (query.q)
    conditions.push(
      ilike(hostingLogLines.message, `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`),
    );
  if (query.serviceId) {
    const service = (await projectServices(project.id)).find((s) => s.id === query.serviceId);
    if (!service) return { lines: [], cursor: query.after ?? null };
    conditions.push(eq(hostingLogLines.serviceName, service.name));
  }
  let rows: (typeof hostingLogLines.$inferSelect)[];
  if (query.after) {
    const after = parseLogCursor(query.after);
    if (!after) throw badRequest("The log cursor is not one this server gave.");
    conditions.push(
      or(
        gt(hostingLogLines.at, after.at),
        and(eq(hostingLogLines.at, after.at), gt(hostingLogLines.id, after.id)),
      )!,
    );
    rows = await db
      .select()
      .from(hostingLogLines)
      .where(and(...conditions))
      .orderBy(asc(hostingLogLines.at), asc(hostingLogLines.id))
      .limit(limit);
  } else {
    rows = (
      await db
        .select()
        .from(hostingLogLines)
        .where(and(...conditions))
        .orderBy(desc(hostingLogLines.at), desc(hostingLogLines.id))
        .limit(limit)
    ).reverse();
  }
  const last = rows[rows.length - 1];
  return {
    lines: rows.map((r) => ({
      at: r.at.toISOString(),
      releaseId: r.releaseId,
      serviceName: r.serviceName,
      placementKey: r.placementKey,
      level: r.level,
      source: r.source,
      message: r.message,
      request: r.request,
    })),
    cursor: last ? logCursor(last) : (query.after ?? null),
  };
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export const METRIC_WINDOWS: Record<
  HostingMetricsResult["window"],
  { ms: number; bucketSeconds: number }
> = {
  "1h": { ms: 3_600_000, bucketSeconds: 60 },
  "24h": { ms: 86_400_000, bucketSeconds: 900 },
  "7d": { ms: 7 * 86_400_000, bucketSeconds: 3_600 },
  "30d": { ms: 30 * 86_400_000, bucketSeconds: 6 * 3_600 },
};

type Point = { at: string; value: number };

/**
 * Per service: the router's figures go to the services each route reaches
 * (split by the route's weights in the live table), the fleet's to the
 * service it reports.
 */
export async function readHostingMetrics(
  organizationId: string,
  projectId: string,
  environmentId: string,
  window: HostingMetricsResult["window"],
  now = new Date(),
): Promise<HostingMetricsResult> {
  const project = await requireProject(organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  const spec = METRIC_WINDOWS[window];
  if (!spec) throw badRequest("Unknown window.");
  const since = new Date(now.getTime() - spec.ms);
  const bucket = sql.raw(`'${spec.bucketSeconds} seconds'::interval`);

  const usage = await db
    .select({
      at: sql<string>`to_char(date_bin(${bucket}, ${hostingUsageMinutes.minute}, timestamp '2000-01-01'), 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"')`,
      routeId: hostingUsageMinutes.routeId,
      requests: sql<number>`sum(${hostingUsageMinutes.requests})::float8`,
      errors: sql<number>`sum(${hostingUsageMinutes.errors})::float8`,
      p95: sql<number | null>`max(${hostingUsageMinutes.p95Ms})`,
      cpuMs: sql<number>`sum(${hostingUsageMinutes.cpuMs})::float8`,
    })
    .from(hostingUsageMinutes)
    .where(
      and(
        eq(hostingUsageMinutes.environmentId, environment.id),
        gte(hostingUsageMinutes.minute, since),
      ),
    )
    .groupBy(sql`1`, hostingUsageMinutes.routeId);
  const fleetRows = await db
    .select({
      at: sql<string>`to_char(date_bin(${bucket}, ${hostingInstanceUsage.at}, timestamp '2000-01-01'), 'YYYY-MM-DD"T"HH24:MI:SS.000"Z"')`,
      serviceId: hostingInstanceUsage.serviceId,
      cpuMs: sql<number>`sum(${hostingInstanceUsage.cpuMs})::float8`,
      memoryGbSeconds: sql<number>`sum(${hostingInstanceUsage.memoryGbSeconds})::float8`,
      instances: sql<number>`avg(${hostingInstanceUsage.instances})::float8`,
    })
    .from(hostingInstanceUsage)
    .where(
      and(
        eq(hostingInstanceUsage.environmentId, environment.id),
        gte(hostingInstanceUsage.at, since),
      ),
    )
    .groupBy(sql`1`, hostingInstanceUsage.serviceId);

  // Route id to the share each service gets, from the live table.
  const services = await projectServices(project.id);
  const idByName = new Map(services.map((s) => [s.name, s.id]));
  const shares = new Map<string, { serviceId: string; share: number }[]>();
  if (environment.currentReleaseId) {
    const [live] = await db
      .select({ routeTable: hostingReleases.routeTable })
      .from(hostingReleases)
      .where(eq(hostingReleases.id, environment.currentReleaseId))
      .limit(1);
    for (const route of live?.routeTable?.routes ?? []) {
      const total = route.targets.reduce((a, t) => a + t.weight, 0) || 1;
      shares.set(
        route.id,
        route.targets.flatMap((t) => {
          const id = idByName.get(t.serviceName);
          return id ? [{ serviceId: id, share: t.weight / total }] : [];
        }),
      );
    }
  }

  const series = new Map<
    string,
    Record<
      "requests" | "errors" | "p95Ms" | "cpuMs" | "memoryMb" | "instances",
      Map<string, number>
    >
  >();
  const of = (serviceId: string) => {
    let s = series.get(serviceId);
    if (!s) {
      s = {
        requests: new Map(),
        errors: new Map(),
        p95Ms: new Map(),
        cpuMs: new Map(),
        memoryMb: new Map(),
        instances: new Map(),
      };
      series.set(serviceId, s);
    }
    return s;
  };
  const add = (m: Map<string, number>, at: string, v: number) => m.set(at, (m.get(at) ?? 0) + v);
  for (const row of usage) {
    const at = String(row.at);
    for (const { serviceId, share } of shares.get(row.routeId) ?? []) {
      const s = of(serviceId);
      add(s.requests, at, Number(row.requests) * share);
      add(s.errors, at, Number(row.errors) * share);
      add(s.cpuMs, at, Number(row.cpuMs) * share);
      if (row.p95 !== null) s.p95Ms.set(at, Math.max(s.p95Ms.get(at) ?? 0, Number(row.p95)));
    }
  }
  for (const row of fleetRows) {
    const at = String(row.at);
    const s = of(row.serviceId);
    add(s.cpuMs, at, Number(row.cpuMs));
    add(s.memoryMb, at, (Number(row.memoryGbSeconds) / spec.bucketSeconds) * 1024);
    add(s.instances, at, Number(row.instances));
  }
  const points = (m: Map<string, number>): Point[] =>
    [...m.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([at, value]) => ({ at, value: Math.round(value * 1000) / 1000 }));
  return {
    window,
    services: services.map((s) => {
      const data = series.get(s.id);
      return {
        serviceId: s.id,
        name: s.name,
        requests: data ? points(data.requests) : [],
        errors: data ? points(data.errors) : [],
        p95Ms: data ? points(data.p95Ms) : [],
        cpuMs: data ? points(data.cpuMs) : [],
        memoryMb: data ? points(data.memoryMb) : [],
        instances: data ? points(data.instances) : [],
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Route costs
// ---------------------------------------------------------------------------

/** What `requests`, `cpuMs` and `egressBytes` cost on our meters, in USD, with no allowance. */
export function oursCost(figures: {
  requests: number;
  cpuMs: number;
  egressBytes: number;
}): number {
  const price = (meter: HostingUsageMeter) =>
    HOSTING_METER_PRICES.find((p) => p.meter === meter)?.pricePerUnit ?? 0;
  const usd =
    figures.requests * price("requests") +
    figures.cpuMs * price("cpu-ms") +
    figures.egressBytes * price("egress-bytes");
  return Math.round(usd * 100) / 100;
}

/**
 * The last 30 days per route and placement, as a month. Ours is priced on
 * our meters; a connected account's placement is null: no plugin's cost
 * data is joined to a hosted route yet.
 */
export async function readRouteCosts(
  organizationId: string,
  projectId: string,
  environmentId: string,
  now = new Date(),
): Promise<{ currency: string; routes: HostingRouteCost[] }> {
  const project = await requireProject(organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const rows = await db
    .select({
      routeId: hostingUsageMinutes.routeId,
      placementKey: hostingUsageMinutes.placementKey,
      requests: sql<number>`sum(${hostingUsageMinutes.requests})::float8`,
      cpuMs: sql<number>`sum(${hostingUsageMinutes.cpuMs})::float8`,
      egressBytes: sql<number>`sum(${hostingUsageMinutes.egressBytes})::float8`,
      p50: sql<number | null>`avg(${hostingUsageMinutes.p50Ms})::float8`,
      p95: sql<number | null>`max(${hostingUsageMinutes.p95Ms})::float8`,
    })
    .from(hostingUsageMinutes)
    .where(
      and(
        eq(hostingUsageMinutes.environmentId, environment.id),
        gte(hostingUsageMinutes.minute, since),
      ),
    )
    .groupBy(hostingUsageMinutes.routeId, hostingUsageMinutes.placementKey);
  const routes = await db
    .select({ id: hostingRoutes.id })
    .from(hostingRoutes)
    .where(eq(hostingRoutes.environmentId, environment.id));
  const known = new Set(routes.map((r) => r.id));
  const placements = [...new Set(rows.map((r) => r.placementKey))];
  return {
    currency: "USD",
    routes: rows
      .filter((r) => known.has(r.routeId))
      .map((r) => {
        const figures = {
          requests: Number(r.requests),
          cpuMs: Number(r.cpuMs),
          egressBytes: Number(r.egressBytes),
        };
        const costOn = (placementKey: string) =>
          placementKey === "infrawrench" ? oursCost(figures) : null;
        return {
          routeId: r.routeId,
          placementKey: r.placementKey,
          requests: figures.requests,
          p50Ms: r.p50 === null ? null : Math.round(Number(r.p50)),
          p95Ms: r.p95 === null ? null : Math.round(Number(r.p95)),
          monthlyCost: costOn(r.placementKey),
          alternatives: [...new Set(["infrawrench", ...placements])]
            .filter((p) => p !== r.placementKey)
            .map((placementKey) => ({ placementKey, monthlyCost: costOn(placementKey) })),
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

/** `[start, end)` of a UTC month `YYYY-MM`; the current month when null. */
export function monthRange(
  month: string | null,
  now = new Date(),
): { month: string; start: Date; end: Date } {
  const m = month ?? `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const match = /^(\d{4})-(\d{2})$/.exec(m);
  if (!match) throw badRequest("The month is YYYY-MM.");
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  if (index < 0 || index > 11) throw badRequest("The month is YYYY-MM.");
  return {
    month: m,
    start: new Date(Date.UTC(year, index, 1)),
    end: new Date(Date.UTC(year, index + 1, 1)),
  };
}

/** One organization's quantity of every meter over `[start, end)`. */
export async function meterQuantities(
  organizationId: string,
  start: Date,
  end: Date,
): Promise<Record<HostingUsageMeter, number>> {
  const [router] = await db
    .select({
      requests: sql<number>`coalesce(sum(${hostingUsageMinutes.requests}), 0)::float8`,
      cpuMs: sql<number>`coalesce(sum(${hostingUsageMinutes.cpuMs}), 0)::float8`,
      egressBytes: sql<number>`coalesce(sum(${hostingUsageMinutes.egressBytes}), 0)::float8`,
    })
    .from(hostingUsageMinutes)
    .where(
      and(
        eq(hostingUsageMinutes.organizationId, organizationId),
        gte(hostingUsageMinutes.minute, start),
        lt(hostingUsageMinutes.minute, end),
      ),
    );
  const [fleetUsage] = await db
    .select({
      cpuMs: sql<number>`coalesce(sum(${hostingInstanceUsage.cpuMs}), 0)::float8`,
      memoryGbSeconds: sql<number>`coalesce(sum(${hostingInstanceUsage.memoryGbSeconds}), 0)::float8`,
    })
    .from(hostingInstanceUsage)
    .where(
      and(
        eq(hostingInstanceUsage.organizationId, organizationId),
        gte(hostingInstanceUsage.at, start),
        lt(hostingInstanceUsage.at, end),
      ),
    );
  // Release-hours: each retained release's window, clipped to the range.
  const [retained] = await db
    .select({
      hours: sql<number>`coalesce(sum(extract(epoch from (least(${hostingReleases.retainedUntil}, (${end.toISOString()}::timestamptz at time zone 'UTC')) - greatest(${hostingReleases.liveEndedAt}, (${start.toISOString()}::timestamptz at time zone 'UTC')))) / 3600), 0)::float8`,
    })
    .from(hostingReleases)
    .where(
      and(
        eq(hostingReleases.organizationId, organizationId),
        sql`${hostingReleases.liveEndedAt} is not null`,
        sql`${hostingReleases.retainedUntil} is not null`,
        lt(hostingReleases.liveEndedAt, end),
        gt(hostingReleases.retainedUntil, start),
      ),
    );
  const [storage] = await db
    .select({ gbHours: sql<number>`coalesce(sum(${hostingDatabaseUsage.storageGb}), 0)::float8` })
    .from(hostingDatabaseUsage)
    .where(
      and(
        eq(hostingDatabaseUsage.organizationId, organizationId),
        gte(hostingDatabaseUsage.hour, start),
        lt(hostingDatabaseUsage.hour, end),
      ),
    );
  return {
    requests: Number(router?.requests ?? 0),
    "cpu-ms": Number(router?.cpuMs ?? 0) + Number(fleetUsage?.cpuMs ?? 0),
    "memory-gb-seconds": Number(fleetUsage?.memoryGbSeconds ?? 0),
    "egress-bytes": Number(router?.egressBytes ?? 0),
    "retained-releases": Math.max(0, Number(retained?.hours ?? 0)),
    "database-storage-gb-hours": Number(storage?.gbHours ?? 0),
  };
}

export async function readHostingUsage(
  organizationId: string,
  month: string | null,
  now = new Date(),
): Promise<HostingUsageResult> {
  const range = monthRange(month, now);
  const [quantities, access, limits] = await Promise.all([
    meterQuantities(organizationId, range.start, range.end),
    planAccess(organizationId),
    hostingLimitsForOrganization(organizationId),
  ]);
  const plan = access.paid ? "paid" : "free";
  return {
    month: range.month,
    currency: "USD",
    meters: HOSTING_USAGE_METERS.map((meter) => {
      const quantity = quantities[meter];
      const priced = priceHostingUsage(meter, quantity, plan);
      return { meter, quantity, included: priced.included, amount: priced.amount };
    }),
    limits,
  };
}

// ---------------------------------------------------------------------------
// Pruning
// ---------------------------------------------------------------------------

/** Remove log lines past 7 days and usage rows past 90. */
export async function runTelemetryPrunePass(now = new Date()): Promise<void> {
  await db
    .delete(hostingLogLines)
    .where(lt(hostingLogLines.at, new Date(now.getTime() - LOG_RETENTION_MS)));
  const usageCutoff = new Date(now.getTime() - USAGE_RETENTION_MS);
  await db.delete(hostingUsageMinutes).where(lt(hostingUsageMinutes.minute, usageCutoff));
  await db.delete(hostingInstanceUsage).where(lt(hostingInstanceUsage.at, usageCutoff));
  await db.delete(hostingDatabaseUsage).where(lt(hostingDatabaseUsage.hour, usageCutoff));
}
