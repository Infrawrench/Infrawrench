// The router Worker's bindings, vars and secrets (wrangler.jsonc).

import type {
  AnalyticsEngineDataset,
  DispatchNamespace,
  DurableObjectNamespace,
  R2Bucket,
} from "@cloudflare/workers-types/index";

export interface Env {
  /** The `hosting` dispatch namespace (`hosting-staging` in the staging env). */
  DISPATCHER: DispatchNamespace;
  /** The shared asset store (COMMON.md "Asset store layout"). */
  ASSETS: R2Bucket;
  /** Workers Analytics Engine, dataset `hosting_router` (`usage.ts`). */
  USAGE?: AnalyticsEngineDataset;
  /** `EnvironmentRouter`, one per environment id. */
  ENVIRONMENTS: DurableObjectNamespace;
  /** `HostDirectory`, one per hostname. */
  HOSTS: DurableObjectNamespace;
  /** `CredentialStore`, one per credential key. */
  CREDENTIALS: DurableObjectNamespace;

  /** Vars. */
  ADMIN_HOSTNAME: string;
  INGEST_URL: string;
  ACCOUNT_ID: string;
  /** The Analytics Engine dataset `USAGE` writes to, for the cron's queries; default `hosting_router`. */
  DATASET?: string;
  /** Milliseconds before a safe request moves to its route's fallback; default 30000. */
  FALLBACK_TIMEOUT_MS?: string;

  /** Secrets. */
  ADMIN_TOKEN: string;
  INGEST_TOKEN?: string;
  CREDENTIALS_KEY?: string;
  ANALYTICS_API_TOKEN?: string;
  FLEET_ROUTER_TOKEN?: string;
}
