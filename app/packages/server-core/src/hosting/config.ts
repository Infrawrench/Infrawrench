/**
 * The deploy engine's server configuration, read from `process.env` when it
 * is needed (never at import, so a module that imports this one loads the
 * same with hosting unconfigured). A missing value is a `HostingNotConfigured`
 * error naming the variable, which the passes log and leave the row to retry,
 * and which the API answers as a 409 through `HostingError`.
 *
 * Every variable is in `web/.env.example` and the tfvars `app_env` map
 * (owned by the API agent); the ones the engine added are named in its
 * report.
 */
import { HostingError } from "./errors.js";

/** A variable hosting needs and the server does not have. */
export class HostingNotConfigured extends HostingError {
  constructor(readonly variable: string) {
    super("conflict", `Hosting is not set up on this server (${variable} is not set).`);
    this.name = "HostingNotConfigured";
  }
}

function read(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function need(name: string): string {
  const value = read(name);
  if (value === null) throw new HostingNotConfigured(name);
  return value;
}

/** Trailing slashes off a base URL, so paths join with one `/`. */
const base = (url: string): string => url.replace(/\/+$/, "");

/** Cloudflare account, token and dispatch namespace for user Workers. */
export function cloudflareWorkersConfig(): { accountId: string; token: string; namespace: string } {
  return {
    accountId: need("HOSTING_CF_ACCOUNT_ID"),
    token: need("HOSTING_CF_API_TOKEN"),
    namespace: need("HOSTING_DISPATCH_NAMESPACE"),
  };
}

/** The user-app zone, for Cloudflare for SaaS custom hostnames. */
export function cloudflareZoneConfig(): { zoneId: string; token: string } {
  return { zoneId: need("HOSTING_CF_ZONE_ID"), token: need("HOSTING_CF_API_TOKEN") };
}

export function routerAdminConfig(): { url: string; token: string } {
  return { url: base(need("HOSTING_ROUTER_URL")), token: need("HOSTING_ROUTER_ADMIN_TOKEN") };
}

export function fleetConfig(): { url: string; token: string } {
  return { url: base(need("HOSTING_FLEET_URL")), token: need("HOSTING_FLEET_TOKEN") };
}

/** Whether our VM fleet is configured; without it, `infrawrench` placements run Workers and static only. */
export function fleetConfigured(): boolean {
  return read("HOSTING_FLEET_URL") !== null && read("HOSTING_FLEET_TOKEN") !== null;
}

export function routerConfigured(): boolean {
  return read("HOSTING_ROUTER_URL") !== null && read("HOSTING_ROUTER_ADMIN_TOKEN") !== null;
}

/** The user-app domain (`HOSTING_APP_DOMAIN`), lowercased. */
export function appDomain(): string {
  return need("HOSTING_APP_DOMAIN")
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
}

/**
 * Where a custom hostname's CNAME points: `HOSTING_CNAME_TARGET`, or
 * `edge.<HOSTING_APP_DOMAIN>` (the zone's fallback origin record) when unset.
 */
export function customHostnameTarget(): string {
  return read("HOSTING_CNAME_TARGET") ?? `edge.${appDomain()}`;
}

/** The Worker every user Worker sends its logs to (`HOSTING_TAIL_WORKER`); none when unset. */
export function tailWorkerName(): string | null {
  return read("HOSTING_TAIL_WORKER");
}

/** The organization whose connected accounts hold databases we provision. */
export function provisioningOrganizationId(): string | null {
  return read("HOSTING_PROVISIONING_ORG_ID");
}

/**
 * The Stripe meter event name for a hosting meter, from
 * `INFRAWRENCH_STRIPE_HOSTING_<METER>_METER_EVENT` (`cpu-ms` reads
 * `..._CPU_MS_METER_EVENT`). Null: that meter is not billed through Stripe.
 */
export function stripeMeterEvent(meter: string): string | null {
  const key = meter.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return read(`INFRAWRENCH_STRIPE_HOSTING_${key}_METER_EVENT`);
}
