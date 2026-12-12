/**
 * The plan gate of Infrawrench CI: paid plans get unlimited usage-billed CI,
 * and free organizations include a monthly free allowance
 * (`GIT_FREE_CI_VCPU_SECONDS_PER_MONTH`, 100 vCPU-minutes / month).
 *
 * Two lines hold it. Everything a person does to start CI or set it up asks
 * here first and is refused with a sentence that says why (402 on the API)
 * once the free allowance is exhausted: turning an account on, a run started
 * by hand, a retry, an approval, a secret or a variable. And whatever queues
 * a run another way (a webhook, a schedule, a forge push, a check re-requested
 * on GitHub) meets `ciPlanAllowance` again before anything reaches a runner:
 * `dispatchRun` ends the run unsent, and the forge's events and the schedules
 * never record one.
 *
 * Stopping and removing never ask (turning an account off, cancelling,
 * rejecting, deleting a value): an organization whose plan ended can still
 * put things away.
 */
import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import {
  GIT_FREE_CI_ALLOWANCE_LABEL,
  GIT_FREE_CI_EXHAUSTED,
  GIT_FREE_CI_VCPU_SECONDS_PER_MONTH,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import { ciRuns } from "../db/schema.js";
import { type PlanAccess, PlanRequiredError, planAccess } from "../entitlements.js";

export interface CiPlanAllowance {
  readonly allowed: boolean;
  readonly paid: boolean;
  readonly reason: PlanAccess["reason"];
  readonly status?: string;
  readonly usedVcpuSeconds: number;
  readonly limitVcpuSeconds: number | null;
}

/**
 * Checks whether an organization may run CI right now: paid plans always can;
 * free organizations can while under their monthly vCPU allowance.
 */
export async function ciPlanAllowance(
  organizationId: string,
  now: Date = new Date(),
): Promise<CiPlanAllowance> {
  const access = await planAccess(organizationId);
  if (access.paid) {
    return {
      allowed: true,
      paid: true,
      reason: access.reason,
      ...(access.status ? { status: access.status } : {}),
      usedVcpuSeconds: 0,
      limitVcpuSeconds: null,
    };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const [usage] = await db
    .select({
      vcpu: sql<number>`coalesce(sum(${ciRuns.vcpuSeconds}), 0)::float8`,
    })
    .from(ciRuns)
    .where(
      and(
        eq(ciRuns.organizationId, organizationId),
        isNotNull(ciRuns.finishedAt),
        gte(ciRuns.finishedAt, start),
        lt(ciRuns.finishedAt, end),
      ),
    );
  const usedVcpuSeconds = usage?.vcpu ?? 0;
  const limit = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH;
  return {
    allowed: usedVcpuSeconds < limit,
    paid: false,
    reason: access.reason,
    ...(access.status ? { status: access.status } : {}),
    usedVcpuSeconds,
    limitVcpuSeconds: limit,
  };
}

/** Refuses with `PlanRequiredError` unless the organization may run CI right now. */
export async function requireCiPlan(organizationId: string): Promise<void> {
  const allowance = await ciPlanAllowance(organizationId);
  if (allowance.allowed) return;
  throw new PlanRequiredError(
    allowance.reason === "inactive"
      ? `You have used this month's free Infrawrench CI allowance (${GIT_FREE_CI_ALLOWANCE_LABEL}), and this organization's subscription is ${allowance.status}. Reactivate it under Settings → Billing.`
      : `${GIT_FREE_CI_EXHAUSTED}.`,
  );
}
