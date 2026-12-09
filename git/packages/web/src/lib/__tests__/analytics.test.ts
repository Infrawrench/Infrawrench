import { describe, expect, it } from "vitest";
import { redactGitUrl, revnuHeldPath } from "../analytics";

describe("redactGitUrl", () => {
  it("drops query strings and fragments", () => {
    expect(redactGitUrl("https://ombud.io/acme/infra/archive/main.tar.gz?token=iwj_secret")).toBe(
      "https://ombud.io/acme/infra/archive/main.tar.gz",
    );
    expect(redactGitUrl("https://ombud.io/acme/infra/issues?q=password+leak#top")).toBe(
      "https://ombud.io/acme/infra/issues",
    );
    expect(redactGitUrl("/onboarding/username?returnTo=%2Facme%2Finfra&checkout=return")).toBe(
      "/onboarding/username",
    );
  });

  it("leaves ordinary paths unchanged", () => {
    expect(redactGitUrl("https://ombud.io/acme/infra/branches/feature/a")).toBe(
      "https://ombud.io/acme/infra/branches/feature/a",
    );
  });
});

describe("revnuHeldPath", () => {
  it("holds auth and oauth routes", () => {
    expect(revnuHeldPath("/auth/callback")).toBe(true);
    expect(revnuHeldPath("/auth/t3/callback")).toBe(true);
    expect(revnuHeldPath("/oauth/authorize")).toBe(true);
  });

  it("allows ordinary pages", () => {
    expect(revnuHeldPath("/")).toBe(false);
    expect(revnuHeldPath("/explore")).toBe(false);
    expect(revnuHeldPath("/acme/infra")).toBe(false);
    expect(revnuHeldPath("/settings")).toBe(false);
  });
});
