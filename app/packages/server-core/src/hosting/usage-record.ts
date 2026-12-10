/**
 * Edge-safe hosting usage recorder. Imports only Drizzle, client-core pricing,
 * and `git-hosting-schema` so Cloudflare Workers (`hosting-router`, `git-worker`)
 * can record managed usage without reaching any plugin or gateway-only module.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import {
  calculateHostingComponentCost,
  type HostingUsageComponent,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import { gitHostingUsageSamples } from "../db/git-hosting-schema.js";

const METER_ENV_BY_COMPONENT: Readonly<Record<HostingUsageComponent, string>> = {
  workers_requests: "INFRAWRENCH_STRIPE_HOSTING_WORKERS_REQUESTS_METER",
  workers_cpu_ms: "INFRAWRENCH_STRIPE_HOSTING_WORKERS_CPU_METER",
  lambda_requests: "INFRAWRENCH_STRIPE_HOSTING_LAMBDA_REQUESTS_METER",
  lambda_gb_seconds: "INFRAWRENCH_STRIPE_HOSTING_LAMBDA_GB_SECONDS_METER",
  lambda_snapstart_cache_gb_seconds: "INFRAWRENCH_STRIPE_HOSTING_LAMBDA_SNAPSTART_CACHE_METER",
  lambda_snapstart_restore_gb: "INFRAWRENCH_STRIPE_HOSTING_LAMBDA_SNAPSTART_RESTORE_METER",
  neon_cu_hours: "INFRAWRENCH_STRIPE_HOSTING_NEON_CU_METER",
  neon_storage_gib_hours: "INFRAWRENCH_STRIPE_HOSTING_NEON_STORAGE_METER",
  registry_storage_gib_hours: "INFRAWRENCH_STRIPE_HOSTING_REGISTRY_STORAGE_METER",
  custom_domains: "INFRAWRENCH_STRIPE_HOSTING_CUSTOM_DOMAINS_METER",
};

export function hostingMeterEnvFor(component: HostingUsageComponent): string | null {
  return process.env[METER_ENV_BY_COMPONENT[component]] || null;
}

export function hostingHourStart(at: Date): Date {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

export function hostingMonthWindow(
  month?: string,
  now: Date = new Date(),
): { label: string; start: Date; end: Date } {
  const fallback = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const [yStr, mStr] = (month ?? fallback).split("-");
  const y = Number(yStr) || now.getUTCFullYear();
  const m = Number(mStr) || now.getUTCMonth() + 1;
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  const label = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
  return { label, start, end };
}

/** Record a managed hosting usage increment into the outbox table. */
export async function recordHostingUsage(params: {
  readonly organizationId: string;
  readonly projectId?: string | null;
  readonly component: HostingUsageComponent;
  readonly quantity: number;
  readonly at?: Date;
}): Promise<void> {
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) return;
  const now = params.at ?? new Date();
  const hour = hostingHourStart(now);
  const { start, end } = hostingMonthWindow(undefined, now);

  const [prior] = await db
    .select({
      total: sql<number>`coalesce(sum(${gitHostingUsageSamples.quantity}), 0)::float8`,
    })
    .from(gitHostingUsageSamples)
    .where(
      and(
        eq(gitHostingUsageSamples.organizationId, params.organizationId),
        eq(gitHostingUsageSamples.component, params.component),
        gte(gitHostingUsageSamples.hour, start),
        lt(gitHostingUsageSamples.hour, end),
      ),
    );

  const { billableUnits, costMicros } = calculateHostingComponentCost(
    params.component,
    params.quantity,
    prior?.total ?? 0,
  );
  const metered = Boolean(process.env["STRIPE_SECRET_KEY"] && hostingMeterEnvFor(params.component));

  await db.insert(gitHostingUsageSamples).values({
    id: crypto.randomUUID(),
    organizationId: params.organizationId,
    projectId: params.projectId ?? null,
    hour,
    component: params.component,
    quantity: params.quantity,
    billableQuantity: billableUnits,
    estimatedCostMicros: costMicros,
    reportedAt: metered && billableUnits > 0 ? null : now,
  });
}
