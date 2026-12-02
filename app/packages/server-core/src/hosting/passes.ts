/**
 * The hosting poller passes, each defensive (a failing part logs and the
 * rest run). All run on the gateway: they call plugin code for arbitrary
 * accounts, Cloudflare, the router and the fleet.
 *
 * - `runHostingDeployPass`: advances releases (on a loop of its own).
 * - `runHostingRouterPass`: publishes bundles whose environment changed, and
 *   refreshes router credentials before they expire.
 * - `runHostingUpkeepPass`: custom hostnames, databases, pruning, teardown.
 * - `runHostingBillingPass`: telemetry retention, database metering, usage
 *   reports to Stripe (hourly).
 * - `runHostingReaperPass`: what carries our tags and no row (every 6 hours).
 * - `runHostingCronPass`: starts cron services' due runs on the fleet (on a
 *   loop of its own, several times a minute).
 */
import { runBillingPass } from "./billing.js";
import { HOSTING_CRON_LOOP_MS, runCronPass } from "./cron.js";
import { runDatabasePass } from "./databases.js";
import { runDeployPass } from "./deploy-pass.js";
import { runDomainPass } from "./domains.js";
import { runPublishPass } from "./flip.js";
import { describeError } from "./http.js";
import { runCredentialsPass, runPrunePass } from "./retain.js";
import { runReaper, runTeardownPass } from "./teardown.js";
import { runTelemetryPrunePass } from "./telemetry.js";

export const HOSTING_DEPLOY_LOOP_MS = 2_000;
export const HOSTING_UPKEEP_INTERVAL_MS = 60_000;
export const HOSTING_BILLING_INTERVAL_MS = 3_600_000;
export const HOSTING_REAPER_INTERVAL_MS = 6 * 3_600_000;
export { HOSTING_CRON_LOOP_MS };

async function part(label: string, body: () => Promise<unknown>): Promise<void> {
  try {
    await body();
  } catch (err) {
    console.error(`[hosting] ${label} failed: ${describeError(err)}`);
  }
}

export async function runHostingDeployPass(): Promise<void> {
  await part("deploy pass", () => runDeployPass());
}

export async function runHostingCronPass(): Promise<void> {
  await part("cron pass", () => runCronPass());
}

export async function runHostingRouterPass(): Promise<void> {
  await part("publish pass", () => runPublishPass());
  await part("credentials pass", () => runCredentialsPass());
}

export async function runHostingUpkeepPass(): Promise<void> {
  await part("domain pass", () => runDomainPass());
  await part("database pass", () => runDatabasePass());
  await part("prune pass", () => runPrunePass());
  await part("teardown pass", () => runTeardownPass());
}

export async function runHostingBillingPass(): Promise<void> {
  await part("telemetry prune", () => runTelemetryPrunePass());
  await part("billing", () => runBillingPass());
}

export async function runHostingReaperPass(): Promise<void> {
  await part("reaper", async () => {
    const report = await runReaper();
    for (const line of report.removed) console.warn(`[hosting] reaper removed ${line}`);
    for (const line of report.reported) console.warn(`[hosting] reaper: ${line}`);
  });
}
