// The tail Worker (`wrangler.tail.jsonc`, script `infrawrench-hosting-tail`):
// every user Worker in the namespace names it in `tail_consumers` when the
// deploy engine uploads it, so it receives each invocation's console output,
// exceptions and CPU time.
// https://developers.cloudflare.com/workers/observability/logs/tail-workers/
// https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/
//
// Whose output a trace is comes from the script's tags (`env-<id>`,
// `release-<id>`, `service-<name>`: `hostingWorkerScriptTags` in
// client-core), never from anything the user's code controls. Items without
// an environment tag (the router itself, if it is ever tailed) are dropped.
//
// It writes Analytics Engine points the router's minute cron reads (`usage.ts`
// has the layout): one `cpu` point per invocation and an `app-log` point per
// console line or exception, at most `APP_LOG_PER_INVOCATION` per invocation
// and `APP_LOG_PER_MINUTE` per environment per minute in this isolate; the
// cron caps the minute again across isolates.

import { parseHostingWorkerScriptTags } from "@infrawrench/client-core";
import type {
  AnalyticsEngineDataset,
  ExecutionContext,
  TraceItem,
} from "@cloudflare/workers-types/index";
import type { UsageDataset } from "./bindings";
import { APP_LOG_PER_MINUTE, MAX_MESSAGE } from "./usage";

export const APP_LOG_PER_INVOCATION = 20;
const ROUTE_HEADER = "x-iw-route";

export interface TailEnv {
  USAGE?: AnalyticsEngineDataset;
}

/** The parts of a `TraceItem` the tail reads. */
export type TailItem = Pick<
  TraceItem,
  "scriptTags" | "cpuTime" | "wallTime" | "logs" | "exceptions" | "event" | "eventTimestamp"
>;

function levelOf(level: string): "debug" | "info" | "warn" | "error" {
  switch (level) {
    case "debug":
    case "warn":
    case "error":
      return level;
    default:
      return "info";
  }
}

/** A console call's arguments as one line. */
export function messageOf(message: unknown): string {
  const parts = Array.isArray(message) ? message : [message];
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      try {
        return JSON.stringify(part) ?? String(part);
      } catch {
        return String(part);
      }
    })
    .join(" ")
    .slice(0, MAX_MESSAGE);
}

/** Per isolate: app log lines an environment has left this minute. */
export class AppLogBudget {
  private readonly counts = new Map<string, { minute: number; count: number }>();

  constructor(private readonly perMinute = APP_LOG_PER_MINUTE) {}

  take(environmentId: string, now: number): boolean {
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

function headersOf(item: TailItem): Record<string, string> {
  const event = item.event as { request?: { headers?: Record<string, string> } } | null;
  return event?.request?.headers ?? {};
}

/** Writes one invocation's points; returns how many log lines it kept. */
export function shipTrace(
  item: TailItem,
  dataset: UsageDataset,
  budget: AppLogBudget,
  now: number,
): number {
  const tags = parseHostingWorkerScriptTags(item.scriptTags);
  const environmentId = tags.environmentId;
  if (environmentId === null) return 0;
  const releaseId = tags.releaseId ?? "";
  const serviceName = tags.serviceName ?? "";
  const headers = headersOf(item);
  const routeId = headers[ROUTE_HEADER] ?? "";
  const traceId = (headers.traceparent ?? "").split("-")[1] ?? "";
  const base = [environmentId, releaseId, routeId, "infrawrench", serviceName];

  dataset.writeDataPoint({
    indexes: [environmentId],
    blobs: ["cpu", ...base],
    doubles: [0, item.wallTime, 0, item.cpuTime, 0],
  });

  const lines: { at: number; level: string; message: string; kind: string }[] = [
    ...item.logs.map((l) => ({
      at: l.timestamp,
      level: levelOf(l.level),
      message: messageOf(l.message),
      kind: "console",
    })),
    ...item.exceptions.map((e) => ({
      at: e.timestamp,
      level: "error",
      message: `${e.name}: ${e.message}`.slice(0, MAX_MESSAGE),
      kind: "exception",
    })),
  ];
  let kept = 0;
  for (const line of lines) {
    if (kept >= APP_LOG_PER_INVOCATION) break;
    if (!budget.take(environmentId, now)) break;
    dataset.writeDataPoint({
      indexes: [environmentId],
      blobs: ["app-log", ...base, line.level, line.message, line.kind, traceId],
      doubles: [line.at, 0, 0, 0, 0],
    });
    kept++;
  }
  return kept;
}

const budget = new AppLogBudget();

export default {
  async tail(events: TraceItem[], env: TailEnv, _ctx: ExecutionContext): Promise<void> {
    const dataset = env.USAGE as unknown as UsageDataset | undefined;
    if (!dataset) return;
    const now = Date.now();
    for (const item of events) {
      try {
        shipTrace(item, dataset, budget, now);
      } catch {
        // Analytics Engine refuses past its per-invocation limit; the rest is dropped.
        break;
      }
    }
  },
};
