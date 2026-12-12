/**
 * Customer Stripe Billing Meter math with exact integer remainder carry-forward.
 *
 * Stripe Billing Meters accept positive integer `value` strings. Because small
 * LLM calls can cost fractions of a billing credit (e.g., $0.0003 when 1 credit
 * = $0.001), Wakebox stores exact scaled remainders per `(agentId, ruleId)` in
 * `AgentContainerDO` SQLite so zero fractional usage is lost or double-billed.
 */

export interface MeterCarryForwardResult {
  /** Whole integer value to emit to Stripe (0 means hold remainder, do not emit yet). */
  readonly emitValue: number;
  /** Exact remainder in `scaledUnits` (numerator over `unitDivisor * 10000`) to persist. */
  readonly nextRemainderScaled: number;
}

/**
 * Applies `markupBps` (10000 = 1.00x, 12500 = 1.25x) and `unitDivisor` to
 * `rawUnits`, adding `previousRemainderScaled` from DO SQLite, and splits into
 * an exact integer Stripe value plus the exact remaining fraction.
 *
 * All arithmetic uses integer BigInt to guarantee zero IEEE-754 rounding drift.
 */
export function accumulateMeterDelta(params: {
  readonly rawUnits: number;
  readonly previousRemainderScaled: number;
  readonly unitDivisor: number;
  readonly markupBps: number;
}): MeterCarryForwardResult {
  const raw = Math.max(0, Math.round(params.rawUnits));
  const prev = Math.max(0, Math.round(params.previousRemainderScaled));
  const divisor = Math.max(1, Math.round(params.unitDivisor));
  const markup = Math.max(0, Math.round(params.markupBps));

  const denominator = BigInt(divisor) * 10_000n;
  const totalScaled = BigInt(prev) + BigInt(raw) * BigInt(markup);
  const emit = totalScaled / denominator;
  const remainder = totalScaled % denominator;

  return {
    emitValue: Number(emit),
    nextRemainderScaled: Number(remainder),
  };
}

/** Deterministic Stripe Billing Meter deduplication identifier (`sm_<outboxId>`). */
export function stripeMeterIdentifier(outboxId: string): string {
  return `sm_${outboxId}`;
}

export interface StripeMeterPayloadDimensions {
  readonly model?: string;
  readonly provider?: string;
  readonly agent_id?: string;
  readonly end_user_id?: string;
}

/** Builds the string-valued `payload` object for Stripe's Billing Meter Events API. */
export function buildStripeMeterPayload(params: {
  readonly stripeCustomerId: string;
  readonly customerPayloadKey: string;
  readonly valuePayloadKey: string;
  readonly emitValue: number;
  readonly enabledDimensions: ReadonlyArray<string>;
  readonly dimensions: StripeMeterPayloadDimensions;
}): Record<string, string> {
  const payload: Record<string, string> = {
    [params.customerPayloadKey]: params.stripeCustomerId,
    [params.valuePayloadKey]: String(params.emitValue),
  };

  for (const key of params.enabledDimensions) {
    if (key === "model" && params.dimensions.model) payload["model"] = params.dimensions.model;
    else if (key === "provider" && params.dimensions.provider)
      payload["provider"] = params.dimensions.provider;
    else if (key === "agent_id" && params.dimensions.agent_id)
      payload["agent_id"] = params.dimensions.agent_id;
    else if (key === "end_user_id" && params.dimensions.end_user_id)
      payload["end_user_id"] = params.dimensions.end_user_id;
  }

  return payload;
}
