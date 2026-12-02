/**
 * The release state machine: `build -> plan -> provision -> expand ->
 * upload -> flip -> retain`, one step at a time, each idempotent (a step run
 * twice, after a crash or a lost claim, finds what its first run did and
 * carries on from there).
 *
 * The machine owns the release's `steps`, `status`, `attempts`,
 * `next_step_at` and `error`; a step handler does its work and says how it
 * went. Every write the machine makes is guarded by the claim the deploy
 * pass took (`claimed_until`), so a release that was cancelled, or claimed
 * again after this worker stalled, is left alone. A handler that throws is
 * tried again with backoff, up to `MAX_ATTEMPTS`; an error that cannot get
 * better (a 4xx from an upstream) fails the release at once. A failed
 * release keeps everything it recorded (its plan, its deployments), so what
 * happened can be read, and the prune pass removes what it uploaded.
 *
 * Storage is injected (`ReleaseStore`), so tests drive the machine with an
 * in-memory store and fake handlers.
 */
import {
  currentHostingStep,
  setHostingStep,
  type HostingDeployStep,
  type HostingDeployStepState,
  type HostingReleaseStatus,
} from "@infrawrench/client-core";
import type { HostingReleaseRow } from "./store-shared.js";
import { describeError, retryableError } from "./http.js";

export type StepOutcome =
  /** The step finished; the next starts now. */
  | { kind: "done"; message?: string | null }
  /** Nothing to do for this release. */
  | { kind: "skipped"; message: string }
  /** Waiting on something outside (a build, a fleet boot): look again later. */
  | { kind: "wait"; afterMs: number; message?: string | null }
  /** The release cannot go on: fail it with this reason. */
  | { kind: "fail"; message: string }
  /** The plan is ready and the release stops at `planned` (plan-only), or an apply continues it. */
  | { kind: "planned"; message?: string | null };

export interface StepContext {
  release: HostingReleaseRow;
  now: Date;
}

export type StepHandler = (ctx: StepContext) => Promise<StepOutcome>;
export type StepHandlers = Record<HostingDeployStep, StepHandler>;

/** What the machine writes to a release. */
export interface ReleasePatch {
  steps?: HostingDeployStepState[];
  status?: HostingReleaseStatus;
  attempts?: number;
  nextStepAt?: Date | null;
  error?: string | null;
  claimedUntil?: Date | null;
  updatedAt?: Date;
}

export interface ReleaseStore {
  load(id: string): Promise<HostingReleaseRow | null>;
  /** Write `patch` when the release still holds `claim`; false when it does not. */
  save(id: string, claim: string, patch: ReleasePatch): Promise<boolean>;
}

/** Tries of one step before the release fails. */
export const MAX_ATTEMPTS = 8;
/** Steps one claim runs before handing the release back to the pass. */
export const MAX_STEPS_PER_CLAIM = 7;

/** Backoff after the `attempt`th failure: 10 s doubling, at most 10 minutes. */
export function backoffMs(attempt: number): number {
  return Math.min(600_000, 10_000 * 2 ** Math.max(0, attempt - 1));
}

/** The status a release shows while a step runs; null keeps what it has. */
export function statusForStep(step: HostingDeployStep): HostingReleaseStatus | null {
  switch (step) {
    case "build":
    case "plan":
      return "building";
    case "provision":
    case "expand":
    case "upload":
    case "flip":
      return "deploying";
    case "retain":
      return null;
  }
}

/** Statuses the machine moves; anything else is settled or waiting on a person. */
export const ACTIVE_STATUSES: readonly HostingReleaseStatus[] = ["building", "deploying", "live"];

export type AdvanceResult =
  "lost-claim" | "settled" | "waiting" | "retrying" | "failed" | "planned" | "finished" | "yielded";

/**
 * Run the release's steps from where it is until one waits, fails, the
 * release settles, or `MAX_STEPS_PER_CLAIM` steps ran.
 */
export async function advanceRelease(
  id: string,
  claim: string,
  store: ReleaseStore,
  handlers: StepHandlers,
  clock: () => Date = () => new Date(),
): Promise<AdvanceResult> {
  for (let i = 0; i < MAX_STEPS_PER_CLAIM; i++) {
    const release = await store.load(id);
    if (!release) return "settled";
    if (!ACTIVE_STATUSES.includes(release.status)) return "settled";
    const step = currentHostingStep(release.steps);
    const now = clock();
    const at = now.toISOString();
    if (step === null) {
      const ok = await store.save(id, claim, {
        nextStepAt: null,
        claimedUntil: null,
        updatedAt: now,
      });
      return ok ? "finished" : "lost-claim";
    }

    let steps = release.steps as HostingDeployStepState[];
    const state = steps.find((s) => s.step === step);
    if (!state || state.status !== "running") {
      steps = setHostingStep(steps, step, "running", at);
      const status = statusForStep(step);
      const ok = await store.save(id, claim, {
        steps,
        ...(status && status !== release.status ? { status } : {}),
        updatedAt: now,
      });
      if (!ok) return "lost-claim";
      release.steps = steps;
      if (status) release.status = status;
    }

    let outcome: StepOutcome;
    try {
      outcome = await handlers[step]({ release, now });
    } catch (err) {
      const attempts = release.attempts + 1;
      const message = describeError(err);
      if (!retryableError(err) || attempts >= MAX_ATTEMPTS) {
        const ok = await store.save(id, claim, {
          steps: setHostingStep(steps, step, "failed", clock().toISOString(), message),
          status: release.status === "live" ? "live" : "failed",
          attempts,
          error: message,
          nextStepAt: null,
          claimedUntil: null,
          updatedAt: clock(),
        });
        return ok ? "failed" : "lost-claim";
      }
      const ok = await store.save(id, claim, {
        steps: setHostingStep(
          steps,
          step,
          "running",
          state?.startedAt ?? at,
          `Retrying: ${message}`,
        ),
        attempts,
        nextStepAt: new Date(clock().getTime() + backoffMs(attempts)),
        claimedUntil: null,
        updatedAt: clock(),
      });
      return ok ? "retrying" : "lost-claim";
    }

    const done = clock();
    switch (outcome.kind) {
      case "wait": {
        const ok = await store.save(id, claim, {
          ...(outcome.message !== undefined
            ? {
                steps: setHostingStep(
                  steps,
                  step,
                  "running",
                  state?.startedAt ?? at,
                  outcome.message,
                ),
              }
            : {}),
          attempts: 0,
          nextStepAt: new Date(done.getTime() + outcome.afterMs),
          claimedUntil: null,
          updatedAt: done,
        });
        return ok ? "waiting" : "lost-claim";
      }
      case "fail": {
        // A failure after the flip (retain) leaves the release live: it serves.
        const live = release.status === "live";
        const ok = await store.save(id, claim, {
          steps: setHostingStep(steps, step, "failed", done.toISOString(), outcome.message),
          status: live ? "live" : "failed",
          error: outcome.message,
          nextStepAt: null,
          claimedUntil: null,
          updatedAt: done,
        });
        return ok ? "failed" : "lost-claim";
      }
      case "planned": {
        const ok = await store.save(id, claim, {
          steps: setHostingStep(steps, step, "done", done.toISOString(), outcome.message ?? null),
          status: "planned",
          attempts: 0,
          nextStepAt: null,
          claimedUntil: null,
          updatedAt: done,
        });
        return ok ? "planned" : "lost-claim";
      }
      case "done":
      case "skipped": {
        const status = outcome.kind === "done" ? "done" : "skipped";
        const ok = await store.save(id, claim, {
          steps: setHostingStep(steps, step, status, done.toISOString(), outcome.message ?? null),
          attempts: 0,
          updatedAt: done,
        });
        if (!ok) return "lost-claim";
        continue;
      }
    }
  }
  const ok = await store.save(id, claim, {
    nextStepAt: clock(),
    claimedUntil: null,
    updatedAt: clock(),
  });
  return ok ? "yielded" : "lost-claim";
}
