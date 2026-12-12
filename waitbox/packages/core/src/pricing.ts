/**
 * Versioned LLM pricing tables, virtual provider routing, managed Firecracker
 * compute rates (75% of Cloudflare Containers list prices), and plan allowances.
 *
 * All monetary figures are stored in integer micro-USD (1 USD = 1_000_000) to
 * avoid floating-point drift during atomic budget reservations and Stripe
 * Billing Meter carry-forward math.
 */

export const PRICING_VERSION = "2026-12-01";

export type ProviderFamily = "anthropic" | "openai" | "google";
export type VirtualProviderId = "proxy-anthropic" | "proxy-openai" | "proxy-google";
export type InstanceTier =
  "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";

export interface ModelPricingEntry {
  readonly id: string;
  readonly provider: ProviderFamily;
  readonly upstreamModel: string;
  readonly displayName: string;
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
    id: "anthropic/claude-sonnet-4-5",
    provider: "anthropic",
    upstreamModel: "claude-sonnet-4-5-20250929",
    displayName: "Claude Sonnet 4.5",
    inputPer1M: 3_000_000,
    outputPer1M: 15_000_000,
    cachedInputPer1M: 300_000,
    cacheCreationPer1M: 3_750_000,
    reasoningPer1M: 15_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "anthropic/claude-opus-4-5",
    provider: "anthropic",
    upstreamModel: "claude-opus-4-5-20251101",
    displayName: "Claude Opus 4.5",
    inputPer1M: 15_000_000,
    outputPer1M: 75_000_000,
    cachedInputPer1M: 1_500_000,
    cacheCreationPer1M: 18_750_000,
    reasoningPer1M: 75_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "anthropic/claude-haiku-4-5",
    provider: "anthropic",
    upstreamModel: "claude-haiku-4-5-20251001",
    displayName: "Claude Haiku 4.5",
    inputPer1M: 800_000,
    outputPer1M: 4_000_000,
    cachedInputPer1M: 80_000,
    cacheCreationPer1M: 1_000_000,
    reasoningPer1M: 4_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "openai/gpt-5.2",
    provider: "openai",
    upstreamModel: "gpt-5.2",
    displayName: "GPT-5.2",
    inputPer1M: 2_500_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 625_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "openai/gpt-5-mini",
    provider: "openai",
    upstreamModel: "gpt-5-mini",
    displayName: "GPT-5 mini",
    inputPer1M: 250_000,
    outputPer1M: 2_000_000,
    cachedInputPer1M: 62_500,
    cacheCreationPer1M: 250_000,
    reasoningPer1M: 2_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "openai/o3",
    provider: "openai",
    upstreamModel: "o3",
    displayName: "OpenAI o3",
    inputPer1M: 2_000_000,
    outputPer1M: 8_000_000,
    cachedInputPer1M: 500_000,
    cacheCreationPer1M: 2_000_000,
    reasoningPer1M: 8_000_000,
    defaultMaxOutputTokens: 16384,
  },
  {
    id: "google/gemini-2.5-pro",
    provider: "google",
    upstreamModel: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    inputPer1M: 1_250_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 312_500,
    cacheCreationPer1M: 1_250_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 8192,
  },
  {
    id: "google/gemini-2.5-flash",
    provider: "google",
    upstreamModel: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    inputPer1M: 150_000,
    outputPer1M: 600_000,
    cachedInputPer1M: 37_500,
    cacheCreationPer1M: 150_000,
    reasoningPer1M: 3_500_000,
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
    inputPer1M: 3_000_000,
    outputPer1M: 15_000_000,
    cachedInputPer1M: 300_000,
    cacheCreationPer1M: 3_750_000,
    reasoningPer1M: 15_000_000,
    defaultMaxOutputTokens: 8192,
  },
  openai: {
    provider: "openai",
    inputPer1M: 2_500_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 625_000,
    cacheCreationPer1M: 2_500_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 8192,
  },
  google: {
    provider: "google",
    inputPer1M: 1_250_000,
    outputPer1M: 10_000_000,
    cachedInputPer1M: 312_500,
    cacheCreationPer1M: 1_250_000,
    reasoningPer1M: 10_000_000,
    defaultMaxOutputTokens: 8192,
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
 * Resolves a customer model string such as `"anthropic/claude-sonnet-4-5"` or
 * `"openai/gpt-5.2"` into its upstream provider family, virtual OpenCode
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
 * Managed bare-metal Firecracker compute rates (75% of Cloudflare Containers
 * list prices, billed in 10ms increments only while awake).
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
  /** $2.00 / agent / month base fee */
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

export interface InstanceTierSpec {
  readonly id: InstanceTier;
  readonly vcpus: number;
  readonly ramGib: number;
  readonly diskGb: number;
  readonly cfListHourlyUsd: number;
  readonly waitboxHourlyUsd: number;
}

export const INSTANCE_TIERS: ReadonlyArray<InstanceTierSpec> = [
  {
    id: "lite",
    vcpus: 0.0625,
    ramGib: 0.25,
    diskGb: 2,
    cfListHourlyUsd: 0.0039,
    waitboxHourlyUsd: 0.0029,
  },
  {
    id: "basic",
    vcpus: 0.25,
    ramGib: 1,
    diskGb: 4,
    cfListHourlyUsd: 0.0145,
    waitboxHourlyUsd: 0.011,
  },
  {
    id: "standard-1",
    vcpus: 0.5,
    ramGib: 4,
    diskGb: 8,
    cfListHourlyUsd: 0.047,
    waitboxHourlyUsd: 0.0356,
  },
  {
    id: "standard-2",
    vcpus: 1,
    ramGib: 6,
    diskGb: 12,
    cfListHourlyUsd: 0.075,
    waitboxHourlyUsd: 0.0568,
  },
  {
    id: "standard-3",
    vcpus: 2,
    ramGib: 8,
    diskGb: 16,
    cfListHourlyUsd: 0.112,
    waitboxHourlyUsd: 0.0847,
  },
  {
    id: "standard-4",
    vcpus: 4,
    ramGib: 12,
    diskGb: 20,
    cfListHourlyUsd: 0.185,
    waitboxHourlyUsd: 0.1398,
  },
];

export const INSTANCE_TIER_MAP = new Map<InstanceTier, InstanceTierSpec>(
  INSTANCE_TIERS.map((tier) => [tier.id, tier]),
);

/** Computes awake microVM cost in micro-USD for a given active CPU & wall duration. */
export function computeAwakeCostMicroUsd(
  tier: InstanceTier,
  awakeWallSeconds: number,
  activeCpuSeconds: number,
): number {
  const spec = INSTANCE_TIER_MAP.get(tier) ?? INSTANCE_TIER_MAP.get("basic")!;
  const wall = Math.max(0, awakeWallSeconds);
  const cpu = Math.max(0, activeCpuSeconds);
  const cpuCost = cpu * MANAGED_COMPUTE_RATES.activeVcpuMicroUsdPerSec;
  const ramCost = wall * spec.ramGib * MANAGED_COMPUTE_RATES.allocatedRamMicroUsdPerGibSec;
  const diskCost = wall * spec.diskGb * MANAGED_COMPUTE_RATES.allocatedDiskMicroUsdPerGbSec;
  return Math.ceil(cpuCost + ramCost + diskCost);
}

export interface PlanAllowance {
  readonly id: "starter" | "platform" | "enterprise";
  readonly name: string;
  readonly monthlyBaseUsd: number | null;
  readonly includedUsageCreditUsd: number;
  readonly includedAgents: number;
  readonly unlimitedSeats: true;
  readonly whiteLabelGitConnect: boolean;
  readonly stripeMeterSync: boolean;
  readonly byoRunner: boolean;
}

export const WAITBOX_PLANS: ReadonlyArray<PlanAllowance> = [
  {
    id: "starter",
    name: "Starter",
    monthlyBaseUsd: 0,
    includedUsageCreditUsd: 0,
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
    includedAgents: 50,
    unlimitedSeats: true,
    whiteLabelGitConnect: true,
    stripeMeterSync: true,
    byoRunner: true,
  },
];
