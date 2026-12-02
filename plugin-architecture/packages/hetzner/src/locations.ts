import type { RegionPlace } from "@infrawrench/plugin-base";

type LocationInfo = { location: string; flag: string; place: RegionPlace };

/**
 * Location label, flag and place per Hetzner location name. `place` is the
 * datacenter's city; Hetzner is not an AWS, GCP or Azure region, so it has no
 * Workers placement hint.
 */
export const LOCATION_INFO: Record<string, LocationInfo> = {
  fsn1: {
    location: "Falkenstein, Germany",
    flag: "🇩🇪",
    place: { country: "DE", lat: 50.4779, lon: 12.3713 },
  },
  nbg1: {
    location: "Nuremberg, Germany",
    flag: "🇩🇪",
    place: { country: "DE", lat: 49.4521, lon: 11.0767 },
  },
  hel1: {
    location: "Helsinki, Finland",
    flag: "🇫🇮",
    place: { country: "FI", lat: 60.1699, lon: 24.9384, metro: "helsinki" },
  },
  ash: {
    location: "Ashburn, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 39.0438, lon: -77.4874, metro: "ashburn" },
  },
  hil: {
    location: "Hillsboro, USA",
    flag: "🇺🇸",
    place: { country: "US", lat: 45.5229, lon: -122.9898, metro: "portland" },
  },
  sin: {
    location: "Singapore",
    flag: "🇸🇬",
    place: { country: "SG", lat: 1.3521, lon: 103.8198, metro: "singapore" },
  },
};
