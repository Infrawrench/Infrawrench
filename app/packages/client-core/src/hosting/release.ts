/** Releases: deploy steps, retention, rollback and pruning. */
import { HOSTING_DEPLOY_STEPS } from "./types";
import type {
  HostingArtifactKind,
  HostingDeployStep,
  HostingDeployStepState,
  HostingRelease,
  HostingReleaseStatus,
  HostingRuntime,
} from "./types";

/** Every step `pending`. */
export function initialHostingSteps(): HostingDeployStepState[] {
  return HOSTING_DEPLOY_STEPS.map((step) => ({
    step,
    status: "pending",
    startedAt: null,
    finishedAt: null,
    message: null,
  }));
}

/**
 * Set one step's status; `running` stamps `startedAt`, `done`/`failed`/`skipped` `finishedAt`.
 *
 * `running` clears `finishedAt` (a retried step runs again); `pending` clears
 * both. A settled step that never ran keeps `startedAt` null, except `done`
 * and `failed`, which stamp it too when missing so a duration is always
 * readable. `message` replaces the step's message when given and keeps it
 * when left out; a step missing from `steps` is appended.
 */
export function setHostingStep(
  steps: readonly HostingDeployStepState[],
  step: HostingDeployStep,
  status: HostingDeployStepState["status"],
  at: string,
  message?: string | null,
): HostingDeployStepState[] {
  const update = (prior: HostingDeployStepState): HostingDeployStepState => {
    const next: HostingDeployStepState = { ...prior, status };
    if (status === "pending") {
      next.startedAt = null;
      next.finishedAt = null;
    } else if (status === "running") {
      next.startedAt = at;
      next.finishedAt = null;
    } else {
      next.finishedAt = at;
      if (status !== "skipped" && next.startedAt === null) next.startedAt = at;
    }
    if (message !== undefined) next.message = message;
    return next;
  };
  let found = false;
  const out = steps.map((s) => {
    if (s.step !== step) return { ...s };
    found = true;
    return update(s);
  });
  if (!found) {
    out.push(update({ step, status: "pending", startedAt: null, finishedAt: null, message: null }));
  }
  return out;
}

/**
 * The step in progress or next to run; null when every step is settled.
 *
 * A failed step stops the deploy, so after one nothing is next: null.
 */
export function currentHostingStep(
  steps: readonly HostingDeployStepState[],
): HostingDeployStep | null {
  const running = steps.find((s) => s.status === "running");
  if (running) return running.step;
  if (steps.some((s) => s.status === "failed")) return null;
  return steps.find((s) => s.status === "pending")?.step ?? null;
}

/** A release can be flipped back to while it is retained (or live, a no-op). */
export function hostingReleaseCanRollback(release: HostingRelease, now: number): boolean {
  if (release.status === "live") return true;
  if (release.status !== "retained" || !release.retainedUntil) return false;
  const until = Date.parse(release.retainedUntil);
  return Number.isFinite(until) && until > now;
}

/** When a release that stops being live at `endedAt` stops being addressable. */
export function hostingRetainedUntil(endedAt: number, skewWindowHours: number): number {
  return endedAt + Math.max(0, skewWindowHours) * 3_600_000;
}

/**
 * Which retained releases to prune now: past their window, or beyond
 * `maxRetained` (oldest first). Never the live one.
 *
 * A retained release with no `retainedUntil` (or one that does not parse) is
 * past its window. The newest `maxRetained` of what is left are kept. The
 * answer is in release-number order, oldest first.
 */
export function hostingReleasesToPrune(
  releases: readonly Pick<HostingRelease, "id" | "status" | "retainedUntil" | "number">[],
  input: { now: number; maxRetained: number },
): string[] {
  const retained = releases.filter((r) => r.status === "retained");
  const prune = new Set<string>();
  const inWindow: typeof retained = [];
  for (const release of retained) {
    const until = release.retainedUntil ? Date.parse(release.retainedUntil) : NaN;
    if (!Number.isFinite(until) || until <= input.now) prune.add(release.id);
    else inWindow.push(release);
  }
  const keep = Math.max(0, Math.floor(input.maxRetained));
  const newestFirst = [...inWindow].sort((a, b) => b.number - a.number);
  for (const release of newestFirst.slice(keep)) prune.add(release.id);
  return retained
    .filter((r) => prune.has(r.id))
    .sort((a, b) => a.number - b.number)
    .map((r) => r.id);
}

/** The runtime a build output runs on: a Workers bundle on Workers, assets static, else a VM. */
export function hostingRuntimeForArtifact(kind: HostingArtifactKind): HostingRuntime {
  switch (kind) {
    case "worker-bundle":
      return "workers";
    case "static-assets":
      return "static";
    case "container-image":
    case "zip":
      return "vm";
  }
}

/**
 * Terminal statuses never change again: `pruned`, `failed`, `cancelled`. A
 * live release becomes retained and a retained one pruned, so neither is.
 */
export function hostingReleaseSettled(status: HostingReleaseStatus): boolean {
  return status === "pruned" || status === "failed" || status === "cancelled";
}
