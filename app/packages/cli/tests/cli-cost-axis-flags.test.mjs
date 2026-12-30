import { describe, expect, it } from "vitest";
import { parseDisplayFlags } from "@cli/cost_flags.ts";
import { costTotal } from "@cli/cost_charts.ts";
import { json, plain } from "./bindings.mjs";
const parse = (input) => {
  const r = parseDisplayFlags(json(input));
  return r.ok ? plain(r.value) : r.error.message;
};
const total = (data) => costTotal(json(data));
describe("costs/reports axis flags", () => {
  it("parses --x-axis in the --group-by spelling", () => {
    expect(
      parse({
        xAxis: "tag:team",
      }),
    ).toEqual({
      xAxis: "tag",
      xAxisTagKey: "team",
    });
  });
  it("reads date and none as the date bins, and names the flag in errors", () => {
    expect(
      parse({
        xAxis: "date",
      }),
    ).toEqual({
      xAxis: "date",
    });
    expect(
      parse({
        xAxis: "none",
      }),
    ).toEqual({
      xAxis: "date",
    });
    const galaxy = parse({
      xAxis: "galaxy",
    });
    expect(galaxy).toMatch(/--x-axis/);
  });
  it("parses the display options, each omitted unless given", () => {
    expect(parse({})).toEqual({});
    expect(
      parse({
        measure: "usage",
        bin: "Quarter",
        unit: " Hrs ",
        cumulative: true,
      }),
    ).toEqual({
      measure: "usage",
      binning: "quarterly",
      usageUnit: "Hrs",
      cumulative: true,
    });
    const bin = parse({
      bin: "fortnight",
    });
    expect(bin).toMatch(/--bin must be one of/);
  });
  it("puts the previous period beside the headline total", () => {
    expect(
      total({
        series: [],
        currencies: ["USD"],
        totals: {
          USD: 120,
        },
        previousTotals: {
          USD: 100,
        },
      }),
    ).toBe("$120.00 (prev $100.00, +20.0%)");
    expect(
      total({
        series: [],
        currencies: ["USD"],
        totals: {
          USD: 120,
        },
      }),
    ).toBe("$120.00");
  });
});
