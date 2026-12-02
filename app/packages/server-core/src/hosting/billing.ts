/**
 * Billing hosting through Stripe Billing Meters, the way CI is billed
 * (`ci/billing.ts`): usage in its natural unit, the price and the monthly
 * allowance on the Stripe price (a first tier at zero), plain `fetch`.
 *
 * One meter per `HostingUsageMeter`, each optional: the event name is
 * `INFRAWRENCH_STRIPE_HOSTING_<METER>_METER_EVENT` (`requests` reads
 * `..._REQUESTS_METER_EVENT`, `cpu-ms` `..._CPU_MS_...`). An unset meter is
 * not billed. Nothing here creates a meter in Stripe.
 *
 * Usage is reported per organization, meter and UTC day once the day is
 * over (`hosting_usage_reports`, written by the upkeep pass), with the
 * identifier `hosting-<org>-<meter>-<day>`, so a retry is deduplicated and a
 * late report lands in the right period. Complimentary organizations are
 * never billed; a day older than Stripe's 35-day window is dropped.
 *
 * Provisioned databases are metered from their resources: once an hour the
 * resource's storage is read through its plugin (the field its type flags
 * `sizing: "disk-gb"` or `"disk-mb"`) into `hosting_database_usage`.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { HOSTING_USAGE_METERS } from "@infrawrench/client-core";
import { sizingFieldKeys } from "@infrawrench/plugin-base";
import { db } from "../db/client.js";
import {
  hostingDatabaseUsage,
  hostingEnvironments,
  hostingUsageReports,
} from "../db/hosting-schema.js";
import { customerOf, sendMeterEvent } from "../ci/billing.js";
import { getPlugin } from "../plugin-loader.js";
import { accountClient } from "./accounts.js";
import { provisioningOrganizationId, stripeMeterEvent } from "./config.js";
import { provisionedDatabases } from "./databases.js";
import { describeError } from "./http.js";
import { meterQuantities } from "./telemetry.js";

/** Stripe accepts meter events up to 35 days old; stay inside it. */
const MAX_AGE_MS = 34 * 86_400_000;
/** A day is reported this long after it ends, so the router's last batches are in. */
const SETTLE_MS = 2 * 3_600_000;
/** Days looked back for one that was never written (a pass that did not run). */
const LOOKBACK_DAYS = 3;

export const usageIdentifier = (organizationId: string, meter: string, day: string): string =>
  `hosting-${organizationId}-${meter}-${day}`;

/** `YYYY-MM-DD` of a UTC date. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** The finished UTC days to write reports for, newest last. */
export function reportableDays(now: Date, lookback = LOOKBACK_DAYS): string[] {
  const out: string[] = [];
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let i = lookback; i >= 1; i--) {
    const start = today - i * 86_400_000;
    if (start + 86_400_000 + SETTLE_MS <= now.getTime()) out.push(utcDay(new Date(start)));
  }
  return out;
}

/** Storage in GB from a resource's flagged sizing field; null when it has none. */
export function storageGbOf(
  fields: Record<string, unknown>,
  keys: { "disk-gb"?: string; "disk-mb"?: string },
): number | null {
  const gb = keys["disk-gb"] ? Number(fields[keys["disk-gb"]]) : NaN;
  if (Number.isFinite(gb) && gb >= 0) return gb;
  const mb = keys["disk-mb"] ? Number(fields[keys["disk-mb"]]) : NaN;
  if (Number.isFinite(mb) && mb >= 0) return mb / 1024;
  return null;
}

/** Record this hour's storage of every provisioned database not yet sampled this hour. */
export async function sampleDatabaseUsage(now = new Date()): Promise<number> {
  const org = provisioningOrganizationId();
  if (!org) return 0;
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  let sampled = 0;
  for (const database of await provisionedDatabases()) {
    if (!database.resourceId || !database.provisioningAccountId) continue;
    const [already] = await db
      .select({ hour: hostingDatabaseUsage.hour })
      .from(hostingDatabaseUsage)
      .where(
        and(eq(hostingDatabaseUsage.databaseId, database.id), eq(hostingDatabaseUsage.hour, hour)),
      )
      .limit(1);
    if (already) continue;
    try {
      const type = (await getPlugin(database.pluginId))?.plugin.resourceTypes.find(
        (t) => t.id === database.resourceTypeId,
      );
      if (!type) continue;
      const keys = sizingFieldKeys(type);
      if (!keys["disk-gb"] && !keys["disk-mb"]) continue;
      const account = await accountClient(org, database.provisioningAccountId);
      const resource = await account.client.getResource(
        database.resourceTypeId,
        database.resourceId,
        account.accountId,
      );
      const gb = resource ? storageGbOf(resource.fields, keys) : null;
      if (gb === null) continue;
      await db
        .insert(hostingDatabaseUsage)
        .values({
          databaseId: database.id,
          organizationId: database.organizationId,
          hour,
          storageGb: gb,
        })
        .onConflictDoNothing();
      sampled++;
    } catch (err) {
      console.error(`[hosting] sampling database ${database.id}: ${describeError(err)}`);
    }
  }
  return sampled;
}

/** Write the finished days' usage of every organization with hosting, once. */
export async function writeUsageReports(now = new Date()): Promise<number> {
  const orgs = await db
    .selectDistinct({ organizationId: hostingEnvironments.organizationId })
    .from(hostingEnvironments);
  let written = 0;
  for (const day of reportableDays(now)) {
    const start = new Date(`${day}T00:00:00.000Z`);
    const end = new Date(start.getTime() + 86_400_000);
    for (const { organizationId } of orgs) {
      const [done] = await db
        .select({ day: hostingUsageReports.day })
        .from(hostingUsageReports)
        .where(
          and(
            eq(hostingUsageReports.organizationId, organizationId),
            eq(hostingUsageReports.day, day),
          ),
        )
        .limit(1);
      if (done) continue;
      const quantities = await meterQuantities(organizationId, start, end);
      // A zero row marks the day written, so it is not computed again.
      const rows = HOSTING_USAGE_METERS.map((meter) => ({
        organizationId,
        meter,
        day,
        quantity: quantities[meter],
        reportedAt: quantities[meter] > 0 ? null : now,
      }));
      await db.insert(hostingUsageReports).values(rows).onConflictDoNothing();
      written++;
    }
  }
  return written;
}

/** Send what has not been sent. Returns how many rows were settled. */
export async function sendUsageReports(limit = 200, now = new Date()): Promise<number> {
  if (!process.env["STRIPE_SECRET_KEY"]) return 0;
  const rows = await db
    .select()
    .from(hostingUsageReports)
    .where(isNull(hostingUsageReports.reportedAt))
    .orderBy(asc(hostingUsageReports.day))
    .limit(limit);
  let settled = 0;
  const mark = (row: (typeof rows)[number]) =>
    db
      .update(hostingUsageReports)
      .set({ reportedAt: now })
      .where(
        and(
          eq(hostingUsageReports.organizationId, row.organizationId),
          eq(hostingUsageReports.meter, row.meter),
          eq(hostingUsageReports.day, row.day),
        ),
      );
  for (const row of rows) {
    const at = new Date(`${row.day}T12:00:00.000Z`);
    if (now.getTime() - at.getTime() > MAX_AGE_MS) {
      console.warn(
        `[hosting] ${row.meter} usage of ${row.day} is older than Stripe accepts; not billed`,
      );
      await mark(row);
      settled++;
      continue;
    }
    const event = stripeMeterEvent(row.meter);
    // Not billed until the meter is configured; the row waits inside the window.
    if (!event) continue;
    const customer = await customerOf(row.organizationId);
    if (customer.kind === "never") {
      await mark(row);
      settled++;
      continue;
    }
    if (customer.kind === "unknown") continue;
    try {
      await sendMeterEvent(
        event,
        usageIdentifier(row.organizationId, row.meter, row.day),
        customer.id,
        row.quantity,
        at,
      );
      await mark(row);
      settled++;
    } catch (err) {
      console.warn(
        `[hosting] reporting ${row.meter} usage of ${row.day} failed; will retry: ${describeError(err)}`,
      );
    }
  }
  return settled;
}

/** The billing part of the upkeep pass. */
export async function runBillingPass(now = new Date()): Promise<void> {
  await sampleDatabaseUsage(now);
  await writeUsageReports(now);
  await sendUsageReports(200, now);
}
