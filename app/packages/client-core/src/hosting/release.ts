/** Releases: deploy steps, retention, rollback and pruning. */
import type {
  HostingArtifactKind,
  HostingDeployStep,
  HostingDeployStepState,
  HostingRelease,
  HostingReleaseStatus,
  HostingRuntime,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** Every step `pending`. */
export function initialHostingSteps(): HostingDeployStepState[] {
  return TODO();
}

/** Set one step's status; `running` stamps `startedAt`, `done`/`failed`/`skipped` `finishedAt`. */
export function setHostingStep(
  steps: readonly HostingDeployStepState[],
  step: HostingDeployStep,
  status: HostingDeployStepState["status"],
  at: string,
  message?: string | null,
): HostingDeployStepState[] {
  return TODO();
}

/** The step in progress or next to run; null when every step is settled. */
export function currentHostingStep(
  steps: readonly HostingDeployStepState[],
): HostingDeployStep | null {
  return TODO();
}

/** A release can be flipped back to while it is retained (or live, a no-op). */
export function hostingReleaseCanRollback(release: HostingRelease, now: number): boolean {
  return TODO();
}

/** When a release that stops being live at `endedAt` stops being addressable. */
export function hostingRetainedUntil(endedAt: number, skewWindowHours: number): number {
  return TODO();
}

/**
 * Which retained releases to prune now: past their window, or beyond
 * `maxRetained` (oldest first). Never the live one.
 */
export function hostingReleasesToPrune(
  releases: readonly Pick<HostingRelease, "id" | "status" | "retainedUntil" | "number">[],
  input: { now: number; maxRetained: number },
): string[] {
  return TODO();
}

/** The runtime a build output runs on: a Workers bundle on Workers, assets static, else a VM. */
export function hostingRuntimeForArtifact(kind: HostingArtifactKind): HostingRuntime {
  return TODO();
}

/** Terminal statuses never change again. */
export function hostingReleaseSettled(status: HostingReleaseStatus): boolean {
  return TODO();
}
