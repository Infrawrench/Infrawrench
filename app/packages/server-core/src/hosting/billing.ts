/**
 * Usage sampling, monthly cost aggregation, and Stripe Billing Meter reporting
 * for Ombud managed hosting and the first-party OCI container registry.
 *
 * Follows the exact idempotent outbox pattern of `ci/billing.ts` and
 * `git/billing.ts`:
 * - Ejected components (Cloudflare / Neon / AWS running on the user's own
 *   connected Infrawrench account) are never metered ($0 from Infrawrench).
 * - Container registry storage is always managed on Ombud's R2 bucket ($0.05 /
 *   GiB-month above 5 GiB included, $0 egress).
 * - Meter events are sent with a deterministic identifier (`hosting-<id>`) so
 *   retries are deduplicated by Stripe, and unset meter env vars settle rows
 *   cleanly without billing the past.
 */
import { and, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  HOSTING_PRICING,
  HOSTING_USAGE_COMPONENTS,
  calculateHostingComponentCost,
  type HostingUsageComponent,
  type OrgHostingUsageLine,
  type OrgHostingUsageSummary,
} from "@infrawrench/client-core";

import { customerOf, sendMeterEvent } from "../ci/billing.js";
import { db } from "../db/client.js";
import {
  gitContainerImages,
  gitHostingBranches,
  gitHostingCustomDomains,
  gitHostingProjects,
  gitHostingUsageSamples,
  gitNamespaces,
  gitRepositories,
} from "../db/schema.js";

const GIB = 1024 ** 3;
const MAX_AGE_MS = 34 * 24 * 60 * 60_000;
const KEEP_MS = 400 * 24 * 60 * 60_000;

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

function meterFor(component: HostingUsageComponent): string | null {
  return process.env[METER_ENV_BY_COMPONENT[component]] || null;
}

function hourStart(at: Date): Date {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

function monthWindow(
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
  const hour = hourStart(now);
  const { start, end } = monthWindow(undefined, now);

  // Measure prior usage this month to accurately apply the free allowance.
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
  const metered = Boolean(process.env["STRIPE_SECRET_KEY"] && meterFor(params.component));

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

/** Sample hourly OCI container registry storage (never ejected) and managed custom domains. */
export async function sampleHostingInventoryUsage(now: Date = new Date()): Promise<number> {
  const hour = hourStart(now);
  let sampled = 0;

  // 1. Container registry storage per organization (GiB-hours)
  const registryRows = await db
    .select({
      organizationId: gitNamespaces.organizationId,
      totalBytes: sql<number>`coalesce(sum(${gitContainerImages.totalBytes}), 0)::float8`,
    })
    .from(gitContainerImages)
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitContainerImages.repositoryId))
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(and(eq(gitNamespaces.kind, "org"), isNotNull(gitNamespaces.organizationId)))
    .groupBy(gitNamespaces.organizationId);

  for (const row of registryRows) {
    if (!row.organizationId || row.totalBytes <= 0) continue;
    const [exists] = await db
      .select({ id: gitHostingUsageSamples.id })
      .from(gitHostingUsageSamples)
      .where(
        and(
          eq(gitHostingUsageSamples.organizationId, row.organizationId),
          eq(gitHostingUsageSamples.component, "registry_storage_gib_hours"),
          eq(gitHostingUsageSamples.hour, hour),
        ),
      )
      .limit(1);
    if (exists) continue;
    await recordHostingUsage({
      organizationId: row.organizationId,
      component: "registry_storage_gib_hours",
      quantity: row.totalBytes / GIB,
      at: hour,
    });
    sampled++;
  }

  // 2. Managed custom domains (fraction of a domain-month per hour = count / 730)
  const domainRows = await db
    .select({
      organizationId: gitHostingProjects.organizationId,
      activeDomains: sql<number>`count(*)::int`,
    })
    .from(gitHostingCustomDomains)
    .innerJoin(gitHostingProjects, eq(gitHostingProjects.id, gitHostingCustomDomains.projectId))
    .where(
      and(
        isNotNull(gitHostingProjects.organizationId),
        isNull(gitHostingProjects.cloudflareAccountId),
        eq(gitHostingCustomDomains.status, "active"),
      ),
    )
    .groupBy(gitHostingProjects.organizationId);

  for (const row of domainRows) {
    if (!row.organizationId || row.activeDomains <= 0) continue;
    const [exists] = await db
      .select({ id: gitHostingUsageSamples.id })
      .from(gitHostingUsageSamples)
      .where(
        and(
          eq(gitHostingUsageSamples.organizationId, row.organizationId),
          eq(gitHostingUsageSamples.component, "custom_domains"),
          eq(gitHostingUsageSamples.hour, hour),
        ),
      )
      .limit(1);
    if (exists) continue;
    await recordHostingUsage({
      organizationId: row.organizationId,
      component: "custom_domains",
      quantity: row.activeDomains / 730,
      at: hour,
    });
    sampled++;
  }

  return sampled;
}

/** Report unsettled hosting usage samples to Stripe Billing Meters. */
export async function reportHostingUsage(limit = 200): Promise<number> {
  if (!process.env["STRIPE_SECRET_KEY"]) return 0;
  const rows = await db
    .select()
    .from(gitHostingUsageSamples)
    .where(isNull(gitHostingUsageSamples.reportedAt))
    .orderBy(gitHostingUsageSamples.hour)
    .limit(limit);

  let settled = 0;
  const customers = new Map<string, Awaited<ReturnType<typeof customerOf>>>();
  for (const row of rows) {
    const markReported = () =>
      db
        .update(gitHostingUsageSamples)
        .set({ reportedAt: new Date() })
        .where(eq(gitHostingUsageSamples.id, row.id));

    const meter = meterFor(row.component);
    if (!meter || row.billableQuantity <= 0 || Date.now() - row.hour.getTime() > MAX_AGE_MS) {
      await markReported();
      settled++;
      continue;
    }

    let customer = customers.get(row.organizationId);
    if (!customer) {
      customer = await customerOf(row.organizationId);
      customers.set(row.organizationId, customer);
    }
    if (customer.kind === "never") {
      await markReported();
      settled++;
      continue;
    }
    if (customer.kind === "unknown") continue;

    try {
      await sendMeterEvent(meter, `hosting-${row.id}`, customer.id, row.billableQuantity, row.hour);
      await markReported();
      settled++;
    } catch (err) {
      console.warn(`[hosting] failed reporting usage ${row.id}; will retry:`, err);
    }
  }
  return settled;
}

/** Prune settled usage samples older than 400 days. */
export async function pruneHostingUsageSamples(now: Date = new Date()): Promise<number> {
  const removed = await db
    .delete(gitHostingUsageSamples)
    .where(
      and(
        isNotNull(gitHostingUsageSamples.reportedAt),
        lt(gitHostingUsageSamples.hour, new Date(now.getTime() - KEEP_MS)),
      ),
    )
    .returning({ id: gitHostingUsageSamples.id });
  return removed.length;
}

/** Aggregate an organization's monthly hosting usage & estimated cost breakdown. */
export async function getOrgHostingUsage(
  organizationId: string,
  month?: string,
): Promise<OrgHostingUsageSummary> {
  const { label, start, end } = monthWindow(month);

  const grouped = await db
    .select({
      component: gitHostingUsageSamples.component,
      totalUnits: sql<number>`coalesce(sum(${gitHostingUsageSamples.quantity}), 0)::float8`,
    })
    .from(gitHostingUsageSamples)
    .where(
      and(
        eq(gitHostingUsageSamples.organizationId, organizationId),
        gte(gitHostingUsageSamples.hour, start),
        lt(gitHostingUsageSamples.hour, end),
      ),
    )
    .groupBy(gitHostingUsageSamples.component);

  const totals = new Map<HostingUsageComponent, number>();
  for (const g of grouped) totals.set(g.component, Number(g.totalUnits ?? 0));

  let totalEstimatedCostMicros = 0;
  const lines: OrgHostingUsageLine[] = HOSTING_USAGE_COMPONENTS.map((component) => {
    const spec = HOSTING_PRICING[component];
    const totalUnits = totals.get(component) ?? 0;
    const { billableUnits, costMicros } = calculateHostingComponentCost(component, totalUnits, 0);
    totalEstimatedCostMicros += costMicros;
    return {
      component,
      label: spec.label,
      category: spec.category,
      unitLabel: spec.unitLabel,
      totalUnits,
      includedUnits: spec.includedMonthlyUnits,
      billableUnits,
      estimatedCostMicros: costMicros,
      rateSummary: spec.rateSummary,
    };
  });

  const [counts] = await db
    .select({
      activeProjects: sql<number>`count(*)::int`,
      managedProjects: sql<number>`count(*) filter (where ${gitHostingProjects.ejectStatus} = 'managed')::int`,
      ejectedProjects: sql<number>`count(*) filter (where ${gitHostingProjects.ejectStatus} <> 'managed')::int`,
    })
    .from(gitHostingProjects)
    .where(eq(gitHostingProjects.organizationId, organizationId));

  const [branchCounts] = await db
    .select({
      activePreviewBranches: sql<number>`count(*)::int`,
    })
    .from(gitHostingBranches)
    .innerJoin(gitHostingProjects, eq(gitHostingProjects.id, gitHostingBranches.projectId))
    .where(
      and(
        eq(gitHostingProjects.organizationId, organizationId),
        isNull(gitHostingBranches.deletedAt),
      ),
    );

  const [domainCounts] = await db
    .select({
      customDomains: sql<number>`count(*)::int`,
    })
    .from(gitHostingCustomDomains)
    .innerJoin(gitHostingProjects, eq(gitHostingProjects.id, gitHostingCustomDomains.projectId))
    .where(
      and(
        eq(gitHostingProjects.organizationId, organizationId),
        eq(gitHostingCustomDomains.status, "active"),
      ),
    );

  return {
    month: label,
    lines,
    totalEstimatedCostMicros,
    activeProjects: Number(counts?.activeProjects ?? 0),
    managedProjects: Number(counts?.managedProjects ?? 0),
    ejectedProjects: Number(counts?.ejectedProjects ?? 0),
    activePreviewBranches: Number(branchCounts?.activePreviewBranches ?? 0),
    customDomains: Number(domainCounts?.customDomains ?? 0),
  };
}

/** Poller periodic pass: sample inventory, report meters to Stripe, prune old rows. */
export async function runHostingBillingPass(): Promise<void> {
  await sampleHostingInventoryUsage();
  await reportHostingUsage(200);
  await pruneHostingUsageSamples();
}
