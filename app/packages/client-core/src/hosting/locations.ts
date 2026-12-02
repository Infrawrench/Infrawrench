/**
 * Hosting locations: metros, areas, jurisdictions, and resolving one location
 * to a region for every placement. A published dataset keyed by geography,
 * beside the carbon tables (the CLAUDE.md exception for grid-keyed data).
 */
import type {
  HostingArea,
  HostingJurisdiction,
  HostingLocation,
  HostingLocationResolution,
  HostingMetro,
  HostingRegionCandidate,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

export const HOSTING_METROS: readonly HostingMetro[] = [];
export const HOSTING_AREAS: readonly HostingArea[] = [];

export function hostingMetro(id: string): HostingMetro | null {
  return TODO();
}

export function hostingArea(id: string): HostingArea | null {
  return TODO();
}

/** Great-circle distance in kilometres. */
export function hostingDistanceKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  return TODO();
}

/** The jurisdictions a country is inside (`FR` → `["EU"]`, `GB` → `["UK"]`). */
export function hostingJurisdictionsOfCountry(country: string): readonly HostingJurisdiction[] {
  return TODO();
}

export function hostingCountryInJurisdiction(
  country: string,
  jurisdiction: HostingJurisdiction,
): boolean {
  return TODO();
}

/** A location in words: `London (UK)`, `Western Europe → Frankfurt`. */
export function describeHostingLocation(location: HostingLocation): string {
  return TODO();
}

/** One placement to resolve: its regions with places, and any override. */
export interface HostingPlacementCandidates {
  placementKey: string;
  candidates: readonly HostingRegionCandidate[];
  /** A region the team picked for this placement; wins when it is a candidate. */
  override?: string | null;
  /** From preflight: only these may be chosen. Null: all candidates. */
  enabledRegions?: readonly string[] | null;
}

/**
 * Resolve a location for every placement: the nearest enabled region to the
 * metro (an area's anchor: a stateful piece's place first, else the area's
 * default anchor, limited to regions inside the area), never across the
 * jurisdiction. A placement with no region inside it is refused, not moved.
 */
export function resolveHostingLocation(input: {
  location: HostingLocation;
  placements: readonly HostingPlacementCandidates[];
  /** Where a stateful piece (a database, a volume) already is. */
  statefulAnchor?: { label: string; country: string; lat: number; lon: number } | null;
}): HostingLocationResolution {
  return TODO();
}

/**
 * The Workers placement hint for a Worker: the region of what it talks to
 * most (its database or the service its routes call) as Cloudflare names it,
 * else `smart` when it talks to several, else null (run next to the user).
 */
export function hostingWorkersPlacementHint(
  backends: readonly { workersPlacement: string | null; weight: number }[],
): { region: string } | { mode: "smart" } | null {
  return TODO();
}
