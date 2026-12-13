/**
 * Versioned LLM pricing tables, virtual provider routing, managed container
 * compute rates (powered by Cloudflare Containers), and plan allowances.
 *
 * All monetary figures are stored in integer micro-USD (1 USD = 1_000_000) to
 * avoid floating-point drift during atomic budget reservations and Stripe
 * Billing Meter carry-forward math.
 */

export const PRICING_VERSION = "2026-12-12";

export type ProviderFamily = "anthropic" | "openai" | "google";
export type VirtualProviderId = "proxy-anthropic" | "proxy-openai" | "proxy-google";
export type ModelTier = "frontier" | "flagship" | "balanced" | "fast";
export type InstanceTier =
  "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";

export interface ModelPricingEntry {
  readonly id: string;
  readonly provider: ProviderFamily;
  readonly upstreamModel: string;
  readonly displayName: string;
  readonly tier: ModelTier;
  readonly tagline: string;
  /** Maximum context window in tokens. */
  readonly contextWindowTokens: number;
  /** Micro-USD per 1,000,000 input tokens. */
  readonly inputPer1M: number;
  /** Micro-USD per 1,000,000 output tokens. */
  readonly outputPer1M: number;
  /** Micro-USD per 1,000,000 cache-read input tokens. */
  readonly cachedInputPer1M: number;
  /** Micro-USD per 1,000,000 cache-creation input tokens. */
  readonly cacheCreationPer1M: number;
  /** Micro-USD per 1,000,000 reasoning tokens (falls back to outputPer1M if omitted). */
  readonly reasoningPer1M: number;
  readonly defaultMaxOutputTokens: number;
}

export const MODEL_CATALOG: ReadonlyArray<ModelPricingEntry> = [
  {
    id: "anthropic/claude-sonnet-5-5",
    provider: "anthropic",
    upstreamModel: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    tier: "balanced",
    tagline: "Fast everyday coding and multi-step tool use",
    contextWindowTokens: 1_000_000,
    inputPer1M: 2_000_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 100_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "anthropic/claude-opus-5-5",
    provider: "anthropic",
    upstreamModel: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    tier: "flagship",
    tagline: "Deep reasoning, architecture, and complex reviews",
    contextWindowTokens: 1_000_000,
    inputPer1M: 4_000_000,
    outputPer1M: 20_000_000,
    cachedInputPer1M: 200_000,
    cacheCreationPer1M: 5_000_000,
    reasoningPer1M: 20_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "anthropic/claude-fable-5-2",
    provider: "anthropic",
    upstreamModel: "claude-fable-5-2",
    displayName: "Claude Fable 5.2",
    tier: "frontier",
    tagline: "Frontier intelligence for long-horizon tasks",
    contextWindowTokens: 1_000_000,
    inputPer1M: 8_000_000,
    outputPer1M: 40_000_000,
    cachedInputPer1M: 200_000,
    cacheCreationPer1M: 10_000_000,
    reasoningPer1M: 40_000_000,
    defaultMaxOutputTokens: 32768,
  },
  {
    id: "anthropic/claude-haiku-5-5",
    provider: "anthropic",
    upstreamModel: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    tier: "fast",
    tagline: "Ultra-low-cost routing, triage, and quick edits",
    contextWindowTokens: 1_000_000,
    inputPer1M: 100_000,
    outputPer1M: 500_000,
    cachedInputPer1M: 10_000,
    cacheCreationPer1M: 125_000,
    reasoningPer1M: 500_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "openai/gpt-6.3-astra",
    provider: "openai",
    upstreamModel: "gpt-6.3-astra",
    displayName: "GPT-6.3 Astra",
    tier: "frontier",
    tagline: "Persistent reasoning and native multimodal flagship",
    contextWindowTokens: 1_050_000,
    inputPer1M: 8_000_000,
    outputPer1M: 40_000_000,
    cachedInputPer1M: 400_000,
    cacheCreationPer1M: 10_000_000,
    reasoningPer1M: 40_000_000,
    defaultMaxOutputTokens: 32768,
  },
  {
    id: "openai/gpt-6.2-sol",
    provider: "openai",
    upstreamModel: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    tier: "balanced",
    tagline: "Balanced reasoning and throughput for daily agents",
    contextWindowTokens: 400_000,
    inputPer1M: 2_000_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 100_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "openai/gpt-6-luna",
    provider: "openai",
    upstreamModel: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    tier: "fast",
    tagline: "High-throughput lightweight execution",
    contextWindowTokens: 256_000,
    inputPer1M: 100_000,
    outputPer1M: 500_000,
    cachedInputPer1M: 10_000,
    cacheCreationPer1M: 125_000,
    reasoningPer1M: 500_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "google/gemini-4-carbon",
    provider: "google",
    upstreamModel: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    tier: "flagship",
    tagline: "Long-horizon agentic workflows and deep analysis",
    contextWindowTokens: 1_000_000,
    inputPer1M: 4_000_000,
    outputPer1M: 20_000_000,
    cachedInputPer1M: 200_000,
    cacheCreationPer1M: 5_000_000,
    reasoningPer1M: 20_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "google/gemini-4-argon",
    provider: "google",
    upstreamModel: "gemini-4-argon",
    displayName: "Gemini 4 Argon",
    tier: "flagship",
    tagline: "Software engineering and scientific reasoning",
    contextWindowTokens: 1_000_000,
    inputPer1M: 4_000_000,
    outputPer1M: 20_000_000,
    cachedInputPer1M: 200_000,
    cacheCreationPer1M: 5_000_000,
    reasoningPer1M: 20_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "google/gemini-3.8-flash",
    provider: "google",
    upstreamModel: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    tier: "fast",
    tagline: "High-speed multimodal coding and utility tasks",
    contextWindowTokens: 1_000_000,
    inputPer1M: 750_000,
    outputPer1M: 3_750_000,
    cachedInputPer1M: 75_000,
    cacheCreationPer1M: 937_500,
    reasoningPer1M: 3_750_000,
    defaultMaxOutputTokens: 8192,
  },
];

const MODEL_BY_ID = new Map<string, ModelPricingEntry>(
  MODEL_CATALOG.flatMap((entry) => [
    [entry.id, entry] as const,
    [entry.upstreamModel, entry] as const,
  ]),
);

const DEFAULT_FALLBACK_PRICING: Record<
  ProviderFamily,
  Omit<ModelPricingEntry, "id" | "upstreamModel" | "displayName">
> = {
  anthropic: {
    provider: "anthropic",
    tier: "balanced",
    tagline: "Custom Anthropic model",
    contextWindowTokens: 1_000_000,
    inputPer1M: 2_000_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 100_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 16384,
  },
  openai: {
    provider: "openai",
    tier: "balanced",
    tagline: "Custom OpenAI model",
    contextWindowTokens: 400_000,
    inputPer1M: 2_000_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 100_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 16384,
  },
  google: {
    provider: "google",
    tier: "flagship",
    tagline: "Custom Google Gemini model",
    contextWindowTokens: 1_000_000,
    inputPer1M: 4_000_000,
    outputPer1M: 20_000_000,
    cachedInputPer1M: 200_000,
    cacheCreationPer1M: 5_000_000,
    reasoningPer1M: 20_000_000,
    defaultMaxOutputTokens: 16384,
  },
};

export interface ParsedModelSpec {
  readonly canonicalId: string;
  readonly provider: ProviderFamily;
  readonly virtualProviderId: VirtualProviderId;
  readonly upstreamModel: string;
  readonly pricing: ModelPricingEntry;
}

export function virtualProviderFor(provider: ProviderFamily): VirtualProviderId {
  switch (provider) {
    case "anthropic":
      return "proxy-anthropic";
    case "openai":
      return "proxy-openai";
    case "google":
      return "proxy-google";
  }
}

/**
 * Resolves a customer model string such as `"anthropic/claude-sonnet-5-5"` or
 * `"openai/gpt-6.3-astra"` into its upstream provider family, virtual OpenCode
 * provider ID (`proxy-anthropic`, `proxy-openai`, `proxy-google`), real
 * upstream model name, and pricing entry.
 */
export function parseModelSpec(model: string): ParsedModelSpec {
  const trimmed = model.trim();
  const known = MODEL_BY_ID.get(trimmed);
  if (known) {
    return {
      canonicalId: known.id,
      provider: known.provider,
      virtualProviderId: virtualProviderFor(known.provider),
      upstreamModel: known.upstreamModel,
      pricing: known,
    };
  }

  const slash = trimmed.indexOf("/");
  if (slash > 0) {
    const prefix = trimmed.slice(0, slash).toLowerCase();
    const rest = trimmed.slice(slash + 1).trim();
    if ((prefix === "anthropic" || prefix === "openai" || prefix === "google") && rest.length > 0) {
      const fallback = DEFAULT_FALLBACK_PRICING[prefix];
      return {
        canonicalId: `${prefix}/${rest}`,
        provider: prefix,
        virtualProviderId: virtualProviderFor(prefix),
        upstreamModel: rest,
        pricing: {
          ...fallback,
          id: `${prefix}/${rest}`,
          upstreamModel: rest,
          displayName: rest,
        },
      };
    }
  }

  throw new Error(`Unsupported model "${model}": expected "<anthropic|openai|google>/<model-id>"`);
}

export interface LlmTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheCreationTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
}

/** Computes exact integer micro-USD cost (rounded up to protect hard caps). */
export function computeLlmCostMicroUsd(model: string, usage: LlmTokenUsage): number {
  const { pricing } = parseModelSpec(model);
  const input = Math.max(0, usage.inputTokens);
  const output = Math.max(0, usage.outputTokens);
  const cached = Math.max(0, usage.cachedInputTokens ?? 0);
  const cacheCreate = Math.max(0, usage.cacheCreationTokens ?? 0);
  const reasoning = Math.max(0, usage.reasoningTokens ?? 0);

  const exact =
    (input * pricing.inputPer1M +
      output * pricing.outputPer1M +
      cached * pricing.cachedInputPer1M +
      cacheCreate * pricing.cacheCreationPer1M +
      reasoning * pricing.reasoningPer1M) /
    1_000_000;

  return Math.ceil(exact);
}

/**
 * Computes conservative pre-flight reservation in micro-USD before forwarding
 * an LLM request upstream: `estimatedInputCost + maxOutputTokens * outputPrice`.
 */
export function estimatePreflightCostMicroUsd(
  model: string,
  estimatedInputTokens: number,
  maxOutputTokens?: number,
): number {
  const { pricing } = parseModelSpec(model);
  const outputBudget = Math.max(1, maxOutputTokens ?? pricing.defaultMaxOutputTokens);
  return computeLlmCostMicroUsd(model, {
    inputTokens: Math.max(1, estimatedInputTokens),
    outputTokens: outputBudget,
  });
}

/**
 * Managed container compute rates (powered by Cloudflare Containers,
 * billed in 10ms increments only while awake).
 */
export const MANAGED_COMPUTE_RATES = {
  /** $0.000015 / active vCPU-sec = 15 micro-USD / active vCPU-sec */
  activeVcpuMicroUsdPerSec: 15,
  /** $0.0000019 / GiB-sec = 1.9 micro-USD / GiB-sec */
  allocatedRamMicroUsdPerGibSec: 1.9,
  /** $0.000000052 / GB-sec = 0.052 micro-USD / GB-sec */
  allocatedDiskMicroUsdPerGbSec: 0.052,
  /** $0.018 / GB egress (first 100 GB/mo free) */
  egressMicroUsdPerGb: 18_000,
  /** $0.05 / GB-mo R2 snapshots (first 5 GB/mo free) */
  snapshotMicroUsdPerGbMonth: 50_000,
  /** $2.00 / machine / month base fee */
  machineBaseFeeMicroUsdPerMonth: 2_000_000,
  /** @deprecated alias for machineBaseFeeMicroUsdPerMonth */
  agentBaseFeeMicroUsdPerMonth: 2_000_000,
  /** $1.00 / 100,000 centralized memories / month (first 10,000 free) */
  memoriesPer100kMicroUsdPerMonth: 1_000_000,
  /** $0.25 / 100,000 memory ops (first 25,000 free) */
  memoryOpsPer100kMicroUsd: 250_000,
  /** $0.10 / 10,000 semantic vector writes or queries */
  semanticOpsPer10kMicroUsd: 100_000,
  /** $0.50 / million proxy/MCP/cron requests (first 100,000 free) */
  proxyRequestsPerMillionMicroUsd: 500_000,
} as const;

/** First 30 awake hours/month per machine bill at standard hourly rates; hours past 30h down-ramp sharply. */
export const COMPUTE_DOWNRAMP_THRESHOLD_HOURS = 30;
export const COMPUTE_DOWNRAMP_THRESHOLD_SECONDS = COMPUTE_DOWNRAMP_THRESHOLD_HOURS * 3600;
/** Standard 24/7 month length (365 * 24 / 12 = 730 hours). */
export const HOURS_PER_MONTH = 730;

export interface InstanceTierSpec {
  readonly id: InstanceTier;
  readonly vcpus: number;
  readonly ramGib: number;
  readonly diskGb: number;
  readonly cfListHourlyUsd: number;
  /** Standard awake hourly rate for the first 30 hours per billing month. */
  readonly wakeboxHourlyUsd: number;
  /** Down-ramped awake hourly rate after 30 hours per billing month (~53% off). */
  readonly after30hHourlyUsd: number;
  /** Estimated 24/7 full-month (730h) compute cost: 30h standard + 700h down-ramped. */
  readonly monthly24x7Usd: number;
}

export const INSTANCE_TIERS: ReadonlyArray<InstanceTierSpec> = [
  {
    id: "lite",
    vcpus: 0.0625,
    ramGib: 0.25,
    diskGb: 2,
    cfListHourlyUsd: 0.0039,
    wakeboxHourlyUsd: 0.0029,
    after30hHourlyUsd: 0.0014,
    monthly24x7Usd: 1.07,
  },
  {
    id: "basic",
    vcpus: 0.25,
    ramGib: 1,
    diskGb: 4,
    cfListHourlyUsd: 0.0145,
    wakeboxHourlyUsd: 0.011,
    after30hHourlyUsd: 0.0052,
    monthly24x7Usd: 3.97,
  },
  {
    id: "standard-1",
    vcpus: 0.5,
    ramGib: 4,
    diskGb: 8,
    cfListHourlyUsd: 0.047,
    wakeboxHourlyUsd: 0.0356,
    after30hHourlyUsd: 0.0167,
    monthly24x7Usd: 12.76,
  },
  {
    id: "standard-2",
    vcpus: 1,
    ramGib: 6,
    diskGb: 12,
    cfListHourlyUsd: 0.075,
    wakeboxHourlyUsd: 0.0568,
    after30hHourlyUsd: 0.0266,
    monthly24x7Usd: 20.32,
  },
  {
    id: "standard-3",
    vcpus: 2,
    ramGib: 8,
    diskGb: 16,
    cfListHourlyUsd: 0.112,
    wakeboxHourlyUsd: 0.0847,
    after30hHourlyUsd: 0.0396,
    monthly24x7Usd: 30.26,
  },
  {
    id: "standard-4",
    vcpus: 4,
    ramGib: 12,
    diskGb: 20,
    cfListHourlyUsd: 0.185,
    wakeboxHourlyUsd: 0.1398,
    after30hHourlyUsd: 0.0654,
    monthly24x7Usd: 49.97,
  },
];

export const INSTANCE_TIER_MAP = new Map<InstanceTier, InstanceTierSpec>(
  INSTANCE_TIERS.map((tier) => [tier.id, tier]),
);

/**
 * Computes awake microVM cost in micro-USD for a given active CPU & wall duration.
 *
 * The first 30 awake hours per machine per month (`COMPUTE_DOWNRAMP_THRESHOLD_SECONDS`)
 * bill at the standard rate. Any awake seconds beyond 30 hours automatically receive
 * the tier's down-ramped sustained rate (`after30hHourlyUsd / wakeboxHourlyUsd`).
 */
export function computeAwakeCostMicroUsd(
  tier: InstanceTier,
  awakeWallSeconds: number,
  activeCpuSeconds: number,
  priorPeriodAwakeSeconds = 0,
): number {
  const spec = INSTANCE_TIER_MAP.get(tier) ?? INSTANCE_TIER_MAP.get("basic")!;
  const wall = Math.max(0, awakeWallSeconds);
  if (wall <= 0) return 0;
  const cpu = Math.max(0, activeCpuSeconds);
  const prior = Math.max(0, priorPeriodAwakeSeconds);

  const remainingStandardSec = Math.max(0, COMPUTE_DOWNRAMP_THRESHOLD_SECONDS - prior);
  const standardWallSec = Math.min(wall, remainingStandardSec);
  const downrampedWallSec = Math.max(0, wall - standardWallSec);

  const baseCost =
    cpu * MANAGED_COMPUTE_RATES.activeVcpuMicroUsdPerSec +
    wall * spec.ramGib * MANAGED_COMPUTE_RATES.allocatedRamMicroUsdPerGibSec +
    wall * spec.diskGb * MANAGED_COMPUTE_RATES.allocatedDiskMicroUsdPerGbSec;

  if (downrampedWallSec <= 0) {
    return Math.ceil(baseCost);
  }

  const downrampMultiplier = spec.after30hHourlyUsd / spec.wakeboxHourlyUsd;
  const weightedFraction = (standardWallSec + downrampedWallSec * downrampMultiplier) / wall;
  return Math.ceil(baseCost * weightedFraction);
}

/** Computes estimated monthly compute cost in USD for a tier given total awake hours in a month. */
export function estimateMonthlyComputeUsd(tier: InstanceTier, awakeHours: number): number {
  const spec = INSTANCE_TIER_MAP.get(tier) ?? INSTANCE_TIER_MAP.get("basic")!;
  const hrs = Math.max(0, awakeHours);
  const standardHrs = Math.min(hrs, COMPUTE_DOWNRAMP_THRESHOLD_HOURS);
  const sustainedHrs = Math.max(0, hrs - COMPUTE_DOWNRAMP_THRESHOLD_HOURS);
  return Number(
    (standardHrs * spec.wakeboxHourlyUsd + sustainedHrs * spec.after30hHourlyUsd).toFixed(2),
  );
}

export interface PlanAllowance {
  readonly id: "starter" | "platform" | "enterprise";
  readonly name: string;
  readonly monthlyBaseUsd: number | null;
  readonly includedUsageCreditUsd: number;
  readonly includedMachines: number;
  /** @deprecated alias for includedMachines */
  readonly includedAgents: number;
  readonly unlimitedSeats: true;
  readonly whiteLabelGitConnect: boolean;
  readonly stripeMeterSync: boolean;
  readonly byoRunner: boolean;
}

export const WAKEBOX_PLANS: ReadonlyArray<PlanAllowance> = [
  {
    id: "starter",
    name: "Starter",
    monthlyBaseUsd: 0,
    includedUsageCreditUsd: 0,
    includedMachines: 3,
    includedAgents: 3,
    unlimitedSeats: true,
    whiteLabelGitConnect: false,
    stripeMeterSync: false,
    byoRunner: false,
  },
  {
    id: "platform",
    name: "Platform",
    monthlyBaseUsd: 29,
    includedUsageCreditUsd: 10,
    includedMachines: 5,
    includedAgents: 5,
    unlimitedSeats: true,
    whiteLabelGitConnect: true,
    stripeMeterSync: true,
    byoRunner: true,
  },
  {
    id: "enterprise",
    name: "Enterprise",
    monthlyBaseUsd: null,
    includedUsageCreditUsd: 0,
    includedMachines: 50,
    includedAgents: 50,
    unlimitedSeats: true,
    whiteLabelGitConnect: true,
    stripeMeterSync: true,
    byoRunner: true,
  },
];
