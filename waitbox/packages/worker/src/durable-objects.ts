/**
 * Cloudflare Durable Object export for `AgentContainerDO` (SQLite-backed).
 * Wraps {@link AgentContainerEngine} and handles DO Alarms for zero-idle
 * scheduled agent triggers.
 */
import { DurableObject } from "cloudflare:workers";
import type { DurableObjectState } from "@cloudflare/workers-types/index";
import type { Env } from "./env";
import {
  AgentContainerEngine,
  type DoScheduleRecord,
  type DoStorageLike,
  type ReserveBudgetInput,
  type SettleBudgetInput,
  type TelemetrySampleInput,
} from "./do/agent-container-do";

export class AgentContainerDO extends DurableObject<Env> {
  private readonly engine: AgentContainerEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.engine = new AgentContainerEngine(ctx.storage as unknown as DoStorageLike);
  }

  public getState() {
    return this.engine.getState();
  }

  public wake(agentId: string, ttlSeconds = 3600) {
    return this.engine.wake(agentId, this.env.WAITBOX_PROXY_SIGNING_KEY, Date.now(), ttlSeconds);
  }

  public sleep() {
    return this.engine.sleep();
  }

  public resumeFromBudgetPause() {
    this.engine.resumeFromBudgetPause();
    return { ok: true as const };
  }

  public reserveBudget(input: ReserveBudgetInput) {
    return this.engine.reserveBudget(input);
  }

  public settleBudget(input: SettleBudgetInput) {
    return this.engine.settleBudget(input);
  }

  public checkToolRateLimit(toolName: string, maxCallsPerMinute: number) {
    return this.engine.checkToolRateLimit(toolName, maxCallsPerMinute);
  }

  public recordToolOutcome(toolName: string, errorSignature: string | null) {
    this.engine.recordToolOutcome(toolName, errorSignature);
  }

  public accumulateStripeMeter(
    ruleId: string,
    rawUnits: number,
    unitDivisor: number,
    markupBps: number,
  ) {
    return this.engine.accumulateStripeMeter(ruleId, rawUnits, unitDivisor, markupBps);
  }

  public ingestTelemetry(sample: TelemetrySampleInput) {
    return this.engine.ingestTelemetry(sample);
  }

  public getTelemetryRing() {
    return this.engine.getTelemetryRing();
  }

  public upsertSchedule(schedule: DoScheduleRecord) {
    return this.engine.upsertSchedule(schedule);
  }

  public deleteSchedule(scheduleId: string) {
    return this.engine.deleteSchedule(scheduleId);
  }

  override async alarm(): Promise<void> {
    const { due } = await this.engine.processDueAlarms(Date.now());
    for (const item of due) {
      if (item.skippedBudget) {
        await this.env.ALERTS.send({
          orgId: "unknown",
          agentId: this.ctx.id.toString(),
          ruleId: null,
          signal: "budget_threshold",
          state: "firing",
          summary: `Scheduled run "${item.id}" skipped because agent is paused on budget.`,
          details: { scheduleId: item.id },
        });
      }
    }
  }
}
