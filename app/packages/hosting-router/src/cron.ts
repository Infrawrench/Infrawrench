// The once-a-minute Cron Trigger: aggregate one minute of Analytics Engine
// points and post them to the control plane. Cron Triggers fire once for the
// whole Worker, so each minute is reported once.
// https://developers.cloudflare.com/workers/configuration/cron-triggers/
//
// It reports the minute that ended two minutes ago, leaving Analytics Engine
// time to make the points queryable. A minute whose report fails is not
// retried (the next run reports the next minute); `INGEST_LAG_MINUTES` is
// the one knob if the lag proves too short.

import { analyticsEngineSql, reportMinute } from "./usage";

export const INGEST_LAG_MINUTES = 2;

export function minuteToReport(scheduledTime: number): number {
  return (Math.floor(scheduledTime / 60_000) - INGEST_LAG_MINUTES) * 60_000;
}

export interface CronConfig {
  accountId: string;
  analyticsToken: string | undefined;
  ingestUrl: string;
  ingestToken: string | undefined;
  fetcher: typeof fetch;
  dataset?: string | undefined;
}

export async function runUsageCron(scheduledTime: number, config: CronConfig): Promise<void> {
  if (!config.analyticsToken || !config.ingestToken || !config.accountId || !config.ingestUrl) {
    console.warn(
      JSON.stringify({
        event: "usage-skipped",
        reason: "ACCOUNT_ID, INGEST_URL, ANALYTICS_API_TOKEN and INGEST_TOKEN are all needed",
      }),
    );
    return;
  }
  const minuteStart = minuteToReport(scheduledTime);
  const result = await reportMinute({
    minuteStart,
    query: analyticsEngineSql(config.accountId, config.analyticsToken, config.fetcher),
    fetcher: config.fetcher,
    ingestUrl: config.ingestUrl,
    ingestToken: config.ingestToken,
    ...(config.dataset ? { dataset: config.dataset } : {}),
  });
  console.log(
    JSON.stringify({
      event: "usage-reported",
      minute: new Date(minuteStart).toISOString(),
      ...result,
    }),
  );
}
