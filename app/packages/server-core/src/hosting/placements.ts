/**
 * Where services can run, for the canvas's placement picker, and where a
 * location would put an environment's pieces.
 *
 * Ours is one option (`infrawrench`) with the fleet's sites as its regions
 * (Workers and static assets run everywhere and need none). Each connected
 * account whose plugin declares `deployTarget` gives one option per target,
 * with the target's declared accepts, limits, memory sizes and regions.
 * Nothing here names a plugin.
 */
import {
  HOSTING_RUNTIME_LIMITS,
  findHostingLocationId,
  hostingArea,
  hostingDistanceKm,
  hostingMetro,
  hostingPlacementKey,
  type HostingLocation,
  type HostingLocationResolution,
  type HostingPlacement,
  type HostingPlanIssue,
  type HostingRegionCandidate,
  type HostingRuntime,
} from "@infrawrench/client-core";
import type { HostingPlacementOption } from "./engine.js";
import { fleetConfigured } from "./config.js";
import { fleet, fleetSiteCandidate } from "./fleet.js";
import { describeError } from "./http.js";
import { environmentRoutes, projectServices } from "./scope.js";
import { resolvePlacements } from "./step-plan.js";
import { deployTargetsOf, organizationAccounts } from "./store-placements.js";
import { checkLocation, requireEnvironment, requireProject } from "./store-shared.js";
import { OURS_ACCEPTS, targetRegions } from "./targets.js";

/** Memory sizes offered for our VMs, smallest first. */
export const OURS_MEMORY_OPTIONS_MB = [256, 512, 1024, 2048, 4096, 8192] as const;

/** The point distances are measured from: a metro, or an area's default anchor. */
export function locationOrigin(location: string | null): { lat: number; lon: number } | null {
  if (!location) return null;
  const found = findHostingLocationId(location);
  if (!found) return null;
  if (found.kind === "metro") return hostingMetro(found.id);
  const area = hostingArea(found.id);
  return area ? hostingMetro(area.defaultAnchor) : null;
}

/** Regions as the picker shows them, nearest first when there is an origin. */
export function pickerRegions(
  candidates: readonly HostingRegionCandidate[],
  origin: { lat: number; lon: number } | null,
): HostingPlacementOption["regions"] {
  const regions = candidates.map((c) => ({
    id: c.id,
    label: c.label,
    country: c.country || null,
    lat: c.lat,
    lon: c.lon,
    distanceKm: origin ? Math.round(hostingDistanceKm(origin, c)) : null,
  }));
  return origin
    ? regions.sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0) || a.id.localeCompare(b.id))
    : regions.sort((a, b) => a.label.localeCompare(b.label));
}

export async function listPlacementOptions(
  organizationId: string,
  location: string | null,
): Promise<HostingPlacementOption[]> {
  const origin = locationOrigin(location);
  let sites: HostingRegionCandidate[] = [];
  if (fleetConfigured()) {
    try {
      sites = (await fleet().sites()).map(fleetSiteCandidate);
    } catch (err) {
      // The picker still offers ours; the plan refuses a VM with no site.
      console.error(`[hosting] fleet sites unavailable: ${describeError(err)}`);
    }
  }
  const ours: HostingPlacement = { kind: "infrawrench" };
  const options: HostingPlacementOption[] = [
    {
      placement: ours,
      key: hostingPlacementKey(ours),
      label: "Infrawrench",
      pluginId: null,
      accountName: null,
      targetLabel: null,
      accepts: [...OURS_ACCEPTS],
      limits: HOSTING_RUNTIME_LIMITS.vm,
      regions: pickerRegions(sites, origin),
      memoryOptionsMb: [...OURS_MEMORY_OPTIONS_MB],
    },
  ];
  const accounts = await organizationAccounts(organizationId);
  for (const account of accounts.sort((a, b) => a.displayName.localeCompare(b.displayName))) {
    for (const target of await deployTargetsOf(account.pluginId)) {
      const placement: HostingPlacement = {
        kind: "account",
        accountId: account.id,
        pluginId: account.pluginId,
        target: target.id,
      };
      options.push({
        placement,
        key: hostingPlacementKey(placement),
        label: `${account.displayName}: ${target.label}`,
        pluginId: account.pluginId,
        accountName: account.displayName,
        targetLabel: target.label,
        accepts: [...target.accepts],
        limits: target.limits,
        regions: pickerRegions(targetRegions(target), origin),
        memoryOptionsMb: [...(target.memoryOptionsMb ?? [])],
      });
    }
  }
  return options;
}

/**
 * Where `location` would put each placement the environment's services and
 * routes use. Before a build the runtime of ours is not known, so our fleet's
 * sites are resolved whenever a fleet is configured.
 */
export async function resolveEnvironmentLocation(
  organizationId: string,
  projectId: string,
  environmentId: string,
  location: HostingLocation,
): Promise<HostingLocationResolution> {
  const project = await requireProject(organizationId, projectId);
  const environment = await requireEnvironment(project.id, environmentId);
  const checked = checkLocation(location);
  const [services, routes] = await Promise.all([
    projectServices(project.id),
    environmentRoutes(environment.id),
  ]);
  const placements = new Map<string, HostingPlacement>();
  for (const service of services)
    placements.set(hostingPlacementKey(service.placement), service.placement);
  for (const route of routes) {
    for (const target of route.targets)
      placements.set(hostingPlacementKey(target.placement), target.placement);
    if (route.fallback) placements.set(hostingPlacementKey(route.fallback), route.fallback);
  }
  const vm: ReadonlySet<HostingRuntime> = new Set(fleetConfigured() ? ["vm"] : []);
  const issues: HostingPlanIssue[] = [];
  return resolvePlacements({
    organizationId,
    location: checked,
    placements: [...placements.values()].map((placement) => ({ placement, runtimes: vm })),
    issues,
  });
}
