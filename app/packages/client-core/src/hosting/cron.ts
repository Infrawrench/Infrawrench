/**
 * When a hosting cron service runs, decided once for every caller: the
 * API's validation, the plan's placement check, the gateway's `hosting-cron`
 * pass and the canvas's next-run line.
 *
 * Schedules are five-field cron in UTC, read by `cron.ts` (the engine
 * `app.yml` is validated with), so a schedule the API accepts always
 * parses. A run fires only for a production environment's live release, on
 * Infrawrench's VMs. The pass looks back over a short window and fires the
 * most recent due minute in it, under a run id derived from the minute, so
 * overlapping ticks and several gateways start a minute's run once, and a
 * minute missed for longer than the window is skipped, as cron does.
 */
import { nextCronOccurrence, parseCronExpression, validateCronExpression } from "../cron";
import { hostingStableHash } from "./names";
import type { HostingRuntime } from "./types";

/** How long one run may take before the fleet stops it. */
export const HOSTING_CRON_TIMEOUT_SECONDS = 3600;

/** How far back the pass looks for a due minute it has not fired. */
export const HOSTING_CRON_LOOKBACK_MS = 2 * 60_000;

const MINUTE_MS = 60_000;

/** `null` when `schedule` is a five-field cron expression we run, else why not. */
export function validateHostingCronSchedule(schedule: string): string | null {
  return validateCronExpression(schedule);
}

/**
 * The most recent minute in which `schedule` fires, no earlier than `notBefore`
 * (the release went live then: a minute before it was the previous release's)
 * and within `lookbackMs` of `now`. Null when none, or for a schedule that does
 * not parse.
 */
export function hostingCronDueMinute(
  schedule: string,
  now: Date,
  options: { notBefore?: Date | null; lookbackMs?: number } = {},
): Date | null {
  let parsed;
  try {
    parsed = parseCronExpression(schedule);
  } catch {
    return null;
  }
  const lookback = options.lookbackMs ?? HOSTING_CRON_LOOKBACK_MS;
  const from = Math.max(now.getTime() - lookback, options.notBefore?.getTime() ?? -Infinity);
  // Minutes start on the minute: the first one at or after `from`.
  let candidate = nextCronOccurrence(parsed, {
    from: new Date(Math.ceil(from / MINUTE_MS) * MINUTE_MS - 1),
  });
  let due: Date | null = null;
  while (candidate && candidate.getTime() <= now.getTime()) {
    due = candidate;
    candidate = nextCronOccurrence(parsed, { from: candidate });
  }
  return due;
}

/** The next minute `schedule` fires after `after` (UTC), or null (unparseable or never). */
export function nextHostingCronRun(schedule: string, after: Date): Date | null {
  try {
    return nextCronOccurrence(schedule, { from: after });
  } catch {
    return null;
  }
}

/**
 * The fleet's run id for one service's run in one minute of one release: the
 * same inputs always give the same id, which is what makes a repeated start
 * fire once. `cron-<yyyymmddhhmm>-<hash>`, within the fleet's name rule.
 */
export function hostingCronRunId(input: {
  environmentId: string;
  serviceId: string;
  releaseId: string;
  minute: Date;
}): string {
  const minute = new Date(Math.floor(input.minute.getTime() / MINUTE_MS) * MINUTE_MS);
  const stamp = minute.toISOString(); // 2026-12-02T15:00:00.000Z
  const compact = stamp.slice(0, 16).replace(/[-T:]/g, "");
  const hash = hostingStableHash(
    `${input.environmentId}\n${input.serviceId}\n${input.releaseId}\n${stamp}`,
  );
  return `cron-${compact}-${hash}`;
}

/**
 * Why a cron service cannot run where it is placed, or null when it can. Only
 * our VMs run scheduled jobs: a connected account's deploy target and our
 * Workers tier have no run of ours to start.
 */
export function hostingCronPlacementProblem(input: {
  serviceName: string;
  placementKind: "infrawrench" | "account";
  runtime: HostingRuntime;
}): string | null {
  if (input.placementKind === "infrawrench" && input.runtime === "vm") return null;
  const where =
    input.placementKind === "account"
      ? "a connected account's deploy target"
      : `Infrawrench's ${input.runtime === "workers" ? "Workers" : input.runtime} tier`;
  return `${input.serviceName} is a cron job, and cron jobs run only on Infrawrench's VMs, not on ${where}. Place it on Infrawrench with a build that runs as a VM: a Dockerfile, or a Node or Python app with no Wrangler config.`;
}
