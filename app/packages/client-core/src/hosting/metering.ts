/** Hosting meters: units, included allowances per plan, and pricing usage. */
import type { HostingUsageMeter } from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

export interface HostingMeterPrice {
  meter: HostingUsageMeter;
  /** The unit `quantity` is in, for display: `requests`, `ms`, `GB-s`, `bytes`. */
  unit: string;
  /** USD per unit beyond the allowance. */
  pricePerUnit: number;
  /** Included per month, by plan id. */
  included: Readonly<Record<string, number>>;
}

export const HOSTING_METER_PRICES: readonly HostingMeterPrice[] = [];

export function priceHostingUsage(
  meter: HostingUsageMeter,
  quantity: number,
  plan: string | null | undefined,
): { included: number; billable: number; amount: number } {
  return TODO();
}
