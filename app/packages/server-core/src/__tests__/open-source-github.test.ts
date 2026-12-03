import { describe, expect, it } from "vitest";

import {
  contributorCountFrom,
  contributorCountOf,
  GithubUnavailableError,
  repositoryFactsOf,
} from "../open-source/github";
import { endReasonOf } from "../open-source/program";

describe("contributorCountOf", () => {
  it("reads the last page of a per_page=1 listing as the count", () => {
    const link =
      '<https://api.github.com/repositories/1/contributors?per_page=1&anon=1&page=2>; rel="next", ' +
      '<https://api.github.com/repositories/1/contributors?per_page=1&anon=1&page=242>; rel="last"';
    expect(contributorCountOf(link, 1)).toBe(242);
  });

  it("falls back to the page's own length with no Link header (one page)", () => {
    expect(contributorCountOf(null, 1)).toBe(1);
    expect(contributorCountOf(null, 0)).toBe(0);
    expect(contributorCountOf('<https://x/?page=2>; rel="next"', 1)).toBe(1);
  });
});

describe("contributorCountFrom", () => {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  it("counts from the Link header, and an empty repository as none", async () => {
    const link = '<https://api.github.com/repositories/1/contributors?page=40>; rel="last"';
    expect(await contributorCountFrom(json(200, [{}], { link }))).toEqual({
      contributors: 40,
      contributorListTooLarge: false,
    });
    expect(await contributorCountFrom(new Response(null, { status: 204 }))).toEqual({
      contributors: 0,
      contributorListTooLarge: false,
    });
  });

  it("reads GitHub's refusal for a history too large to list as clearing the bar", async () => {
    // What GitHub answers for torvalds/linux (checked 2026-12-02).
    const refusal = {
      message:
        "The history or contributor list is too large to list contributors for this repository via the API.",
    };
    expect(
      await contributorCountFrom(json(403, refusal, { "x-ratelimit-remaining": "4999" })),
    ).toEqual({ contributors: null, contributorListTooLarge: true });
  });

  it("throws on a rate limit, any other 403, a 429 or a 5xx, so nothing is decided on it", async () => {
    const answers = [
      json(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" }),
      json(403, { message: "You have exceeded a secondary rate limit." }),
      json(403, { message: "Resource not accessible by integration" }),
      json(429, { message: "Too many requests" }, { "retry-after": "60" }),
      json(502, { message: "Bad gateway" }),
    ];
    for (const res of answers) {
      await expect(contributorCountFrom(res)).rejects.toBeInstanceOf(GithubUnavailableError);
    }
  });

  it("does not count a repository that went away since the search", async () => {
    expect(await contributorCountFrom(json(404, { message: "Not Found" }))).toEqual({
      contributors: null,
      contributorListTooLarge: false,
    });
  });
});

describe("repositoryFactsOf", () => {
  it("takes what the check reads from a search result", () => {
    expect(
      repositoryFactsOf({
        full_name: "BOINC/boinc",
        private: false,
        fork: false,
        archived: false,
        stargazers_count: 2525,
        pushed_at: "2026-11-30T12:00:00Z",
        license: { spdx_id: "LGPL-3.0" },
      }),
    ).toEqual({
      fullName: "BOINC/boinc",
      private: false,
      fork: false,
      archived: false,
      stars: 2525,
      license: "LGPL-3.0",
      pushedAt: "2026-11-30T12:00:00Z",
    });
  });

  it("reads no licence and no push as null, and drops what is not a repository", () => {
    expect(
      repositoryFactsOf({ full_name: "a/b", stargazers_count: 3, license: null }),
    ).toMatchObject({ license: null, pushedAt: null, private: false });
    expect(repositoryFactsOf({ stargazers_count: 3 })).toBeNull();
    expect(repositoryFactsOf({ full_name: "a/b" })).toBeNull();
  });
});

describe("endReasonOf", () => {
  it("names the closest repository and what it missed", () => {
    expect(
      endReasonOf({
        kind: "ineligible",
        login: "acme",
        repositories: [
          {
            fullName: "acme/engine",
            private: false,
            fork: false,
            archived: false,
            stars: 800,
            contributors: null,
            license: "MIT",
            pushedAt: "2026-11-01T00:00:00Z",
            shortfalls: ["stars", "contributors"],
          },
        ],
      }),
    ).toBe(
      "No repository in acme qualifies. The closest, acme/engine: It has fewer than 1,000 stars. It has fewer than 25 contributors.",
    );
  });

  it("says when there is nothing to look at, and when the app is gone", () => {
    expect(endReasonOf({ kind: "ineligible", login: "acme", repositories: [] })).toBe(
      "acme has no public repositories that are not forks or archived.",
    );
    expect(endReasonOf({ kind: "uninstalled" })).toContain("no longer installed");
  });
});
