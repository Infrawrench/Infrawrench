/**
 * Shared types, pricing schedule, resource limit bounds, preview hostname
 * builders, and client helpers for Ombud one-click hosting.
 *
 * Lives in `@infrawrench/client-core` so the Infrawrench app (web, desktop,
 * mobile), the Ombud forge (`git/`), server-core, and the hosting router all
 * share one definition without pulling any forge package into desktop.
 */
import type { CloudFetch } from "./fetch";

/** Default preview wildcard domain for branch and project deployments. */
export const DEFAULT_HOSTING_PREVIEW_DOMAIN = "ombudpreviews.com";

/** Default container registry host (always managed on Ombud, never ejected). */
export const DEFAULT_HOSTING_REGISTRY_HOST = "registry.ombud.io";

/** Default path inside a repository for declarative hosting config. */
export const HOSTING_CONFIG_PATH = ".infrawrench/deploy.yml";

export const HOSTING_RUNTIMES = ["static", "worker", "hybrid"] as const;
export type HostingRuntime = (typeof HOSTING_RUNTIMES)[number];

export const HOSTING_PREVIEW_PROTECTIONS = ["auto", "public", "repo_members", "password"] as const;
export type HostingPreviewProtection = (typeof HOSTING_PREVIEW_PROTECTIONS)[number];

export const HOSTING_DEPLOYMENT_STATUSES = [
  "awaiting_approval",
  "queued",
  "analyzing",
  "building",
  "migrating",
  "deploying",
  "ready",
  "failed",
  "superseded",
  "pruned",
] as const;
export type HostingDeploymentStatus = (typeof HOSTING_DEPLOYMENT_STATUSES)[number];

export const HOSTING_EJECT_STATUSES = ["managed", "ejecting", "partial", "ejected"] as const;
export type HostingEjectStatus = (typeof HOSTING_EJECT_STATUSES)[number];

export const HOSTING_AWS_REGIONS = [
  "us-east-1",
  "us-east-2",
  "us-west-2",
  "eu-west-1",
  "eu-central-1",
  "ap-southeast-1",
  "ap-northeast-1",
] as const;
export type HostingAwsRegion = (typeof HOSTING_AWS_REGIONS)[number];

export const HOSTING_NEON_REGIONS = [
  "aws-us-east-1",
  "aws-us-east-2",
  "aws-us-west-2",
  "aws-eu-central-1",
  "aws-ap-southeast-1",
] as const;
export type HostingNeonRegion = (typeof HOSTING_NEON_REGIONS)[number];

export const HOSTING_USAGE_COMPONENTS = [
  "workers_requests",
  "workers_cpu_ms",
  "lambda_requests",
  "lambda_gb_seconds",
  "lambda_snapstart_cache_gb_seconds",
  "lambda_snapstart_restore_gb",
  "neon_cu_hours",
  "neon_storage_gib_hours",
  "registry_storage_gib_hours",
  "custom_domains",
] as const;
export type HostingUsageComponent = (typeof HOSTING_USAGE_COMPONENTS)[number];

/**
 * Pricing tier for a single hosting component.
 * Rates are denominated in USD micro-dollars ($1 = 1_000_000 micros) for exact
 * integer arithmetic with zero floating-point drift.
 */
export interface HostingComponentPrice {
  readonly component: HostingUsageComponent;
  readonly label: string;
  readonly category: "workers" | "lambda" | "neon" | "registry" | "domains";
  readonly unitLabel: string;
  /** Number of units per billing price block (e.g. 1_000_000 for "per million requests"). */
  readonly unitDivisor: number;
  /** Included monthly units per organization on a paid plan before overage starts. */
  readonly includedMonthlyUnits: number;
  /** Price per `unitDivisor` units above `includedMonthlyUnits`, in USD micro-dollars. */
  readonly priceMicrosPerBlock: number;
  /** Human-readable rate string shown in settings and docs. */
  readonly rateSummary: string;
  /** Whether ejecting this provider sets Infrawrench's charge to $0. */
  readonly ejectable: boolean;
}

/**
 * Reasonable, transparent per-component usage pricing for managed hosting.
 *
 * Each component passes through cloud cost with a modest operational margin:
 * - Cloudflare Workers: $0.35 / 1M requests + $0.025 / 1M CPU-ms (1M of each included)
 * - AWS Lambda SnapStart: $0.25 / 1M requests + $0.000020 / GB-s compute
 *   + $0.0000020 / GB-s SnapStart cache + $0.00018 / GB SnapStart restore
 * - Neon Postgres: $0.19 / CU-hour + $0.40 / GiB-month (25 CU-hr & 1 GiB included)
 * - Cloudflare Hyperdrive: $0 (included with managed hosting)
 * - Container Registry (R2): $0.05 / GiB-month over 5 GiB included (zero egress, never ejected)
 * - Custom Domains (Cloudflare for SaaS): $0.15 / domain / month over 5 included
 *
 * Ejected Workers, Neon, and AWS components are billed directly by the user's
 * own cloud accounts ($0 from Infrawrench).
 */
export const HOSTING_PRICING: Readonly<Record<HostingUsageComponent, HostingComponentPrice>> = {
  workers_requests: {
    component: "workers_requests",
    label: "Cloudflare Workers requests",
    category: "workers",
    unitLabel: "requests",
    unitDivisor: 1_000_000,
    includedMonthlyUnits: 1_000_000,
    priceMicrosPerBlock: 350_000, // $0.35 per 1M requests
    rateSummary: "$0.35 / 1M requests (1M included)",
    ejectable: true,
  },
  workers_cpu_ms: {
    component: "workers_cpu_ms",
    label: "Cloudflare Workers CPU time",
    category: "workers",
    unitLabel: "CPU-ms",
    unitDivisor: 1_000_000,
    includedMonthlyUnits: 1_000_000,
    priceMicrosPerBlock: 25_000, // $0.025 per 1M CPU-ms
    rateSummary: "$0.025 / 1M CPU-ms (1M included)",
    ejectable: true,
  },
  lambda_requests: {
    component: "lambda_requests",
    label: "AWS Lambda SnapStart invocations",
    category: "lambda",
    unitLabel: "invocations",
    unitDivisor: 1_000_000,
    includedMonthlyUnits: 100_000,
    priceMicrosPerBlock: 250_000, // $0.25 per 1M invocations
    rateSummary: "$0.25 / 1M requests (100k included)",
    ejectable: true,
  },
  lambda_gb_seconds: {
    component: "lambda_gb_seconds",
    label: "AWS Lambda compute duration",
    category: "lambda",
    unitLabel: "GB-seconds",
    unitDivisor: 1,
    includedMonthlyUnits: 50_000,
    priceMicrosPerBlock: 20, // $0.000020 per GB-second
    rateSummary: "$0.000020 / GB-s (50k GB-s included)",
    ejectable: true,
  },
  lambda_snapstart_cache_gb_seconds: {
    component: "lambda_snapstart_cache_gb_seconds",
    label: "AWS Lambda SnapStart snapshot cache",
    category: "lambda",
    unitLabel: "GB-seconds",
    unitDivisor: 1,
    includedMonthlyUnits: 100_000,
    priceMicrosPerBlock: 2, // $0.000002 per GB-second
    rateSummary: "$0.000002 / GB-s cached (100k included)",
    ejectable: true,
  },
  lambda_snapstart_restore_gb: {
    component: "lambda_snapstart_restore_gb",
    label: "AWS Lambda SnapStart restores",
    category: "lambda",
    unitLabel: "GB restored",
    unitDivisor: 1,
    includedMonthlyUnits: 50,
    priceMicrosPerBlock: 180, // $0.00018 per GB restored
    rateSummary: "$0.00018 / GB restored (50 GB included)",
    ejectable: true,
  },
  neon_cu_hours: {
    component: "neon_cu_hours",
    label: "Neon Postgres compute",
    category: "neon",
    unitLabel: "CU-hours",
    unitDivisor: 1,
    includedMonthlyUnits: 25,
    priceMicrosPerBlock: 190_000, // $0.19 per CU-hour
    rateSummary: "$0.19 / CU-hour (25 CU-hours included)",
    ejectable: true,
  },
  neon_storage_gib_hours: {
    component: "neon_storage_gib_hours",
    label: "Neon Postgres storage",
    category: "neon",
    unitLabel: "GiB-hours",
    // 730 hours per month -> $0.40 / GiB-month = ~$0.000548 / GiB-hour
    unitDivisor: 730,
    includedMonthlyUnits: 730, // 1 GiB-month included
    priceMicrosPerBlock: 400_000, // $0.40 per GiB-month
    rateSummary: "$0.40 / GiB-month (1 GiB included)",
    ejectable: true,
  },
  registry_storage_gib_hours: {
    component: "registry_storage_gib_hours",
    label: "Container registry storage (R2)",
    category: "registry",
    unitLabel: "GiB-hours",
    unitDivisor: 730,
    includedMonthlyUnits: 5 * 730, // 5 GiB-months included
    priceMicrosPerBlock: 50_000, // $0.05 per GiB-month, $0 egress
    rateSummary: "$0.05 / GiB-month, $0 egress (5 GiB included)",
    ejectable: false,
  },
  custom_domains: {
    component: "custom_domains",
    label: "Custom domains (Cloudflare for SaaS)",
    category: "domains",
    unitLabel: "domain-months",
    unitDivisor: 1,
    includedMonthlyUnits: 5,
    priceMicrosPerBlock: 150_000, // $0.15 per domain / month
    rateSummary: "$0.15 / domain / month (5 included)",
    ejectable: true,
  },
};

export const HOSTING_PRICING_LIST: ReadonlyArray<HostingComponentPrice> =
  HOSTING_USAGE_COMPONENTS.map((c) => HOSTING_PRICING[c]);

/** Compute billable units (above monthly free allowance) and cost in USD micro-dollars. */
export function calculateHostingComponentCost(
  component: HostingUsageComponent,
  totalUnits: number,
  includedAlreadyUsed = 0,
): { readonly billableUnits: number; readonly costMicros: number } {
  const spec = HOSTING_PRICING[component];
  const safeTotal = Math.max(0, Number.isFinite(totalUnits) ? totalUnits : 0);
  const remainingIncluded = Math.max(
    0,
    spec.includedMonthlyUnits - Math.max(0, includedAlreadyUsed),
  );
  const billableUnits = Math.max(0, safeTotal - remainingIncluded);
  const costMicros = Math.round((billableUnits / spec.unitDivisor) * spec.priceMicrosPerBlock);
  return { billableUnits, costMicros };
}

/** Format micro-dollars as a human-friendly USD string (e.g. "$1.25", "$0.00"). */
export function formatHostingMicros(costMicros: number): string {
  const dollars = Math.max(0, costMicros) / 1_000_000;
  if (dollars > 0 && dollars < 0.01) return "<$0.01";
  return `$${dollars.toFixed(2)}`;
}

/**
 * User-configurable Neon, AWS Lambda SnapStart, and platform limits.
 * Editable in Infrawrench Settings > Hosting (org-wide ceiling) and overridable
 * per repository up to the org's configured ceiling.
 */
export interface HostingLimits {
  // Neon Postgres limits
  readonly neonMinCu: number;
  readonly neonMaxCu: number;
  /** Seconds of inactivity before Neon auto-suspends compute. 0 = Neon default (300s), -1 = never suspend. */
  readonly neonSuspendTimeoutSeconds: number;
  readonly neonMaxStorageGb: number;
  readonly neonMaxPreviewBranches: number;
  readonly neonPreviewBranchTtlHours: number;
  /** Optional monthly Neon spend cap in USD cents (null = unlimited). */
  readonly neonMonthlyBudgetCents: number | null;
  readonly neonRegion: HostingNeonRegion;

  // AWS Lambda SnapStart limits
  readonly awsMemoryMb: number;
  readonly awsTimeoutSeconds: number;
  readonly awsMaxConcurrency: number;
  readonly awsSnapStartEnabled: boolean;
  readonly awsRegion: HostingAwsRegion;
  /** Optional monthly AWS Lambda spend cap in USD cents (null = unlimited). */
  readonly awsMonthlyBudgetCents: number | null;

  // Skew protection & preview defaults
  readonly skewProtectionMaxAgeSeconds: number;
  readonly maxRetainedVersions: number;
  readonly defaultPreviewProtection: HostingPreviewProtection;
  /** Optional total monthly hosting spend cap in USD cents (null = unlimited). */
  readonly monthlyHostingBudgetCents: number | null;
}

export const DEFAULT_HOSTING_LIMITS: HostingLimits = {
  neonMinCu: 0.25,
  neonMaxCu: 2,
  neonSuspendTimeoutSeconds: 300,
  neonMaxStorageGb: 10,
  neonMaxPreviewBranches: 10,
  neonPreviewBranchTtlHours: 168, // 7 days
  neonMonthlyBudgetCents: null,
  neonRegion: "aws-us-east-2",

  awsMemoryMb: 1024,
  awsTimeoutSeconds: 30,
  awsMaxConcurrency: 25,
  awsSnapStartEnabled: true,
  awsRegion: "us-east-2",
  awsMonthlyBudgetCents: null,

  skewProtectionMaxAgeSeconds: 86_400, // 24 hours
  maxRetainedVersions: 10,
  defaultPreviewProtection: "auto",
  monthlyHostingBudgetCents: null,
};

/** Hard safety bounds for user-configurable hosting limits. */
export const HOSTING_LIMIT_BOUNDS = {
  neonMinCu: { min: 0.25, max: 8, step: 0.25 },
  neonMaxCu: { min: 0.25, max: 16, step: 0.25 },
  neonSuspendTimeoutSeconds: { min: -1, max: 86_400 },
  neonMaxStorageGb: { min: 1, max: 500 },
  neonMaxPreviewBranches: { min: 0, max: 100 },
  neonPreviewBranchTtlHours: { min: 1, max: 720 },
  awsMemoryMb: { min: 128, max: 10_240 },
  awsTimeoutSeconds: { min: 1, max: 900 },
  awsMaxConcurrency: { min: 1, max: 1_000 },
  skewProtectionMaxAgeSeconds: { min: 300, max: 604_800 }, // 5 min to 7 days
  maxRetainedVersions: { min: 1, max: 50 },
  budgetCents: { min: 100, max: 100_000_000 }, // $1 to $1,000,000
} as const;

export const ALLOWED_NEON_CU_STEPS = [0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16] as const;

/** Validate a HostingLimits input, returning a human-readable error or null if valid. */
export function hostingLimitsError(limits: Partial<HostingLimits>): string | null {
  if (limits.neonMinCu !== undefined) {
    if (
      !Number.isFinite(limits.neonMinCu) ||
      limits.neonMinCu < HOSTING_LIMIT_BOUNDS.neonMinCu.min ||
      limits.neonMinCu > HOSTING_LIMIT_BOUNDS.neonMinCu.max
    ) {
      return `Neon min compute must be between ${HOSTING_LIMIT_BOUNDS.neonMinCu.min} and ${HOSTING_LIMIT_BOUNDS.neonMinCu.max} CU`;
    }
  }
  if (limits.neonMaxCu !== undefined) {
    if (
      !Number.isFinite(limits.neonMaxCu) ||
      limits.neonMaxCu < HOSTING_LIMIT_BOUNDS.neonMaxCu.min ||
      limits.neonMaxCu > HOSTING_LIMIT_BOUNDS.neonMaxCu.max
    ) {
      return `Neon max compute must be between ${HOSTING_LIMIT_BOUNDS.neonMaxCu.min} and ${HOSTING_LIMIT_BOUNDS.neonMaxCu.max} CU`;
    }
  }
  if (
    limits.neonMinCu !== undefined &&
    limits.neonMaxCu !== undefined &&
    limits.neonMinCu > limits.neonMaxCu
  ) {
    return "Neon minimum compute cannot exceed maximum compute";
  }
  if (limits.neonSuspendTimeoutSeconds !== undefined) {
    const t = limits.neonSuspendTimeoutSeconds;
    if (
      !Number.isInteger(t) ||
      (t !== -1 && t !== 0 && (t < 60 || t > HOSTING_LIMIT_BOUNDS.neonSuspendTimeoutSeconds.max))
    ) {
      return "Neon suspend timeout must be -1 (never), 0 (default 300s), or between 60 and 86400 seconds";
    }
  }
  if (limits.neonMaxStorageGb !== undefined) {
    const s = limits.neonMaxStorageGb;
    if (
      !Number.isInteger(s) ||
      s < HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.min ||
      s > HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.max
    ) {
      return `Neon max storage must be between ${HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.min} and ${HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.max} GiB`;
    }
  }
  if (limits.neonMaxPreviewBranches !== undefined) {
    const b = limits.neonMaxPreviewBranches;
    if (
      !Number.isInteger(b) ||
      b < HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.min ||
      b > HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.max
    ) {
      return `Max preview branches must be between ${HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.min} and ${HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.max}`;
    }
  }
  if (limits.neonPreviewBranchTtlHours !== undefined) {
    const h = limits.neonPreviewBranchTtlHours;
    if (
      !Number.isInteger(h) ||
      h < HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.min ||
      h > HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.max
    ) {
      return `Preview branch TTL must be between ${HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.min} and ${HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.max} hours`;
    }
  }
  if (limits.awsMemoryMb !== undefined) {
    const m = limits.awsMemoryMb;
    if (
      !Number.isInteger(m) ||
      m < HOSTING_LIMIT_BOUNDS.awsMemoryMb.min ||
      m > HOSTING_LIMIT_BOUNDS.awsMemoryMb.max
    ) {
      return `AWS Lambda memory must be between ${HOSTING_LIMIT_BOUNDS.awsMemoryMb.min} and ${HOSTING_LIMIT_BOUNDS.awsMemoryMb.max} MB`;
    }
  }
  if (limits.awsTimeoutSeconds !== undefined) {
    const t = limits.awsTimeoutSeconds;
    if (
      !Number.isInteger(t) ||
      t < HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.min ||
      t > HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.max
    ) {
      return `AWS Lambda timeout must be between ${HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.min} and ${HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.max} seconds`;
    }
  }
  if (limits.awsMaxConcurrency !== undefined) {
    const c = limits.awsMaxConcurrency;
    if (
      !Number.isInteger(c) ||
      c < HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.min ||
      c > HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.max
    ) {
      return `AWS Lambda max concurrency must be between ${HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.min} and ${HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.max}`;
    }
  }
  if (limits.skewProtectionMaxAgeSeconds !== undefined) {
    const s = limits.skewProtectionMaxAgeSeconds;
    if (
      !Number.isInteger(s) ||
      s < HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.min ||
      s > HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.max
    ) {
      return `Skew protection window must be between ${HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.min} and ${HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.max} seconds`;
    }
  }
  if (limits.maxRetainedVersions !== undefined) {
    const r = limits.maxRetainedVersions;
    if (
      !Number.isInteger(r) ||
      r < HOSTING_LIMIT_BOUNDS.maxRetainedVersions.min ||
      r > HOSTING_LIMIT_BOUNDS.maxRetainedVersions.max
    ) {
      return `Retained versions must be between ${HOSTING_LIMIT_BOUNDS.maxRetainedVersions.min} and ${HOSTING_LIMIT_BOUNDS.maxRetainedVersions.max}`;
    }
  }
  for (const [label, val] of [
    ["Neon monthly budget", limits.neonMonthlyBudgetCents],
    ["AWS monthly budget", limits.awsMonthlyBudgetCents],
    ["Hosting monthly budget", limits.monthlyHostingBudgetCents],
  ] as const) {
    if (val !== undefined && val !== null) {
      if (
        !Number.isInteger(val) ||
        val < HOSTING_LIMIT_BOUNDS.budgetCents.min ||
        val > HOSTING_LIMIT_BOUNDS.budgetCents.max
      ) {
        return `${label} must be between $1 and $1,000,000`;
      }
    }
  }
  if (
    limits.awsRegion !== undefined &&
    !(HOSTING_AWS_REGIONS as readonly string[]).includes(limits.awsRegion)
  ) {
    return `Unsupported AWS region: ${limits.awsRegion}`;
  }
  if (
    limits.neonRegion !== undefined &&
    !(HOSTING_NEON_REGIONS as readonly string[]).includes(limits.neonRegion)
  ) {
    return `Unsupported Neon region: ${limits.neonRegion}`;
  }
  if (
    limits.defaultPreviewProtection !== undefined &&
    !(HOSTING_PREVIEW_PROTECTIONS as readonly string[]).includes(limits.defaultPreviewProtection)
  ) {
    return `Unsupported preview protection mode: ${limits.defaultPreviewProtection}`;
  }
  return null;
}

/**
 * Clamp a repository's limit overrides so they never exceed the owning
 * organization's configured limits.
 */
export function clampRepoLimitsToOrg(
  org: HostingLimits,
  override: Partial<HostingLimits> | null | undefined,
): HostingLimits {
  if (!override) return org;
  const neonMaxCu = Math.min(org.neonMaxCu, override.neonMaxCu ?? org.neonMaxCu);
  const neonMinCu = Math.min(neonMaxCu, override.neonMinCu ?? org.neonMinCu);
  return {
    neonMinCu,
    neonMaxCu,
    neonSuspendTimeoutSeconds: override.neonSuspendTimeoutSeconds ?? org.neonSuspendTimeoutSeconds,
    neonMaxStorageGb: Math.min(
      org.neonMaxStorageGb,
      override.neonMaxStorageGb ?? org.neonMaxStorageGb,
    ),
    neonMaxPreviewBranches: Math.min(
      org.neonMaxPreviewBranches,
      override.neonMaxPreviewBranches ?? org.neonMaxPreviewBranches,
    ),
    neonPreviewBranchTtlHours: Math.min(
      org.neonPreviewBranchTtlHours,
      override.neonPreviewBranchTtlHours ?? org.neonPreviewBranchTtlHours,
    ),
    neonMonthlyBudgetCents: minNullable(
      org.neonMonthlyBudgetCents,
      override.neonMonthlyBudgetCents,
    ),
    neonRegion: override.neonRegion ?? org.neonRegion,
    awsMemoryMb: Math.min(org.awsMemoryMb, override.awsMemoryMb ?? org.awsMemoryMb),
    awsTimeoutSeconds: Math.min(
      org.awsTimeoutSeconds,
      override.awsTimeoutSeconds ?? org.awsTimeoutSeconds,
    ),
    awsMaxConcurrency: Math.min(
      org.awsMaxConcurrency,
      override.awsMaxConcurrency ?? org.awsMaxConcurrency,
    ),
    awsSnapStartEnabled:
      org.awsSnapStartEnabled && (override.awsSnapStartEnabled ?? org.awsSnapStartEnabled),
    awsRegion: override.awsRegion ?? org.awsRegion,
    awsMonthlyBudgetCents: minNullable(org.awsMonthlyBudgetCents, override.awsMonthlyBudgetCents),
    skewProtectionMaxAgeSeconds: Math.min(
      org.skewProtectionMaxAgeSeconds,
      override.skewProtectionMaxAgeSeconds ?? org.skewProtectionMaxAgeSeconds,
    ),
    maxRetainedVersions: Math.min(
      org.maxRetainedVersions,
      override.maxRetainedVersions ?? org.maxRetainedVersions,
    ),
    defaultPreviewProtection: override.defaultPreviewProtection ?? org.defaultPreviewProtection,
    monthlyHostingBudgetCents: minNullable(
      org.monthlyHostingBudgetCents,
      override.monthlyHostingBudgetCents,
    ),
  };
}

function minNullable(a: number | null, b: number | null | undefined): number | null {
  if (a === null && (b === null || b === undefined)) return null;
  if (a === null) return b ?? null;
  if (b === null || b === undefined) return a;
  return Math.min(a, b);
}

/** Deterministic 32-bit FNV-1a hash encoded as 6 base-36 chars for DNS collision resistance. */
function shortStableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(6, "0").slice(0, 6);
}

/** Convert an arbitrary string into a safe RFC-1123 DNS label fragment. */
export function sanitizeDnsLabel(input: string, maxLength = 40): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length === 0) return "app";
  if (cleaned.length <= maxLength && cleaned === input.toLowerCase()) {
    return cleaned;
  }
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const suffix = shortStableHash(input);
  const prefixLen = Math.max(1, maxLength - suffix.length - 1);
  const prefix = cleaned.slice(0, prefixLen).replace(/-+$/g, "") || "app";
  return `${prefix}-${suffix}`;
}

/** Build the canonical project slug used on `*.ombudpreviews.com` (`<repo>-<owner>`). */
export function hostingProjectSlug(owner: string, repo: string): string {
  const raw = `${repo}-${owner}`.toLowerCase();
  const base = sanitizeDnsLabel(raw, 36);
  // Avoid double-hyphen inside the project slug itself because `--` separates branch/deploy prefix.
  return base.replace(/--+/g, "-");
}

/** Production preview hostname: `<projectSlug>.ombudpreviews.com`. */
export function hostingProductionHostname(
  projectSlug: string,
  previewDomain: string = DEFAULT_HOSTING_PREVIEW_DOMAIN,
): string {
  return `${projectSlug}.${previewDomain}`;
}

/** Branch preview slug (guaranteed <= 24 chars, no `--`, collision-resistant when normalized). */
export function hostingBranchSlug(branch: string): string {
  const normalized = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/--+/g, "-");
  const suffix = shortStableHash(branch);
  if (normalized.length > 0 && normalized.length <= 24 && normalized === branch.toLowerCase()) {
    return normalized;
  }
  const prefix = (normalized || "branch").slice(0, 17).replace(/-+$/g, "") || "b";
  return `${prefix}-${suffix}`;
}

/**
 * Branch preview hostname: `<branchSlug>--<projectSlug>.ombudpreviews.com`.
 * Guaranteed valid RFC-1123 single label (<= 63 chars) so wildcard TLS (`*.ombudpreviews.com`) covers it!
 */
export function hostingBranchHostname(
  projectSlug: string,
  branch: string,
  previewDomain: string = DEFAULT_HOSTING_PREVIEW_DOMAIN,
): string {
  const bSlug = hostingBranchSlug(branch);
  const combined = `${bSlug}--${projectSlug}`;
  if (combined.length <= 63) {
    return `${combined}.${previewDomain}`;
  }
  const hash = shortStableHash(`${branch}:${projectSlug}`);
  const maxBranch = Math.max(4, 63 - projectSlug.length - 2 - 7);
  const trimmedBranch = bSlug.slice(0, maxBranch).replace(/-+$/g, "") || "br";
  return `${trimmedBranch}-${hash}--${projectSlug}.${previewDomain}`;
}

/** Immutable deployment preview hostname: `d-<shortId>--<projectSlug>.ombudpreviews.com`. */
export function hostingDeploymentHostname(
  projectSlug: string,
  shortId: string,
  previewDomain: string = DEFAULT_HOSTING_PREVIEW_DOMAIN,
): string {
  const cleanId =
    shortId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 12) || "0";
  return `d-${cleanId}--${projectSlug}.${previewDomain}`;
}

/** Org-level hosting settings payload returned by `/api/org/:orgId/hosting/settings`. */
export interface OrgHostingSettings {
  readonly organizationId: string;
  readonly limits: HostingLimits;
  readonly previewDomain: string;
  readonly registryHost: string;
  readonly pricing: ReadonlyArray<HostingComponentPrice>;
  readonly updatedAt: string | null;
}

export interface OrgHostingUsageLine {
  readonly component: HostingUsageComponent;
  readonly label: string;
  readonly category: HostingComponentPrice["category"];
  readonly unitLabel: string;
  readonly totalUnits: number;
  readonly includedUnits: number;
  readonly billableUnits: number;
  readonly estimatedCostMicros: number;
  readonly rateSummary: string;
}

export interface OrgHostingUsageSummary {
  readonly month: string;
  readonly lines: ReadonlyArray<OrgHostingUsageLine>;
  readonly totalEstimatedCostMicros: number;
  readonly activeProjects: number;
  readonly managedProjects: number;
  readonly ejectedProjects: number;
  readonly activePreviewBranches: number;
  readonly customDomains: number;
}

export interface OrgHostingProjectSummary {
  readonly id: string;
  readonly repositoryId: string;
  readonly repositoryFullName: string;
  readonly slug: string;
  readonly runtime: HostingRuntime;
  readonly productionUrl: string;
  readonly ejectStatus: HostingEjectStatus;
  readonly cloudflareEjected: boolean;
  readonly neonEjected: boolean;
  readonly awsEjected: boolean;
  readonly previewProtection: HostingPreviewProtection;
  readonly activePreviewBranches: number;
  readonly customDomainCount: number;
  readonly lastDeployedAt: string | null;
}

export async function fetchOrgHostingSettings(
  api: CloudFetch,
  orgId: string,
): Promise<OrgHostingSettings> {
  const res = await api.org<OrgHostingSettings>(orgId, "/hosting/settings");
  if (!res) throw new Error("The server sent no hosting settings");
  return res;
}

export async function updateOrgHostingSettings(
  api: CloudFetch,
  orgId: string,
  limits: Partial<HostingLimits>,
): Promise<OrgHostingSettings> {
  const res = await api.org<OrgHostingSettings>(orgId, "/hosting/settings", {
    method: "PUT",
    body: JSON.stringify(limits),
  });
  if (!res) throw new Error("The server sent no hosting settings");
  return res;
}

export async function fetchOrgHostingUsage(
  api: CloudFetch,
  orgId: string,
  month?: string,
): Promise<OrgHostingUsageSummary> {
  const query = month ? `?month=${encodeURIComponent(month)}` : "";
  const res = await api.org<OrgHostingUsageSummary>(orgId, `/hosting/usage${query}`);
  if (!res) throw new Error("The server sent no hosting usage");
  return res;
}

export async function fetchOrgHostingProjects(
  api: CloudFetch,
  orgId: string,
): Promise<ReadonlyArray<OrgHostingProjectSummary>> {
  const res = await api.org<{ projects: OrgHostingProjectSummary[] }>(orgId, "/hosting/projects");
  return res?.projects ?? [];
}
