import { describe, expect, it } from "vitest";
import { FindMyWay } from "effect/http";
import { DOMAINS } from "@/http/domains";
import { buildOpenApiFragment } from "@/http/openapi";

const isRouterPath = (path: string): path is `/${string}` => path.startsWith("/");

describe("HttpApi domains", () => {
  it("register every endpoint on one router", () => {
    const router = FindMyWay.make<string>();
    for (const domain of DOMAINS) {
      for (const endpoint of domain.endpoints()) {
        if (!isRouterPath(endpoint.path)) throw new Error(`unroutable path ${endpoint.path}`);
        router.on(
          endpoint.method,
          endpoint.path,
          `${domain.name}: ${endpoint.method} ${endpoint.path}`,
        );
      }
    }
    // The router side must be non-trivial for the check to mean anything.
    expect(router.find("GET", "/api/org/sample/budgets/sample")).toBeDefined();
  });

  it("document themselves without conflicting components", () => {
    const fragment = buildOpenApiFragment(DOMAINS);
    expect(fragment.conflicts).toEqual([]);
    expect(Object.keys(fragment.paths).length).toBeGreaterThan(0);
  });

  it("each have a unique name", () => {
    const names = DOMAINS.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
