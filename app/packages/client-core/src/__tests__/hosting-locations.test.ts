import { describe, expect, it } from "vitest";
import {
  HOSTING_AREAS,
  HOSTING_METROS,
  describeHostingLocation,
  findHostingLocationId,
  hostingArea,
  hostingCountryInJurisdiction,
  hostingDistanceKm,
  hostingJurisdictionsOfCountry,
  hostingMetro,
  hostingRegionCountryFallback,
  hostingRegionInArea,
  hostingWorkersPlacementHint,
  resolveHostingLocation,
  type HostingRegionCandidate,
} from "../index";

// Regions as a plugin would declare them (`RegionOption.place`), coordinates
// of the cities their data centres are in or next to.
const AWS: HostingRegionCandidate[] = [
  {
    id: "us-east-1",
    label: "N. Virginia",
    country: "US",
    lat: 39.04,
    lon: -77.49,
    metro: "ashburn",
  },
  { id: "us-east-2", label: "Ohio", country: "US", lat: 39.96, lon: -83.0, metro: "columbus" },
  { id: "us-west-2", label: "Oregon", country: "US", lat: 45.84, lon: -119.7 },
  { id: "eu-west-1", label: "Ireland", country: "IE", lat: 53.35, lon: -6.26, metro: "dublin" },
  { id: "eu-west-2", label: "London", country: "GB", lat: 51.51, lon: -0.13, metro: "london" },
  { id: "eu-west-3", label: "Paris", country: "FR", lat: 48.86, lon: 2.35, metro: "paris" },
  {
    id: "eu-central-1",
    label: "Frankfurt",
    country: "DE",
    lat: 50.11,
    lon: 8.68,
    metro: "frankfurt",
  },
  { id: "eu-central-2", label: "Zurich", country: "CH", lat: 47.38, lon: 8.54, metro: "zurich" },
  {
    id: "eu-north-1",
    label: "Stockholm",
    country: "SE",
    lat: 59.33,
    lon: 18.07,
    metro: "stockholm",
  },
  {
    id: "ap-southeast-1",
    label: "Singapore",
    country: "SG",
    lat: 1.35,
    lon: 103.82,
    metro: "singapore",
  },
];

const FLEET: HostingRegionCandidate[] = [
  { id: "lhr", label: "London", country: "GB", lat: 51.5, lon: -0.12 },
  { id: "fra", label: "Frankfurt", country: "DE", lat: 50.1, lon: 8.7 },
  { id: "iad", label: "Ashburn", country: "US", lat: 39.0, lon: -77.5 },
];

describe("dataset", () => {
  it("has the major metros with unique ids, ISO countries and sane coordinates", () => {
    expect(HOSTING_METROS.length).toBeGreaterThanOrEqual(45);
    const ids = new Set(HOSTING_METROS.map((m) => m.id));
    expect(ids.size).toBe(HOSTING_METROS.length);
    for (const metro of HOSTING_METROS) {
      expect(metro.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(metro.country).toMatch(/^[A-Z]{2}$/);
      expect(Math.abs(metro.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(metro.lon)).toBeLessThanOrEqual(180);
    }
    for (const id of [
      "london",
      "dublin",
      "frankfurt",
      "paris",
      "amsterdam",
      "stockholm",
      "milan",
      "madrid",
      "zurich",
      "warsaw",
      "brussels",
      "helsinki",
      "oslo",
      "vienna",
      "ashburn",
      "columbus",
      "council-bluffs",
      "moncks-corner",
      "chicago",
      "dallas",
      "atlanta",
      "miami",
      "portland",
      "san-jose",
      "los-angeles",
      "las-vegas",
      "salt-lake-city",
      "phoenix",
      "seattle",
      "toronto",
      "montreal",
      "sao-paulo",
      "santiago",
      "queretaro",
      "tokyo",
      "osaka",
      "seoul",
      "singapore",
      "jakarta",
      "hong-kong",
      "taipei",
      "mumbai",
      "delhi",
      "hyderabad",
      "sydney",
      "melbourne",
      "auckland",
      "johannesburg",
      "cape-town",
      "tel-aviv",
      "dubai",
      "bahrain",
      "doha",
    ]) {
      expect(hostingMetro(id), id).not.toBeNull();
    }
  });

  it("has every area, each anchored inside itself on a known metro", () => {
    expect(HOSTING_AREAS.map((a) => a.id).sort()).toEqual(
      [
        "africa",
        "asia-pacific",
        "central-europe",
        "east-asia",
        "middle-east",
        "north-america",
        "northern-europe",
        "oceania",
        "south-america",
        "south-asia",
        "us-central",
        "us-east",
        "us-west",
        "western-europe",
      ].sort(),
    );
    for (const area of HOSTING_AREAS) {
      expect(area.metros, area.id).toContain(area.defaultAnchor);
      for (const id of area.metros) expect(hostingMetro(id), `${area.id}: ${id}`).not.toBeNull();
      if (area.suggestedJurisdiction) {
        for (const id of area.metros) {
          const metro = hostingMetro(id);
          expect(
            hostingCountryInJurisdiction(metro?.country ?? "", area.suggestedJurisdiction),
            `${area.id}: ${id}`,
          ).toBe(true);
        }
      }
    }
    expect(hostingArea("us-east")?.defaultAnchor).toBe("ashburn");
    expect(hostingArea("us-east")?.suggestedJurisdiction).toBe("US");
    expect(hostingArea("western-europe")?.suggestedJurisdiction).toBeNull();
  });

  it("knows the jurisdictions of a country", () => {
    expect(hostingJurisdictionsOfCountry("FR")).toEqual(["EU"]);
    expect(hostingJurisdictionsOfCountry("gr")).toEqual(["EU"]);
    expect(hostingJurisdictionsOfCountry("GB")).toEqual(["UK"]);
    expect(hostingJurisdictionsOfCountry("CH")).toEqual(["CH"]);
    expect(hostingJurisdictionsOfCountry("NO")).toEqual([]);
    expect(hostingCountryInJurisdiction("IE", "EU")).toBe(true);
    expect(hostingCountryInJurisdiction("GB", "EU")).toBe(false);
  });

  it("measures great-circle distance", () => {
    const london = hostingMetro("london")!;
    const paris = hostingMetro("paris")!;
    expect(hostingDistanceKm(london, paris)).toBeGreaterThan(330);
    expect(hostingDistanceKm(london, paris)).toBeLessThan(350);
    expect(hostingDistanceKm(london, london)).toBe(0);
  });

  it("finds a location by id or name", () => {
    expect(findHostingLocationId("london")).toEqual({ kind: "metro", id: "london" });
    expect(findHostingLocationId("São Paulo")).toEqual({ kind: "metro", id: "sao-paulo" });
    expect(findHostingLocationId("US East")).toEqual({ kind: "area", id: "us-east" });
    expect(findHostingLocationId("atlantis")).toBeNull();
  });

  it("describes a location", () => {
    expect(describeHostingLocation({ kind: "metro", metro: "london", jurisdiction: "UK" })).toBe(
      "London (UK)",
    );
    expect(
      describeHostingLocation({ kind: "area", area: "western-europe", jurisdiction: null }),
    ).toBe("Western Europe → Frankfurt");
    expect(
      describeHostingLocation({ kind: "area", area: "western-europe", jurisdiction: "UK" }),
    ).toBe("Western Europe → London (UK)");
  });

  it("places a region in an area by its declared metro, else its nearest metro", () => {
    const west = hostingArea("us-west")!;
    expect(hostingRegionInArea({ lat: 45.84, lon: -119.7 }, west)).toBe(true);
    expect(hostingRegionInArea({ lat: 39.04, lon: -77.49 }, west)).toBe(false);
    // A declared metro wins over coordinates.
    expect(hostingRegionInArea({ lat: 39.04, lon: -77.49, metro: "seattle" }, west)).toBe(true);
  });

  it("falls back to the carbon tables for a region's country", () => {
    expect(hostingRegionCountryFallback("hetzner", "fsn1-dc14")).toBe("DE");
    expect(hostingRegionCountryFallback("digitalocean", "nyc3")).toBe("US");
    expect(hostingRegionCountryFallback("digitalocean", "nowhere")).toBeNull();
    expect(hostingRegionCountryFallback("no-such-plugin", "x")).toBeNull();
  });
});

describe("resolveHostingLocation", () => {
  it("resolves a metro to each placement's nearest region", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "london", jurisdiction: null },
      placements: [
        { placementKey: "infrawrench", candidates: FLEET },
        { placementKey: "account:a:lambda", candidates: AWS },
      ],
    });
    expect(res.metro.id).toBe("london");
    expect(res.anchorReason).toBe("metro");
    expect(res.placements[0]).toMatchObject({ region: "lhr", reason: "location", refused: null });
    expect(res.placements[1]).toMatchObject({
      region: "eu-west-2",
      regionLabel: "London",
      reason: "location",
    });
    expect(res.placements[1]!.distanceKm).toBeLessThan(5);
  });

  it("only chooses enabled regions", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "london", jurisdiction: null },
      placements: [
        { placementKey: "p", candidates: AWS, enabledRegions: ["us-east-1", "eu-west-3"] },
      ],
    });
    expect(res.placements[0]!.region).toBe("eu-west-3");
  });

  it("refuses when no region is enabled", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "london", jurisdiction: null },
      placements: [{ placementKey: "p", candidates: AWS, enabledRegions: [] }],
    });
    expect(res.placements[0]).toMatchObject({ region: null, reason: "none" });
    expect(res.placements[0]!.refused).toMatch(/enabled/);
  });

  it("never crosses the jurisdiction, refusing instead of moving", () => {
    const eu = resolveHostingLocation({
      location: { kind: "metro", metro: "london", jurisdiction: "EU" },
      placements: [{ placementKey: "p", candidates: AWS }],
    });
    // London is outside the EU; the nearest EU region is Paris, not London.
    expect(eu.placements[0]!.region).toBe("eu-west-3");

    const uk = resolveHostingLocation({
      location: { kind: "metro", metro: "frankfurt", jurisdiction: "UK" },
      placements: [
        { placementKey: "fleet", candidates: FLEET },
        { placementKey: "us-only", candidates: AWS.filter((r) => r.country === "US") },
      ],
    });
    expect(uk.placements[0]!.region).toBe("lhr");
    expect(uk.placements[1]).toMatchObject({ region: null, reason: "none" });
    expect(uk.placements[1]!.refused).toMatch(/the UK/);
  });

  it("treats a region with no known country as outside a jurisdiction, using the carbon fallback", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "frankfurt", jurisdiction: "EU" },
      placements: [
        {
          placementKey: "p",
          pluginId: "hetzner",
          candidates: [
            { id: "fsn1", label: "Falkenstein", country: "", lat: 50.48, lon: 12.37 },
            { id: "mystery", label: "Unknown", country: "", lat: 50.1, lon: 8.7 },
          ],
        },
      ],
    });
    expect(res.placements[0]!.region).toBe("fsn1");
  });

  it("lets an override win when it is a candidate", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "london", jurisdiction: null },
      placements: [
        { placementKey: "a", candidates: AWS, override: "eu-central-1" },
        { placementKey: "b", candidates: AWS, override: "not-a-region" },
      ],
    });
    expect(res.placements[0]).toMatchObject({ region: "eu-central-1", reason: "override" });
    expect(res.placements[1]).toMatchObject({ region: "eu-west-2", reason: "location" });
  });

  it("refuses an override outside the jurisdiction or not enabled", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "frankfurt", jurisdiction: "EU" },
      placements: [
        { placementKey: "a", candidates: AWS, override: "eu-west-2" },
        {
          placementKey: "b",
          candidates: AWS,
          override: "eu-west-1",
          enabledRegions: ["eu-central-1"],
        },
      ],
    });
    expect(res.placements[0]).toMatchObject({ region: null, reason: "none" });
    expect(res.placements[0]!.refused).toMatch(/outside the EU/);
    expect(res.placements[1]!.refused).toMatch(/not enabled/);
  });

  it("resolves an area through its default anchor, limited to the area", () => {
    const res = resolveHostingLocation({
      location: { kind: "area", area: "western-europe", jurisdiction: null },
      placements: [
        { placementKey: "fleet", candidates: FLEET },
        { placementKey: "aws", candidates: AWS },
      ],
    });
    expect(res.anchorReason).toBe("default");
    expect(res.metro.id).toBe("frankfurt");
    expect(res.placements[0]).toMatchObject({ region: "fra", reason: "anchor" });
    expect(res.placements[1]).toMatchObject({ region: "eu-central-1", reason: "anchor" });
  });

  it("anchors an area on a stateful piece inside it", () => {
    const res = resolveHostingLocation({
      location: { kind: "area", area: "western-europe", jurisdiction: null },
      statefulAnchor: { label: "Database in London", country: "GB", lat: 51.5, lon: -0.1 },
      placements: [{ placementKey: "aws", candidates: AWS }],
    });
    expect(res.anchorReason).toBe("stateful");
    expect(res.metro.id).toBe("london");
    expect(res.placements[0]!.region).toBe("eu-west-2");
  });

  it("ignores a stateful piece outside the area", () => {
    const res = resolveHostingLocation({
      location: { kind: "area", area: "western-europe", jurisdiction: null },
      statefulAnchor: { label: "Database in Virginia", country: "US", lat: 39.0, lon: -77.5 },
      placements: [{ placementKey: "aws", candidates: AWS }],
    });
    expect(res.anchorReason).toBe("default");
    expect(res.placements[0]!.region).toBe("eu-central-1");
  });

  it("refuses a placement with no region inside the area", () => {
    const res = resolveHostingLocation({
      location: { kind: "area", area: "us-west", jurisdiction: null },
      placements: [{ placementKey: "p", candidates: AWS.filter((r) => r.id !== "us-west-2") }],
    });
    expect(res.placements[0]!.refused).toMatch(/US West/);
  });

  it("moves the default anchor inside the jurisdiction", () => {
    const res = resolveHostingLocation({
      location: { kind: "area", area: "western-europe", jurisdiction: "CH" },
      placements: [{ placementKey: "aws", candidates: AWS }],
    });
    expect(res.metro.id).toBe("zurich");
    expect(res.placements[0]!.region).toBe("eu-central-2");
  });

  it("resolves a placement with no regions to none without refusing it", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "tokyo", jurisdiction: null },
      placements: [{ placementKey: "global", candidates: [] }],
    });
    expect(res.placements[0]).toMatchObject({ region: null, reason: "none", refused: null });
  });

  it("refuses everything for an unknown location", () => {
    const res = resolveHostingLocation({
      location: { kind: "metro", metro: "atlantis", jurisdiction: null },
      placements: [{ placementKey: "p", candidates: AWS }],
    });
    expect(res.placements[0]!.refused).toMatch(/atlantis/);
  });
});

describe("hostingWorkersPlacementHint", () => {
  it("names the region of what the Worker talks to most", () => {
    expect(hostingWorkersPlacementHint([{ workersPlacement: "aws:eu-west-2", weight: 1 }])).toEqual(
      {
        region: "aws:eu-west-2",
      },
    );
    expect(
      hostingWorkersPlacementHint([
        { workersPlacement: "aws:eu-west-2", weight: 8 },
        { workersPlacement: "gcp:us-east4", weight: 2 },
      ]),
    ).toEqual({ region: "aws:eu-west-2" });
  });

  it("measures (smart) when several share the work or none has a hint name", () => {
    expect(
      hostingWorkersPlacementHint([
        { workersPlacement: "aws:eu-west-2", weight: 1 },
        { workersPlacement: "gcp:us-east4", weight: 1 },
      ]),
    ).toEqual({ mode: "smart" });
    expect(hostingWorkersPlacementHint([{ workersPlacement: null, weight: 1 }])).toEqual({
      mode: "smart",
    });
  });

  it("runs next to the user when it talks to nothing", () => {
    expect(hostingWorkersPlacementHint([])).toBeNull();
    expect(
      hostingWorkersPlacementHint([{ workersPlacement: "aws:eu-west-2", weight: 0 }]),
    ).toBeNull();
  });
});
