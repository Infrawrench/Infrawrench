// Run after building the Pog web and API targets. Import their compiled
// functions so these checks exercise the same picker logic as the browser.
import { expect, test } from "bun:test";
import { agentScopes } from "../dist/infrawrench__pog-api/src/agents.ts";
import {
  agentPermissions,
  allPermissions,
  narrowToProviders,
} from "../dist/infrawrench__pog-api/src/permissions.ts";
import { allProducts, allToolsForProduct } from "../dist/infrawrench__pog-ui-core/src/products.ts";
import { paletteToolOrder } from "../dist/infrawrench__pog-ui/src/command-palette/order.ts";
import { scopeGroups } from "../dist/infrawrench__pog-ui/src/components/agents/directory.ts";
import { credentialGroups } from "../dist/infrawrench__pog-ui/src/components/settings/AgentLabels.ts";
import { apiKeyScopes } from "../dist/infrawrench__pog-ui/src/components/settings/keys/permissions.ts";
import { toolLogoSvg } from "../dist/infrawrench__pog-ui/src/components/toolLogos.ts";

function choices(groups) {
  return groups.flatMap((group) => group.rows("scopes").map((choice) => choice.text("value")));
}

test("every API permission is offered once or reserved for a person", () => {
  const reserved = [
    "apikeys:read",
    "apikeys:write",
    "billing:read",
    "billing:write",
    "team:invite",
    "team:role:write",
    "team:remove",
    "ci-access:write",
    "access:request",
    "access:approve",
  ];
  const offered = choices(apiKeyScopes());
  expect([...offered, ...reserved].sort()).toEqual([...allPermissions()].sort());
  expect(new Set(offered).size).toBe(offered.length);
  for (const scope of ["costs:read", "costs:write", "budgets:read", "budgets:write"]) {
    expect(offered).toContain(scope);
  }
  for (const scope of ["sync:read", "sync:write"]) expect(offered).not.toContain(scope);
});

test("the agent picker respects the server ceiling and omits empty groups", () => {
  const allowed = agentPermissions(true);
  const offered = choices(scopeGroups(allPermissions()));
  expect([...offered].sort()).toEqual([...agentScopes()].sort());
  expect(offered).toEqual(choices(apiKeyScopes()).filter((scope) => allowed.includes(scope)));
  const limited = scopeGroups(["resources:read"]);
  expect(limited).toHaveLength(1);
  expect(choices(limited)).toEqual(["resources:read"]);
  expect(scopeGroups([])).toEqual([]);
});

test("provider-limited credentials offer only permissions the API can narrow", () => {
  const scopes = agentScopes();
  const Json = apiKeyScopes()[0].constructor;
  const link = Json.object({ effectiveScopes: scopes });
  const limited = choices(credentialGroups(link, true));
  expect(limited.length).toBeGreaterThan(0);
  for (const scope of scopes) {
    expect(limited.includes(scope), scope).toBe(narrowToProviders([scope], ["aws"]).length > 0);
  }
});

test("the palette lists all registered tools and their built-in icons", () => {
  const tools = allProducts().flatMap((product) =>
    allToolsForProduct(product.id).map((tool) => tool.key),
  );
  expect(tools.length).toBeGreaterThan(0);
  expect(new Set(tools).size).toBe(tools.length);
  expect([...paletteToolOrder()].sort()).toEqual([...tools].sort());
  for (const key of tools) {
    // Agents uses a dedicated glyph in ToolLogo.
    if (key === "agents") continue;
    const icon = toolLogoSvg(key);
    expect(icon, key).toMatch(/^<svg\b[^>]*>[\s\S]+<\/svg>$/);
    expect(icon, key).not.toMatch(/<(?:script|foreignObject|image)\b|\bon\w+\s*=/i);
  }
});
