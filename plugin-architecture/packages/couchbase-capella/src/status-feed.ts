// Couchbase Capella publishes one RSS item per incident via Instatus.
import type {
  StatusComponentMapping,
  StatusFeedDeclaration,
  StatusIncident,
} from "@infrawrench/plugin-base";
import { parseActiveRss } from "@infrawrench/plugin-base";
import { T } from "./resource-types.js";

const STATUS_PAGE = "https://status.couchbase.com";

export const statusFeed: StatusFeedDeclaration = {
  url: "https://api.instatus.com/status/status.couchbase.com/history.rss",
  format: "rss",
  statusPageUrl: STATUS_PAGE,
};

const DATA_TYPES = [
  T.cluster,
  T.bucket,
  T.scope,
  T.collection,
  T.credential,
  T.backup,
  T.replication,
];

export function mapComponent(name: string): StatusComponentMapping | null {
  const n = name.trim();
  const aws = /^AWS\s+ec2-([a-z]{2}-[a-z]+-\d)$/i.exec(n);
  if (aws) return { regions: [aws[1]!.toLowerCase()], services: [n] };
  switch (n) {
    case "Couchbase Capella Operational":
      return { services: [n], resourceTypes: DATA_TYPES };
    case "Couchbase Capella App Services":
      return { services: [n], resourceTypes: [T.appService] };
    case "Couchbase Capella Management API":
    case "Couchbase Capella UI":
      return { services: [n], providerWide: true };
    case "Couchbase Capella Analytics":
      return { services: [n] };
    case "Capella Notifications":
      return null;
  }
  return { services: [n], resourceTypes: DATA_TYPES };
}

export function parseStatusFeed(body: string): StatusIncident[] {
  return parseActiveRss(
    body,
    /\s-\s(Resolved|Completed|Closed|Canceled|Cancelled|Scheduled|Monitoring|Investigating|Identified|In Progress|Verifying|Maintenance|Update)\s-/i,
    (item) => {
      const component = /Affected Components:\s*(.+?)\s+[A-Z][a-z]{2}\s+\d{1,2},/i.exec(
        item.description ?? "",
      )?.[1];
      return component ? mapComponent(component) : { providerWide: true };
    },
  );
}
