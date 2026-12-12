import { describe, expect, it } from "vitest";
import {
  GIT_FORGE_LIMITS,
  GIT_FREE_CI_VCPU_MINUTES_PER_MONTH,
  GIT_FREE_CI_VCPU_SECONDS_PER_MONTH,
  GIT_ORG_SHORT_NAME_PLAN_REQUIRED,
  GIT_FORGE_UPGRADE,
  gitNamespaceClaimRefusal,
  gitOrgShortNameRequiresPlan,
} from "../git-forge";

describe("gitNamespaceClaimRefusal", () => {
  it("lets an organisation on a paid plan claim any namespace length", () => {
    expect(gitNamespaceClaimRefusal("paid")).toBeNull();
    expect(gitNamespaceClaimRefusal("paid", "acme")).toBeNull();
    expect(gitNamespaceClaimRefusal("paid", "acme-corp")).toBeNull();
  });

  it("lets a free organisation claim a non-OG namespace (7+ chars)", () => {
    expect(gitNamespaceClaimRefusal("free")).toBeNull();
    expect(gitNamespaceClaimRefusal("free", "acme-corp")).toBeNull();
    expect(gitNamespaceClaimRefusal("free", "abcdefg")).toBeNull();
    expect(gitOrgShortNameRequiresPlan("free", "abcdefg")).toBe(false);
  });

  it("refuses a short/OG name (<= 6 chars) on the free plan, unless changing case only", () => {
    const refusal = gitNamespaceClaimRefusal("free", "acme");
    expect(refusal).toBe(GIT_ORG_SHORT_NAME_PLAN_REQUIRED);
    expect(refusal).toContain("need a paid plan");
    expect(refusal).toContain(GIT_FORGE_UPGRADE);
    expect(gitOrgShortNameRequiresPlan("free", "abcdef")).toBe(true);
    expect(gitNamespaceClaimRefusal("free", "ACME", "acme")).toBeNull();
  });

  it("defines the free org tier limits and CI allowance", () => {
    expect(GIT_FORGE_LIMITS.free.privateRepositories).toBe(10);
    expect(GIT_FORGE_LIMITS.free.privateStorageBytes).toBe(2 * 1024 ** 3);
    expect(GIT_FREE_CI_VCPU_MINUTES_PER_MONTH).toBe(100);
    expect(GIT_FREE_CI_VCPU_SECONDS_PER_MONTH).toBe(6000);
  });
});
