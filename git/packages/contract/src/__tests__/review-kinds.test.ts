import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  CRYPTO_CHECK_SEVERITIES,
  CryptoCheckOptions,
  CryptoReviewOptions,
  DEFAULT_CRYPTO_CHECK_SEVERITY,
  DEFAULT_CRYPTO_REVIEW_OPTIONS,
  FINDING_SOURCES,
  FINDING_SOURCE_LABELS,
  REVIEWER_KINDS,
  REVIEW_POINT_INFO,
  STATIC_CHECK_INFO,
  STATIC_CHECK_KINDS,
  StaticCheckOptions,
  findingSourceOf,
  isStaticReviewer,
  staticCheckOf,
  staticReviewerName,
} from "../schemas/review";

const complete = (info: { label: string; description: string; onByDefault: boolean }): void => {
  expect(info.label.trim()).not.toBe("");
  expect(info.description.trim()).not.toBe("");
  expect(typeof info.onByDefault).toBe("boolean");
};

describe("what a settings page says of each kind", () => {
  it("has an entry for every reviewer the forge runs, and for nothing else", () => {
    expect(Object.keys(REVIEW_POINT_INFO).sort()).toEqual([...REVIEWER_KINDS].sort());
    for (const kind of REVIEWER_KINDS) complete(REVIEW_POINT_INFO[kind]);
  });

  it("has an entry for every static check, and for nothing else", () => {
    expect(Object.keys(STATIC_CHECK_INFO).sort()).toEqual([...STATIC_CHECK_KINDS].sort());
    for (const kind of STATIC_CHECK_KINDS) complete(STATIC_CHECK_INFO[kind]);
  });

  it("names no reviewer and no check twice", () => {
    expect(new Set(REVIEWER_KINDS).size).toBe(REVIEWER_KINDS.length);
    expect(new Set(STATIC_CHECK_KINDS).size).toBe(STATIC_CHECK_KINDS.length);
    // A static check's findings are `static:<kind>`, so a kind never has a colon of its own.
    for (const kind of STATIC_CHECK_KINDS) expect(kind).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});

describe("a static check's reviewer name", () => {
  it("is `static:<kind>`, and no reviewer of the forge's or of CI's reads as one", () => {
    for (const kind of STATIC_CHECK_KINDS) {
      const name = staticReviewerName(kind);
      expect(name).toBe(`static:${kind}`);
      expect(isStaticReviewer(name)).toBe(true);
      expect(staticCheckOf(name)).toBe(kind);
      expect((REVIEWER_KINDS as readonly string[]).includes(name)).toBe(false);
    }
    for (const kind of REVIEWER_KINDS) expect(isStaticReviewer(kind)).toBe(false);
    expect(isStaticReviewer("ci:lint/eslint")).toBe(false);
    expect(isStaticReviewer("statics")).toBe(false);
    // A check a newer server runs is still a static one, of no kind this build knows.
    expect(isStaticReviewer("static:licenses")).toBe(true);
    expect(staticCheckOf("static:licenses")).toBeNull();
    expect(staticCheckOf("general")).toBeNull();
  });

  it("puts every finding in one of three sources, each with a label", () => {
    expect([...FINDING_SOURCES]).toEqual(["static", "agents", "ci"]);
    for (const source of FINDING_SOURCES) expect(FINDING_SOURCE_LABELS[source].trim()).not.toBe("");
    expect(findingSourceOf("static:crypto")).toBe("static");
    expect(findingSourceOf("ci:lint/eslint")).toBe("ci");
    for (const kind of REVIEWER_KINDS) expect(findingSourceOf(kind)).toBe("agents");
    // A reviewer of somebody's own, reporting through the API.
    expect(findingSourceOf("licenses")).toBe("agents");
  });
});

describe("the crypto reviewer", () => {
  it("is one of the forge's own, off until a repository turns it on, and apart from the static check", () => {
    expect(REVIEWER_KINDS).toContain("crypto");
    expect(REVIEW_POINT_INFO.crypto.onByDefault).toBe(false);
    // Two sources that share a word: the reviewer's findings are `crypto`, the check's `static:crypto`.
    expect(findingSourceOf("crypto")).toBe("agents");
    expect(findingSourceOf(staticReviewerName("crypto"))).toBe("static");
    expect(isStaticReviewer("crypto")).toBe(false);
  });

  it("takes one option, on by default", () => {
    const decodes = (value: unknown): boolean =>
      Schema.decodeUnknownOption(CryptoReviewOptions)(value)._tag === "Some";
    expect(DEFAULT_CRYPTO_REVIEW_OPTIONS).toEqual({ assessInventory: true });
    expect(decodes({})).toBe(true);
    expect(decodes({ assessInventory: false })).toBe(true);
    expect(decodes({ assessInventory: "false" })).toBe(false);
  });
});

describe("the crypto check's options", () => {
  const decodes = (value: unknown): boolean =>
    Schema.decodeUnknownOption(CryptoCheckOptions)(value)._tag === "Some";

  it("take one of the three severities, and nothing is the default", () => {
    expect([...CRYPTO_CHECK_SEVERITIES]).toEqual(["note", "should-fix", "must-fix"]);
    expect(DEFAULT_CRYPTO_CHECK_SEVERITY).toBe("should-fix");
    expect(decodes({})).toBe(true);
    for (const severity of CRYPTO_CHECK_SEVERITIES) {
      expect(decodes({ newClassicalSeverity: severity })).toBe(true);
    }
    expect(decodes({ newClassicalSeverity: "must_fix" })).toBe(false);
    expect(decodes({ newClassicalSeverity: "blocker" })).toBe(false);
  });

  it("have a place in the settings for every static check", () => {
    expect(Object.keys(StaticCheckOptions.fields).sort()).toEqual([...STATIC_CHECK_KINDS].sort());
  });
});
