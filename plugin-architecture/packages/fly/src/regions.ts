import type { RegionOption, RegionPlace } from "@infrawrench/plugin-base";
import type { FlyPlatformRegion } from "./api.js";

/**
 * Static region metadata: the location label and flag the region picker
 * shows. The live list comes from `GET /v1/platform/regions`; this table is
 * the fallback when that call fails and the source of the flag emoji, which
 * the API does not return. `place` is the region's city, for distance and
 * jurisdiction; Fly is not an AWS, GCP or Azure region, so it has no Workers
 * placement hint.
 */
export const REGION_INFO: Record<string, { location: string; flag: string; place: RegionPlace }> = {
  ams: {
    location: "Amsterdam, Netherlands",
    flag: "\u{1F1F3}\u{1F1F1}",
    place: { country: "NL", lat: 52.3676, lon: 4.9041, metro: "amsterdam" },
  },
  arn: {
    location: "Stockholm, Sweden",
    flag: "\u{1F1F8}\u{1F1EA}",
    place: { country: "SE", lat: 59.3293, lon: 18.0686, metro: "stockholm" },
  },
  atl: {
    location: "Atlanta, Georgia (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 33.749, lon: -84.388, metro: "atlanta" },
  },
  bog: {
    location: "Bogotá, Colombia",
    flag: "\u{1F1E8}\u{1F1F4}",
    place: { country: "CO", lat: 4.711, lon: -74.0721, metro: "bogota" },
  },
  bom: {
    location: "Mumbai, India",
    flag: "\u{1F1EE}\u{1F1F3}",
    place: { country: "IN", lat: 19.076, lon: 72.8777, metro: "mumbai" },
  },
  bos: {
    location: "Boston, Massachusetts (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 42.3601, lon: -71.0589 },
  },
  cdg: {
    location: "Paris, France",
    flag: "\u{1F1EB}\u{1F1F7}",
    place: { country: "FR", lat: 48.8566, lon: 2.3522, metro: "paris" },
  },
  den: {
    location: "Denver, Colorado (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 39.7392, lon: -104.9903, metro: "denver" },
  },
  dfw: {
    location: "Dallas, Texas (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 32.7767, lon: -96.797, metro: "dallas" },
  },
  ewr: {
    location: "Secaucus, NJ (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 40.7895, lon: -74.0565, metro: "new-york" },
  },
  eze: {
    location: "Buenos Aires, Argentina",
    flag: "\u{1F1E6}\u{1F1F7}",
    place: { country: "AR", lat: -34.6037, lon: -58.3816 },
  },
  fra: {
    location: "Frankfurt, Germany",
    flag: "\u{1F1E9}\u{1F1EA}",
    place: { country: "DE", lat: 50.1109, lon: 8.6821, metro: "frankfurt" },
  },
  gdl: {
    location: "Guadalajara, Mexico",
    flag: "\u{1F1F2}\u{1F1FD}",
    place: { country: "MX", lat: 20.6597, lon: -103.3496 },
  },
  gig: {
    location: "Rio de Janeiro, Brazil",
    flag: "\u{1F1E7}\u{1F1F7}",
    place: { country: "BR", lat: -22.9068, lon: -43.1729 },
  },
  gru: {
    location: "São Paulo, Brazil",
    flag: "\u{1F1E7}\u{1F1F7}",
    place: { country: "BR", lat: -23.5505, lon: -46.6333, metro: "sao-paulo" },
  },
  hkg: {
    location: "Hong Kong",
    flag: "\u{1F1ED}\u{1F1F0}",
    place: { country: "HK", lat: 22.3193, lon: 114.1694, metro: "hong-kong" },
  },
  iad: {
    location: "Ashburn, Virginia (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 39.0438, lon: -77.4874, metro: "ashburn" },
  },
  jnb: {
    location: "Johannesburg, South Africa",
    flag: "\u{1F1FF}\u{1F1E6}",
    place: { country: "ZA", lat: -26.2041, lon: 28.0473, metro: "johannesburg" },
  },
  lax: {
    location: "Los Angeles, California (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 34.0522, lon: -118.2437, metro: "los-angeles" },
  },
  lhr: {
    location: "London, United Kingdom",
    flag: "\u{1F1EC}\u{1F1E7}",
    place: { country: "GB", lat: 51.5074, lon: -0.1278, metro: "london" },
  },
  mad: {
    location: "Madrid, Spain",
    flag: "\u{1F1EA}\u{1F1F8}",
    place: { country: "ES", lat: 40.4168, lon: -3.7038, metro: "madrid" },
  },
  mia: {
    location: "Miami, Florida (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 25.7617, lon: -80.1918, metro: "miami" },
  },
  nrt: {
    location: "Tokyo, Japan",
    flag: "\u{1F1EF}\u{1F1F5}",
    place: { country: "JP", lat: 35.6762, lon: 139.6503, metro: "tokyo" },
  },
  ord: {
    location: "Chicago, Illinois (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 41.8781, lon: -87.6298, metro: "chicago" },
  },
  otp: {
    location: "Bucharest, Romania",
    flag: "\u{1F1F7}\u{1F1F4}",
    place: { country: "RO", lat: 44.4268, lon: 26.1025 },
  },
  phx: {
    location: "Phoenix, Arizona (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 33.4484, lon: -112.074, metro: "phoenix" },
  },
  qro: {
    location: "Querétaro, Mexico",
    flag: "\u{1F1F2}\u{1F1FD}",
    place: { country: "MX", lat: 20.5888, lon: -100.3899, metro: "queretaro" },
  },
  scl: {
    location: "Santiago, Chile",
    flag: "\u{1F1E8}\u{1F1F1}",
    place: { country: "CL", lat: -33.4489, lon: -70.6693, metro: "santiago" },
  },
  sea: {
    location: "Seattle, Washington (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 47.6062, lon: -122.3321, metro: "seattle" },
  },
  sin: {
    location: "Singapore",
    flag: "\u{1F1F8}\u{1F1EC}",
    place: { country: "SG", lat: 1.3521, lon: 103.8198, metro: "singapore" },
  },
  sjc: {
    location: "San Jose, California (US)",
    flag: "\u{1F1FA}\u{1F1F8}",
    place: { country: "US", lat: 37.3382, lon: -121.8863, metro: "san-jose" },
  },
  syd: {
    location: "Sydney, Australia",
    flag: "\u{1F1E6}\u{1F1FA}",
    place: { country: "AU", lat: -33.8688, lon: 151.2093, metro: "sydney" },
  },
  waw: {
    location: "Warsaw, Poland",
    flag: "\u{1F1F5}\u{1F1F1}",
    place: { country: "PL", lat: 52.2297, lon: 21.0122, metro: "warsaw" },
  },
  yul: {
    location: "Montreal, Canada",
    flag: "\u{1F1E8}\u{1F1E6}",
    place: { country: "CA", lat: 45.5019, lon: -73.5674, metro: "montreal" },
  },
  yyz: {
    location: "Toronto, Canada",
    flag: "\u{1F1E8}\u{1F1E6}",
    place: { country: "CA", lat: 43.6532, lon: -79.3832, metro: "toronto" },
  },
};

export function formatRegion(code: string): string {
  const info = REGION_INFO[code];
  if (!info) return code;
  return `${code} (${info.location})`;
}

export function staticRegionOptions(): RegionOption[] {
  return Object.entries(REGION_INFO).map(([code, info]) => ({
    id: code,
    label: code.toUpperCase(),
    location: info.location,
    flag: info.flag,
    place: info.place,
  }));
}

/**
 * Build region-picker options from the live platform list. Deprecated
 * regions are dropped (Fly stops placing new Machines there);
 * `requireMpg` narrows to regions that can host Managed Postgres.
 */
export function regionOptionsFrom(
  rows: FlyPlatformRegion[],
  opts: { requireMpg?: boolean } = {},
): RegionOption[] {
  return rows
    .filter((r) => r.code && !r.deprecated && (!opts.requireMpg || r.mpg_available))
    .map((r) => {
      const known = REGION_INFO[r.code];
      const location = r.name || known?.location || r.code;
      const option: RegionOption = {
        id: r.code,
        label: r.code.toUpperCase(),
        location: r.requires_paid_plan ? `${location} (paid plans)` : location,
      };
      if (known) {
        option.flag = known.flag;
        option.place = known.place;
      }
      return option;
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
