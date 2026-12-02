/**
 * Plain-English labels and formatters for hosting, for the surfaces that are
 * not React apps (the CLI, mobile, the editor extensions). Not translated:
 * gt-react is for the web and desktop UIs, which mark their own strings.
 */
import { hostingMetro } from "./locations";
import type {
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingDeployStep,
  HostingDeployStepState,
  HostingPlacement,
  HostingResolvedPlacement,
  HostingReleaseStatus,
  HostingRuntime,
  HostingScaling,
  HostingScalingPolicy,
  HostingServiceShape,
  HostingUsageMeter,
} from "./types";

/** `#14`. */
export function formatHostingReleaseNumber(number: number): string {
  return `#${number}`;
}

const RELEASE_STATUS_LABELS: Readonly<Record<HostingReleaseStatus, string>> = {
  building: "Building",
  planned: "Planned",
  deploying: "Deploying",
  live: "Live",
  retained: "Retained",
  pruned: "Pruned",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function hostingReleaseStatusLabel(status: HostingReleaseStatus): string {
  return RELEASE_STATUS_LABELS[status] ?? status;
}

/** How a status reads at a glance: for a colour, an icon or a terminal tint. */
export function hostingReleaseStatusTone(
  status: HostingReleaseStatus,
): "progress" | "success" | "neutral" | "danger" {
  switch (status) {
    case "building":
    case "planned":
    case "deploying":
      return "progress";
    case "live":
      return "success";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

const STEP_LABELS: Readonly<Record<HostingDeployStep, string>> = {
  build: "Build",
  plan: "Plan",
  provision: "Provision infrastructure",
  expand: "Expand migrations",
  upload: "Upload new versions",
  flip: "Switch traffic",
  retain: "Retain the previous release",
};

export function hostingDeployStepLabel(step: HostingDeployStep): string {
  return STEP_LABELS[step] ?? step;
}

const STEP_STATUS_LABELS: Readonly<Record<HostingDeployStepState["status"], string>> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
};

export function hostingStepStatusLabel(status: HostingDeployStepState["status"]): string {
  return STEP_STATUS_LABELS[status] ?? status;
}

const SHAPE_LABELS: Readonly<Record<HostingServiceShape, string>> = {
  request: "Request-driven",
  "always-on": "Always on",
  worker: "Background worker",
  cron: "Cron job",
  static: "Static site",
};

export function hostingShapeLabel(shape: HostingServiceShape): string {
  return SHAPE_LABELS[shape] ?? shape;
}

const RUNTIME_LABELS: Readonly<Record<HostingRuntime, string>> = {
  workers: "Workers",
  vm: "VM",
  static: "Static assets",
};

export function hostingRuntimeLabel(runtime: HostingRuntime): string {
  return RUNTIME_LABELS[runtime] ?? runtime;
}

const POLICY_LABELS: Readonly<Record<HostingScalingPolicy, string>> = {
  fluid: "Fluid (scales to zero)",
  persistent: "Persistent (always running)",
};

export function hostingScalingPolicyLabel(policy: HostingScalingPolicy): string {
  return POLICY_LABELS[policy] ?? policy;
}

/** `512 MiB`, `1.5 GiB`. */
export function formatHostingMemory(memoryMb: number): string {
  if (memoryMb >= 1024) {
    const gib = memoryMb / 1024;
    return `${Number.isInteger(gib) ? gib : gib.toFixed(1)} GiB`;
  }
  return `${memoryMb} MiB`;
}

/** `Fluid, 0-10 instances, 50 concurrent, 512 MiB, 0.5 vCPU`. */
export function describeHostingScaling(scaling: HostingScaling): string {
  const policy = scaling.policy === "fluid" ? "Fluid" : "Persistent";
  const instances =
    scaling.minInstances === scaling.maxInstances
      ? `${scaling.minInstances} instance${scaling.minInstances === 1 ? "" : "s"}`
      : `${scaling.minInstances}-${scaling.maxInstances} instances`;
  return `${policy}, ${instances}, ${scaling.targetConcurrency} concurrent, ${formatHostingMemory(scaling.memoryMb)}, ${scaling.cpus} vCPU`;
}

/**
 * A placement in words: `Infrawrench`, or the account's name and the
 * target, `prod (lambda)`, with any region override: `prod (lambda), eu-west-2`.
 * An account missing from `accountNames` reads as `Connected account`.
 */
export function hostingPlacementLabel(
  placement: HostingPlacement,
  accountNames: Readonly<Record<string, string>> = {},
): string {
  const region = placement.region ? `, ${placement.region}` : "";
  if (placement.kind === "infrawrench") return `Infrawrench${region}`;
  const name = accountNames[placement.accountId] ?? "Connected account";
  return `${name} (${placement.target})${region}`;
}

/**
 * Where a placement resolved, and why: `London (eu-west-2), 12 km from
 * London`, `... chosen by hand`, `... through the area's anchor`, `No region`,
 * or `Refused: <why>`. `metro` is the resolution's metro (id or name).
 */
export function describeHostingPlacement(
  resolved: HostingResolvedPlacement,
  metro?: string | null,
): string {
  if (resolved.refused) return `Refused: ${resolved.refused}`;
  if (!resolved.region) return "No region";
  const label =
    resolved.regionLabel && resolved.regionLabel !== resolved.region
      ? `${resolved.regionLabel} (${resolved.region})`
      : resolved.region;
  const from = metro ? (hostingMetro(metro)?.name ?? metro) : null;
  const distance =
    resolved.distanceKm !== null
      ? `, ${formatHostingDistance(resolved.distanceKm)}${from ? ` from ${from}` : ""}`
      : "";
  const why =
    resolved.reason === "override"
      ? ", chosen by hand"
      : resolved.reason === "anchor"
        ? ", through the area's anchor"
        : "";
  return `${label}${distance}${why}`;
}

/** `12 km`, `1,250 km`. */
export function formatHostingDistance(km: number): string {
  return `${String(Math.round(km)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} km`;
}

/** `450 ms`, `12 s`, `3 min 4 s`, `2 h 5 min`, `3 d 4 h`. */
export function formatHostingDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const s = seconds % 60;
    return s > 0 ? `${minutes} min ${s} s` : `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const m = minutes % 60;
    return m > 0 ? `${hours} h ${m} min` : `${hours} h`;
  }
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return h > 0 ? `${days} d ${h} h` : `${days} d`;
}

/** `just now`, `5 min ago`, `in 3 h`, `2 d ago`; `unknown` for a time that does not parse. */
export function formatHostingRelativeTime(at: string | number, now: number = Date.now()): string {
  const then = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(then)) return "unknown";
  const delta = then - now;
  const abs = Math.abs(delta);
  if (abs < 45_000) return "just now";
  const minutes = Math.round(abs / 60_000);
  let span: string;
  if (minutes < 60) span = `${minutes} min`;
  else if (minutes < 60 * 24) span = `${Math.round(minutes / 60)} h`;
  else span = `${Math.round(minutes / (60 * 24))} d`;
  return delta < 0 ? `${span} ago` : `in ${span}`;
}

/**
 * How long a release took from its first step starting to its last
 * finishing; null while nothing has finished.
 */
export function hostingReleaseDurationMs(steps: readonly HostingDeployStepState[]): number | null {
  const starts = steps
    .map((s) => (s.startedAt ? Date.parse(s.startedAt) : NaN))
    .filter(Number.isFinite);
  const ends = steps
    .map((s) => (s.finishedAt ? Date.parse(s.finishedAt) : NaN))
    .filter(Number.isFinite);
  if (starts.length === 0 || ends.length === 0) return null;
  return Math.max(0, Math.max(...ends) - Math.min(...starts));
}

/** `1.2 GB`, `340 MB`, `512 B` (decimal units, as the egress meter bills). */
export function formatHostingBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const shown = unit === 0 || value >= 100 ? Math.round(value) : Number(value.toFixed(1));
  return `${shown} ${units[unit]}`;
}

const METER_LABELS: Readonly<Record<HostingUsageMeter, string>> = {
  requests: "Requests",
  "cpu-ms": "Active CPU",
  "memory-gb-seconds": "Memory",
  "egress-bytes": "Egress",
  "retained-releases": "Retained releases",
  "database-storage-gb-hours": "Database storage",
};

export function hostingUsageMeterLabel(meter: HostingUsageMeter): string {
  return METER_LABELS[meter] ?? meter;
}

/** A meter's quantity in its own unit: `1.2M requests`, `3.4 h CPU`, `12 GB`. */
export function formatHostingUsageQuantity(meter: HostingUsageMeter, quantity: number): string {
  switch (meter) {
    case "requests":
      return `${formatHostingCount(quantity)} requests`;
    case "cpu-ms":
      return `${formatHostingDuration(quantity)} CPU`;
    case "memory-gb-seconds":
      return `${formatHostingCount(quantity)} GB-s`;
    case "egress-bytes":
      return formatHostingBytes(quantity);
    case "retained-releases":
      return `${formatHostingCount(quantity)} release-hours`;
    case "database-storage-gb-hours":
      return `${formatHostingCount(quantity)} GB-h`;
  }
}

/** `950`, `12.5K`, `1.2M`, `3.4B`. */
export function formatHostingCount(n: number): string {
  if (!Number.isFinite(n)) return "unknown";
  const abs = Math.abs(n);
  const scaled = (value: number, suffix: string) =>
    `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}${suffix}`;
  if (abs >= 1e9) return scaled(n / 1e9, "B");
  if (abs >= 1e6) return scaled(n / 1e6, "M");
  if (abs >= 1e3) return scaled(n / 1e3, "K");
  return String(Math.round(n));
}

/** `$1.23`, `$0.0042` (small amounts keep their first significant digits). */
export function formatHostingUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "unknown";
  if (amount !== 0 && Math.abs(amount) < 0.01) return `$${amount.toPrecision(2)}`;
  return `$${amount.toFixed(2)}`;
}

const DATABASE_KIND_LABELS: Readonly<Record<HostingDatabaseKind, string>> = {
  postgres: "Postgres",
  mysql: "MySQL",
  redis: "Redis",
  mongodb: "MongoDB",
  sqlite: "SQLite",
  "object-storage": "Object storage",
  queue: "Queue",
};

export function hostingDatabaseKindLabel(kind: HostingDatabaseKind): string {
  return DATABASE_KIND_LABELS[kind] ?? kind;
}

const DATABASE_SOURCE_LABELS: Readonly<Record<HostingDatabaseSource, string>> = {
  provisioned: "Provisioned by Infrawrench",
  provider: "In your provider",
  attached: "Attached existing",
};

export function hostingDatabaseSourceLabel(source: HostingDatabaseSource): string {
  return DATABASE_SOURCE_LABELS[source] ?? source;
}
