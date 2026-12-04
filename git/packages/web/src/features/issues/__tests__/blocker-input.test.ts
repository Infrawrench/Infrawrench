import { describe, expect, it } from "vitest";
import { parseBlockerInput } from "../blocker-input";

describe("parseBlockerInput", () => {
  it("reads a number here and elsewhere", () => {
    expect(parseBlockerInput("#12")).toEqual({ number: 12 });
    expect(parseBlockerInput(" 7 ")).toEqual({ number: 7 });
    expect(parseBlockerInput("acme/api#31")).toEqual({ repository: "acme/api", number: 31 });
  });

  it("reads an issue's and a branch page's address, with or without the origin", () => {
    expect(parseBlockerInput("https://git.infrawrench.com/acme/api/issues/4")).toEqual({
      repository: "acme/api",
      number: 4,
    });
    expect(parseBlockerInput("/acme/api/branches/feature/schema?tab=checks")).toEqual({
      repository: "acme/api",
      branch: "feature/schema",
    });
    expect(parseBlockerInput("http://localhost:5173/acme/api/branches/bob%2Fapi%3Afix~2/")).toEqual(
      { repository: "acme/api", branch: "bob/api:fix~2" },
    );
  });

  it("takes anything else with no space as a branch of this repository", () => {
    expect(parseBlockerInput("feature/rate-limits")).toEqual({ branch: "feature/rate-limits" });
    expect(parseBlockerInput("")).toBeNull();
    expect(parseBlockerInput("two words")).toBeNull();
    expect(parseBlockerInput("/acme/api/commits/abc")).toBeNull();
    expect(parseBlockerInput("/acme/api/issues/nope")).toBeNull();
  });
});
