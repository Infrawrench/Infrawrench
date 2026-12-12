/**
 * Timezone-aware cron evaluation and minimum-interval guardrail for Wakebox
 * schedules, reusing `@infrawrench/client-core`'s pure cron engine.
 */
import {
  isValidCronTimezone,
  nextCronOccurrence,
  nextCronOccurrences,
  parseCronExpression,
} from "@infrawrench/client-core";

export { isValidCronTimezone, nextCronOccurrence, nextCronOccurrences, parseCronExpression };

export interface ScheduleValidationResult {
  readonly ok: true;
  readonly nextRunAt: Date;
  readonly observedMinIntervalSeconds: number | null;
}

export interface ScheduleValidationFailure {
  readonly ok: false;
  readonly error: string;
}

/**
 * Validates a 5-field cron expression + IANA timezone and enforces
 * `minIntervalSeconds` (default 300s, blocking `* * * * *` spam unless allowed)
 * by inspecting the smallest gap across the next several occurrences.
 */
export function validateCronSchedule(params: {
  readonly expression: string;
  readonly timezone?: string;
  readonly minIntervalSeconds: number;
  readonly from?: Date;
}): ScheduleValidationResult | ScheduleValidationFailure {
  const tz = params.timezone?.trim() || "UTC";
  if (!isValidCronTimezone(tz)) {
    return { ok: false, error: `Unknown IANA timezone "${tz}"` };
  }

  let parsed;
  try {
    parsed = parseCronExpression(params.expression);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid cron expression" };
  }

  const from = params.from ?? new Date();
  const sample = nextCronOccurrences(parsed, 6, { from, timezone: tz });
  const first = sample[0];
  if (!first) {
    return { ok: false, error: `Cron expression "${params.expression}" never fires` };
  }

  let minGapSeconds: number | null = null;
  for (let i = 1; i < sample.length; i++) {
    const prev = sample[i - 1]!;
    const curr = sample[i]!;
    const gap = Math.round((curr.getTime() - prev.getTime()) / 1000);
    if (minGapSeconds === null || gap < minGapSeconds) {
      minGapSeconds = gap;
    }
  }

  if (
    params.minIntervalSeconds > 0 &&
    minGapSeconds !== null &&
    minGapSeconds < params.minIntervalSeconds
  ) {
    return {
      ok: false,
      error: `Schedule fires every ${minGapSeconds}s, below minimum allowed interval of ${params.minIntervalSeconds}s`,
    };
  }

  return {
    ok: true,
    nextRunAt: first,
    observedMinIntervalSeconds: minGapSeconds,
  };
}
