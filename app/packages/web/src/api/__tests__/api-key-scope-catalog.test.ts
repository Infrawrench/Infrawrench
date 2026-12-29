import { describe, it, expect } from "vitest";
import { ALL_PERMISSIONS } from "@infrawrench/server-core/permissions/catalog";
import {
  API_KEY_UNOFFERED_SCOPES,
  AVAILABLE_SCOPES,
} from "@infrawrench/ui/settings/api-key-scopes";

const offered = AVAILABLE_SCOPES.map((s) => s.value);
const unoffered = Object.keys(API_KEY_UNOFFERED_SCOPES);

describe("API key scopes cover the permission catalog", () => {
  it("offers only permissions the server recognises", () => {
    const catalog = new Set<string>(ALL_PERMISSIONS);
    expect(offered.filter((s) => !catalog.has(s))).toEqual([]);
  });

  it("classifies every permission as offered or deliberately unoffered", () => {
    const classified = new Set([...offered, ...unoffered]);
    // A permission added to the catalog and to no route the dialog can reach is
    // a capability no API key will ever hold. Adding it to one of the two lists
    // is the decision this failure is asking for.
    expect(ALL_PERMISSIONS.filter((p) => !classified.has(p))).toEqual([]);
  });

  it("names no permission the server has dropped", () => {
    const catalog = new Set<string>(ALL_PERMISSIONS);
    expect(unoffered.filter((s) => !catalog.has(s))).toEqual([]);
  });
});

describe("the cost surface is selectable", () => {
  for (const scope of ["costs:read", "costs:write", "budgets:read", "budgets:write"]) {
    it(`offers ${scope}`, () => {
      expect(offered).toContain(scope);
    });
  }
});
