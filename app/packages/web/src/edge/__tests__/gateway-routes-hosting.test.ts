import { describe, expect, it } from "vitest";
import { routeRequest } from "../gateway-routes";

const P = "/api/org/org_1/hosting/projects/p1";

describe("hosting routes on the edge and on Node", () => {
  it("sends the reads that reach plugin code to Node", () => {
    for (const path of [
      "/api/org/org_1/hosting/placements",
      `${P}/database-options`,
      `${P}/environments/e1/route-costs`,
    ]) {
      expect(routeRequest("GET", path, null), path).toMatchObject({
        target: "gateway",
        tier: "node",
      });
    }
  });

  it("sends deploys, release actions, databases, routes and domains to Node", () => {
    for (const [method, path] of [
      ["POST", `${P}/config`],
      ["POST", `${P}/databases`],
      ["PATCH", `${P}/databases/d1`],
      ["DELETE", `${P}/databases/d1`],
      ["POST", `${P}/databases/d1/move`],
      ["PUT", `${P}/environments/e1/routes`],
      ["POST", `${P}/environments/e1/resolve-location`],
      ["POST", `${P}/environments/e1/deploy`],
      ["POST", `${P}/environments/e1/canary`],
      ["POST", `${P}/environments/e1/revoke-pins`],
      ["POST", `${P}/environments/e1/domains`],
      ["POST", `${P}/environments/e1/domains/dm1/verify`],
      ["DELETE", `${P}/environments/e1/domains/dm1`],
      ["POST", `${P}/releases/r1/apply`],
      ["POST", `${P}/releases/r1/cancel`],
      ["POST", `${P}/releases/r1/rollback`],
      ["POST", `${P}/releases/r1/promote`],
    ] as const) {
      expect(routeRequest(method, path, null), `${method} ${path}`).toMatchObject({
        target: "gateway",
        tier: "node",
      });
    }
  });

  it("keeps Postgres-only reads and configuration edits on the edge", () => {
    for (const [method, path] of [
      ["GET", "/api/org/org_1/hosting/locations"],
      ["GET", "/api/org/org_1/hosting/usage"],
      ["GET", "/api/org/org_1/hosting/projects"],
      ["POST", "/api/org/org_1/hosting/projects"],
      ["GET", P],
      ["PATCH", P],
      ["GET", `${P}/config`],
      ["POST", `${P}/services`],
      ["PATCH", `${P}/services/s1`],
      ["POST", `${P}/environments`],
      ["PATCH", `${P}/environments/e1`],
      ["POST", `${P}/variables`],
      ["DELETE", `${P}/variables/v1`],
      ["GET", `${P}/environments/e1/releases`],
      ["GET", `${P}/environments/e1/logs`],
      ["GET", `${P}/environments/e1/metrics`],
      ["GET", `${P}/releases/r1`],
      ["POST", "/api/hosting-ingest"],
    ] as const) {
      expect(routeRequest(method, path, null), `${method} ${path}`).toEqual({ target: "edge" });
    }
  });
});
