// Public RSS link from the Astra System Status dashboard, default service. No login or cookies required.
import type {
  StatusComponentMapping,
  StatusFeedDeclaration,
  StatusIncident,
} from "@infrawrench/plugin-base";
import { parseActiveRss } from "@infrawrench/plugin-base";
import { T } from "./resource-types.js";

const STATUS_PAGE = "https://status.astra.datastax.com";

export const statusFeed: StatusFeedDeclaration = {
  url: "https://status.astra.datastax.com/feed/iotm/api/v1/feedtype/rss/environment/E%2FKxOnETk%2Bb07oZoq4J6pA%3D%3D/servicetype/default/rss.xml",
  format: "rss",
  statusPageUrl: STATUS_PAGE,
};

const AZURE_REGION = /^[a-z]+[a-z0-9]*\d?$/;

export function mapComponent(name: string): StatusComponentMapping | null {
  const n = name.trim();
  if (n === "Astra Portal") return { services: [n], providerWide: true };
  if (n === "Astra Serverless DB") {
    return { services: [n], resourceTypes: [T.database, T.region, T.keyspace, T.collection] };
  }
  if (n === "Astra Streaming") return { services: [n], resourceTypes: [T.tenant, T.cdc] };
  if (n === "Astra Classic DB") return null;
  const aws = /^AWS\s+([a-z]{2}-[a-z]+-\d)$/i.exec(n);
  if (aws) return { regions: [aws[1]!.toLowerCase()], services: [n] };
  if (/^[a-z]{2}-[a-z]+-\d$/.test(n)) return { regions: [n], services: [`AWS ${n}`] };
  if (n.startsWith("Google Cloud Platform")) {
    return { services: [n], resourceTypes: [T.database, T.region, T.tenant] };
  }
  if (AZURE_REGION.test(n)) return { regions: [n], services: [`Azure ${n}`] };
  return { services: [n] };
}

export function parseStatusFeed(body: string): StatusIncident[] {
  return parseActiveRss(
    body,
    /^(Resolved|Completed|Closed|Canceled|Cancelled|Scheduled|Monitoring|Investigating|Identified|In Progress|Verifying|Maintenance|Published|Updated)\b/i,
    (item) => {
      const latest = (item.description ?? "").split(
        /\s(?:Published|Updated|Resolved) \d{1,2}\//i,
      )[0]!;
      if (/\brecovery is complete\b/i.test(latest)) return null;
      const component =
        /\b(AWS [a-z]{2}-[a-z]+-\d|Astra (?:Portal|Streaming|Serverless DB|Classic DB))\b/i.exec(
          item.title,
        )?.[1];
      if (component) return mapComponent(component);
      const region = /\b(?:GCP|Azure) ([a-z]+-[a-z]+\d+|[a-z]+[0-9]*)\b/i.exec(item.title)?.[1];
      return region ? { regions: [region] } : { providerWide: true };
    },
  );
}
