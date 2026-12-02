/**
 * What the engine keeps on a release between steps, in `hosting_releases.plan_input`:
 * the `HostingPlanInput` the plan was diffed from (so the next release diffs
 * against it) plus the engine's own working record under `engine`. Nothing
 * here is a secret: variables are references and digests.
 */
import type {
  HostingLocationResolution,
  HostingPlanInput,
  HostingTargetLimits,
} from "@infrawrench/client-core";
import type { DesiredConfig } from "./desired.js";

export interface EngineMigration {
  serviceId: string;
  /** Unique per service and command: `<service>:<sha256 prefix of the command>`. */
  name: string;
  command: string;
  phase: "expand" | "contract";
}

export interface EngineState {
  version: 1;
  desired: DesiredConfig;
  /** Set by the plan step. */
  resolution: HostingLocationResolution | null;
  /** Placement key to the region it resolved to (null: the target has no regions). */
  regions: Record<string, string | null>;
  /** Placement key to its declared limits. */
  limits: Record<string, HostingTargetLimits>;
  migrations: EngineMigration[];
  /** The CI run of this release's expand migrations. */
  expandRunId: string | null;
}

export type StoredPlanInput = HostingPlanInput & { engine?: EngineState };

/** The engine's record of a release, or null before the build step wrote one. */
export function engineStateOf(planInput: unknown): EngineState | null {
  if (typeof planInput !== "object" || planInput === null) return null;
  const engine = (planInput as { engine?: unknown }).engine;
  if (typeof engine !== "object" || engine === null) return null;
  return (engine as EngineState).version === 1 ? (engine as EngineState) : null;
}

/** The diffable half of a stored plan input, or null. */
export function planInputOf(planInput: unknown): HostingPlanInput | null {
  if (typeof planInput !== "object" || planInput === null) return null;
  const p = planInput as Partial<HostingPlanInput>;
  if (!Array.isArray(p.services) || !Array.isArray(p.variables)) return null;
  const { engine: _engine, ...rest } = planInput as StoredPlanInput;
  return rest as HostingPlanInput;
}

/** An empty plan input carrying the engine's record (before the plan step fills the rest). */
export function withEngineState(planInput: unknown, engine: EngineState): StoredPlanInput {
  const base = planInputOf(planInput) ?? {
    services: [],
    routeTable: null,
    variables: [],
    domains: [],
    resources: [],
    migrations: [],
  };
  return { ...base, engine };
}
