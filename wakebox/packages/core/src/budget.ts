/**
 * Pure atomic budget cap checks, reservation reconciliation, and runaway loop
 * breaker evaluation. Used by `AgentContainerDO` SQLite transactions and unit
 * tests.
 */

export interface BudgetCaps {
  readonly maxPerTurnMicroUsd?: number;
  readonly max1hMicroUsd?: number;
  readonly max24hMicroUsd?: number;
  readonly max30dMicroUsd?: number;
  readonly maxLifetimeMicroUsd?: number;
  readonly orgMasterCapMicroUsd?: number;
}

export interface BudgetSpendSnapshot {
  readonly turnSpentMicroUsd: number;
  readonly window1hMicroUsd: number;
  readonly window24hMicroUsd: number;
  readonly window30dMicroUsd: number;
  readonly lifetimeMicroUsd: number;
  readonly orgSpentMicroUsd: number;
  readonly activeReservedMicroUsd: number;
}

export type BudgetCheckResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly breachedWindow: "turn" | "1h" | "24h" | "30d" | "lifetime" | "org";
      readonly capMicroUsd: number;
      readonly projectedMicroUsd: number;
    };

/**
 * Checks whether reserving `reserveMicroUsd` would breach any configured cap.
 * Includes currently in-flight reservations so concurrent subagent LLM calls
 * cannot race past a hard limit.
 */
export function evaluateBudgetCaps(
  caps: BudgetCaps,
  spend: BudgetSpendSnapshot,
  reserveMicroUsd: number,
): BudgetCheckResult {
  const reserve = Math.max(0, Math.ceil(reserveMicroUsd));
  const inflight = Math.max(0, spend.activeReservedMicroUsd);

  const checks: ReadonlyArray<
    readonly [
      window: "turn" | "1h" | "24h" | "30d" | "lifetime" | "org",
      cap: number | undefined,
      current: number,
    ]
  > = [
    ["turn", caps.maxPerTurnMicroUsd, spend.turnSpentMicroUsd],
    ["1h", caps.max1hMicroUsd, spend.window1hMicroUsd],
    ["24h", caps.max24hMicroUsd, spend.window24hMicroUsd],
    ["30d", caps.max30dMicroUsd, spend.window30dMicroUsd],
    ["lifetime", caps.maxLifetimeMicroUsd, spend.lifetimeMicroUsd],
    ["org", caps.orgMasterCapMicroUsd, spend.orgSpentMicroUsd],
  ];

  for (const [window, cap, current] of checks) {
    if (cap === undefined) continue;
    const projected = current + inflight + reserve;
    if (projected > cap) {
      return {
        allowed: false,
        breachedWindow: window,
        capMicroUsd: cap,
        projectedMicroUsd: projected,
      };
    }
  }

  return { allowed: true };
}

/**
 * Returns the threshold milestones (`50`, `80`, `100`) crossed when spend moves
 * from `previousMicroUsd` to `nextMicroUsd` against a cap.
 */
export function crossedBudgetThresholds(
  previousMicroUsd: number,
  nextMicroUsd: number,
  capMicroUsd: number | undefined,
): ReadonlyArray<50 | 80 | 100> {
  if (capMicroUsd === undefined || capMicroUsd <= 0) return [];
  const prevPct = (previousMicroUsd / capMicroUsd) * 100;
  const nextPct = (nextMicroUsd / capMicroUsd) * 100;
  const thresholds: ReadonlyArray<50 | 80 | 100> = [50, 80, 100];
  return thresholds.filter((t) => prevPct < t && nextPct >= t);
}

export interface LoopBreakerPolicy {
  readonly maxLlmCallsPerMinute: number;
  readonly maxToolErrorStreak: number;
}

export const DEFAULT_LOOP_BREAKER_POLICY: LoopBreakerPolicy = {
  maxLlmCallsPerMinute: 30,
  maxToolErrorStreak: 5,
};

export interface LoopBreakerInput {
  readonly llmCallsLast60s: number;
  readonly consecutiveIdenticalToolErrors: number;
}

export type LoopBreakerVerdict =
  | { readonly tripped: false }
  | {
      readonly tripped: true;
      readonly reason: "llm_call_velocity" | "repeated_tool_errors";
      readonly observed: number;
      readonly limit: number;
    };

export function evaluateLoopBreaker(
  input: LoopBreakerInput,
  policy: LoopBreakerPolicy = DEFAULT_LOOP_BREAKER_POLICY,
): LoopBreakerVerdict {
  if (input.llmCallsLast60s >= policy.maxLlmCallsPerMinute) {
    return {
      tripped: true,
      reason: "llm_call_velocity",
      observed: input.llmCallsLast60s,
      limit: policy.maxLlmCallsPerMinute,
    };
  }
  if (input.consecutiveIdenticalToolErrors >= policy.maxToolErrorStreak) {
    return {
      tripped: true,
      reason: "repeated_tool_errors",
      observed: input.consecutiveIdenticalToolErrors,
      limit: policy.maxToolErrorStreak,
    };
  }
  return { tripped: false };
}
