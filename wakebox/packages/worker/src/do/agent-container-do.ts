/**
 * `AgentContainerDO`: lightweight edge Durable Object coordinator (1 per agent ID).
 *
 * Owns hot per-agent state in Durable Object SQLite:
 *  - `budget_windows` & `active_reservations`: inline atomic budget reservation + settlement
 *  - `rate_windows`: per-minute LLM call & per-tool rate limiters + loop-breaker streak
 *  - `telemetry_ring`: rolling 10-minute ring of 5s cgroup v2 CPU/memory samples
 *  - `meter_remainders`: exact scaled fractional carry-forward per Stripe meter rule
 *  - `schedules`: active `cron` / `once` triggers coordinated via Durable Object Alarms
 *    so scheduled agents stay asleep at $0 idle compute until trigger time.
 */
import {
  accumulateMeterDelta,
  crossedBudgetThresholds,
  evaluateBudgetCaps,
  evaluateLoopBreaker,
  mintProxyToken,
  validateCronSchedule,
  type BudgetCaps,
  type BudgetCheckResult,
} from "@infrawrench/wakebox-core";

export interface SqlCursorLike {
  toArray(): Array<Record<string, unknown>>;
  one(): Record<string, unknown>;
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
}

export interface DoStorageLike {
  readonly sql: SqlStorageLike;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface ReserveBudgetInput {
  readonly reservationId: string;
  readonly caps: BudgetCaps;
  readonly reserveMicroUsd: number;
  readonly ttlSeconds?: number;
  readonly nowMs?: number;
  readonly maxLlmCallsPerMinute?: number;
  readonly maxToolErrorStreak?: number;
}

export type ReserveBudgetOutput =
  | { readonly ok: true; readonly reservationId: string }
  | {
      readonly ok: false;
      readonly code: "budget_exceeded" | "loop_breaker_tripped" | "agent_paused_budget";
      readonly detail: string;
      readonly breached?: BudgetCheckResult;
    };

export interface SettleBudgetInput {
  readonly reservationId: string;
  readonly actualCostMicroUsd: number;
  readonly cap24hMicroUsd?: number;
  readonly nowMs?: number;
}

export interface TelemetrySampleInput {
  readonly timestampMs: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly memoryLimitBytes: number;
  readonly throttledPeriods: number;
  readonly oomEvents?: number;
  readonly oomKillEvents?: number;
}

export interface DoScheduleRecord {
  readonly id: string;
  readonly kind: "cron" | "once";
  readonly cronExpression: string | null;
  readonly timezone: string;
  readonly nextRunAtMs: number;
  readonly enabled: boolean;
  readonly prompt: string;
}

/**
 * Pure SQLite state machine backing `AgentContainerDO`. Separated from
 * `cloudflare:workers` so it can be unit-tested directly against an in-memory
 * SQLite shim as well as inside workerd.
 */
export class AgentContainerEngine {
  private pausedBudget = false;
  private activeWakeEpoch = 0;
  private wokeAtMs: number | null = null;
  private consecutiveToolErrors = 0;
  private lastToolErrorSignature = "";

  constructor(private readonly storage: DoStorageLike) {
    this.initSchema();
  }

  private initSchema(): void {
    const sql = this.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS budget_windows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts_ms INTEGER NOT NULL,
        cost_micro_usd INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS active_reservations (
        id TEXT PRIMARY KEY,
        amount_micro_usd INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_windows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bucket TEXT NOT NULL,
        ts_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS telemetry_ring (
        ts_ms INTEGER PRIMARY KEY,
        cpu_percent REAL NOT NULL,
        memory_bytes INTEGER NOT NULL,
        memory_limit_bytes INTEGER NOT NULL,
        throttled_periods INTEGER NOT NULL,
        awake_seconds INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meter_remainders (
        rule_id TEXT PRIMARY KEY,
        remainder_scaled INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        cron_expression TEXT,
        timezone TEXT NOT NULL,
        next_run_at_ms INTEGER NOT NULL,
        enabled INTEGER NOT NULL,
        prompt TEXT NOT NULL,
        runs_today INTEGER NOT NULL DEFAULT 0,
        runs_day TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS do_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.hydrateMeta();
  }

  private hydrateMeta(): void {
    try {
      const rows = this.storage.sql.exec("SELECT key, value FROM do_meta").toArray();
      for (const row of rows) {
        const k = String(row["key"] ?? "");
        const v = String(row["value"] ?? "");
        if (k === "pausedBudget") this.pausedBudget = v === "1";
        else if (k === "activeWakeEpoch") this.activeWakeEpoch = Number(v) || 0;
        else if (k === "wokeAtMs") this.wokeAtMs = v === "" ? null : Number(v) || null;
        else if (k === "consecutiveToolErrors") this.consecutiveToolErrors = Number(v) || 0;
        else if (k === "lastToolErrorSignature") this.lastToolErrorSignature = v;
      }
    } catch {
      // Compatible with lightweight in-memory test SQL shims.
    }
  }

  private persistMeta(key: string, value: string): void {
    try {
      this.storage.sql.exec(
        "INSERT OR REPLACE INTO do_meta (key, value) VALUES (?, ?)",
        key,
        value,
      );
    } catch {
      // Compatible with lightweight in-memory test SQL shims.
    }
  }

  public getState(): {
    readonly pausedBudget: boolean;
    readonly activeWakeEpoch: number;
    readonly wokeAtMs: number | null;
  } {
    return {
      pausedBudget: this.pausedBudget,
      activeWakeEpoch: this.activeWakeEpoch,
      wokeAtMs: this.wokeAtMs,
    };
  }

  public async wake(
    agentId: string,
    signingKey: string,
    nowMs = Date.now(),
    ttlSeconds = 3600,
  ): Promise<{ readonly wakeEpoch: number; readonly proxyToken: string }> {
    this.activeWakeEpoch += 1;
    this.wokeAtMs = nowMs;
    this.persistMeta("activeWakeEpoch", String(this.activeWakeEpoch));
    this.persistMeta("wokeAtMs", String(nowMs));
    const exp = Math.floor(nowMs / 1000) + ttlSeconds;
    const proxyToken = await mintProxyToken(
      { agentId, wakeEpoch: this.activeWakeEpoch, exp },
      signingKey,
    );
    return { wakeEpoch: this.activeWakeEpoch, proxyToken };
  }

  public sleep(): { readonly revokedEpoch: number; readonly awakeDurationSeconds: number } {
    const revoked = this.activeWakeEpoch;
    const awakeDurationSeconds =
      this.wokeAtMs !== null ? Math.max(0, Math.round((Date.now() - this.wokeAtMs) / 1000)) : 0;
    this.activeWakeEpoch += 1; // Invalidates every token minted for the prior wake epoch
    this.wokeAtMs = null;
    this.persistMeta("activeWakeEpoch", String(this.activeWakeEpoch));
    this.persistMeta("wokeAtMs", "");
    return { revokedEpoch: revoked, awakeDurationSeconds };
  }

  public resumeFromBudgetPause(): void {
    this.pausedBudget = false;
    this.consecutiveToolErrors = 0;
    this.lastToolErrorSignature = "";
    this.persistMeta("pausedBudget", "0");
    this.persistMeta("consecutiveToolErrors", "0");
    this.persistMeta("lastToolErrorSignature", "");
  }

  public recordToolOutcome(toolName: string, errorSignature: string | null): void {
    if (!errorSignature) {
      this.consecutiveToolErrors = 0;
      this.lastToolErrorSignature = "";
      this.persistMeta("consecutiveToolErrors", "0");
      this.persistMeta("lastToolErrorSignature", "");
      return;
    }
    const sig = `${toolName}:${errorSignature}`;
    if (sig === this.lastToolErrorSignature) {
      this.consecutiveToolErrors += 1;
    } else {
      this.lastToolErrorSignature = sig;
      this.consecutiveToolErrors = 1;
    }
    this.persistMeta("consecutiveToolErrors", String(this.consecutiveToolErrors));
    this.persistMeta("lastToolErrorSignature", this.lastToolErrorSignature);
  }

  public checkToolRateLimit(
    toolName: string,
    maxCallsPerMinute: number,
    nowMs = Date.now(),
  ): boolean {
    const cutoff = nowMs - 60_000;
    const bucket = `tool:${toolName}`;
    this.storage.sql.exec("DELETE FROM rate_windows WHERE ts_ms < ?", cutoff);
    const rows = this.storage.sql
      .exec(
        "SELECT COUNT(*) as cnt FROM rate_windows WHERE bucket = ? AND ts_ms >= ?",
        bucket,
        cutoff,
      )
      .toArray();
    const count = Number(rows[0]?.["cnt"] ?? 0);
    if (count >= maxCallsPerMinute) return false;
    this.storage.sql.exec("INSERT INTO rate_windows (bucket, ts_ms) VALUES (?, ?)", bucket, nowMs);
    return true;
  }

  private sumSince(sinceMs: number): number {
    const rows = this.storage.sql
      .exec(
        "SELECT COALESCE(SUM(cost_micro_usd), 0) as total FROM budget_windows WHERE ts_ms >= ?",
        sinceMs,
      )
      .toArray();
    return Number(rows[0]?.["total"] ?? 0);
  }

  private sumActiveReservations(nowMs: number): number {
    this.storage.sql.exec("DELETE FROM active_reservations WHERE expires_at_ms <= ?", nowMs);
    const rows = this.storage.sql
      .exec("SELECT COALESCE(SUM(amount_micro_usd), 0) as total FROM active_reservations")
      .toArray();
    return Number(rows[0]?.["total"] ?? 0);
  }

  public reserveBudget(input: ReserveBudgetInput): ReserveBudgetOutput {
    const nowMs = input.nowMs ?? Date.now();
    if (this.pausedBudget) {
      return {
        ok: false,
        code: "agent_paused_budget",
        detail:
          "Agent is paused due to a previous budget limit breach; call /resume after raising caps.",
      };
    }

    // Loop-breaker velocity check
    const cutoff60s = nowMs - 60_000;
    this.storage.sql.exec("DELETE FROM rate_windows WHERE ts_ms < ?", cutoff60s);
    const llmRows = this.storage.sql
      .exec(
        "SELECT COUNT(*) as cnt FROM rate_windows WHERE bucket = 'llm' AND ts_ms >= ?",
        cutoff60s,
      )
      .toArray();
    const llmCalls60s = Number(llmRows[0]?.["cnt"] ?? 0);
    const loop = evaluateLoopBreaker(
      {
        llmCallsLast60s: llmCalls60s,
        consecutiveIdenticalToolErrors: this.consecutiveToolErrors,
      },
      {
        maxLlmCallsPerMinute: input.maxLlmCallsPerMinute ?? 30,
        maxToolErrorStreak: input.maxToolErrorStreak ?? 5,
      },
    );
    if (loop.tripped) {
      this.pausedBudget = true;
      this.persistMeta("pausedBudget", "1");
      return {
        ok: false,
        code: "loop_breaker_tripped",
        detail: `Runaway loop breaker tripped (${loop.reason}: ${loop.observed}/${loop.limit})`,
      };
    }

    const spend = {
      turnSpentMicroUsd: 0,
      window1hMicroUsd: this.sumSince(nowMs - 3_600_000),
      window24hMicroUsd: this.sumSince(nowMs - 86_400_000),
      window30dMicroUsd: this.sumSince(nowMs - 30 * 86_400_000),
      lifetimeMicroUsd: this.sumSince(0),
      orgSpentMicroUsd: this.sumSince(nowMs - 30 * 86_400_000),
      activeReservedMicroUsd: this.sumActiveReservations(nowMs),
    };

    const check = evaluateBudgetCaps(input.caps, spend, input.reserveMicroUsd);
    if (!check.allowed) {
      this.pausedBudget = true;
      this.persistMeta("pausedBudget", "1");
      return {
        ok: false,
        code: "budget_exceeded",
        detail: `Budget cap exceeded for ${check.breachedWindow} window (${check.projectedMicroUsd} > ${check.capMicroUsd} micro-USD)`,
        breached: check,
      };
    }

    const expiresAtMs = nowMs + (input.ttlSeconds ?? 120) * 1000;
    this.storage.sql.exec(
      "INSERT OR REPLACE INTO active_reservations (id, amount_micro_usd, expires_at_ms) VALUES (?, ?, ?)",
      input.reservationId,
      Math.max(0, Math.ceil(input.reserveMicroUsd)),
      expiresAtMs,
    );
    this.storage.sql.exec("INSERT INTO rate_windows (bucket, ts_ms) VALUES ('llm', ?)", nowMs);
    return { ok: true, reservationId: input.reservationId };
  }

  public settleBudget(input: SettleBudgetInput): {
    readonly window24hMicroUsd: number;
    readonly crossedThresholds: ReadonlyArray<50 | 80 | 100>;
  } {
    const nowMs = input.nowMs ?? Date.now();
    const prev24h = this.sumSince(nowMs - 86_400_000);
    this.storage.sql.exec("DELETE FROM active_reservations WHERE id = ?", input.reservationId);
    const actual = Math.max(0, Math.ceil(input.actualCostMicroUsd));
    if (actual > 0) {
      this.storage.sql.exec(
        "INSERT INTO budget_windows (ts_ms, cost_micro_usd) VALUES (?, ?)",
        nowMs,
        actual,
      );
    }
    const next24h = prev24h + actual;
    return {
      window24hMicroUsd: next24h,
      crossedThresholds: crossedBudgetThresholds(prev24h, next24h, input.cap24hMicroUsd),
    };
  }

  /** Exact Stripe Billing Meter fractional carry-forward stored per ruleId. */
  public accumulateStripeMeter(
    ruleId: string,
    rawUnits: number,
    unitDivisor: number,
    markupBps: number,
  ): { readonly emitValue: number; readonly nextRemainderScaled: number } {
    const rows = this.storage.sql
      .exec("SELECT remainder_scaled FROM meter_remainders WHERE rule_id = ?", ruleId)
      .toArray();
    const prev = Number(rows[0]?.["remainder_scaled"] ?? 0);
    const next = accumulateMeterDelta({
      rawUnits,
      previousRemainderScaled: prev,
      unitDivisor,
      markupBps,
    });
    this.storage.sql.exec(
      "INSERT OR REPLACE INTO meter_remainders (rule_id, remainder_scaled) VALUES (?, ?)",
      ruleId,
      next.nextRemainderScaled,
    );
    return next;
  }

  /** Records a 5s cgroup v2 heartbeat sample and evaluates sustained CPU / memory / OOM / long-wake alerts. */
  public ingestTelemetry(sample: TelemetrySampleInput): {
    readonly alerts: ReadonlyArray<{
      readonly signal: "cpu_sustained" | "memory_pressure" | "long_wake";
      readonly summary: string;
    }>;
  } {
    const awakeSeconds =
      this.wokeAtMs !== null
        ? Math.max(0, Math.round((sample.timestampMs - this.wokeAtMs) / 1000))
        : 0;
    this.storage.sql.exec(
      `INSERT OR REPLACE INTO telemetry_ring (ts_ms, cpu_percent, memory_bytes, memory_limit_bytes, throttled_periods, awake_seconds)
       VALUES (?, ?, ?, ?, ?, ?)`,
      sample.timestampMs,
      sample.cpuPercent,
      sample.memoryBytes,
      sample.memoryLimitBytes,
      sample.throttledPeriods,
      awakeSeconds,
    );
    // Retain rolling 10 minutes
    this.storage.sql.exec(
      "DELETE FROM telemetry_ring WHERE ts_ms < ?",
      sample.timestampMs - 600_000,
    );

    const alerts: Array<{
      readonly signal: "cpu_sustained" | "memory_pressure" | "long_wake";
      readonly summary: string;
    }> = [];

    // Sustained CPU > 85% over last 60s (at least 12 samples at 5s interval)
    const recentCpu = this.storage.sql
      .exec(
        "SELECT cpu_percent FROM telemetry_ring WHERE ts_ms >= ? ORDER BY ts_ms DESC",
        sample.timestampMs - 60_000,
      )
      .toArray();
    if (recentCpu.length >= 12 && recentCpu.every((r) => Number(r["cpu_percent"]) > 85)) {
      alerts.push({
        signal: "cpu_sustained",
        summary: `Sustained CPU above 85% quota for >60s (latest ${sample.cpuPercent.toFixed(1)}%)`,
      });
    }

    if (
      (sample.memoryLimitBytes > 0 && sample.memoryBytes / sample.memoryLimitBytes >= 0.9) ||
      (sample.oomKillEvents ?? 0) > 0
    ) {
      alerts.push({
        signal: "memory_pressure",
        summary:
          (sample.oomKillEvents ?? 0) > 0
            ? `Container OOM kill detected (${sample.oomKillEvents} events)`
            : `Memory usage exceeded 90% of limit`,
      });
    }

    if (awakeSeconds > 900) {
      alerts.push({
        signal: "long_wake",
        summary: `Agent has remained continuously awake for ${Math.round(awakeSeconds / 60)}m`,
      });
    }

    return { alerts };
  }

  public getTelemetryRing(): Array<{
    readonly timestampMs: number;
    readonly cpuPercent: number;
    readonly memoryBytes: number;
    readonly memoryLimitBytes: number;
    readonly throttledPeriods: number;
    readonly awakeSeconds: number;
  }> {
    return this.storage.sql
      .exec(
        "SELECT ts_ms, cpu_percent, memory_bytes, memory_limit_bytes, throttled_periods, awake_seconds FROM telemetry_ring ORDER BY ts_ms ASC",
      )
      .toArray()
      .map((r) => ({
        timestampMs: Number(r["ts_ms"]),
        cpuPercent: Number(r["cpu_percent"]),
        memoryBytes: Number(r["memory_bytes"]),
        memoryLimitBytes: Number(r["memory_limit_bytes"]),
        throttledPeriods: Number(r["throttled_periods"]),
        awakeSeconds: Number(r["awake_seconds"]),
      }));
  }

  /** Registers or updates a schedule in DO SQLite and arms the earliest DO Alarm. */
  public async upsertSchedule(schedule: DoScheduleRecord): Promise<void> {
    this.storage.sql.exec(
      `INSERT OR REPLACE INTO schedules (id, kind, cron_expression, timezone, next_run_at_ms, enabled, prompt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      schedule.id,
      schedule.kind,
      schedule.cronExpression,
      schedule.timezone,
      schedule.nextRunAtMs,
      schedule.enabled ? 1 : 0,
      schedule.prompt,
    );
    await this.rearmAlarm();
  }

  public async deleteSchedule(scheduleId: string): Promise<void> {
    this.storage.sql.exec("DELETE FROM schedules WHERE id = ?", scheduleId);
    await this.rearmAlarm();
  }

  /** Evaluates due schedules on DO Alarm wakeup, checking pausedBudget BEFORE waking. */
  public async processDueAlarms(nowMs = Date.now()): Promise<{
    readonly due: ReadonlyArray<{
      readonly id: string;
      readonly prompt: string;
      readonly skippedBudget: boolean;
    }>;
  }> {
    const rows = this.storage.sql
      .exec(
        "SELECT id, kind, cron_expression, timezone, prompt FROM schedules WHERE enabled = 1 AND next_run_at_ms <= ?",
        nowMs,
      )
      .toArray();

    const due: Array<{
      readonly id: string;
      readonly prompt: string;
      readonly skippedBudget: boolean;
    }> = [];
    for (const row of rows) {
      const id = String(row["id"]);
      const kind = String(row["kind"]) as "cron" | "once";
      const prompt = String(row["prompt"]);
      const cronExpr = typeof row["cron_expression"] === "string" ? row["cron_expression"] : null;
      const tz = String(row["timezone"] || "UTC");

      due.push({ id, prompt, skippedBudget: this.pausedBudget });

      if (kind === "once") {
        this.storage.sql.exec("UPDATE schedules SET enabled = 0 WHERE id = ?", id);
      } else if (cronExpr) {
        const next = validateCronSchedule({
          expression: cronExpr,
          timezone: tz,
          minIntervalSeconds: 0,
          from: new Date(nowMs + 1000),
        });
        if (next.ok) {
          this.storage.sql.exec(
            "UPDATE schedules SET next_run_at_ms = ? WHERE id = ?",
            next.nextRunAt.getTime(),
            id,
          );
        } else {
          this.storage.sql.exec("UPDATE schedules SET enabled = 0 WHERE id = ?", id);
        }
      }
    }

    await this.rearmAlarm();
    return { due };
  }

  private async rearmAlarm(): Promise<void> {
    const rows = this.storage.sql
      .exec("SELECT MIN(next_run_at_ms) as next_ms FROM schedules WHERE enabled = 1")
      .toArray();
    const nextMs = rows[0]?.["next_ms"];
    if (typeof nextMs === "number" && Number.isFinite(nextMs) && nextMs > 0) {
      await this.storage.setAlarm(nextMs);
    } else {
      await this.storage.deleteAlarm();
    }
  }
}
