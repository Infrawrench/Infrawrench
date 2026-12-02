import { describe, expect, it } from "vitest";
import {
  OPEN_SOURCE_PROGRAM,
  OPEN_SOURCE_SHORTFALLS,
  evaluateOpenSourceRepository,
  isOsiApprovedLicense,
  openSourceShortfallText,
  rankOpenSourceRepositories,
  type OpenSourceRepositoryFacts,
} from "../open-source";

const NOW = new Date("2026-12-01T00:00:00Z");

const repo = (over: Partial<OpenSourceRepositoryFacts> = {}): OpenSourceRepositoryFacts => ({
  fullName: "acme/engine",
  private: false,
  fork: false,
  archived: false,
  stars: 4_200,
  contributors: 130,
  license: "Apache-2.0",
  pushedAt: "2026-11-20T10:00:00Z",
  ...over,
});

describe("isOsiApprovedLicense", () => {
  it("knows the common licences GitHub reports, deprecated identifiers included", () => {
    for (const id of ["MIT", "Apache-2.0", "GPL-3.0", "AGPL-3.0", "BSD-3-Clause", "MPL-2.0"]) {
      expect(isOsiApprovedLicense(id)).toBe(true);
    }
    expect(isOsiApprovedLicense("mit")).toBe(true);
  });

  it("refuses what is not OSI-approved, unidentified or absent", () => {
    for (const id of ["NOASSERTION", "CC0-1.0", "CC-BY-4.0", "WTFPL", "BUSL-1.1", "SSPL-1.0"]) {
      expect(isOsiApprovedLicense(id)).toBe(false);
    }
    expect(isOsiApprovedLicense(null)).toBe(false);
    expect(isOsiApprovedLicense(undefined)).toBe(false);
  });
});

describe("evaluateOpenSourceRepository", () => {
  it("passes a repository that meets every bar", () => {
    expect(evaluateOpenSourceRepository(repo(), NOW)).toEqual([]);
  });

  it("holds each bar at its stated number", () => {
    expect(
      evaluateOpenSourceRepository(
        repo({
          stars: OPEN_SOURCE_PROGRAM.minStars,
          contributors: OPEN_SOURCE_PROGRAM.minContributors,
        }),
        NOW,
      ),
    ).toEqual([]);
    expect(
      evaluateOpenSourceRepository(
        repo({
          stars: OPEN_SOURCE_PROGRAM.minStars - 1,
          contributors: OPEN_SOURCE_PROGRAM.minContributors - 1,
        }),
        NOW,
      ),
    ).toEqual(["stars", "contributors"]);
  });

  it("lists every shortfall in a fixed order", () => {
    expect(
      evaluateOpenSourceRepository(
        repo({
          private: true,
          fork: true,
          archived: true,
          license: "NOASSERTION",
          stars: 3,
          contributors: 1,
          pushedAt: "2020-01-01T00:00:00Z",
        }),
        NOW,
      ),
    ).toEqual(OPEN_SOURCE_SHORTFALLS);
  });

  it("passes a repository whose contributor list GitHub says is too large to count", () => {
    expect(
      evaluateOpenSourceRepository(
        repo({ contributors: null, contributorListTooLarge: true }),
        NOW,
      ),
    ).toEqual([]);
  });

  it("does not pass contributors it never counted, or a repository never pushed", () => {
    expect(evaluateOpenSourceRepository(repo({ contributors: null }), NOW)).toEqual([
      "contributors",
    ]);
    expect(evaluateOpenSourceRepository(repo({ pushedAt: null }), NOW)).toEqual(["inactive"]);
    expect(evaluateOpenSourceRepository(repo({ pushedAt: "not a date" }), NOW)).toEqual([
      "inactive",
    ]);
  });

  it("counts a push exactly at the window's edge as active", () => {
    const edge = new Date(
      NOW.getTime() - OPEN_SOURCE_PROGRAM.activeWithinDays * 24 * 60 * 60_000,
    ).toISOString();
    expect(evaluateOpenSourceRepository(repo({ pushedAt: edge }), NOW)).toEqual([]);
  });
});

describe("rankOpenSourceRepositories", () => {
  it("puts a qualifying repository first, even below a more-starred one that fails", () => {
    const ranked = rankOpenSourceRepositories(
      [
        repo({ fullName: "acme/awesome-list", stars: 90_000, contributors: 4 }),
        repo({ fullName: "acme/engine", stars: 2_000 }),
      ],
      NOW,
    );
    expect(ranked.map((r) => r.fullName)).toEqual(["acme/engine", "acme/awesome-list"]);
    expect(ranked[0]!.shortfalls).toEqual([]);
    expect(ranked[1]!.shortfalls).toEqual(["contributors"]);
  });

  it("orders the rest by how close they came, then by stars", () => {
    const ranked = rankOpenSourceRepositories(
      [
        repo({ fullName: "a", stars: 10, contributors: 1 }),
        repo({ fullName: "b", stars: 500 }),
        repo({ fullName: "c", stars: 800 }),
      ],
      NOW,
    );
    expect(ranked.map((r) => r.fullName)).toEqual(["c", "b", "a"]);
  });
});

describe("openSourceShortfallText", () => {
  it("states the numbers it holds", () => {
    expect(openSourceShortfallText("stars")).toBe("It has fewer than 1,000 stars.");
    expect(openSourceShortfallText("contributors")).toBe("It has fewer than 25 contributors.");
    for (const s of OPEN_SOURCE_SHORTFALLS) expect(openSourceShortfallText(s)).toMatch(/\.$/);
  });
});
