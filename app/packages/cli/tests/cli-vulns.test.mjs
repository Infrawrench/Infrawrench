import { beforeAll, describe, expect, it } from "vitest";
import * as v from "@cli/commands/vuln_format.ts";
import { setColorEnabled } from "@cli/output.ts";
import { json, plain } from "./bindings.mjs";
const formatAgo = v.formatAgo;
const formatKevFreshness = (at, now) => v.formatKevFreshness(at ?? "", now);
const matchVulnAccount = (rows, q) => v.matchVulnAccount(rows.map(json), q) || null;
const parseVulnSeverityFlag = (raw) => plain(v.parseVulnSeverityFlag(raw));
const formatVulnServices = (rows) => v.formatVulnServices((rows ?? []).map(json));
const formatVulnCvss = (r) => v.formatVulnCvss(json(r));
const formatVulnPackage = (r) => v.formatVulnPackage(json(r));
const formatVulnArtifact = (r) => v.formatVulnArtifact(json(r));
const formatVulnAdvisory = (r) => v.formatVulnAdvisory(json(r));
beforeAll(() => setColorEnabled(false));
describe("vulns formatting", () => {
  it("parses --severity, accepting unscored and naming the rest", () => {
    expect(parseVulnSeverityFlag("Critical, high,unscored,high")).toEqual({
      severities: ["critical", "high", "unknown"],
      invalid: [],
    });
    expect(parseVulnSeverityFlag("critical,severe")).toEqual({
      severities: ["critical"],
      invalid: ["severe"],
    });
  });
  it("shows installed -> fixed, or says there is no fix", () => {
    const base = {
      packageName: "openssl",
      installedVersion: "3.0.1",
    };
    expect(
      formatVulnPackage({
        ...base,
        fixedVersion: "3.0.2",
        fixAvailable: true,
      }),
    ).toBe("openssl 3.0.1 -> 3.0.2");
    expect(
      formatVulnPackage({
        ...base,
        fixedVersion: null,
        fixAvailable: false,
      }),
    ).toBe("openssl 3.0.1 (no fix)");
    expect(
      formatVulnPackage({
        ...base,
        fixedVersion: null,
        fixAvailable: null,
      }),
    ).toBe("openssl 3.0.1");
  });
  it("marks KEV advisories", () => {
    expect(
      formatVulnAdvisory({
        advisoryId: "CVE-1",
        kev: null,
      }),
    ).toBe("CVE-1");
    expect(
      formatVulnAdvisory({
        advisoryId: "CVE-1",
        kev: {
          knownRansomware: false,
        },
      }),
    ).toBe("CVE-1 KEV");
    expect(
      formatVulnAdvisory({
        advisoryId: "CVE-1",
        kev: {
          knownRansomware: true,
        },
      }),
    ).toBe("CVE-1 KEV ransomware");
  });
  it("names the owning services, two at most", () => {
    expect(formatVulnServices(undefined)).toBe("-");
    expect(formatVulnServices([])).toBe("-");
    expect(
      formatVulnServices([
        {
          slug: "payments",
          tier: 1,
        },
        {
          slug: "checkout",
          tier: null,
        },
        {
          slug: "search",
          tier: 3,
        },
      ]),
    ).toBe("payments (T1), checkout +1");
  });
  it("formats CVSS and artifacts", () => {
    expect(formatVulnCvss(9.81)).toBe("9.8");
    expect(formatVulnCvss(null)).toBe("-");
    expect(
      formatVulnArtifact({
        name: "ghcr.io/acme/api",
        tags: ["1.4"],
        digest: null,
      }),
    ).toBe("ghcr.io/acme/api:1.4");
    expect(
      formatVulnArtifact({
        name: "ghcr.io/acme/api",
        tags: [],
        digest: "sha256:abcdef0123456789",
      }),
    ).toBe("ghcr.io/acme/api@abcdef012345");
  });
  it("resolves --account by id, name, or unique prefix", () => {
    const sources = [
      {
        accountId: "a1",
        accountName: "Prod",
      },
      {
        accountId: "a2",
        accountName: "Production EU",
      },
      {
        accountId: "a3",
        accountName: "Staging",
      },
    ];
    expect(matchVulnAccount(sources, "a3")).toBe("a3");
    expect(matchVulnAccount(sources, "prod")).toBe("a1");
    expect(matchVulnAccount(sources, "stag")).toBe("a3");
    expect(matchVulnAccount(sources, "pro")).toBeNull();
    expect(matchVulnAccount(sources, "dev")).toBeNull();
  });
  it("describes KEV freshness and flags a stale mirror", () => {
    const now = Date.parse("2026-10-12T12:00:00Z");
    expect(formatAgo("2026-10-12T09:00:00Z", now)).toBe("3h ago");
    expect(formatKevFreshness("2026-10-12T09:00:00Z", now)).toBe("CISA KEV catalog updated 3h ago");
    expect(formatKevFreshness("2026-10-01T12:00:00Z", now)).toBe(
      "CISA KEV catalog updated 11d ago (stale)",
    );
    expect(formatKevFreshness(null, now)).toMatch(/not fetched/);
  });
});
