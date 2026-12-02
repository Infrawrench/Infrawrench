/**
 * Our VM fleet's control API (`hosting-runtime/`'s host agent), on
 * `HOSTING_FLEET_URL` with `HOSTING_FLEET_TOKEN`. The protocol is the plan's
 * ("Protocol: control plane to VM fleet"); `:service` is always
 * `hostingDeployName`, `:release` the release id.
 */
import type { HostingRegionCandidate, HostingScaling } from "@infrawrench/client-core";
import { fleetConfig } from "./config.js";
import { HostingUpstreamError, upstream, upstreamJson, type Fetcher } from "./http.js";

const UPSTREAM = "The VM fleet";

export interface FleetSite {
  id: string;
  label: string;
  country: string;
  lat: number;
  lon: number;
  metro: string | null;
  workersPlacement: string | null;
  /** The site's tunnel URL, the origin a `vm` backend names. */
  origin: string;
}

export type FleetReleaseState =
  "booting" | "snapshotting" | "ready" | "failed" | "draining" | "gone";

export interface FleetReleaseStatus {
  state: FleetReleaseState | (string & {});
  message: string | null;
  snapshotId: string | null;
  instances: number;
}

export interface FleetReleaseSpec {
  site: string;
  image: { url: string; sha256: string; sizeBytes: number };
  port: number;
  start: string | null;
  healthCheckPath: string | null;
  healthTimeoutSeconds: number;
  env: Record<string, string>;
  scaling: HostingScaling;
  environmentId: string;
  organizationId: string;
  serviceId: string;
}

export interface Fleet {
  sites(): Promise<FleetSite[]>;
  putRelease(service: string, release: string, spec: FleetReleaseSpec): Promise<void>;
  /** Null when the fleet does not have it. */
  release(service: string, release: string): Promise<FleetReleaseStatus | null>;
  scale(service: string, release: string, scaling: HostingScaling): Promise<void>;
  deleteRelease(service: string, release: string, drainSeconds?: number): Promise<void>;
  releases(): Promise<{ service: string; release: string; site: string; state: string }[]>;
}

const path = (service: string, release: string) =>
  `/v1/services/${encodeURIComponent(service)}/releases/${encodeURIComponent(release)}`;

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A site of `GET /v1/sites`, or null for one missing what a placement needs. */
export function parseFleetSite(raw: unknown): FleetSite | null {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Record<string, unknown>;
  const id = str(s["id"]);
  const origin = str(s["origin"]);
  const lat = num(s["lat"]);
  const lon = num(s["lon"]);
  if (!id || !origin || lat === null || lon === null) return null;
  return {
    id,
    label: str(s["label"]) ?? id,
    country: (str(s["country"]) ?? "").toUpperCase(),
    lat,
    lon,
    metro: str(s["metro"]),
    workersPlacement: str(s["workersPlacement"]),
    origin: origin.replace(/\/+$/, "") + "/",
  };
}

/** A site as a location candidate for `resolveHostingLocation`. */
export function fleetSiteCandidate(site: FleetSite): HostingRegionCandidate {
  return {
    id: site.id,
    label: site.label,
    country: site.country,
    lat: site.lat,
    lon: site.lon,
    metro: site.metro,
    workersPlacement: site.workersPlacement,
  };
}

export function fleet(fetcher?: Fetcher): Fleet {
  const request = <T>(p: string, method = "GET", body?: unknown) => {
    const cfg = fleetConfig();
    return upstreamJson<T>({
      upstream: UPSTREAM,
      url: `${cfg.url}${p}`,
      token: cfg.token,
      method,
      ...(body !== undefined
        ? { body: JSON.stringify(body), contentType: "application/json" }
        : {}),
      ...(fetcher ? { fetcher } : {}),
    });
  };
  return {
    async sites() {
      const body = await request<{ sites?: unknown }>("/v1/sites");
      return (Array.isArray(body?.sites) ? body.sites : [])
        .map(parseFleetSite)
        .filter((s): s is FleetSite => s !== null);
    },
    async putRelease(service, release, spec) {
      await request(path(service, release), "PUT", spec);
    },
    async release(service, release) {
      try {
        const body = await request<Record<string, unknown> | null>(path(service, release));
        if (!body) return null;
        return {
          state: str(body["state"]) ?? "booting",
          message: str(body["message"]),
          snapshotId: str(body["snapshotId"]),
          instances: num(body["instances"]) ?? 0,
        };
      } catch (err) {
        if (err instanceof HostingUpstreamError && err.status === 404) return null;
        throw err;
      }
    },
    async scale(service, release, scaling) {
      await request(`${path(service, release)}/scale`, "POST", { scaling });
    },
    async deleteRelease(service, release, drainSeconds) {
      try {
        const cfg = fleetConfig();
        await upstream({
          upstream: UPSTREAM,
          url: `${cfg.url}${path(service, release)}`,
          token: cfg.token,
          method: "DELETE",
          ...(drainSeconds !== undefined
            ? { body: JSON.stringify({ drainSeconds }), contentType: "application/json" }
            : {}),
          ...(fetcher ? { fetcher } : {}),
        });
      } catch (err) {
        if (err instanceof HostingUpstreamError && err.status === 404) return;
        throw err;
      }
    },
    async releases() {
      const body = await request<{ releases?: unknown }>("/v1/services");
      return (Array.isArray(body?.releases) ? body.releases : []).flatMap((r) => {
        if (typeof r !== "object" || r === null) return [];
        const o = r as Record<string, unknown>;
        const service = str(o["service"]);
        const release = str(o["release"]);
        if (!service || !release) return [];
        return [{ service, release, site: str(o["site"]) ?? "", state: str(o["state"]) ?? "" }];
      });
    },
  };
}
