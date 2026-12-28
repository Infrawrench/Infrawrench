/**
 * The poller on AWS Lambda, in place of the Node poller Deployment.
 *
 * EventBridge Scheduler invokes this once a minute (`infra/terraform/lambda.tf`).
 * Each invocation runs the same `PollerLoop` the Node process does, with the
 * same `POLLER_SCOPE`, ticking on its usual cadence for most of the minute
 * (`lambda-window.ts`); with the edge poller Worker live that scope is
 * `gateway`, so this claims the accounts that need Node and runs the gateway
 * passes. Every claim is a row lease, so overlapping invocations, a leftover
 * Node poller and the edge Worker can all run at once.
 *
 * What does not carry over from a long-lived process, and why that is fine:
 *
 * - The loop (its token buckets, the in-memory `minIntervalMs` clock) lives as
 *   long as the execution environment, so a cold start resets them. The
 *   buckets only smooth bursts against providers; the per-account schedule,
 *   backoff and leases are all in Postgres. A pass throttled by
 *   `minIntervalMs` (the org scorecard snapshots; under `POLLER_SCOPE=all`
 *   also the edge passes such as the change-retention prune) is throttled per
 *   execution environment rather than fleet-wide, so with N warm environments
 *   it can run up to N times per interval. That is safe because every such
 *   pass is idempotent by its own keys (the snapshots' `(organization_id,
 *   day)` primary key, for one), and N is capped by the function's reserved
 *   concurrency. A new throttled gateway pass must be idempotent the same way,
 *   or keep its clock in Postgres.
 * - Fire-and-forget work is awaited before the invocation ends
 *   (`lambdaInvocation().drain()`), so nothing is frozen mid-write.
 */
import { lambdaInvocation, prepareLambdaProcess } from "@infrawrench/server-core/runtime/lambda";
import { runTicksInWindow } from "./lambda-window";
import { PassTimings } from "./pass-timings";
import { DEFAULT_CONCURRENCY, DEFAULT_TICK_MS } from "./defaults";

/** Leave this much of the function's timeout unused by the tick window. */
const WINDOW_MARGIN_MS = 5_000;
/** EventBridge Scheduler's finest rate, and so how long one invocation should tick for. */
const SCHEDULE_PERIOD_MS = 60_000;
// Only this function's settings control its clock. Read before loading app-env.
const disabled = process.env["INFRAWRENCH_POLLER"] === "off";

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

interface LambdaContext {
  getRemainingTimeInMillis(): number;
}

// Init phase: configuration, then the plugins and the pass registry, once per
// execution environment. The pool has a connection per account poll running
// at once and some for the passes on loops of their own beside them, rather
// than the web's two, which every account poll and CI's once-a-second status
// pass shared.
await prepareLambdaProcess({
  connections: envInt("POLLER_CONCURRENCY", DEFAULT_CONCURRENCY) + 4,
});
const [{ loadPlugins }, { PollerLoop }, { parsePollScope }] = await Promise.all([
  import("@infrawrench/server-core/plugin-loader"),
  import("./loop"),
  import("@infrawrench/server-core/runtime/account-runtime"),
]);
const plugins = await loadPlugins();
const tickMs = envInt("POLLER_TICK_MS", DEFAULT_TICK_MS);
const scope = parsePollScope(process.env["POLLER_SCOPE"]);
const timings = new PassTimings();
const loop = new PollerLoop({
  timings,
  tickMs,
  concurrency: envInt("POLLER_CONCURRENCY", DEFAULT_CONCURRENCY),
  scope,
});
console.log(`[poller-lambda] loaded ${plugins.length} plugins (tick ${tickMs}ms, scope ${scope})`);

export async function handler(_event: unknown, context: LambdaContext): Promise<{ ticks: number }> {
  // Disabling the schedule does not cancel events Lambda already accepted.
  // Terraform also closes this gate before the Pog worker takes ownership.
  if (disabled) return { ticks: 0 };
  const invocation = lambdaInvocation();
  // Tick for most of a minute: the next scheduled invocation takes over then.
  // A short function timeout shrinks the window rather than being overrun.
  const windowMs = Math.max(
    0,
    Math.min(SCHEDULE_PERIOD_MS - WINDOW_MARGIN_MS, context.getRemainingTimeInMillis() - tickMs),
  );
  // The passes on loops of their own tick through the same window beside
  // the shared tick, so a slow tick never holds them up.
  try {
    const [ticks] = await invocation.run(() =>
      Promise.all([
        runTicksInWindow(() => loop.tick(), { tickMs, windowMs }),
        ...loop.ownLoops.map((own) =>
          runTicksInWindow(() => own.tick(), { tickMs: own.cadenceMs, windowMs }),
        ),
      ]),
    );
    return { ticks };
  } finally {
    await timings.measure("drain", () => invocation.drain());
    console.log("[poller] timings", JSON.stringify(timings.take()));
  }
}
