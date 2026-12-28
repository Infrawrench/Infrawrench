// Datadog US1 publishes a newest-first timeline per notice. Its RSS feed omits component IDs.
import type { StatusFeedDeclaration, StatusIncident } from "@infrawrench/plugin-base";
import { parseActiveRss } from "@infrawrench/plugin-base";

export const statusFeed: StatusFeedDeclaration = {
  url: "https://status.datadoghq.com/history.rss",
  format: "rss",
  statusPageUrl: "https://status.datadoghq.com",
};

export function parseStatusFeed(body: string): StatusIncident[] {
  return parseActiveRss(
    body,
    /\bUTC\s*(Resolved|Completed|Closed|Canceled|Cancelled|Scheduled|Monitoring|Investigating|Identified|In Progress|Verifying|Maintenance|Update)\s*-/i,
    () => ({ providerWide: true }),
  );
}
