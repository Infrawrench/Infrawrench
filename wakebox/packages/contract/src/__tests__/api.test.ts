import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";
import { WAKEBOX_API_GROUPS, WakeboxApi } from "../index";

describe("@infrawrench/wakebox-contract", () => {
  it("builds a complete OpenAPI specification covering all Wakebox v1 domains", () => {
    const spec = OpenApi.fromApi(WakeboxApi);
    const paths = Object.keys(spec.paths);

    expect(WAKEBOX_API_GROUPS).toHaveLength(6);
    expect(paths).toContain("/v1/agents");
    expect(paths).toContain("/v1/agents/{id}/messages");
    expect(paths).toContain("/v1/agents/{id}/secrets/{name}");
    expect(paths).toContain("/v1/agents/{id}/memories");
    expect(paths).toContain("/v1/agents/{id}/memories/{memoryId}/append");
    expect(paths).toContain("/v1/memories/batch");
    expect(paths).toContain("/v1/agents/{id}/schedules");
    expect(paths).toContain("/v1/connect-sessions");
    expect(paths).toContain("/v1/branding-profiles");
    expect(paths).toContain("/v1/billing-integrations/stripe");
    expect(paths).toContain("/v1/billing-integrations/stripe/meters");
    expect(paths).toContain("/v1/runners/tokens");
    expect(paths.length).toBeGreaterThanOrEqual(45);
  });
});
