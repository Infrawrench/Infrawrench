/**
 * Cloudflare Durable Object export for `AgentContainerDO` (SQLite-backed).
 *
 * Owns both:
 *  1. Hot per-agent SQLite state ({@link AgentContainerEngine}): atomic budget
 *     reservations, loop breaker, Stripe meter remainders, telemetry ring, and
 *     Durable Object Alarms for zero-idle scheduled runs.
 *  2. Managed Cloudflare Container lifecycle (`this.ctx.container` under
 *     `scheduling_policy: "durable_object"`), while transparently supporting
 *     self-hosted `byo_runner` agents using the exact same proxy protocol.
 */
import { DurableObject } from "cloudflare:workers";
import type { DurableObjectState } from "@cloudflare/workers-types/index";
import type { InstanceTier } from "@infrawrench/wakebox-core";
import { proxyOrigin, type Env } from "./env";
import {
  AgentContainerEngine,
  type DoScheduleRecord,
  type DoStorageLike,
  type ReserveBudgetInput,
  type SettleBudgetInput,
  type TelemetrySampleInput,
} from "./do/agent-container-do";
import {
  DEFAULT_AGENT_CONTAINER_IMAGE,
  SUPERVISOR_PORT,
  sleepCloudflareContainer,
  startManagedOrByoContainer,
  type ContainerWakeResult,
} from "./do/cloudflare-container";

export interface WakeContainerOptions {
  readonly agentId: string;
  readonly runtimeMode: "managed" | "byo_runner";
  readonly instanceTier: InstanceTier;
  readonly egressPolicy: "public_internet" | "proxy_only";
  readonly idleTimeoutSeconds: number;
  readonly neverSleep?: boolean | undefined;
  readonly ttlSeconds?: number;
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export class AgentContainerDO extends DurableObject<Env> {
  private readonly engine: AgentContainerEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.engine = new AgentContainerEngine(ctx.storage as unknown as DoStorageLike);
    // A restarted Durable Object starts without the inactivity timeout that
    // the running Cloudflare Container was previously given.
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(async () => {
        const idleMs = await ctx.storage.get<number>("idleMs");
        if (idleMs) await container.setInactivityTimeout(idleMs);
      });
    }
  }

  public getState() {
    return {
      ...this.engine.getState(),
      containerRunning: this.ctx.container?.running ?? false,
    };
  }

  public wake(agentId: string, ttlSeconds = 3600) {
    return this.engine.wake(agentId, this.env.WAKEBOX_PROXY_SIGNING_KEY, Date.now(), ttlSeconds);
  }

  /**
   * Mints a fresh wake-epoch `PROXY_TOKEN` and starts the agent's Cloudflare
   * Container (for `runtimeMode: "managed"`) or returns the token for a
   * self-hosted `wakebox-runner` (`runtimeMode: "byo_runner"`).
   */
  public async wakeContainer(options: WakeContainerOptions): Promise<ContainerWakeResult> {
    const { wakeEpoch, proxyToken } = await this.engine.wake(
      options.agentId,
      this.env.WAKEBOX_PROXY_SIGNING_KEY,
      Date.now(),
      options.ttlSeconds ?? 3600,
    );
    const containerWithImages = this.ctx.container as
      (typeof this.ctx.container & { readonly images?: { readonly agent?: string } }) | undefined;
    const cfManagedImage = containerWithImages?.images?.agent || DEFAULT_AGENT_CONTAINER_IMAGE;
    return startManagedOrByoContainer(
      this.ctx.container,
      {
        agentId: options.agentId,
        runtimeMode: options.runtimeMode,
        instanceTier: options.instanceTier,
        egressPolicy: options.egressPolicy,
        idleTimeoutSeconds: options.idleTimeoutSeconds,
        neverSleep: options.neverSleep,
        proxyOrigin: proxyOrigin(this.env),
        proxyToken,
        wakeEpoch,
        image: cfManagedImage,
        ...(options.extraEnv ? { extraEnv: options.extraEnv } : {}),
      },
      async (idleMs) => {
        if (idleMs === null) {
          await this.ctx.storage.delete("idleMs");
        } else {
          await this.ctx.storage.put("idleMs", idleMs);
        }
      },
    );
  }

  /** Hot-updates the idle inactivity policy on an already-running container. */
  public async updateSleepPolicy(neverSleep: boolean, idleTimeoutSeconds: number): Promise<void> {
    if (neverSleep || idleTimeoutSeconds <= 0) {
      await this.ctx.storage.delete("idleMs");
      return;
    }
    const idleMs = Math.max(10, idleTimeoutSeconds) * 1000;
    await this.ctx.storage.put("idleMs", idleMs);
    if (this.ctx.container?.running) {
      await this.ctx.container.setInactivityTimeout(idleMs);
    }
  }

  public sleep() {
    return this.engine.sleep();
  }

  public async sleepContainer(): Promise<{
    readonly revokedEpoch: number;
    readonly awakeDurationSeconds: number;
    readonly stopped: boolean;
  }> {
    const { stopped } = await sleepCloudflareContainer(this.ctx.container, {
      gracefulCheckpoint: true,
    });
    const sleepState = this.engine.sleep();
    await this.ctx.storage.delete("idleMs");
    return { ...sleepState, stopped };
  }

  public async killContainer(): Promise<{
    readonly revokedEpoch: number;
    readonly awakeDurationSeconds: number;
    readonly stopped: boolean;
  }> {
    const sleepState = this.engine.sleep();
    const { stopped } = await sleepCloudflareContainer(this.ctx.container, {
      gracefulCheckpoint: false,
    });
    await this.ctx.storage.delete("idleMs");
    return { ...sleepState, stopped };
  }

  /** Runs a shell command inside the running Cloudflare Container under `/workspace`. */
  public async execCommand(
    command: string,
    cwd = "/workspace",
  ): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
    const container = this.ctx.container as
      | (typeof this.ctx.container & {
          exec?: (
            cmd: string[],
            opts?: { stdout?: string; stderr?: string },
          ) => Promise<{
            output(): Promise<{ exitCode: number; stdout: Uint8Array; stderr: Uint8Array }>;
          }>;
        })
      | undefined;
    if (!container?.running || typeof container.exec !== "function") {
      return { exitCode: 1, stdout: "", stderr: "Container is not running" };
    }
    const safeDir = cwd.startsWith("/") ? cwd : `/workspace/${cwd}`;
    const escapedDir = safeDir.replace(/'/g, "'\\''");
    const proc = await container.exec(
      ["sh", "-lc", `mkdir -p '${escapedDir}' && cd '${escapedDir}' && ${command}`],
      { stdout: "pipe", stderr: "pipe" },
    );
    const out = await proc.output();
    const decoder = new TextDecoder();
    return {
      exitCode: out.exitCode,
      stdout: decoder.decode(out.stdout).slice(0, 16_000),
      stderr: decoder.decode(out.stderr).slice(0, 8_000),
    };
  }

  /** Forwards an internal control request to `agent-supervisor` inside the Cloudflare Container. */
  public async fetchSupervisor(path: string, init?: RequestInit): Promise<Response> {
    const container = this.ctx.container;
    if (!container?.running) {
      return new Response(JSON.stringify({ error: "container_not_running" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    const normalized = path.startsWith("/") ? path : `/${path}`;
    const port = container.getTcpPort(SUPERVISOR_PORT);
    const res = await port.fetch(`http://127.0.0.1${normalized}`, init as never);
    return res as unknown as Response;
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
