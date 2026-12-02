/**
 * The `hosting-cron` pass: starts the runs of cron services that are due.
 *
 * A cron service runs only in a production environment, from its live
 * release, on our VMs (the plan refuses any other placement; previews never
 * run one). Its release went to the fleet as a `job`, so nothing boots until
 * a run is asked for here. Each tick reads the live releases' cron services,
 * asks client-core which minute is due (UTC, within a short look-back, never
 * before the release went live), and starts that minute's run under a run id
 * derived from the environment, service, release and minute. The fleet keeps
 * run ids, so overlapping ticks, a retry or a second gateway start a minute's
 * run once; a run asked for while the service's last one is still going is
 * recorded `skipped`. Logs and usage come back through ingest like any
 * instance's.
 *
 * No table of its own: the fleet's run ids are the record of what fired.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  HOSTING_CRON_TIMEOUT_SECONDS,
  hostingCronDueMinute,
  hostingCronRunId,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { hostingDeployments, hostingEnvironments, hostingReleases } from "../db/hosting-schema.js";
import { fleetConfigured } from "./config.js";
import { fleet as defaultFleet, type Fleet, type FleetRunStatus } from "./fleet.js";
import { describeError } from "./http.js";
import { engineStateOf } from "./state.js";

/** The pass's own loop: several ticks a minute, so every minute is seen. */
export const HOSTING_CRON_LOOP_MS = 15_000;

/** One cron service of a production environment's live release, on the fleet. */
export interface HostingCronJob {
  environmentId: string;
  releaseId: string;
  serviceId: string;
  serviceName: string;
  schedule: string;
  /** When the release went live: a minute before it was the previous release's. */
  liveAt: Date | null;
  /** The fleet's `:service` and `:release`. */
  fleetService: string;
  fleetRelease: string;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Every cron service the fleet holds for a production environment's live release. */
export async function hostingCronJobs(): Promise<HostingCronJob[]> {
  const rows = await db
    .select({
      environmentId: hostingDeployments.environmentId,
      releaseId: hostingDeployments.releaseId,
      serviceId: hostingDeployments.serviceId,
      handle: hostingDeployments.handle,
      liveAt: hostingReleases.liveAt,
      planInput: hostingReleases.planInput,
    })
    .from(hostingDeployments)
    .innerJoin(
      hostingEnvironments,
      and(
        eq(hostingEnvironments.id, hostingDeployments.environmentId),
        eq(hostingEnvironments.currentReleaseId, hostingDeployments.releaseId),
      ),
    )
    .innerJoin(hostingReleases, eq(hostingReleases.id, hostingDeployments.releaseId))
    .where(
      and(
        eq(hostingEnvironments.kind, "production"),
        isNull(hostingEnvironments.deletingAt),
        eq(hostingDeployments.runtime, "vm"),
        eq(hostingDeployments.status, "ready"),
        // Only releases with a cron service in what they deployed.
        sql`${hostingReleases.planInput} -> 'engine' -> 'desired' -> 'services' @> '[{"shape":"cron"}]'::jsonb`,
      ),
    );
  return cronJobsOf(rows);
}

/** The cron jobs in deployment rows joined to their releases (exported for tests). */
export function cronJobsOf(
  rows: readonly {
    environmentId: string;
    releaseId: string;
    serviceId: string;
    handle: Record<string, unknown>;
    liveAt: Date | null;
    planInput: unknown;
  }[],
): HostingCronJob[] {
  const jobs = new Map<string, HostingCronJob>();
  for (const row of rows) {
    // The release's own services: its `app.yml` may have made one a cron job.
    const service = engineStateOf(row.planInput)?.desired.services.find(
      (s) => s.id === row.serviceId,
    );
    if (!service || service.shape !== "cron" || !service.schedule) continue;
    const fleetService = str(row.handle["service"]);
    const fleetRelease = str(row.handle["release"]);
    if (!fleetService || !fleetRelease) continue;
    // One run per service, whatever deployment rows a retry left behind.
    jobs.set(`${row.environmentId}\n${row.serviceId}`, {
      environmentId: row.environmentId,
      releaseId: row.releaseId,
      serviceId: row.serviceId,
      serviceName: service.name,
      schedule: service.schedule,
      liveAt: row.liveAt,
      fleetService,
      fleetRelease,
    });
  }
  return [...jobs.values()];
}

export interface CronFireResult {
  /** Runs the fleet started now (`skipped` ones included: the fleet recorded them). */
  started: { job: HostingCronJob; run: FleetRunStatus }[];
  failed: { job: HostingCronJob; error: string }[];
}

/**
 * Run ids this process already had answered, by service: a later tick in the
 * same minute does not ask again. Only a saving; the fleet's run ids are what
 * make a run fire once.
 */
const answered = new Map<string, string>();
const ANSWERED_LIMIT = 10_000;

/** Start each job's due run, if any; one failing job never stops the rest. */
export async function fireDueCronJobs(input: {
  jobs: readonly HostingCronJob[];
  now: Date;
  fleet: Pick<Fleet, "startRun">;
  /** Defaults to this process's memory of answered run ids. */
  answered?: Map<string, string>;
}): Promise<CronFireResult> {
  const seen = input.answered ?? answered;
  const result: CronFireResult = { started: [], failed: [] };
  await Promise.all(
    input.jobs.map(async (job) => {
      const minute = hostingCronDueMinute(job.schedule, input.now, { notBefore: job.liveAt });
      if (!minute) return;
      const runId = hostingCronRunId({
        environmentId: job.environmentId,
        serviceId: job.serviceId,
        releaseId: job.releaseId,
        minute,
      });
      const key = `${job.environmentId}\n${job.serviceId}`;
      if (seen.get(key) === runId) return;
      try {
        const run = await input.fleet.startRun(job.fleetService, job.fleetRelease, {
          runId,
          command: null,
          timeoutSeconds: HOSTING_CRON_TIMEOUT_SECONDS,
        });
        if (seen.size >= ANSWERED_LIMIT) seen.clear();
        seen.set(key, runId);
        result.started.push({ job, run });
      } catch (err) {
        result.failed.push({ job, error: describeError(err) });
      }
    }),
  );
  return result;
}

export async function runCronPass(now = new Date(), fleet: Fleet = defaultFleet()): Promise<void> {
  if (!fleetConfigured()) return;
  const jobs = await hostingCronJobs();
  if (jobs.length === 0) return;
  const { failed } = await fireDueCronJobs({ jobs, now, fleet });
  for (const { job, error } of failed) {
    console.error(
      `[hosting] cron run of ${job.serviceName} (environment ${job.environmentId}) did not start: ${error}`,
    );
  }
}
