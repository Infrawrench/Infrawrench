import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOSTING_LIMITS,
  HOSTING_PRICING,
  calculateHostingComponentCost,
  clampRepoLimitsToOrg,
  formatHostingMicros,
  hostingBranchHostname,
  hostingDeploymentHostname,
  hostingLimitsError,
  hostingProductionHostname,
  hostingProjectSlug,
} from "../hosting";

describe("hosting pricing & limits", () => {
  it("applies included monthly allowances before charging overage", () => {
    const withinFree = calculateHostingComponentCost("workers_requests", 500_000);
    expect(withinFree.billableUnits).toBe(0);
    expect(withinFree.costMicros).toBe(0);

    const overFree = calculateHostingComponentCost("workers_requests", 3_000_000);
    expect(overFree.billableUnits).toBe(2_000_000);
    expect(overFree.costMicros).toBe(700_000); // $0.70
    expect(formatHostingMicros(overFree.costMicros)).toBe("$0.70");

    const neonOver = calculateHostingComponentCost("neon_cu_hours", 35);
    expect(neonOver.billableUnits).toBe(10);
    expect(neonOver.costMicros).toBe(1_900_000); // $1.90

    expect(HOSTING_PRICING.registry_storage_gib_hours.ejectable).toBe(false);
    expect(HOSTING_PRICING.neon_cu_hours.ejectable).toBe(true);
    expect(HOSTING_PRICING.lambda_requests.ejectable).toBe(true);
  });

  it("validates Neon and AWS limit bounds", () => {
    expect(hostingLimitsError(DEFAULT_HOSTING_LIMITS)).toBeNull();
    expect(hostingLimitsError({ neonMinCu: 4, neonMaxCu: 2 })).toMatch(/minimum compute/i);
    expect(hostingLimitsError({ neonSuspendTimeoutSeconds: 10 })).toMatch(/suspend timeout/i);
    expect(hostingLimitsError({ neonSuspendTimeoutSeconds: -1 })).toBeNull();
    expect(hostingLimitsError({ awsMemoryMb: 64 })).toMatch(/memory/i);
    expect(hostingLimitsError({ awsTimeoutSeconds: 1200 })).toMatch(/timeout/i);
    expect(hostingLimitsError({ awsMaxConcurrency: 0 })).toMatch(/concurrency/i);
    expect(hostingLimitsError({ skewProtectionMaxAgeSeconds: 60 })).toMatch(/skew/i);
  });

  it("clamps repository limit overrides to the organization ceiling", () => {
    const clamped = clampRepoLimitsToOrg(
      {
        ...DEFAULT_HOSTING_LIMITS,
        neonMaxCu: 2,
        awsMemoryMb: 1024,
        awsMaxConcurrency: 10,
        neonMonthlyBudgetCents: 5000,
      },
      {
        neonMinCu: 4,
        neonMaxCu: 8,
        awsMemoryMb: 4096,
        awsMaxConcurrency: 50,
        neonMonthlyBudgetCents: 9000,
      },
    );
    expect(clamped.neonMaxCu).toBe(2);
    expect(clamped.neonMinCu).toBe(2);
    expect(clamped.awsMemoryMb).toBe(1024);
    expect(clamped.awsMaxConcurrency).toBe(10);
    expect(clamped.neonMonthlyBudgetCents).toBe(5000);
  });

  it("builds valid single-label *.ombudpreviews.com hostnames under 63 chars", () => {
    const slug = hostingProjectSlug("Infrawrench", "my-cool-app");
    expect(slug).toBe("my-cool-app-infrawrench");
    expect(hostingProductionHostname(slug)).toBe("my-cool-app-infrawrench.ombudpreviews.com");

    const branchHost = hostingBranchHostname(
      slug,
      "feat/super-long-branch-name-with-slashes-and-lots-of-characters-here",
    );
    const label = branchHost.split(".")[0]!;
    expect(label.length).toBeLessThanOrEqual(63);
    expect(branchHost.endsWith(".ombudpreviews.com")).toBe(true);
    expect(label).toContain(`--${slug}`);

    const deployHost = hostingDeploymentHostname(slug, "a1b2c3d4");
    expect(deployHost).toBe("d-a1b2c3d4--my-cool-app-infrawrench.ombudpreviews.com");
  });
});
