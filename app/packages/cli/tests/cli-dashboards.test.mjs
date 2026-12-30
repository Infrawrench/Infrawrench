import { describe, expect, it } from "vitest";
import { describeLanding as landing } from "@cli/commands/dashboards.ts";
import { json } from "./bindings.mjs";
const describeLanding = (row) => landing(json(row));
describe("dashboards CLI: your default", () => {
  it("says which layer the default came from", () => {
    expect(
      describeLanding({
        source: "user",
        roleDefault: null,
      }),
    ).toBe("your choice");
    expect(
      describeLanding({
        source: "role",
        roleDefault: {
          roleName: "Finance",
        },
      }),
    ).toBe("default for the Finance role");
    expect(
      describeLanding({
        source: "org",
        roleDefault: null,
      }),
    ).toBe("organization default");
  });
});
