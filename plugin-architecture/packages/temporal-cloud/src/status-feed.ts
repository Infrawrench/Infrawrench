// Temporal Cloud uses incident.io RSS. Map the cloud regions named in notices to namespace regions.
import type { StatusFeedDeclaration, StatusIncident } from "@infrawrench/plugin-base";
import { parseActiveRss } from "@infrawrench/plugin-base";

export const statusFeed: StatusFeedDeclaration = {
  url: "https://status.temporal.io/feed.rss",
  format: "rss",
  statusPageUrl: "https://status.temporal.io",
};

export function regionIdForComponent(name: string): string | null {
  if (/^[a-z]+(-[a-z]+)+-\d+$/.test(name)) return `aws-${name}`;
  if (/^[a-z]+-[a-z]+\d+$/.test(name)) return `gcp-${name}`;
  return null;
}

export function parseStatusFeed(body: string): StatusIncident[] {
  return parseActiveRss(
    body,
    /^Status:\s*(Resolved|Completed|Closed|Canceled|Cancelled|Scheduled|Monitoring|Investigating|Identified|In Progress|Verifying|Maintenance|Fixing|Update)\b/i,
    (item) => {
      const names =
        (item.title + " " + item.description).match(/\b[a-z]{2,4}-(?:[a-z]+-)*[a-z]+-?\d+\b/g) ??
        [];
      const regions = [
        ...new Set(names.map(regionIdForComponent).filter((r): r is string => r !== null)),
      ];
      return regions.length ? { regions } : { providerWide: true };
    },
  );
}
