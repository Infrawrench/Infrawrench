/** Hosting meters: units, included allowances per plan, and pricing usage. */
import type { HostingUsageMeter } from "./types";

export interface HostingMeterPrice {
  meter: HostingUsageMeter;
  /** The unit `quantity` is in, for display: `requests`, `ms`, `GB-s`, `bytes`. */
  unit: string;
  /** USD per unit beyond the allowance. */
  pricePerUnit: number;
  /** Included per month, by plan id. */
  included: Readonly<Record<string, number>>;
}

const MILLION = 1_000_000;
const GB = 1_000_000_000;

/**
 * Every meter's price and monthly allowance, by plan id (`free`, `paid`, as
 * `HOSTING_PLAN_LIMITS`).
 *
 * PLACEHOLDERS: these numbers are not a price list anyone has agreed. The
 * business sets them; this table is the one place they live, so the usage
 * page, the CLI, mobile and the Stripe usage records all change together.
 *
 * - `requests`: per request, through the router.
 * - `cpu-ms`: active CPU milliseconds (Workers CPU time, VM cgroup CPU).
 * - `memory-gb-seconds`: memory held by our VMs, GB times seconds.
 * - `egress-bytes`: bytes sent to the internet.
 * - `retained-releases`: release-hours an old release stays addressable
 *   (Workers for Platforms bills scripts, so retention is not free).
 * - `database-storage-gb-hours`: storage of databases we provision.
 */
export const HOSTING_METER_PRICES: readonly HostingMeterPrice[] = [
  {
    meter: "requests",
    unit: "requests",
    pricePerUnit: 0.3 / MILLION,
    included: { free: 1 * MILLION, paid: 10 * MILLION },
  },
  {
    meter: "cpu-ms",
    unit: "ms",
    pricePerUnit: 0.02 / MILLION,
    included: { free: 10 * MILLION, paid: 30 * MILLION },
  },
  {
    meter: "memory-gb-seconds",
    unit: "GB-s",
    pricePerUnit: 0.000002,
    included: { free: 100_000, paid: 400_000 },
  },
  {
    meter: "egress-bytes",
    unit: "bytes",
    pricePerUnit: 0.05 / GB,
    included: { free: 10 * GB, paid: 100 * GB },
  },
  {
    meter: "retained-releases",
    unit: "release-hours",
    pricePerUnit: 0.0001,
    included: { free: 2_000, paid: 20_000 },
  },
  {
    meter: "database-storage-gb-hours",
    unit: "GB-h",
    pricePerUnit: 0.000164,
    included: { free: 360, paid: 7_200 },
  },
];

/** A meter's price row, or null for a meter the table does not have. */
export function hostingMeterPrice(meter: HostingUsageMeter): HostingMeterPrice | null {
  return HOSTING_METER_PRICES.find((p) => p.meter === meter) ?? null;
}

/**
 * Price a month's `quantity` of one meter on a plan: what the allowance
 * covers, what is beyond it, and that times the unit price in USD (rounded to
 * a millionth of a dollar, so sums of many records do not drift). An unknown
 * plan gets the free plan's allowance; an unknown meter is all zero.
 */
export function priceHostingUsage(
  meter: HostingUsageMeter,
  quantity: number,
  plan: string | null | undefined,
): { included: number; billable: number; amount: number } {
  const price = hostingMeterPrice(meter);
  if (!price) return { included: 0, billable: 0, amount: 0 };
  const included = (plan ? price.included[plan] : undefined) ?? price.included.free ?? 0;
  const used = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const billable = Math.max(0, used - included);
  const amount = Math.round(billable * price.pricePerUnit * MILLION) / MILLION;
  return { included, billable, amount };
}
