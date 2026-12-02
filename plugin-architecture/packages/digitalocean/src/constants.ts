import type { RegionPlace } from "@infrawrench/plugin-base";

/**
 * Regions that host Spaces. The bucket lister fans out across every one of
 * these, so a missing region means that region's buckets silently never
 * list. Additions per DigitalOcean's release notes: blr1 (Jul 2023), lon1
 * (Aug 2024), tor1 (Oct 2024), atl1 (2025), mkc1 (Aug 2026).
 */
export const SPACES_REGIONS: string[] = [
  "nyc3",
  "sfo3",
  "ams3",
  "fra1",
  "sgp1",
  "syd1",
  "sfo2",
  "lon1",
  "tor1",
  "blr1",
  "atl1",
  "mkc1",
];

/**
 * Static lookup for known DO datacenter slugs. Covers DO's currently-listable
 * regions (including the 2026 ric1, mkc1 and mem1 launches) plus the two
 * legacy datacenters (ams2, sfo1) that can still show up for older accounts.
 * Source: https://docs.digitalocean.com/platform/regional-availability/
 * Use `regionDisplay()` rather than indexing this map directly; it falls back
 * on slug-prefix heuristics so brand-new regions DO adds (always slug-prefixed
 * by city: e.g. a future `mad1`) still get a flag without a code change.
 */
type RegionDisplay = { location: string; flag: string; place: RegionPlace };

const REGION_INFO: Record<string, RegionDisplay> = {
  nyc1: {
    location: "New York City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 40.7128, lon: -74.006, metro: "new-york" },
  },
  nyc2: {
    location: "New York City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 40.7128, lon: -74.006, metro: "new-york" },
  },
  nyc3: {
    location: "New York City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 40.7128, lon: -74.006, metro: "new-york" },
  },
  sfo1: {
    location: "San Francisco, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.7749, lon: -122.4194, metro: "san-jose" },
  },
  sfo2: {
    location: "San Francisco, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.7749, lon: -122.4194, metro: "san-jose" },
  },
  sfo3: {
    location: "San Francisco, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.7749, lon: -122.4194, metro: "san-jose" },
  },
  atl1: {
    location: "Atlanta, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 33.749, lon: -84.388, metro: "atlanta" },
  },
  ric1: {
    location: "Richmond, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.5407, lon: -77.436 },
  },
  mkc1: {
    location: "Kansas City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 39.0997, lon: -94.5786 },
  },
  mem1: {
    location: "Memphis, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 35.1495, lon: -90.049 },
  },
  ams2: {
    location: "Amsterdam, Netherlands",
    flag: "🇳🇱",
    place: { country: "NL", lat: 52.3676, lon: 4.9041, metro: "amsterdam" },
  },
  ams3: {
    location: "Amsterdam, Netherlands",
    flag: "🇳🇱",
    place: { country: "NL", lat: 52.3676, lon: 4.9041, metro: "amsterdam" },
  },
  fra1: {
    location: "Frankfurt, Germany",
    flag: "🇩🇪",
    place: { country: "DE", lat: 50.1109, lon: 8.6821, metro: "frankfurt" },
  },
  lon1: {
    location: "London, UK",
    flag: "🇬🇧",
    place: { country: "GB", lat: 51.5074, lon: -0.1278, metro: "london" },
  },
  tor1: {
    location: "Toronto, Canada",
    flag: "🇨🇦",
    place: { country: "CA", lat: 43.6532, lon: -79.3832, metro: "toronto" },
  },
  blr1: {
    location: "Bangalore, India",
    flag: "🇮🇳",
    place: { country: "IN", lat: 12.9716, lon: 77.5946, metro: "bangalore" },
  },
  sgp1: {
    location: "Singapore",
    flag: "🇸🇬",
    place: { country: "SG", lat: 1.3521, lon: 103.8198, metro: "singapore" },
  },
  syd1: {
    location: "Sydney, Australia",
    flag: "🇦🇺",
    place: { country: "AU", lat: -33.8688, lon: 151.2093, metro: "sydney" },
  },
};

/**
 * Fallback flags keyed by the three-letter city prefix of a region slug.
 * Used by `regionDisplay()` for slugs that aren't in REGION_INFO yet:
 * lets us show a reasonable flag for any new DO datacenter without a
 * blocking code change.
 */
const REGION_PREFIX_FALLBACK: Record<string, RegionDisplay> = {
  nyc: {
    location: "New York City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 40.7128, lon: -74.006, metro: "new-york" },
  },
  sfo: {
    location: "San Francisco, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.7749, lon: -122.4194, metro: "san-jose" },
  },
  atl: {
    location: "Atlanta, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 33.749, lon: -84.388, metro: "atlanta" },
  },
  ric: {
    location: "Richmond, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 37.5407, lon: -77.436 },
  },
  mkc: {
    location: "Kansas City, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 39.0997, lon: -94.5786 },
  },
  mem: {
    location: "Memphis, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 35.1495, lon: -90.049 },
  },
  ams: {
    location: "Amsterdam, Netherlands",
    flag: "🇳🇱",
    place: { country: "NL", lat: 52.3676, lon: 4.9041, metro: "amsterdam" },
  },
  fra: {
    location: "Frankfurt, Germany",
    flag: "🇩🇪",
    place: { country: "DE", lat: 50.1109, lon: 8.6821, metro: "frankfurt" },
  },
  lon: {
    location: "London, UK",
    flag: "🇬🇧",
    place: { country: "GB", lat: 51.5074, lon: -0.1278, metro: "london" },
  },
  tor: {
    location: "Toronto, Canada",
    flag: "🇨🇦",
    place: { country: "CA", lat: 43.6532, lon: -79.3832, metro: "toronto" },
  },
  blr: {
    location: "Bangalore, India",
    flag: "🇮🇳",
    place: { country: "IN", lat: 12.9716, lon: 77.5946, metro: "bangalore" },
  },
  sgp: {
    location: "Singapore",
    flag: "🇸🇬",
    place: { country: "SG", lat: 1.3521, lon: 103.8198, metro: "singapore" },
  },
  syd: {
    location: "Sydney, Australia",
    flag: "🇦🇺",
    place: { country: "AU", lat: -33.8688, lon: 151.2093, metro: "sydney" },
  },
};

/**
 * Resolve location + flag for a DO region slug. Prefers the exact-match
 * entry in REGION_INFO; falls back to the slug's three-letter city prefix
 * so unfamiliar slugs (e.g. a hypothetical `nyc4` or a brand-new city DO
 * spins up) still get a reasonable label. Returns undefined only when the
 * slug doesn't match any known prefix: callers should treat that as
 * "show the raw slug, no flag". `place` is the datacenter's city; DigitalOcean
 * is not an AWS, GCP or Azure region, so it has no Workers placement hint.
 */
export function regionDisplay(slug: string): RegionDisplay | undefined {
  return REGION_INFO[slug] ?? REGION_PREFIX_FALLBACK[slug.slice(0, 3)];
}
