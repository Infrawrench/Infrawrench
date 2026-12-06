import { describe, expect, it } from "vitest";
import { isAllowedSettingsRequest } from "../cloud-allowlist";

describe("isAllowedSettingsRequest", () => {
  it("allows settings routes", () => {
    expect(isAllowedSettingsRequest("GET", "/api/profile")).toBe(true);
    expect(isAllowedSettingsRequest("patch", "/api/org/o1/team/m1")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/audit-logs?limit=50")).toBe(true);
    // The Currency section's automatic-rate settings and feed status.
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/currency")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/currency/feed?date=2026-10-02")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/currency/lookup?from=EUR")).toBe(true);
    // The Tag Keys section: the discovery table and the settings document.
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/tag-keys")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/tag-keys/settings")).toBe(true);
    // The AI Attribution section: sources, locations picker, dimensions, stats.
    expect(
      isAllowedSettingsRequest(
        "GET",
        "/api/org/o1/ai-attribution/locations?accountId=a&sourceKindId=bedrock-s3",
      ),
    ).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/ai-attribution/dimensions/d1")).toBe(true);
  });

  it("allows Settings → Agent Credentials' connected platforms", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/agent-links")).toBe(true);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/agent-links/l1")).toBe(true);
    expect(isAllowedSettingsRequest("PATCH", "/api/org/o1/agent-registrations/r1")).toBe(true);
  });

  it("allows the event subscriptions tab of Notifications", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/event-subscriptions")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/event-subscriptions/catalog")).toBe(true);
    expect(
      isAllowedSettingsRequest(
        "GET",
        "/api/org/o1/event-subscriptions/deliveries?subscriptionId=s1",
      ),
    ).toBe(true);
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/event-subscriptions/s1/test")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/event-subscriptions/s1")).toBe(true);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/event-subscriptions/s1")).toBe(true);
  });

  it("allows just-in-time access: the policies section and the workspace tab", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/jit-access/policies")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/jit-access/policies/p1")).toBe(true);
    expect(
      isAllowedSettingsRequest("GET", "/api/org/o1/jit-access/accounts/a1/roles?scopeId=proj"),
    ).toBe(true);
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/jit-access/requests/r1/approve")).toBe(
      true,
    );
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/jit-accessories")).toBe(false);
  });

  it("allows Settings > Git, the Agent machines card included", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/git")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/git/repositories")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/git/namespace")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/git/settings")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/git/agent-machines")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/git/agent-machines")).toBe(true);
    // The section alternation is whole segments: nothing that merely starts with one.
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/github")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/gitlab/agent-machines")).toBe(false);
  });

  it("allows virtual tags and read-only business metrics", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/virtual-tags")).toBe(true);
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/virtual-tags/preview")).toBe(true);
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/virtual-tags/t1/reprocess")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/virtual-tags/t1")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/business-metrics")).toBe(true);
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/business-metrics")).toBe(false);
  });

  it("allows the Roles page's default dashboards, and nothing else on dashboards", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/dashboards")).toBe(true);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/dashboards/role-defaults")).toBe(true);
    expect(isAllowedSettingsRequest("PUT", "/api/org/o1/dashboards/role-defaults/r1")).toBe(true);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/dashboards/role-defaults/r1")).toBe(
      true,
    );
    expect(isAllowedSettingsRequest("POST", "/api/org/o1/dashboards")).toBe(false);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/dashboards/d1")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/dashboards/d1")).toBe(false);
  });

  it("refuses routes off the surface", () => {
    expect(isAllowedSettingsRequest("GET", "/api/org/o1/resources")).toBe(false);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/audit-logs")).toBe(false);
  });

  it("refuses dot segments that fetch would resolve off the surface", () => {
    expect(isAllowedSettingsRequest("GET", "/api/profile/../org/o1/resources")).toBe(false);
    expect(isAllowedSettingsRequest("DELETE", "/api/org/o1/team/../../o1/accounts/a1")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "/api/profile/./x")).toBe(false);
  });

  it("refuses encoded dots, slashes and backslashes", () => {
    expect(isAllowedSettingsRequest("GET", "/api/profile/%2e%2e/org/o1/resources")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "/api/profile%2F..%2Forg")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "/api/profile/..\\org")).toBe(false);
  });

  it("refuses anything that is not an origin-relative path", () => {
    expect(isAllowedSettingsRequest("GET", "//evil.example/api/profile")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "https://evil.example/api/profile")).toBe(false);
    expect(isAllowedSettingsRequest("GET", "api/profile")).toBe(false);
  });
});
