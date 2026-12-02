// Usage and logs through Workers Analytics Engine.
//
// Why Analytics Engine and not a Durable Object aggregator: a data point is
// a non-blocking write inside the request's own isolate, with no extra hop,
// no per-request Durable Object call and no single object every request of
// an environment funnels through. The price is sampling: at high volume
// Analytics Engine keeps a fraction of the points of a busy index and says
// so in `_sample_interval`, which every aggregate below multiplies by, so
// counts and sums stay statistically right. The index is the environment id,
// so one busy environment is sampled without touching the others.
// https://developers.cloudflare.com/analytics/analytics-engine/sql-api/#sampling
//
// One dataset (`hosting_router`) takes five kinds of point, told apart by
// blob1. Layout (keep it in step with `writeRequestPoint`, the tail Worker
// and the outbound Worker; the SQL below reads it by position):
//
// | column  | request         | egress          | cpu (tail)    | app-log (tail)  | outbound         |
// |---------|-----------------|-----------------|---------------|-----------------|------------------|
// | index1  | environment id  | same            | same          | same            | same             |
// | blob1   | `request`       | `egress`        | `cpu`         | `app-log`       | `outbound`       |
// | blob2   | environment id  | same            | same          | same            | same             |
// | blob3   | release id      | same            | same          | same            | same             |
// | blob4   | route id        | route id        | route id      | route id        | ""               |
// | blob5   | placement key   | placement key   | `infrawrench` | `infrawrench`   | `infrawrench`    |
// | blob6   | service name    | service name    | service name  | service name    | service name     |
// | blob7   | `1` when logged | ""              | ""            | level           | ""               |
// | blob8   | method          | ""              | ""            | message         | host             |
// | blob9   | path            | ""              | ""            | `console`/`exception` | ""         |
// | blob10  | trace id        | ""              | ""            | trace id        | ""               |
// | double1 | status          | 0               | 0             | event time (ms) | status           |
// | double2 | ms to headers   | 0               | wall time ms  | 0               | duration ms      |
// | double3 | bytes (known)   | bytes streamed  | 0             | 0               | bytes in and out |
// | double4 | 0               | 0               | cpu ms        | 0               | 0                |
// | double5 | 1 for a 5xx     | 0               | 0             | 0               | 1 when refused   |
//
// An `egress` point is written when a response of unknown length finishes
// streaming, so a request is counted the moment its headers go out and a
// client that hangs up loses only the bytes of its answer.
//
// `outbound` points (what a site's Workers fetch) are summed per environment
// and release into `outboundBytes` (route "" and placement `infrawrench`,
// since the outbound Worker knows neither), refused requests left out: they
// moved no bytes past the outbound Worker.
//
// Request log lines are sampled: every 5xx, and at most
// `REQUEST_LOG_PER_MINUTE` others per environment per minute (the isolate
// keeps to it, and the minute's batch keeps to it across isolates). App log
// lines are capped at `APP_LOG_PER_MINUTE` per environment per minute.

import type { UsageDataset } from "./bindings";

export const DATASET = "hosting_router";
export const REQUEST_LOG_PER_MINUTE = 20;
/** 5xx lines are all kept, up to this many per environment per minute. */
export const ERROR_LOG_PER_MINUTE = 200;
export const APP_LOG_PER_MINUTE = 100;
const MAX_PATH = 512;
export const MAX_MESSAGE = 2_000;

export interface RequestPoint {
  environmentId: string;
  releaseId: string;
  routeId: string;
  placementKey: string;
  serviceName: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  egressBytes: number;
  traceId: string | null;
  logged: boolean;
}

export function writeRequestPoint(dataset: UsageDataset, p: RequestPoint): void {
  dataset.writeDataPoint({
    indexes: [p.environmentId],
    blobs: [
      "request",
      p.environmentId,
      p.releaseId,
      p.routeId,
      p.placementKey,
      p.serviceName,
      p.logged ? "1" : "",
      p.logged ? p.method : "",
      p.logged ? p.path.slice(0, MAX_PATH) : "",
      p.logged ? (p.traceId ?? "") : "",
    ],
    doubles: [p.status, p.durationMs, p.egressBytes, 0, p.status >= 500 ? 1 : 0],
  });
}

/** The bytes of a streamed response, once it has finished. */
export function writeEgressPoint(
  dataset: UsageDataset,
  p: Pick<
    RequestPoint,
    "environmentId" | "releaseId" | "routeId" | "placementKey" | "serviceName" | "egressBytes"
  >,
): void {
  dataset.writeDataPoint({
    indexes: [p.environmentId],
    blobs: ["egress", p.environmentId, p.releaseId, p.routeId, p.placementKey, p.serviceName],
    doubles: [0, 0, p.egressBytes, 0, 0],
  });
}

/** Per-isolate: which request lines to log (every 5xx, a few of the rest each minute). */
export class RequestLogSampler {
  private readonly counts = new Map<string, { minute: number; count: number }>();

  constructor(private readonly perMinute = REQUEST_LOG_PER_MINUTE) {}

  take(environmentId: string, status: number, now: number): boolean {
    if (status >= 500) return true;
    const minute = Math.floor(now / 60_000);
    const entry = this.counts.get(environmentId);
    if (!entry || entry.minute !== minute) {
      if (this.counts.size > 5_000) this.counts.clear();
      this.counts.set(environmentId, { minute, count: 1 });
      return true;
    }
    if (entry.count >= this.perMinute) return false;
    entry.count++;
    return true;
  }
}

// ---------------------------------------------------------------------------
// The minute's aggregation (the cron trigger)
// ---------------------------------------------------------------------------

/** `2026-12-02 10:15:00`, the form Analytics Engine's `toDateTime` takes (UTC). */
function sqlTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function timeRange(minuteStart: number): string {
  return (
    `timestamp >= toDateTime('${sqlTime(minuteStart)}') ` +
    `AND timestamp < toDateTime('${sqlTime(minuteStart + 60_000)}')`
  );
}

/**
 * The six queries for one minute. Analytics Engine SQL:
 * https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/
 */
export function usageQueries(minuteStart: number, dataset = DATASET): Record<string, string> {
  if (!/^[A-Za-z0-9_]+$/.test(dataset)) throw new Error("dataset name is not an identifier");
  const w = timeRange(minuteStart);
  const group =
    "blob2 AS environmentId, blob3 AS releaseId, blob4 AS routeId, blob5 AS placementKey";
  return {
    requests:
      `SELECT ${group}, SUM(_sample_interval) AS requests, ` +
      `SUM(_sample_interval * double5) AS errors, ` +
      `SUM(_sample_interval * double2) AS durationMsTotal, ` +
      `quantileExactWeighted(0.5)(double2, _sample_interval) AS p50Ms, ` +
      `quantileExactWeighted(0.95)(double2, _sample_interval) AS p95Ms, ` +
      `SUM(_sample_interval * double3) AS egressBytes ` +
      `FROM ${dataset} WHERE blob1 = 'request' AND ${w} ` +
      `GROUP BY environmentId, releaseId, routeId, placementKey LIMIT 10000 FORMAT JSON`,
    egress:
      `SELECT ${group}, SUM(_sample_interval * double3) AS egressBytes ` +
      `FROM ${dataset} WHERE blob1 = 'egress' AND ${w} ` +
      `GROUP BY environmentId, releaseId, routeId, placementKey LIMIT 10000 FORMAT JSON`,
    outbound:
      `SELECT ${group}, SUM(_sample_interval * double3) AS outboundBytes ` +
      `FROM ${dataset} WHERE blob1 = 'outbound' AND double5 = 0 AND ${w} ` +
      `GROUP BY environmentId, releaseId, routeId, placementKey LIMIT 10000 FORMAT JSON`,
    cpu:
      `SELECT ${group}, SUM(_sample_interval * double4) AS cpuMs ` +
      `FROM ${dataset} WHERE blob1 = 'cpu' AND ${w} ` +
      `GROUP BY environmentId, releaseId, routeId, placementKey LIMIT 10000 FORMAT JSON`,
    requestLogs:
      `SELECT timestamp, blob2 AS environmentId, blob3 AS releaseId, blob5 AS placementKey, ` +
      `blob6 AS serviceName, blob8 AS method, blob9 AS path, blob10 AS traceId, ` +
      `double1 AS status, double2 AS durationMs ` +
      `FROM ${dataset} WHERE blob1 = 'request' AND blob7 = '1' AND ${w} ` +
      `ORDER BY timestamp LIMIT 20000 FORMAT JSON`,
    appLogs:
      `SELECT timestamp, blob2 AS environmentId, blob3 AS releaseId, blob5 AS placementKey, ` +
      `blob6 AS serviceName, blob7 AS level, blob8 AS message, double1 AS at ` +
      `FROM ${dataset} WHERE blob1 = 'app-log' AND ${w} ` +
      `ORDER BY timestamp LIMIT 20000 FORMAT JSON`,
  };
}

type Row = Record<string, unknown>;

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v === null || v === undefined ? "" : String(v);
}

function nullable(v: unknown): string | null {
  const s = str(v);
  return s === "" ? null : s;
}

/** Analytics Engine's `timestamp` (`2026-12-02 10:15:03`, UTC) as ISO 8601. */
function isoFrom(v: unknown, fallback: number): string {
  const s = str(v);
  const ms = Date.parse(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
  return new Date(Number.isFinite(ms) ? ms : fallback).toISOString();
}

/** One `usage[]` record of the ingest batch (`HostingIngestBatch` in api-contract). */
export interface UsageRecord {
  environmentId: string;
  releaseId: string | null;
  routeId: string | null;
  placementKey: string;
  minute: string;
  requests: number;
  errors: number;
  durationMsTotal: number;
  p50Ms: number | null;
  p95Ms: number | null;
  cpuMs: number;
  egressBytes: number;
  /** What the site's Workers fetched from the internet (sent and received). */
  outboundBytes: number;
}

/** One `logs[]` record of the ingest batch. */
export interface LogRecord {
  environmentId: string;
  line: {
    at: string;
    releaseId: string | null;
    serviceName: string | null;
    placementKey: string | null;
    level: "debug" | "info" | "warn" | "error";
    source: "request" | "app";
    message: string;
    request?: {
      method: string;
      path: string;
      status: number;
      durationMs: number;
      traceId: string | null;
    } | null;
  };
}

export interface IngestBatch {
  usage: UsageRecord[];
  logs: LogRecord[];
}

const LEVELS = new Set(["debug", "info", "warn", "error"]);

/** Shapes the queries' rows into the batch the control plane ingests. */
export function shapeIngestBatch(
  minuteStart: number,
  rows: {
    requests: Row[];
    egress?: Row[];
    outbound?: Row[];
    cpu: Row[];
    requestLogs: Row[];
    appLogs: Row[];
  },
): IngestBatch {
  const minute = new Date(minuteStart).toISOString();
  const usage = new Map<string, UsageRecord>();
  const keyOf = (r: Row) =>
    [str(r.environmentId), str(r.releaseId), str(r.routeId), str(r.placementKey)].join("\u0000");
  const blank = (r: Row): UsageRecord => ({
    environmentId: str(r.environmentId),
    releaseId: nullable(r.releaseId),
    routeId: nullable(r.routeId),
    placementKey: str(r.placementKey) || "infrawrench",
    minute,
    requests: 0,
    errors: 0,
    durationMsTotal: 0,
    p50Ms: null,
    p95Ms: null,
    cpuMs: 0,
    egressBytes: 0,
    outboundBytes: 0,
  });
  for (const r of rows.requests) {
    if (str(r.environmentId) === "") continue;
    const record = blank(r);
    record.requests = Math.round(num(r.requests));
    record.errors = Math.round(num(r.errors));
    record.durationMsTotal = num(r.durationMsTotal);
    record.p50Ms = record.requests > 0 ? num(r.p50Ms) : null;
    record.p95Ms = record.requests > 0 ? num(r.p95Ms) : null;
    record.egressBytes = Math.round(num(r.egressBytes));
    usage.set(keyOf(r), record);
  }
  for (const r of rows.egress ?? []) {
    if (str(r.environmentId) === "") continue;
    const key = keyOf(r);
    const record = usage.get(key) ?? blank(r);
    record.egressBytes += Math.round(num(r.egressBytes));
    usage.set(key, record);
  }
  for (const r of rows.outbound ?? []) {
    if (str(r.environmentId) === "") continue;
    const key = keyOf(r);
    const record = usage.get(key) ?? blank(r);
    record.outboundBytes += Math.round(num(r.outboundBytes));
    usage.set(key, record);
  }
  for (const r of rows.cpu) {
    if (str(r.environmentId) === "") continue;
    const key = keyOf(r);
    const record = usage.get(key) ?? blank(r);
    record.cpuMs += num(r.cpuMs);
    usage.set(key, record);
  }

  const logs: LogRecord[] = [];
  const kept = new Map<string, { errors: number; others: number }>();
  for (const r of rows.requestLogs) {
    const environmentId = str(r.environmentId);
    if (environmentId === "") continue;
    const status = Math.round(num(r.status));
    const counts = kept.get(environmentId) ?? { errors: 0, others: 0 };
    kept.set(environmentId, counts);
    if (status >= 500) {
      if (counts.errors >= ERROR_LOG_PER_MINUTE) continue;
      counts.errors++;
    } else {
      if (counts.others >= REQUEST_LOG_PER_MINUTE) continue;
      counts.others++;
    }
    const method = str(r.method);
    const path = str(r.path);
    const durationMs = num(r.durationMs);
    logs.push({
      environmentId,
      line: {
        at: isoFrom(r.timestamp, minuteStart),
        releaseId: nullable(r.releaseId),
        serviceName: nullable(r.serviceName),
        placementKey: nullable(r.placementKey),
        level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        source: "request",
        message: `${method} ${path} ${status} ${Math.round(durationMs)}ms`,
        request: { method, path, status, durationMs, traceId: nullable(r.traceId) },
      },
    });
  }
  const appKept = new Map<string, number>();
  for (const r of rows.appLogs) {
    const environmentId = str(r.environmentId);
    if (environmentId === "") continue;
    const n = appKept.get(environmentId) ?? 0;
    if (n >= APP_LOG_PER_MINUTE) continue;
    appKept.set(environmentId, n + 1);
    const level = str(r.level);
    const at = num(r.at);
    logs.push({
      environmentId,
      line: {
        at: at > 0 ? new Date(at).toISOString() : isoFrom(r.timestamp, minuteStart),
        releaseId: nullable(r.releaseId),
        serviceName: nullable(r.serviceName),
        placementKey: nullable(r.placementKey),
        level: (LEVELS.has(level) ? level : "info") as LogRecord["line"]["level"],
        source: "app",
        message: str(r.message).slice(0, MAX_MESSAGE),
      },
    });
  }
  return { usage: [...usage.values()], logs };
}

/** Runs one query against the Analytics Engine SQL API; the rows of `FORMAT JSON`. */
export type SqlQuery = (sql: string) => Promise<Row[]>;

/**
 * POST https://api.cloudflare.com/client/v4/accounts/{account_id}/analytics_engine/sql
 * with the query as the body and a token with Account Analytics Read.
 * https://developers.cloudflare.com/analytics/analytics-engine/sql-api/
 */
export function analyticsEngineSql(
  accountId: string,
  token: string,
  fetcher: typeof fetch,
): SqlQuery {
  return async (sql) => {
    const res = await fetcher(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
      { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: sql },
    );
    if (!res.ok) {
      throw new Error(
        `analytics engine answered ${res.status}: ${(await res.text()).slice(0, 300)}`,
      );
    }
    const body = (await res.json()) as { data?: Row[] };
    return Array.isArray(body.data) ? body.data : [];
  };
}

/**
 * Aggregates one minute and posts it to `${ingestUrl}/api/hosting-ingest`.
 * Nothing is posted for a minute with no traffic.
 */
export async function reportMinute(input: {
  minuteStart: number;
  query: SqlQuery;
  fetcher: typeof fetch;
  ingestUrl: string;
  ingestToken: string;
  dataset?: string;
}): Promise<{ usage: number; logs: number }> {
  const q = usageQueries(input.minuteStart, input.dataset);
  const [requests, egress, outbound, cpu, requestLogs, appLogs] = await Promise.all([
    input.query(q.requests ?? ""),
    input.query(q.egress ?? ""),
    input.query(q.outbound ?? ""),
    input.query(q.cpu ?? ""),
    input.query(q.requestLogs ?? ""),
    input.query(q.appLogs ?? ""),
  ]);
  const batch = shapeIngestBatch(input.minuteStart, {
    requests,
    egress,
    outbound,
    cpu,
    requestLogs,
    appLogs,
  });
  if (batch.usage.length === 0 && batch.logs.length === 0) return { usage: 0, logs: 0 };
  const res = await input.fetcher(`${input.ingestUrl.replace(/\/$/, "")}/api/hosting-ingest`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.ingestToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(batch),
  });
  if (!res.ok) throw new Error(`ingest answered ${res.status}`);
  return { usage: batch.usage.length, logs: batch.logs.length };
}
