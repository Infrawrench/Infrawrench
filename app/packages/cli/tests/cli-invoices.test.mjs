import { describe, it, expect } from "vitest";
import * as invoices from "@cli/commands/invoices.ts";
import { json } from "./bindings.mjs";
const tail4 = (v) => invoices.tail4(v ?? "") || null;
const unassignedQuery = (v) => {
  const r = invoices.unassignedQuery(json(v));
  return r.ok ? r.value : r.error;
};
const refusal = (value) => value.message ?? null;
describe("invoices CLI helpers", () => {
  it("masks account numbers to their last four characters", () => {
    expect(tail4("GB82 WEST 1234 5698 7654 32")).toBe("•••• 5432");
    expect(tail4("123")).toBe("••••");
    expect(tail4(null)).toBeNull();
  });
  it("takes both ends of the unassigned period or neither", () => {
    expect(unassignedQuery({})).toBe("");
    expect(
      unassignedQuery({
        from: "2026-01-01",
        to: "2026-03-31",
      }),
    ).toBe("?from=2026-01-01&to=2026-03-31");
    expect(
      refusal(
        unassignedQuery({
          from: "2026-01-01",
        }),
      ),
    ).toMatch(/both/);
    expect(
      refusal(
        unassignedQuery({
          from: "January",
          to: "March",
        }),
      ),
    ).toMatch(/days/);
    expect(
      refusal(
        unassignedQuery({
          from: "2026-03-01",
          to: "2026-01-01",
        }),
      ),
    ).toMatch(/before/);
  });
});
