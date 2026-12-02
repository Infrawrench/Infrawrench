/**
 * Hosting locations: metros, areas, jurisdictions, and resolving one location
 * to a region for every placement. A published dataset keyed by geography,
 * beside the carbon tables (the CLAUDE.md exception for grid-keyed data).
 *
 * Plugins declare where their regions are (`RegionOption.place`); this file
 * only knows cities. Nothing here names a provider, except the fallback to
 * the carbon tables for a region whose plugin declared no country, which reads
 * that published table by the key it is already keyed by.
 */
import { normalizeCarbonRegion, PROVIDER_REGION_ZONES } from "../carbon-factors";
import type {
  HostingArea,
  HostingJurisdiction,
  HostingLocation,
  HostingLocationResolution,
  HostingMetro,
  HostingRegionCandidate,
  HostingResolvedPlacement,
} from "./types";

/**
 * Every city a location can name: each city where a major cloud, edge or
 * hosting provider has a region, at the city's own coordinates (WGS 84). A
 * region a plugin places between two cities resolves to the nearer.
 */
export const HOSTING_METROS: readonly HostingMetro[] = [
  // North America: United States
  { id: "ashburn", name: "Ashburn", country: "US", lat: 39.0438, lon: -77.4874 },
  { id: "new-york", name: "New York", country: "US", lat: 40.7128, lon: -74.006 },
  { id: "columbus", name: "Columbus", country: "US", lat: 39.9612, lon: -82.9988 },
  { id: "moncks-corner", name: "Moncks Corner", country: "US", lat: 33.196, lon: -80.0131 },
  { id: "atlanta", name: "Atlanta", country: "US", lat: 33.749, lon: -84.388 },
  { id: "miami", name: "Miami", country: "US", lat: 25.7617, lon: -80.1918 },
  { id: "chicago", name: "Chicago", country: "US", lat: 41.8781, lon: -87.6298 },
  { id: "council-bluffs", name: "Council Bluffs", country: "US", lat: 41.2619, lon: -95.8608 },
  { id: "dallas", name: "Dallas", country: "US", lat: 32.7767, lon: -96.797 },
  { id: "san-antonio", name: "San Antonio", country: "US", lat: 29.4241, lon: -98.4936 },
  { id: "denver", name: "Denver", country: "US", lat: 39.7392, lon: -104.9903 },
  { id: "phoenix", name: "Phoenix", country: "US", lat: 33.4484, lon: -112.074 },
  { id: "salt-lake-city", name: "Salt Lake City", country: "US", lat: 40.7608, lon: -111.891 },
  { id: "las-vegas", name: "Las Vegas", country: "US", lat: 36.1699, lon: -115.1398 },
  { id: "los-angeles", name: "Los Angeles", country: "US", lat: 34.0522, lon: -118.2437 },
  { id: "san-jose", name: "San Jose", country: "US", lat: 37.3382, lon: -121.8863 },
  // The Oregon regions are in The Dalles, Boardman and Hillsboro; Portland is
  // the name people look for.
  { id: "portland", name: "Portland (Oregon)", country: "US", lat: 45.5152, lon: -122.6784 },
  { id: "seattle", name: "Seattle", country: "US", lat: 47.6062, lon: -122.3321 },
  // North America: Canada and Mexico
  { id: "toronto", name: "Toronto", country: "CA", lat: 43.6532, lon: -79.3832 },
  { id: "montreal", name: "Montreal", country: "CA", lat: 45.5017, lon: -73.5673 },
  { id: "calgary", name: "Calgary", country: "CA", lat: 51.0447, lon: -114.0719 },
  { id: "queretaro", name: "Queretaro", country: "MX", lat: 20.5888, lon: -100.3899 },
  // South America
  { id: "sao-paulo", name: "Sao Paulo", country: "BR", lat: -23.5505, lon: -46.6333 },
  { id: "santiago", name: "Santiago", country: "CL", lat: -33.4489, lon: -70.6693 },
  { id: "bogota", name: "Bogota", country: "CO", lat: 4.711, lon: -74.0721 },
  // Europe
  { id: "london", name: "London", country: "GB", lat: 51.5074, lon: -0.1278 },
  { id: "dublin", name: "Dublin", country: "IE", lat: 53.3498, lon: -6.2603 },
  { id: "paris", name: "Paris", country: "FR", lat: 48.8566, lon: 2.3522 },
  { id: "marseille", name: "Marseille", country: "FR", lat: 43.2965, lon: 5.3698 },
  { id: "amsterdam", name: "Amsterdam", country: "NL", lat: 52.3676, lon: 4.9041 },
  { id: "brussels", name: "Brussels", country: "BE", lat: 50.8503, lon: 4.3517 },
  { id: "frankfurt", name: "Frankfurt", country: "DE", lat: 50.1109, lon: 8.6821 },
  { id: "berlin", name: "Berlin", country: "DE", lat: 52.52, lon: 13.405 },
  { id: "zurich", name: "Zurich", country: "CH", lat: 47.3769, lon: 8.5417 },
  { id: "geneva", name: "Geneva", country: "CH", lat: 46.2044, lon: 6.1432 },
  { id: "milan", name: "Milan", country: "IT", lat: 45.4642, lon: 9.19 },
  { id: "turin", name: "Turin", country: "IT", lat: 45.0703, lon: 7.6869 },
  { id: "madrid", name: "Madrid", country: "ES", lat: 40.4168, lon: -3.7038 },
  { id: "vienna", name: "Vienna", country: "AT", lat: 48.2082, lon: 16.3738 },
  { id: "warsaw", name: "Warsaw", country: "PL", lat: 52.2297, lon: 21.0122 },
  { id: "copenhagen", name: "Copenhagen", country: "DK", lat: 55.6761, lon: 12.5683 },
  { id: "stockholm", name: "Stockholm", country: "SE", lat: 59.3293, lon: 18.0686 },
  { id: "oslo", name: "Oslo", country: "NO", lat: 59.9139, lon: 10.7522 },
  { id: "helsinki", name: "Helsinki", country: "FI", lat: 60.1699, lon: 24.9384 },
  // Middle East
  { id: "tel-aviv", name: "Tel Aviv", country: "IL", lat: 32.0853, lon: 34.7818 },
  { id: "dubai", name: "Dubai", country: "AE", lat: 25.2048, lon: 55.2708 },
  { id: "abu-dhabi", name: "Abu Dhabi", country: "AE", lat: 24.4539, lon: 54.3773 },
  { id: "bahrain", name: "Bahrain", country: "BH", lat: 26.0667, lon: 50.5577 },
  { id: "doha", name: "Doha", country: "QA", lat: 25.2854, lon: 51.531 },
  { id: "riyadh", name: "Riyadh", country: "SA", lat: 24.7136, lon: 46.6753 },
  { id: "dammam", name: "Dammam", country: "SA", lat: 26.4207, lon: 50.0888 },
  { id: "jeddah", name: "Jeddah", country: "SA", lat: 21.5433, lon: 39.1728 },
  // Africa
  { id: "johannesburg", name: "Johannesburg", country: "ZA", lat: -26.2041, lon: 28.0473 },
  { id: "cape-town", name: "Cape Town", country: "ZA", lat: -33.9249, lon: 18.4241 },
  { id: "lagos", name: "Lagos", country: "NG", lat: 6.5244, lon: 3.3792 },
  // Asia
  { id: "tokyo", name: "Tokyo", country: "JP", lat: 35.6762, lon: 139.6503 },
  { id: "osaka", name: "Osaka", country: "JP", lat: 34.6937, lon: 135.5023 },
  { id: "seoul", name: "Seoul", country: "KR", lat: 37.5665, lon: 126.978 },
  { id: "hong-kong", name: "Hong Kong", country: "HK", lat: 22.3193, lon: 114.1694 },
  { id: "taipei", name: "Taipei", country: "TW", lat: 25.033, lon: 121.5654 },
  { id: "singapore", name: "Singapore", country: "SG", lat: 1.3521, lon: 103.8198 },
  { id: "jakarta", name: "Jakarta", country: "ID", lat: -6.2088, lon: 106.8456 },
  { id: "kuala-lumpur", name: "Kuala Lumpur", country: "MY", lat: 3.139, lon: 101.6869 },
  { id: "bangkok", name: "Bangkok", country: "TH", lat: 13.7563, lon: 100.5018 },
  { id: "mumbai", name: "Mumbai", country: "IN", lat: 19.076, lon: 72.8777 },
  { id: "pune", name: "Pune", country: "IN", lat: 18.5204, lon: 73.8567 },
  { id: "delhi", name: "Delhi", country: "IN", lat: 28.6139, lon: 77.209 },
  { id: "hyderabad", name: "Hyderabad", country: "IN", lat: 17.385, lon: 78.4867 },
  { id: "chennai", name: "Chennai", country: "IN", lat: 13.0827, lon: 80.2707 },
  { id: "bangalore", name: "Bangalore", country: "IN", lat: 12.9716, lon: 77.5946 },
  // Oceania
  { id: "sydney", name: "Sydney", country: "AU", lat: -33.8688, lon: 151.2093 },
  { id: "melbourne", name: "Melbourne", country: "AU", lat: -37.8136, lon: 144.9631 },
  { id: "perth", name: "Perth", country: "AU", lat: -31.9505, lon: 115.8605 },
  { id: "auckland", name: "Auckland", country: "NZ", lat: -36.8485, lon: 174.7633 },
];

/**
 * Areas, for teams that care roughly where and not which city.
 *
 * `defaultAnchor` is the metro where the most providers have a region, so
 * "every placement lands together" costs the fewest refusals. Where two
 * candidates are close, the one inside the area's most likely jurisdiction
 * wins, so an anchor never pulls a placement across a legal line by default:
 *
 * - Western and central Europe anchor on Frankfurt, not London: every
 *   hyperscaler and nearly every smaller host has a Frankfurt region, and
 *   Frankfurt is inside the EU, so an EU jurisdiction resolves around the
 *   anchor itself (London would put the anchor outside it).
 * - Northern Europe: Stockholm (the hyperscalers' Nordic regions are there).
 * - US East: Ashburn (Northern Virginia holds the most cloud regions of any
 *   metro in the world). US Central: Chicago, whose nearest regions are Ohio,
 *   Iowa and Illinois, all within about 700 km. US West: Portland, next to
 *   the Oregon regions and within reach of Washington's.
 * - North America: Ashburn. South America: Sao Paulo. Asia Pacific:
 *   Singapore. East Asia: Tokyo. South Asia: Mumbai. Oceania: Sydney. Middle
 *   East: Dubai. Africa: Johannesburg.
 *
 * `suggestedJurisdiction` is set only when every metro of the area is inside
 * one jurisdiction; an area spanning the EU, the UK and Switzerland suggests
 * none, and the team confirms which.
 */
export const HOSTING_AREAS: readonly HostingArea[] = [
  {
    id: "western-europe",
    name: "Western Europe",
    metros: [
      "london",
      "dublin",
      "paris",
      "marseille",
      "amsterdam",
      "brussels",
      "frankfurt",
      "zurich",
      "geneva",
      "milan",
      "turin",
      "madrid",
    ],
    defaultAnchor: "frankfurt",
    suggestedJurisdiction: null,
  },
  {
    id: "northern-europe",
    name: "Northern Europe",
    metros: ["stockholm", "oslo", "copenhagen", "helsinki"],
    defaultAnchor: "stockholm",
    suggestedJurisdiction: null,
  },
  {
    id: "central-europe",
    name: "Central Europe",
    metros: ["frankfurt", "berlin", "zurich", "geneva", "milan", "vienna", "warsaw"],
    defaultAnchor: "frankfurt",
    suggestedJurisdiction: null,
  },
  {
    id: "us-east",
    name: "US East",
    metros: ["ashburn", "new-york", "columbus", "moncks-corner", "atlanta", "miami"],
    defaultAnchor: "ashburn",
    suggestedJurisdiction: "US",
  },
  {
    id: "us-central",
    name: "US Central",
    metros: ["chicago", "columbus", "council-bluffs", "dallas", "san-antonio", "denver"],
    defaultAnchor: "chicago",
    suggestedJurisdiction: "US",
  },
  {
    id: "us-west",
    name: "US West",
    metros: [
      "seattle",
      "portland",
      "san-jose",
      "los-angeles",
      "las-vegas",
      "salt-lake-city",
      "phoenix",
    ],
    defaultAnchor: "portland",
    suggestedJurisdiction: "US",
  },
  {
    id: "north-america",
    name: "North America",
    metros: [
      "ashburn",
      "new-york",
      "columbus",
      "moncks-corner",
      "atlanta",
      "miami",
      "chicago",
      "council-bluffs",
      "dallas",
      "san-antonio",
      "denver",
      "phoenix",
      "salt-lake-city",
      "las-vegas",
      "los-angeles",
      "san-jose",
      "portland",
      "seattle",
      "toronto",
      "montreal",
      "calgary",
      "queretaro",
    ],
    defaultAnchor: "ashburn",
    suggestedJurisdiction: null,
  },
  {
    id: "south-america",
    name: "South America",
    metros: ["sao-paulo", "santiago", "bogota"],
    defaultAnchor: "sao-paulo",
    suggestedJurisdiction: null,
  },
  {
    id: "asia-pacific",
    name: "Asia Pacific",
    metros: [
      "singapore",
      "jakarta",
      "kuala-lumpur",
      "bangkok",
      "hong-kong",
      "taipei",
      "tokyo",
      "osaka",
      "seoul",
      "mumbai",
      "pune",
      "delhi",
      "hyderabad",
      "chennai",
      "bangalore",
      "sydney",
      "melbourne",
      "perth",
      "auckland",
    ],
    defaultAnchor: "singapore",
    suggestedJurisdiction: null,
  },
  {
    id: "east-asia",
    name: "East Asia",
    metros: ["tokyo", "osaka", "seoul", "hong-kong", "taipei"],
    defaultAnchor: "tokyo",
    suggestedJurisdiction: null,
  },
  {
    id: "south-asia",
    name: "South Asia",
    metros: ["mumbai", "pune", "delhi", "hyderabad", "chennai", "bangalore"],
    defaultAnchor: "mumbai",
    suggestedJurisdiction: "IN",
  },
  {
    id: "oceania",
    name: "Oceania",
    metros: ["sydney", "melbourne", "perth", "auckland"],
    defaultAnchor: "sydney",
    suggestedJurisdiction: null,
  },
  {
    id: "middle-east",
    name: "Middle East",
    metros: ["tel-aviv", "dubai", "abu-dhabi", "bahrain", "doha", "riyadh", "dammam", "jeddah"],
    defaultAnchor: "dubai",
    suggestedJurisdiction: null,
  },
  {
    id: "africa",
    name: "Africa",
    metros: ["johannesburg", "cape-town", "lagos"],
    defaultAnchor: "johannesburg",
    suggestedJurisdiction: null,
  },
];

const METROS_BY_ID = new Map(HOSTING_METROS.map((m) => [m.id, m]));
const AREAS_BY_ID = new Map(HOSTING_AREAS.map((a) => [a.id, a]));

export function hostingMetro(id: string): HostingMetro | null {
  return METROS_BY_ID.get(id) ?? null;
}

export function hostingArea(id: string): HostingArea | null {
  return AREAS_BY_ID.get(id) ?? null;
}

/**
 * A metro or area id from what someone typed: an id (`london`), a name in any
 * case (`São Paulo`, `US East`), with spaces or dashes. Null when neither.
 */
export function findHostingLocationId(
  input: string,
): { kind: "metro"; id: string } | { kind: "area"; id: string } | null {
  const key = locationKey(input);
  if (!key) return null;
  for (const metro of HOSTING_METROS) {
    if (metro.id === key || locationKey(metro.name) === key) return { kind: "metro", id: metro.id };
  }
  for (const area of HOSTING_AREAS) {
    if (area.id === key || locationKey(area.name) === key) return { kind: "area", id: area.id };
  }
  return null;
}

function locationKey(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in kilometres. */
export function hostingDistanceKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The metro nearest a point, among `among` (default: every metro). */
export function nearestHostingMetro(
  point: { lat: number; lon: number },
  among: readonly HostingMetro[] = HOSTING_METROS,
): HostingMetro | null {
  let best: HostingMetro | null = null;
  let bestKm = Infinity;
  for (const metro of among) {
    const km = hostingDistanceKm(point, metro);
    if (km < bestKm) {
      best = metro;
      bestKm = km;
    }
  }
  return best;
}

/** The 27 member states, ISO 3166-1 alpha-2 (Greece is `GR`, not the EU's `EL`). */
const EU_COUNTRIES: ReadonlySet<string> = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
]);

/** The single-country jurisdictions, by country. */
const COUNTRY_JURISDICTION: Readonly<Record<string, HostingJurisdiction>> = {
  GB: "UK",
  CH: "CH",
  US: "US",
  CA: "CA",
  AU: "AU",
  JP: "JP",
  SG: "SG",
  IN: "IN",
  BR: "BR",
};

/** The jurisdictions a country is inside (`FR` → `["EU"]`, `GB` → `["UK"]`). */
export function hostingJurisdictionsOfCountry(country: string): readonly HostingJurisdiction[] {
  const code = country.trim().toUpperCase();
  const out: HostingJurisdiction[] = [];
  if (EU_COUNTRIES.has(code)) out.push("EU");
  const single = COUNTRY_JURISDICTION[code];
  if (single) out.push(single);
  return out;
}

export function hostingCountryInJurisdiction(
  country: string,
  jurisdiction: HostingJurisdiction,
): boolean {
  return hostingJurisdictionsOfCountry(country).includes(jurisdiction);
}

const JURISDICTION_NAMES: Readonly<Record<HostingJurisdiction, string>> = {
  EU: "the EU",
  UK: "the UK",
  CH: "Switzerland",
  US: "the US",
  CA: "Canada",
  AU: "Australia",
  JP: "Japan",
  SG: "Singapore",
  IN: "India",
  BR: "Brazil",
};

/** `the EU`, `Switzerland`: a jurisdiction inside a sentence. */
export function hostingJurisdictionName(jurisdiction: HostingJurisdiction): string {
  return JURISDICTION_NAMES[jurisdiction];
}

/**
 * A region's country from the carbon tables, for a plugin whose region list
 * declares no place: `PROVIDER_REGION_ZONES` maps the region to a grid zone,
 * which is the country (or `US-<grid>` for a US site). Null when the table
 * does not know it.
 */
export function hostingRegionCountryFallback(pluginId: string, region: string): string | null {
  const zones = PROVIDER_REGION_ZONES[pluginId];
  if (!zones) return null;
  const zone = zones[normalizeCarbonRegion(pluginId, region)];
  if (!zone) return null;
  return zone.startsWith("US-") ? "US" : zone;
}

/** A location in words: `London (UK)`, `Western Europe → Frankfurt`. */
export function describeHostingLocation(location: HostingLocation): string {
  const suffix = location.jurisdiction ? ` (${location.jurisdiction})` : "";
  if (location.kind === "metro") {
    return `${hostingMetro(location.metro)?.name ?? location.metro}${suffix}`;
  }
  const area = hostingArea(location.area);
  if (!area) return `${location.area}${suffix}`;
  const anchor = areaAnchor(area, location.jurisdiction);
  return `${area.name} → ${anchor.name}${suffix}`;
}

/**
 * The anchor an area resolves through when nothing stateful is placed yet: its
 * default anchor, or, when a jurisdiction puts that outside, the area's metro
 * inside the jurisdiction nearest the default (Western Europe in the UK
 * anchors on London, in Switzerland on Zurich).
 */
function areaAnchor(area: HostingArea, jurisdiction: HostingJurisdiction | null): HostingMetro {
  const fallback =
    hostingMetro(area.defaultAnchor) ?? (hostingMetro(area.metros[0] ?? "") as HostingMetro);
  if (!jurisdiction || hostingCountryInJurisdiction(fallback.country, jurisdiction))
    return fallback;
  const inside = area.metros
    .map((id) => hostingMetro(id))
    .filter(
      (m): m is HostingMetro => m !== null && hostingCountryInJurisdiction(m.country, jurisdiction),
    );
  return nearestHostingMetro(fallback, inside) ?? fallback;
}

/**
 * Whether a region is inside an area: its declared metro is one of the area's
 * metros, or, when it declares none (or one this dataset does not have), the
 * metro nearest its coordinates is.
 */
export function hostingRegionInArea(
  region: { lat: number; lon: number; metro?: string | null },
  area: HostingArea,
): boolean {
  const declared = region.metro ? hostingMetro(region.metro) : null;
  const metro = declared ?? nearestHostingMetro(region);
  return metro !== null && area.metros.includes(metro.id);
}

/** One placement to resolve: its regions with places, and any override. */
export interface HostingPlacementCandidates {
  placementKey: string;
  candidates: readonly HostingRegionCandidate[];
  /** A region the team picked for this placement; wins when it is a candidate. */
  override?: string | null;
  /** From preflight: only these may be chosen. Null: all candidates. */
  enabledRegions?: readonly string[] | null;
  /**
   * The placement's plugin, so a candidate with no country can be placed from
   * the carbon tables (`hostingRegionCountryFallback`). Null for our fleet.
   */
  pluginId?: string | null;
}

/**
 * Resolve a location for every placement: the nearest enabled region to the
 * metro (an area's anchor: a stateful piece's place first, else the area's
 * default anchor, limited to regions inside the area), never across the
 * jurisdiction. A placement with no region inside it is refused, not moved.
 *
 * In order, for each placement: candidates the account cannot use are
 * dropped (`enabledRegions`); an override that is still a candidate wins,
 * unless it is outside the jurisdiction, which refuses the placement; then
 * candidates outside the jurisdiction are dropped (a candidate whose country
 * is unknown, from its declaration and the carbon tables both, counts as
 * outside, since it cannot be shown to be inside); for an area, candidates
 * outside the area are dropped (`hostingRegionInArea`); the nearest of what
 * is left wins, ties to the lower id. A placement with no candidates at all
 * (a target with no regions) resolves to no region and is not refused; one
 * whose candidates were all dropped is refused with the step that emptied it.
 *
 * An unknown metro or area id refuses every placement rather than guessing.
 */
export function resolveHostingLocation(input: {
  location: HostingLocation;
  placements: readonly HostingPlacementCandidates[];
  /** Where a stateful piece (a database, a volume) already is. */
  statefulAnchor?: { label: string; country: string; lat: number; lon: number } | null;
}): HostingLocationResolution {
  const { location } = input;
  const jurisdiction = location.jurisdiction;

  let metro: HostingMetro | null = null;
  let origin: { lat: number; lon: number } | null = null;
  let anchorReason: HostingLocationResolution["anchorReason"] = "metro";
  let area: HostingArea | null = null;

  if (location.kind === "metro") {
    metro = hostingMetro(location.metro);
    origin = metro;
  } else {
    area = hostingArea(location.area);
    if (area) {
      const stateful = input.statefulAnchor ?? null;
      const statefulCounts =
        stateful !== null &&
        hostingRegionInArea(stateful, area) &&
        (!jurisdiction || hostingCountryInJurisdiction(stateful.country, jurisdiction));
      if (stateful && statefulCounts) {
        // Measure from the stateful piece itself; name it by the area's metro
        // nearest it, so the plan says "anchored in London".
        const inArea = area.metros
          .map((id) => hostingMetro(id))
          .filter((m): m is HostingMetro => !!m);
        metro = nearestHostingMetro(stateful, inArea);
        origin = { lat: stateful.lat, lon: stateful.lon };
        anchorReason = "stateful";
      } else {
        metro = areaAnchor(area, jurisdiction);
        origin = metro;
        anchorReason = "default";
      }
    }
  }

  if (!metro || !origin) {
    const id = location.kind === "metro" ? location.metro : location.area;
    const refused = `Unknown location "${id}".`;
    return {
      metro: { id, name: id, country: "", lat: 0, lon: 0 },
      anchorReason,
      jurisdiction,
      placements: input.placements.map((p) => ({
        placementKey: p.placementKey,
        region: null,
        regionLabel: null,
        distanceKm: null,
        reason: "none",
        refused,
      })),
    };
  }

  const reason: HostingResolvedPlacement["reason"] = area ? "anchor" : "location";
  const from = origin;
  const placements = input.placements.map((placement) =>
    resolvePlacement(placement, { from, jurisdiction, area, reason }),
  );
  return { metro, anchorReason, jurisdiction, placements };
}

function resolvePlacement(
  placement: HostingPlacementCandidates,
  ctx: {
    from: { lat: number; lon: number };
    jurisdiction: HostingJurisdiction | null;
    area: HostingArea | null;
    reason: HostingResolvedPlacement["reason"];
  },
): HostingResolvedPlacement {
  const base = { placementKey: placement.placementKey };
  const none = (refused: string | null): HostingResolvedPlacement => ({
    ...base,
    region: null,
    regionLabel: null,
    distanceKm: null,
    reason: "none",
    refused,
  });
  const chosen = (
    candidate: HostingRegionCandidate,
    reason: HostingResolvedPlacement["reason"],
  ): HostingResolvedPlacement => ({
    ...base,
    region: candidate.id,
    regionLabel: candidate.label,
    distanceKm: Math.round(hostingDistanceKm(ctx.from, candidate)),
    reason,
    refused: null,
  });

  if (placement.candidates.length === 0) return none(null);

  const enabled = placement.enabledRegions ? new Set(placement.enabledRegions) : null;
  const usable = enabled
    ? placement.candidates.filter((c) => enabled.has(c.id))
    : placement.candidates;
  const countryOf = (c: HostingRegionCandidate): string | null =>
    c.country?.trim()
      ? c.country.trim().toUpperCase()
      : placement.pluginId
        ? hostingRegionCountryFallback(placement.pluginId, c.id)
        : null;
  const inJurisdiction = (c: HostingRegionCandidate): boolean => {
    if (!ctx.jurisdiction) return true;
    const country = countryOf(c);
    return country !== null && hostingCountryInJurisdiction(country, ctx.jurisdiction);
  };

  if (placement.override) {
    const override = placement.candidates.find((c) => c.id === placement.override);
    if (override) {
      if (enabled && !enabled.has(override.id)) {
        return none(`The chosen region ${override.label} is not enabled for this account.`);
      }
      if (!inJurisdiction(override)) {
        return none(
          `The chosen region ${override.label} is outside ${hostingJurisdictionName(ctx.jurisdiction as HostingJurisdiction)}, ` +
            "the location's jurisdiction.",
        );
      }
      return chosen(override, "override");
    }
  }

  if (usable.length === 0)
    return none("None of this placement's regions is enabled for the account.");
  const lawful = usable.filter(inJurisdiction);
  if (lawful.length === 0) {
    return none(
      `No region of this placement is inside ${hostingJurisdictionName(ctx.jurisdiction as HostingJurisdiction)}, ` +
        "and the location's jurisdiction is never crossed.",
    );
  }
  const area = ctx.area;
  const inside = area ? lawful.filter((c) => hostingRegionInArea(c, area)) : lawful;
  if (inside.length === 0 && area) {
    return none(`No region of this placement is inside ${area.name}.`);
  }

  let best = inside[0] as HostingRegionCandidate;
  let bestKm = hostingDistanceKm(ctx.from, best);
  for (const candidate of inside.slice(1)) {
    const km = hostingDistanceKm(ctx.from, candidate);
    if (km < bestKm || (km === bestKm && candidate.id < best.id)) {
      best = candidate;
      bestKm = km;
    }
  }
  return chosen(best, ctx.reason);
}

/**
 * The Workers placement hint for a Worker: the region of what it talks to
 * most (its database or the service its routes call) as Cloudflare names it,
 * else `smart` when it talks to several, else null (run next to the user).
 *
 * "Most" means more than half of the weight: one backend that takes most of
 * the Worker's calls decides the hint. With no majority, or when what it
 * talks to has no hint name (a host only latency can place), smart placement
 * measures instead. Backends of weight zero or less do not count. See
 * https://developers.cloudflare.com/workers/configuration/placement/.
 */
export function hostingWorkersPlacementHint(
  backends: readonly { workersPlacement: string | null; weight: number }[],
): { region: string } | { mode: "smart" } | null {
  const weights = new Map<string | null, number>();
  let total = 0;
  for (const backend of backends) {
    if (!(backend.weight > 0)) continue;
    const key = backend.workersPlacement?.trim() || null;
    weights.set(key, (weights.get(key) ?? 0) + backend.weight);
    total += backend.weight;
  }
  if (total === 0) return null;
  for (const [region, weight] of weights) {
    if (region !== null && weight * 2 > total) return { region };
  }
  return { mode: "smart" };
}
