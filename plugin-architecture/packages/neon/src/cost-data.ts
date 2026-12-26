/**
 * Actual-spend collection from Neon's consumption-history API.
 *
 * Neon's API reports usage units, not dollars: `GET /consumption_history/v2/
 * projects` returns per-project daily metrics. We convert those to money as Neon
 * documents it (neon.com/docs/introduction/usage-calculations, read 2026-12-26):
 *
 *   compute                    CU-seconds    $0.106/CU-hour (Launch) · $0.222 (Scale)
 *   root/child branch storage  byte-months   $0.35/GB-month
 *   instant restore storage    byte-months   $0.20/GB-month
 *   snapshot storage           byte-months   $0.09/GB-month
 *   extra branches             branch-HOURS  $1.50/branch-month
 *   public network transfer    bytes         $0.09/GB
 *   private network transfer   bytes         $0.01/GB
 *
 * A gigabyte is 10^9 bytes and a billing month is always 744 hours. The byte-month
 * metrics are already divided by 744. `extra_branches_month` is not, despite its name:
 * it is branch-hours, and counts every child branch, so the plan's allowance comes off
 * first. Three child branches read 72 a day and cost nothing; taking that as 72
 * branch-months billed them at $108 a day.
 *
 * Each project's first 500 GB of public transfer in a billing period is free. A period
 * that began before the API's history does is counted from where the history starts.
 *
 * Caveats: rates come from the organization's plan; unrecognized paid plans (agent,
 * business, custom deals) fall back to Launch's, so amounts are an estimate, not an
 * invoice. Functions, AI Gateway and Object Storage usage is not collected.
 *
 * The consumption API keeps 60 days of daily history and is only available on
 * paid usage-based plans; free-plan organizations are skipped (nothing billed).
 */

import type { Api, Organization } from "@neondatabase/api-client";
import { ConsumptionHistoryGranularity } from "@neondatabase/api-client";
import {
  ListTruncatedError,
  requireListPage,
  type CostFetchRange,
  type CostRow,
} from "@infrawrench/plugin-base";
import { isSettledRefusal, listAllProjects } from "./services/common.js";

/** Neon bills in decimal gigabytes. */
export const BYTES_PER_GB = 1e9;
/** Neon's billing month, whatever the calendar month's length. */
export const HOURS_PER_BILLING_MONTH = 744;
/** Free per project per billing period. */
const FREE_PUBLIC_TRANSFER_BYTES = 500 * BYTES_PER_GB;
/** No billing period is longer, so this far back reaches the start of any. */
const LONGEST_PERIOD_DAYS = 31;

const CONSUMPTION_PATH = "/consumption_history/v2/projects";
/** The document's maximum per page. */
const CONSUMPTION_PAGE_SIZE = 100;
const MAX_CONSUMPTION_PAGES = 1_000;

interface PlanTerms {
  cuHourRate: number;
  /** Child branches a project has free: the plan's branches less the root one. */
  freeChildBranches: number;
}

const LAUNCH: PlanTerms = { cuHourRate: 0.106, freeChildBranches: 9 };
const SCALE: PlanTerms = { cuHourRate: 0.222, freeChildBranches: 24 };
const PLAN_TERMS: Record<string, PlanTerms> = { launch: LAUNCH, scale: SCALE, enterprise: SCALE };

/** What one metric cost over a timeframe of `hours`. Public transfer is the billable part. */
function metricDollars(metricName: string, value: number, hours: number, plan: PlanTerms): number {
  switch (metricName) {
    case "compute_unit_seconds":
      return (value / 3600) * plan.cuHourRate;
    case "root_branch_bytes_month":
    case "child_branch_bytes_month":
      return (value / BYTES_PER_GB) * 0.35;
    case "instant_restore_bytes_month":
      return (value / BYTES_PER_GB) * 0.2;
    case "snapshot_storage_bytes_month":
      return (value / BYTES_PER_GB) * 0.09;
    case "extra_branches_month": {
      const billableHours = Math.max(0, value - plan.freeChildBranches * hours);
      return (billableHours / HOURS_PER_BILLING_MONTH) * 1.5;
    }
    case "public_network_transfer_bytes":
      return (value / BYTES_PER_GB) * 0.09;
    case "private_network_transfer_bytes":
      return (value / BYTES_PER_GB) * 0.01;
    default:
      return 0;
  }
}

/** The part of `bytes` past the free allowance, `before` having been sent this period. */
function billableTransfer(before: number, bytes: number): number {
  const over = (total: number) => Math.max(0, total - FREE_PUBLIC_TRANSFER_BYTES);
  return over(before + bytes) - over(before);
}

function hoursIn(start: string | undefined, end: string | undefined): number {
  const hours = (Date.parse(end ?? "") - Date.parse(start ?? "")) / 3_600_000;
  return hours > 0 ? hours : 24;
}

/** Bucket each metric into the user-facing service the dashboard shows. */
function metricService(metricName: string): string {
  switch (metricName) {
    case "compute_unit_seconds":
      return "Compute";
    case "extra_branches_month":
      return "Branches";
    case "public_network_transfer_bytes":
    case "private_network_transfer_bytes":
      return "Network";
    default:
      return "Storage";
  }
}

const METRICS = [
  "compute_unit_seconds",
  "root_branch_bytes_month",
  "child_branch_bytes_month",
  "instant_restore_bytes_month",
  "snapshot_storage_bytes_month",
  "extra_branches_month",
  "public_network_transfer_bytes",
  "private_network_transfer_bytes",
];

/**
 * Resolve the organizations this API key can see. A key refused
 * /users/me/organizations falls back to the org IDs stamped on the visible projects
 * (plan resolved per org). Only a refusal does: a throttle or an outage falling back
 * could miss an organization, and that reads its spend as gone.
 */
async function resolveOrganizations(api: Api<unknown>): Promise<Organization[]> {
  try {
    const resp = await api.getCurrentUserOrganizations();
    const orgs = resp.data.organizations ?? [];
    if (orgs.length > 0) return orgs;
  } catch (err) {
    if (!isSettledRefusal(err)) throw err;
  }

  // The organization list was refused or empty, so the projects come from the read
  // that infers the organization, as they always have.
  const orgIds = new Set<string>();
  for (const p of await listAllProjects(api, [])) {
    if (p.org_id) orgIds.add(p.org_id);
  }

  const orgs: Organization[] = [];
  for (const orgId of orgIds) {
    const resp = await api.getOrganization(orgId);
    orgs.push(resp.data);
  }
  return orgs;
}

/**
 * Oldest day the daily-granularity consumption API will accept. Neon retains
 * 60 days measured from the current server time (not from day boundaries)
 * and a `from` outside that window fails the whole request with 406 rather
 * than returning a truncated result. A midnight-aligned start exactly 60
 * days back is therefore already out of range for most of the day, which is
 * why this clamps to 59: one day of slack keeps the request inside the
 * window regardless of time of day (and of modest clock skew).
 */
function oldestQueryableDay(): string {
  return new Date(Date.now() - 59 * 86_400_000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export async function fetchNeonCostData(
  api: Api<unknown>,
  range: CostFetchRange,
): Promise<CostRow[]> {
  const floor = oldestQueryableDay();
  if (range.toDate < floor) return []; // entirely outside Neon's retention
  // From before the range, to know how much of each period's free transfer is used up.
  const periodFrom = addDays(range.fromDate, -LONGEST_PERIOD_DAYS);
  const fromDate = periodFrom < floor ? floor : periodFrom;

  const organizations = await resolveOrganizations(api);
  if (organizations.length === 0) {
    throw new Error(
      "Neon plugin: couldn't resolve an organization for this API key, so consumption " +
        "history can't be queried.",
    );
  }

  // Aggregate per (date, service, project) so per-metric rows collapse into
  // stable dimension keys.
  const buckets = new Map<string, CostRow>();

  for (const org of organizations) {
    // The consumption API only exists on paid usage-based plans, and free
    // plans have no metered spend anyway.
    if (org.plan === "free" || org.plan.startsWith("free_")) continue;
    const plan = PLAN_TERMS[org.plan] ?? LAUNCH;

    let cursor: string | undefined;
    let page = 0;
    for (; page < MAX_CONSUMPTION_PAGES; page++) {
      const resp = await api.getConsumptionHistoryPerProjectV2({
        org_id: org.id,
        // Neon rounds `to` down to the day and treats it as exclusive, so an
        // end-of-day `to` silently dropped the last day of every range and
        // turned a single-day range into from == to, which 400s. Ask for the
        // midnight after `toDate` instead.
        from: `${fromDate}T00:00:00Z`,
        to: `${addDays(range.toDate, 1)}T00:00:00Z`,
        granularity: ConsumptionHistoryGranularity.Daily,
        metrics: METRICS,
        limit: CONSUMPTION_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });

      const projects = requireListPage(resp.data.projects, {
        vendor: "Neon",
        path: CONSUMPTION_PATH,
        key: "projects",
      });
      for (const project of projects) {
        for (const period of project.periods ?? []) {
          let transferred = 0;
          for (const timeframe of period.consumption ?? []) {
            const date = (timeframe.timeframe_start ?? "").slice(0, 10);
            const inRange = date >= range.fromDate && date <= range.toDate;
            const hours = hoursIn(timeframe.timeframe_start, timeframe.timeframe_end);
            for (const metric of timeframe.metrics ?? []) {
              let value = metric.value;
              if (metric.metric_name === "public_network_transfer_bytes") {
                value = billableTransfer(transferred, metric.value);
                transferred += metric.value;
              }
              if (!date || !inRange) continue;
              const amount = metricDollars(metric.metric_name, value, hours, plan);
              if (amount === 0) continue;
              const service = metricService(metric.metric_name);
              const key = `${date}|${service}|${project.project_id}`;
              const existing = buckets.get(key);
              if (existing) {
                existing.amount += amount;
              } else {
                buckets.set(key, {
                  date,
                  service,
                  resourceId: project.project_id,
                  currency: "USD",
                  amount,
                });
              }
            }
          }
        }
      }

      const next = resp.data.pagination?.cursor;
      if (!next || projects.length === 0) break;
      cursor = next;
    }
    if (page === MAX_CONSUMPTION_PAGES) {
      throw new ListTruncatedError({
        vendor: "Neon",
        path: CONSUMPTION_PATH,
        items: page * CONSUMPTION_PAGE_SIZE,
        maxPages: MAX_CONSUMPTION_PAGES,
      });
    }
  }

  return [...buckets.values()].filter((row) => row.amount !== 0);
}
