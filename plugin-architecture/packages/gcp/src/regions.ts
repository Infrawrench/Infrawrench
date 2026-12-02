import type { RegionOption, RegionPlace, ImageOption } from "@infrawrench/plugin-base";

/**
 * Locations Cloud Build supports for regional triggers (and 2nd-gen
 * connections). Cloud Build's REST API has no `/locations/-/triggers`
 * aggregate listing, so listers fan out across this list in parallel.
 * Keep in sync with https://cloud.google.com/build/docs/locations.
 */
export const CLOUD_BUILD_REGIONS = [
  "global",
  "us-central1",
  "us-east1",
  "us-east4",
  "us-east5",
  "us-west1",
  "us-west2",
  "us-south1",
  "europe-west1",
  "europe-west2",
  "europe-west3",
  "europe-west4",
  "asia-east1",
  "asia-northeast1",
  "asia-southeast1",
  "australia-southeast1",
] as const;

/**
 * Location, flag and place per region. `place` is the city Google names for the
 * region (https://docs.cloud.google.com/compute/docs/regions-zones), with the
 * region as a Cloudflare Workers placement hint.
 */
export const REGION_INFO: Record<string, { location: string; flag: string; place: RegionPlace }> = {
  "us-central1": {
    location: "Iowa, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 41.2619,
      lon: -95.8608,
      metro: "council-bluffs",
      workersPlacement: "gcp:us-central1",
    },
  },
  "us-east1": {
    location: "South Carolina, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 33.196,
      lon: -80.0131,
      metro: "moncks-corner",
      workersPlacement: "gcp:us-east1",
    },
  },
  "us-east4": {
    location: "Northern Virginia, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 39.0438,
      lon: -77.4874,
      metro: "ashburn",
      workersPlacement: "gcp:us-east4",
    },
  },
  "us-east5": {
    location: "Columbus, Ohio, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 39.9612,
      lon: -82.9988,
      metro: "columbus",
      workersPlacement: "gcp:us-east5",
    },
  },
  "us-south1": {
    location: "Dallas, Texas, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 32.7767,
      lon: -96.797,
      metro: "dallas",
      workersPlacement: "gcp:us-south1",
    },
  },
  "us-west1": {
    location: "Oregon, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 45.5946,
      lon: -121.1787,
      metro: "portland",
      workersPlacement: "gcp:us-west1",
    },
  },
  "us-west2": {
    location: "Los Angeles, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 34.0522,
      lon: -118.2437,
      metro: "los-angeles",
      workersPlacement: "gcp:us-west2",
    },
  },
  "us-west3": {
    location: "Salt Lake City, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 40.7608,
      lon: -111.891,
      metro: "salt-lake-city",
      workersPlacement: "gcp:us-west3",
    },
  },
  "us-west4": {
    location: "Las Vegas, USA",
    flag: "🇺🇸",
    place: {
      country: "US",
      lat: 36.1699,
      lon: -115.1398,
      metro: "las-vegas",
      workersPlacement: "gcp:us-west4",
    },
  },
  "northamerica-northeast1": {
    location: "Montréal, Canada",
    flag: "🇨🇦",
    place: {
      country: "CA",
      lat: 45.5019,
      lon: -73.5674,
      metro: "montreal",
      workersPlacement: "gcp:northamerica-northeast1",
    },
  },
  "northamerica-northeast2": {
    location: "Toronto, Canada",
    flag: "🇨🇦",
    place: {
      country: "CA",
      lat: 43.6532,
      lon: -79.3832,
      metro: "toronto",
      workersPlacement: "gcp:northamerica-northeast2",
    },
  },
  "northamerica-south1": {
    location: "Querétaro, Mexico",
    flag: "🇲🇽",
    place: {
      country: "MX",
      lat: 20.5888,
      lon: -100.3899,
      metro: "queretaro",
      workersPlacement: "gcp:northamerica-south1",
    },
  },
  "southamerica-east1": {
    location: "São Paulo, Brazil",
    flag: "🇧🇷",
    place: {
      country: "BR",
      lat: -23.5329,
      lon: -46.7917,
      metro: "sao-paulo",
      workersPlacement: "gcp:southamerica-east1",
    },
  },
  "southamerica-west1": {
    location: "Santiago, Chile",
    flag: "🇨🇱",
    place: {
      country: "CL",
      lat: -33.4489,
      lon: -70.6693,
      metro: "santiago",
      workersPlacement: "gcp:southamerica-west1",
    },
  },
  "europe-west1": {
    location: "Belgium",
    flag: "🇧🇪",
    place: {
      country: "BE",
      lat: 50.471,
      lon: 3.8186,
      metro: "brussels",
      workersPlacement: "gcp:europe-west1",
    },
  },
  "europe-west2": {
    location: "London, UK",
    flag: "🇬🇧",
    place: {
      country: "GB",
      lat: 51.5074,
      lon: -0.1278,
      metro: "london",
      workersPlacement: "gcp:europe-west2",
    },
  },
  "europe-west3": {
    location: "Frankfurt, Germany",
    flag: "🇩🇪",
    place: {
      country: "DE",
      lat: 50.1109,
      lon: 8.6821,
      metro: "frankfurt",
      workersPlacement: "gcp:europe-west3",
    },
  },
  "europe-west4": {
    location: "Netherlands",
    flag: "🇳🇱",
    place: { country: "NL", lat: 53.4386, lon: 6.8336, workersPlacement: "gcp:europe-west4" },
  },
  "europe-west6": {
    location: "Zurich, Switzerland",
    flag: "🇨🇭",
    place: {
      country: "CH",
      lat: 47.3769,
      lon: 8.5417,
      metro: "zurich",
      workersPlacement: "gcp:europe-west6",
    },
  },
  "europe-west8": {
    location: "Milan, Italy",
    flag: "🇮🇹",
    place: {
      country: "IT",
      lat: 45.4642,
      lon: 9.19,
      metro: "milan",
      workersPlacement: "gcp:europe-west8",
    },
  },
  "europe-west9": {
    location: "Paris, France",
    flag: "🇫🇷",
    place: {
      country: "FR",
      lat: 48.8566,
      lon: 2.3522,
      metro: "paris",
      workersPlacement: "gcp:europe-west9",
    },
  },
  "europe-west10": {
    location: "Berlin, Germany",
    flag: "🇩🇪",
    place: {
      country: "DE",
      lat: 52.52,
      lon: 13.405,
      metro: "berlin",
      workersPlacement: "gcp:europe-west10",
    },
  },
  "europe-west12": {
    location: "Turin, Italy",
    flag: "🇮🇹",
    place: {
      country: "IT",
      lat: 45.0703,
      lon: 7.6869,
      metro: "turin",
      workersPlacement: "gcp:europe-west12",
    },
  },
  "europe-central2": {
    location: "Warsaw, Poland",
    flag: "🇵🇱",
    place: {
      country: "PL",
      lat: 52.2297,
      lon: 21.0122,
      metro: "warsaw",
      workersPlacement: "gcp:europe-central2",
    },
  },
  "europe-north1": {
    location: "Finland",
    flag: "🇫🇮",
    place: { country: "FI", lat: 60.5697, lon: 27.1981, workersPlacement: "gcp:europe-north1" },
  },
  "europe-north2": {
    location: "Stockholm, Sweden",
    flag: "🇸🇪",
    place: {
      country: "SE",
      lat: 59.3293,
      lon: 18.0686,
      metro: "stockholm",
      workersPlacement: "gcp:europe-north2",
    },
  },
  "europe-southwest1": {
    location: "Madrid, Spain",
    flag: "🇪🇸",
    place: {
      country: "ES",
      lat: 40.4168,
      lon: -3.7038,
      metro: "madrid",
      workersPlacement: "gcp:europe-southwest1",
    },
  },
  "asia-east1": {
    location: "Taiwan",
    flag: "🇹🇼",
    place: { country: "TW", lat: 24.0518, lon: 120.5161, workersPlacement: "gcp:asia-east1" },
  },
  "asia-east2": {
    location: "Hong Kong",
    flag: "🇭🇰",
    place: {
      country: "HK",
      lat: 22.3193,
      lon: 114.1694,
      metro: "hong-kong",
      workersPlacement: "gcp:asia-east2",
    },
  },
  "asia-northeast1": {
    location: "Tokyo, Japan",
    flag: "🇯🇵",
    place: {
      country: "JP",
      lat: 35.6762,
      lon: 139.6503,
      metro: "tokyo",
      workersPlacement: "gcp:asia-northeast1",
    },
  },
  "asia-northeast2": {
    location: "Osaka, Japan",
    flag: "🇯🇵",
    place: {
      country: "JP",
      lat: 34.6937,
      lon: 135.5023,
      metro: "osaka",
      workersPlacement: "gcp:asia-northeast2",
    },
  },
  "asia-northeast3": {
    location: "Seoul, South Korea",
    flag: "🇰🇷",
    place: {
      country: "KR",
      lat: 37.5665,
      lon: 126.978,
      metro: "seoul",
      workersPlacement: "gcp:asia-northeast3",
    },
  },
  "asia-south1": {
    location: "Mumbai, India",
    flag: "🇮🇳",
    place: {
      country: "IN",
      lat: 19.076,
      lon: 72.8777,
      metro: "mumbai",
      workersPlacement: "gcp:asia-south1",
    },
  },
  "asia-south2": {
    location: "Delhi, India",
    flag: "🇮🇳",
    place: {
      country: "IN",
      lat: 28.6139,
      lon: 77.209,
      metro: "delhi",
      workersPlacement: "gcp:asia-south2",
    },
  },
  "asia-southeast1": {
    location: "Singapore",
    flag: "🇸🇬",
    place: {
      country: "SG",
      lat: 1.3404,
      lon: 103.709,
      metro: "singapore",
      workersPlacement: "gcp:asia-southeast1",
    },
  },
  "asia-southeast2": {
    location: "Jakarta, Indonesia",
    flag: "🇮🇩",
    place: {
      country: "ID",
      lat: -6.2088,
      lon: 106.8456,
      metro: "jakarta",
      workersPlacement: "gcp:asia-southeast2",
    },
  },
  "asia-southeast3": {
    location: "Bangkok, Thailand",
    flag: "🇹🇭",
    place: {
      country: "TH",
      lat: 13.7563,
      lon: 100.5018,
      metro: "bangkok",
      workersPlacement: "gcp:asia-southeast3",
    },
  },
  "australia-southeast1": {
    location: "Sydney, Australia",
    flag: "🇦🇺",
    place: {
      country: "AU",
      lat: -33.8688,
      lon: 151.2093,
      metro: "sydney",
      workersPlacement: "gcp:australia-southeast1",
    },
  },
  "australia-southeast2": {
    location: "Melbourne, Australia",
    flag: "🇦🇺",
    place: {
      country: "AU",
      lat: -37.8136,
      lon: 144.9631,
      metro: "melbourne",
      workersPlacement: "gcp:australia-southeast2",
    },
  },
  "me-west1": {
    location: "Tel Aviv, Israel",
    flag: "🇮🇱",
    place: {
      country: "IL",
      lat: 32.0853,
      lon: 34.7818,
      metro: "tel-aviv",
      workersPlacement: "gcp:me-west1",
    },
  },
  "me-central1": {
    location: "Doha, Qatar",
    flag: "🇶🇦",
    place: {
      country: "QA",
      lat: 25.2854,
      lon: 51.531,
      metro: "doha",
      workersPlacement: "gcp:me-central1",
    },
  },
  "me-central2": {
    location: "Dammam, Saudi Arabia",
    flag: "🇸🇦",
    place: {
      country: "SA",
      lat: 26.4207,
      lon: 50.0888,
      metro: "dammam",
      workersPlacement: "gcp:me-central2",
    },
  },
  "africa-south1": {
    location: "Johannesburg, South Africa",
    flag: "🇿🇦",
    place: {
      country: "ZA",
      lat: -26.2041,
      lon: 28.0473,
      metro: "johannesburg",
      workersPlacement: "gcp:africa-south1",
    },
  },
};

/**
 * Every public Google Cloud region, for region pickers. Derived from
 * REGION_INFO so a new region is one entry there. Keep in sync with
 * https://cloud.google.com/about/locations; services that are not in every
 * region (Cloud Run, Memorystore, ...) reject the rest with a clear error.
 */
export const GCP_REGIONS: RegionOption[] = Object.entries(REGION_INFO).map(([id, info]) => ({
  id,
  label: id,
  location: info.location,
  flag: info.flag,
  place: info.place,
}));

export function regionOption(id: string, label?: string): RegionOption {
  const regionSlug = id.replace(/-[a-z]$/, "");
  const info = REGION_INFO[regionSlug];
  return {
    id,
    label: label ?? id,
    ...(info ? { location: info.location, flag: info.flag, place: info.place } : {}),
  };
}

// Curated public image families: no API call needed, GCP resolves to latest
export const PUBLIC_IMAGES: ImageOption[] = [
  {
    id: "projects/debian-cloud/global/images/family/debian-13",
    label: "Debian 13 (Trixie)",
    category: "Debian",
    family: "debian-13",
  },
  {
    id: "projects/debian-cloud/global/images/family/debian-12",
    label: "Debian 12 (Bookworm)",
    category: "Debian",
    family: "debian-12",
  },
  {
    id: "projects/debian-cloud/global/images/family/debian-11",
    label: "Debian 11 (Bullseye)",
    category: "Debian",
    family: "debian-11",
  },
  {
    id: "projects/ubuntu-os-cloud/global/images/family/ubuntu-2404-lts-amd64",
    label: "Ubuntu 24.04 LTS",
    category: "Ubuntu",
    family: "ubuntu-2404-lts-amd64",
  },
  {
    id: "projects/ubuntu-os-cloud/global/images/family/ubuntu-2204-lts",
    label: "Ubuntu 22.04 LTS",
    category: "Ubuntu",
    family: "ubuntu-2204-lts",
  },
  {
    id: "projects/ubuntu-os-cloud/global/images/family/ubuntu-2004-lts",
    label: "Ubuntu 20.04 LTS",
    category: "Ubuntu",
    family: "ubuntu-2004-lts",
  },
  {
    id: "projects/centos-cloud/global/images/family/centos-stream-9",
    label: "CentOS Stream 9",
    category: "CentOS",
    family: "centos-stream-9",
  },
  {
    id: "projects/rocky-linux-cloud/global/images/family/rocky-linux-9",
    label: "Rocky Linux 9",
    category: "Rocky Linux",
    family: "rocky-linux-9",
  },
  {
    id: "projects/rocky-linux-cloud/global/images/family/rocky-linux-8",
    label: "Rocky Linux 8",
    category: "Rocky Linux",
    family: "rocky-linux-8",
  },
  {
    id: "projects/windows-cloud/global/images/family/windows-2022",
    label: "Windows Server 2022",
    category: "Windows",
    family: "windows-2022",
  },
  {
    id: "projects/windows-cloud/global/images/family/windows-2019",
    label: "Windows Server 2019",
    category: "Windows",
    family: "windows-2019",
  },
];
